/**
 * Issue writes from the server (docs/integrations/github-hybrid-tasks.md), through the tracker-neutral
 * TaskWriter (src/tasks/providers/types.ts; GitHub's is providers/githubWriter.ts, and
 * docs/integrations/adding-a-tracker.md says what another tracker provides). Server only.
 *
 * One task, one issue: a linked task's fields are edited locally, at any time, and sent only when the
 * person presses Send (sendTask): every unsent change in one confirmation in main's window, after a
 * fresh read that holds a field changed on both sides as a conflict (resolveConflict). After any answer
 * the issue is read again, so what didn't land is still unsent; nothing is queued or resent by itself.
 * An unlinked task's Send creates its issue (createIssue), with a marker until it is linked.
 */
import type { Payload } from 'payload'

import type { NoteDoc } from '../../model/noteBody'
import { docToMarkdown, normaliseMarkdown } from '../markdownOut'
import { ProviderError, type BrokerAccount, type RawIssueFields, type TaskProvider, type TaskWriter, type TrackerChanges, type TrackerNotSentReason } from '../providers/types'
import { inTransaction } from '../../model/tx'
import { assess, availability, baseOf, contextFor, customToSend, foldName, optionsOf, resolveField, sendLists, shownLocal, shownRemote, BLOCKED_LABEL, closedReason, isBlockedLabel, statusRead, stepName, stepOf, stepOn, SYNC_FIELDS, wrongTypeOf, type SyncField } from './hybrid'
import { TASK_LIMITS } from '../constants'
import { idOf, idsOf } from '../validate'
import { bodyIsComplete, bodyOverLimit, COLLECTIONS, linkCreated, markMissing, pendingCreatesOf, readFieldDefs, refreshItem, reposOf, rereadBodies, setPendingCreates, type ConnectionRepo, type PendingCreate } from './engine'
import type { HeldWhy, SaveAnswer, SendAnswer, TaskSyncView } from './screenTypes'

export interface WriteDeps {
  payload: Payload
  provider: TaskProvider
  /** The tracker's writer, over main's; absent where this copy can't write. */
  writer?: TaskWriter
  accounts?: () => Promise<BrokerAccount[]>
  now?: () => Date
}

type Doc = Record<string, unknown> & { id: number }

async function one(payload: Payload, collection: string, where: Record<string, unknown>): Promise<Doc | undefined> {
  return (await payload.find({ collection: collection as never, where: where as never, limit: 1, depth: 0, overrideAccess: true } as never)).docs[0] as unknown as Doc | undefined
}

const fold = (s: string) => s.toLowerCase()
const notSent = (reason: TrackerNotSentReason, retryAt?: string): SaveAnswer => ({ kind: 'not-sent', reason, ...(retryAt ? { retryAt } : {}) })

/** A provider failure as the reason a save couldn't go. */
function readFailure(e: unknown): SaveAnswer {
  if (e instanceof ProviderError) {
    if (e.kind === 'unauthorized' || e.kind === 'not_configured') return notSent('signed-out')
    if (e.kind === 'rate_limited') return notSent('rate-limited', e.retryAt?.toISOString())
    if (e.kind === 'not_found') return notSent('not-found')
    if (e.kind === 'forbidden') return notSent('no-permission')
  }
  return notSent('offline')
}

/**
 * Whether a description can be edited here (§3.3): read in full, and GameGrid's own document of it
 * writes the same Markdown back (it round-trips). The document was made by the sync, in the Markdown
 * worker, so nothing is parsed here.
 */
export function bodyEditable(item: Record<string, unknown>): { ok: true } | { ok: false; why: 'cut' | 'not-read-yet' | 'does-not-round-trip' } {
  if (bodyOverLimit(item)) return { ok: false, why: 'cut' }
  if (item.bodyTruncated === true) return { ok: false, why: 'not-read-yet' }
  if (!bodyIsComplete(item)) return { ok: false, why: 'cut' }
  const doc = (item.bodyDoc ?? null) as NoteDoc | null
  const md = String(item.bodyMarkdown ?? '')
  if (!md.trim()) return { ok: true }
  if (!doc || normaliseMarkdown(docToMarkdown(doc)) !== normaliseMarkdown(md)) return { ok: false, why: 'does-not-round-trip' }
  return { ok: true }
}

/** A copy of GitHub's replaced value in the task's change log (§3.1, step 6; source 'sent', restorable). */
async function logSent(payload: Payload, taskId: number, field: string, from: unknown, to: unknown, profileId: number | null): Promise<void> {
  const task = await one(payload, 'tasks', { id: { equals: taskId } })
  if (!task) return
  await payload.create({
    collection: 'task-events' as never,
    data: { task: idOf(task.ref) ?? task.id, taskTitle: String(task.title ?? ''), at: new Date().toISOString(), source: 'sent', field, from, to, ...(profileId !== null ? { profile: profileId } : {}) } as never,
    depth: 0,
    overrideAccess: true,
  } as never)
}

/** Where a task's issue is, and whether its connection may write. */
async function linkedIssue(deps: WriteDeps, taskId: number) {
  const { payload } = deps
  const link = await one(payload, COLLECTIONS.links, { task: { equals: taskId } })
  if (!link) return null
  const item = await one(payload, COLLECTIONS.items, { id: { equals: idOf(link.remoteItem) } })
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: idOf(link.connection) } })
  if (!item || !conn) return null
  const repo = reposOf(conn).find((r) => r.fullName.toLowerCase() === String(item.repo).toLowerCase())
  return { link, item, conn, repo }
}

/** The issue read again after a write; null when it couldn't be read or stored (the next sync brings it). */
async function refresh(deps: WriteDeps, connectionId: number, repo: string, number: number, opts: Parameters<typeof refreshItem>[4] = {}): Promise<Doc | null> {
  try {
    const r = await refreshItem({ payload: deps.payload, provider: deps.provider, now: deps.now }, connectionId, repo, number, opts)
    return r && 'item' in r ? r.item : null
  } catch {
    return null
  }
}

// ---- creating an issue from a task ------------------------------------------------------------------

/**
 * Creates the task's issue in `repo` through main's window, then links it (§1, §3.4). A create started
 * and never answered (the app stopped mid-create) leaves a marker: the next Create warns "This issue may
 * already exist" and needs `anyway`. A created issue is never lost: linked if the task is still here and
 * unlinked, otherwise named in the answer and the task's change log, and in the mirror (Import) while
 * the connection and repo last.
 */
export async function createIssue(deps: WriteDeps, taskId: number, repo: string, opts: { anyway?: boolean; profileId?: number | null } = {}): Promise<SaveAnswer> {
  const { payload, writer } = deps
  const task = await one(payload, 'tasks', { id: { equals: taskId } })
  if (!task) return notSent('not-found')
  if (await one(payload, COLLECTIONS.links, { task: { equals: taskId } })) return notSent('invalid')
  const conn = await one(payload, COLLECTIONS.connections, { project: { equals: idOf(task.project) } })
  if (!conn || conn.mode !== 'two-way') return notSent('no-grant')
  if (!writer) return notSent('stopped')
  const target = reposOf(conn).find((r) => r.fullName.toLowerCase() === repo.toLowerCase())
  if (!target || target.noGrant) return notSent('no-grant')
  // The field definitions, if none were read lately: the first Create comes before any sync that reads them.
  // Before the marker is looked at, so nothing slow stands between that and setting it.
  await readFieldDefs({ payload, provider: deps.provider, now: deps.now }, conn)
  const fieldConn = (await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } })) ?? conn
  const same = (p: PendingCreate) => p.task === taskId && fold(p.repo) === fold(target.fullName)
  const issuesUrl = writer.issueUrl(target.fullName)
  const pending = pendingCreatesOf(fieldConn).find(same)
  // Created before, and only the link is left: link it now, never create again.
  if (pending?.number !== undefined) return finishCreate(deps, taskId, conn.id, target.fullName, pending.number)
  if (pending && !opts.anyway) return { kind: 'unknown', create: { issuesUrl } }

  // Assignees the tracker can take: the logins mapped to the task's profiles.
  const loginMap = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
  const profiles = new Set((Array.isArray(task.assignees) ? task.assignees : []).map((p) => idOf(p)))
  const assignees = loginMap.filter((e) => profiles.has(Number(e.profile))).map((e) => e.login).slice(0, 10)

  await setPendingCreates(payload, conn.id, (list) => [...list.filter((p) => !same(p)), { task: taskId, repo: target.fullName, at: new Date().toISOString() }])
  // The task's labels go too: a label the repository lacks is made by GitHub (the owner's choice).
  const labelDocs = idsOf(task.labels).length ? ((await payload.find({ collection: 'task-labels', where: { id: { in: idsOf(task.labels) } }, limit: 0, depth: 0 } as never)).docs as unknown as Doc[]) : []
  // A label named blocked is the status's: only a Blocked task sends it.
  const labels = [...labelDocs.map((l) => String(l.name)).filter((l) => !isBlockedLabel(l)), ...(task.status === 'blocked' ? [BLOCKED_LABEL] : [])]
  // And its custom field values (priority, dates, effort, the asset's name), where the tracker has the field and option.
  const ctx = await contextFor(payload, undefined, fieldConn, task)
  const custom = (['priority', 'startDate', 'dueDate', 'effort', 'asset'] as const).flatMap((f) => {
    const v = customToSend(f, task, ctx)
    return 'none' in v || v.value === null ? [] : [v]
  })
  // Not until the tracker's writer sends them: a create never carries them by surprise.
  if (!writer.customFields) custom.length = 0
  const outcome = await writer.create(
    { accountId: String(conn.accountId), repo: target.fullName, repoId: target.repoId },
    { title: String(task.title ?? ''), body: (task.description ?? null) as NoteDoc | null, assignees, labels, custom, ...(stepName(task.status) ? { step: stepName(task.status)! } : {}) },
  )
  const clear = () => setPendingCreates(payload, conn.id, (list) => list.filter((p) => !same(p)))

  if (outcome.kind === 'not_sent') {
    await clear()
    return notSent(outcome.reason, outcome.retryAt)
  }
  const number = outcome.kind === 'saved' ? outcome.number : undefined
  // May exist: the marker stays, and the next Create of this task warns (never sent again by itself).
  if (!number) return { kind: 'unknown', create: { issuesUrl } }
  // The issue exists: the marker now names it, and goes only once it is linked (here, or by the next sync).
  await setPendingCreates(payload, conn.id, (list) => list.map((p) => (same(p) ? { ...p, number } : p)))
  await logSent(payload, taskId, 'remote-created', null, { repo: target.fullName, number, url: writer.issueUrl(target.fullName, number) }, opts.profileId ?? null)
  return finishCreate(deps, taskId, conn.id, target.fullName, number)
}

/**
 * Reads the created issue into the mirror and links it. If the read fails, the marker stays for the next
 * sync. If the tracker says the issue is missing or moved, there is nothing to link: the marker goes,
 * and the task may be created again.
 */
async function finishCreate(deps: WriteDeps, taskId: number, connectionId: number, repo: string, number: number): Promise<SaveAnswer> {
  const url = deps.writer!.issueUrl(repo, number)
  const unmark = () => setPendingCreates(deps.payload, connectionId, (list) => list.filter((p) => !(p.task === taskId && fold(p.repo) === fold(repo))))
  let read: Awaited<ReturnType<typeof refreshItem>> = null
  try {
    // With its Issue Field values: the link's first base must hold the same keys the next read gives.
    read = await refreshItem({ payload: deps.payload, provider: deps.provider, now: deps.now }, connectionId, repo, number, { values: true })
  } catch {
    read = null
  }
  if (read && 'missing' in read) {
    await unmark()
    return notSent(read.missing === 'moved' ? 'moved' : 'not-found')
  }
  if (read && 'item' in read) {
    // Linked, or the task was deleted or linked meanwhile (the issue stays in the mirror, for Import).
    await linkCreated(deps.payload, taskId, connectionId, Number(read.item.id))
    await unmark()
  }
  return { kind: 'saved', github: {}, issue: { number, url } }
}

// ---- turning edits on and off -----------------------------------------------------------------------

/**
 * Turns "Allow edits" on or off for a connection (§2; "Allow edits to GitHub"). On: main's grant window for all its
 * repos; only a grant turns it on, and the descriptions are then read again in full. Off: revoked repo
 * by repo (revokeFor). The server refuses writes from a connection with edits off whatever main holds.
 */
export async function setEdits(deps: WriteDeps, connectionId: number, on: boolean): Promise<{ on: boolean; granted?: boolean }> {
  const { payload, writer } = deps
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) return { on: false }
  if (!on) {
    await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { mode: 'read' } as never, depth: 0, overrideAccess: true } as never)
    await revokeFor(deps, conn, reposOf(conn).map((r) => r.repoId))
    return { on: false }
  }
  if (!writer) return { on: false, granted: false }
  let granted = false
  try {
    granted = (await writer.requestGrant(String(conn.accountId), reposOf(conn).map((r) => r.repoId))).granted
  } catch {
    granted = false
  }
  if (!granted) return { on: false, granted: false }
  // Read again: repos may have been added or renamed while the window was open. Only the repos asked
  // for lose their noGrant mark; one added meanwhile keeps it.
  const asked = new Set(reposOf(conn).map((r) => r.repoId))
  const now = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!now) return { on: false, granted: true }
  const repos = reposOf(now).map((r) => (asked.has(r.repoId) ? { fullName: r.fullName, repoId: r.repoId } : r))
  await payload.update({ collection: COLLECTIONS.connections as never, id: now.id, data: { mode: 'two-way', repos } as never, depth: 0, overrideAccess: true } as never)
  // Descriptions stored by T2 may be cut: read again in full before any is editable (a failure leaves them read-only).
  await rereadBodies({ payload, provider: deps.provider, accounts: deps.accounts, now: deps.now }, conn.id).catch(() => undefined)
  return { on: true, granted: true }
}

/**
 * Repos added to a connection with edits on (§2): main's grant window for them. Until it is granted they
 * stay marked `noGrant`: read like the others, never written. Never throws.
 */
export async function grantAdded(deps: WriteDeps, connectionId: number, added: number[]): Promise<{ granted: boolean }> {
  const { payload, writer } = deps
  if (!writer || !added.length) return { granted: false }
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn || conn.mode !== 'two-way') return { granted: false }
  let granted = false
  try {
    granted = (await writer.requestGrant(String(conn.accountId), added)).granted
  } catch {
    granted = false
  }
  if (!granted) return { granted }
  // Read again: the repos may have changed while the window was open.
  const now = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!now) return { granted }
  const repos = reposOf(now).map((r) => (added.includes(r.repoId) ? { fullName: r.fullName, repoId: r.repoId } : r))
  await payload.update({ collection: COLLECTIONS.connections as never, id: now.id, data: { repos } as never, depth: 0, overrideAccess: true } as never)
  return { granted }
}

/**
 * Whether a connection's issues can be written now, as main has it: its grants end on sign-out, so the
 * server's `mode` alone never says it. `repos` marks `noGrant` a repo main holds no grant for, on top of
 * the stored mark, which this never changes. 'unknown': main could not be asked. Nothing is granted here.
 */
export async function writability(writer: TaskWriter | undefined, conn: Doc): Promise<{ edits: 'off' | 'on' | 'stopped' | 'unknown'; repos: ConnectionRepo[] }> {
  const repos = reposOf(conn)
  if (conn.mode !== 'two-way') return { edits: 'off', repos }
  if (!writer) return { edits: 'stopped', repos }
  try {
    const main = await writer.grants(String(conn.accountId))
    if (main.stopped) return { edits: 'stopped', repos }
    return { edits: 'on', repos: repos.map((r) => (main.repoIds.includes(r.repoId) ? r : { ...r, noGrant: true as const })) }
  } catch {
    return { edits: 'unknown', repos }
  }
}

/**
 * Revokes main's grant for `repoIds` of a connection whose edits are going off (turned off, disconnected,
 * or the repos removed), skipping a repo another connection of the same account still has edits on for:
 * main keeps one grant per account and repo (the Czar). Never throws: a revoke that fails leaves the
 * server's own refusal (edits off) in place.
 */
export async function revokeFor(deps: WriteDeps, conn: Doc, repoIds: number[]): Promise<void> {
  const { payload, writer } = deps
  if (!writer || !repoIds.length) return
  const others = (await payload.find({ collection: COLLECTIONS.connections as never, where: { and: [{ id: { not_equals: conn.id } }, { accountId: { equals: conn.accountId } }, { mode: { equals: 'two-way' } }] } as never, limit: 0, depth: 0, overrideAccess: true } as never)).docs as unknown as Doc[]
  const stillUsed = new Set(others.flatMap((o) => reposOf(o).map((r) => r.repoId)))
  for (const repoId of repoIds) {
    if (stillUsed.has(repoId)) continue
    await writer.revoke(String(conn.accountId), repoId).catch(() => undefined)
  }
}

// ---- one task, one issue: Send, the conflict choice and the view (github-hybrid-tasks.md) -------------

type Held = { field: SyncField; why: HeldWhy }

/** The milestone titles each repository had at the last Send that read them (connection and repo). */
const repoMilestones = new Map<string, string[]>()
const milestonesKey = (connection: unknown, repo: unknown) => `${idOf(connection)}:${String(repo).toLowerCase()}`


/**
 * Why Send would hold a changed field back, without a network call (a milestone the repository lacks
 * is only known on Send): custom field values while the writer can't send them, or with no option.
 */
function heldBySend(f: SyncField, task: Doc, item: Doc, ctx: Awaited<ReturnType<typeof contextFor>>, writer: TaskWriter | undefined): HeldWhy | undefined {
  if (f === 'milestone' && ctx.milestoneTitle && !ctx.milestoneIn(item.repo)) {
    // Known once a Send has read the repository's milestones; until then Send's answer says it.
    const known = repoMilestones.get(milestonesKey(item.connection, item.repo))
    return known && !known.some((t) => foldName(t) === foldName(ctx.milestoneTitle!)) ? 'only-here' : undefined
  }
  if (f === 'priority' || f === 'startDate' || f === 'dueDate' || f === 'effort' || f === 'asset') {
    const v = customToSend(f, task, ctx)
    return 'none' in v ? v.none : writer?.customFields ? undefined : 'not-yet'
  }
  return undefined
}

/** The page's view of a task's fields against its issue, and whether Send can go. */
export async function syncView(payload: Payload, writer: TaskWriter | undefined, link: Doc, item: Doc): Promise<TaskSyncView> {
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: idOf(link.connection) } })
  const task = await one(payload, 'tasks', { id: { equals: idOf(link.task) } })
  const tracker = { kind: 'github' as const, label: `${String(item.repo)}#${Number(item.number)}`, repo: String(item.repo), number: Number(item.number), url: String(item.url ?? '') }
  if (!conn || !task) return { tracker, lastRead: null, reachable: null, fields: {}, pending: [], held: [], conflicts: [], canSend: { ok: false, why: 'not-found' } }
  const ctx = await contextFor(payload, undefined, conn, task)
  const states = assess(baseOf(link), task, item, ctx)
  const editable = bodyEditable(item)
  const fields: TaskSyncView['fields'] = {}
  for (const f of SYNC_FIELDS) {
    // Open on both sides with no step GameGrid can read: the step of open work stays here, and says so.
    const stepStays = f === 'status' && states[f] === 'same' && item.state !== 'closed' && item.kind !== 'pull' && !stepOn(item)
    const s = stepStays ? 'local-only' : states[f]
    const note = stepStays ? (statusRead(item) ? 'no-option' : 'no-status') : availability(f, item, ctx) ?? (f === 'description' && !editable.ok ? editable.why : undefined) ?? (s === 'unsent' ? heldBySend(f, task, item, ctx, writer) : undefined)
    const options = optionsOf(f, ctx)
    fields[f] = {
      local: shownLocal(f, task, ctx),
      remote: s === 'local-only' ? null : shownRemote(f, item, ctx),
      state: s === 'unsent' ? 'changed' : s === 'take' ? 'same' : s,
      ...(note ? { note } : {}),
      ...(f === 'status' && statusRead(item) && [...ctx.labelNames.values()].some(isBlockedLabel) ? { labelStays: true as const } : {}),
      ...(note === 'wrong-type' ? { fieldType: wrongTypeOf(f, ctx) } : {}),
      ...(options ? { options } : {}),
    }
  }
  const can = await writability(writer, conn)
  const repo = can.repos.find((r) => r.fullName.toLowerCase() === String(item.repo).toLowerCase())
  const why: TrackerNotSentReason | null = can.edits === 'off' || !repo || repo.noGrant ? 'no-grant' : can.edits === 'stopped' ? 'stopped' : can.edits === 'unknown' ? 'grant-unknown' : item.missing ? 'not-found' : item.kind === 'pull' ? 'invalid' : null
  const lastError = String(conn.lastError ?? '')
  return {
    tracker,
    lastRead: (link.lastSyncedAt as string | null) ?? null,
    reachable: lastError === 'network' || /network/.test(lastError) ? false : conn.lastPolledAt ? true : null,
    fields,
    pending: SYNC_FIELDS.filter((f) => fields[f]?.state === 'changed'),
    // A changed field with a note is one Send holds back (sendTask holds it for the same reason).
    held: SYNC_FIELDS.flatMap((f) => (fields[f]?.state === 'changed' && fields[f]?.note ? [{ field: f, why: fields[f]!.note! }] : [])),
    conflicts: SYNC_FIELDS.filter((f) => fields[f]?.state === 'conflict'),
    canSend: why ? { ok: false, why } : { ok: true },
  }
}

/** The tracker's custom field values as read now, by field id, for main's compare (empty when unread). */
async function readValues(deps: WriteDeps, accountId: string, repo: string, number: number): Promise<Record<string, string | number | null> | undefined> {
  if (!deps.provider.issueFieldValues) return undefined
  try {
    const values = await deps.provider.issueFieldValues(accountId, repo, number)
    return Object.fromEntries(Object.entries(values).map(([id, v]) => [id, v.value]))
  } catch {
    return undefined
  }
}

/**
 * Send: every unsent change of the task, in one confirmation in main's window. Reads the issue first:
 * the tracker's changes come in, a field changed on both sides is held as a conflict, and the rest go
 * together. After any answer the issue is read again, so what didn't land is still unsent; nothing is
 * resent by itself. An unlinked task is created (createIssue) with its fields.
 */
export async function sendTask(deps: WriteDeps, taskId: number, opts: { repo?: string; anyway?: boolean; profileId?: number | null } = {}): Promise<SendAnswer> {
  const { payload, provider, writer } = deps
  const where = await linkedIssue(deps, taskId)
  if (!where) {
    if (await one(payload, COLLECTIONS.links, { task: { equals: taskId } })) return { kind: 'not-sent', reason: 'not-found', held: [] }
    if (!opts.repo) return { kind: 'not-sent', reason: 'invalid', held: [] }
    const made = await createIssue(deps, taskId, opts.repo, { anyway: opts.anyway, profileId: opts.profileId })
    if (made.kind === 'saved') return { kind: 'sent', sent: ['title', 'description', 'assignees', 'labels'], held: [], ...(made.issue ? { issue: made.issue } : {}) }
    if (made.kind === 'not-sent') return { kind: 'not-sent', reason: made.reason, ...(made.retryAt ? { retryAt: made.retryAt } : {}), held: [] }
    return { kind: 'unknown', held: [], ...(made.kind === 'unknown' && made.create ? { create: made.create } : {}) }
  }
  const { conn, item } = where
  if (conn.mode !== 'two-way' || !where.repo || where.repo.noGrant) return { kind: 'not-sent', reason: 'no-grant', held: [] }
  if (!writer) return { kind: 'not-sent', reason: 'stopped', held: [] }
  if (item.kind === 'pull') return { kind: 'not-sent', reason: 'invalid', held: [] }
  const repo = String(item.repo)
  const number = Number(item.number)
  const accountId = String(conn.accountId)

  // GameGrid's read: stored, and the tracker's changes taken where the task has none.
  let got
  try {
    got = await provider.get(accountId, repo, number)
  } catch (e) {
    return { ...(readFailure(e) as { kind: 'not-sent'; reason: TrackerNotSentReason }), held: [] }
  }
  if ('missing' in got) {
    await markMissing(payload, item.id, got.reason, (deps.now ?? (() => new Date()))().toISOString())
    return { kind: 'not-sent', reason: got.reason === 'moved' ? 'moved' : 'not-found', held: [] }
  }
  if (!got.raw) return { kind: 'not-sent', reason: 'offline', held: [] }
  const values = await readValues(deps, accountId, repo, number)
  const raw: RawIssueFields = { ...got.raw, ...(values ? { fields: values } : {}) }
  const fresh = await refresh(deps, conn.id, repo, number, { got })
  const link = await one(payload, COLLECTIONS.links, { task: { equals: taskId } })
  const task = await one(payload, 'tasks', { id: { equals: taskId } })
  const liveConn = await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } })
  if (!fresh || !link || !task || !liveConn) return { kind: 'not-sent', reason: 'not-found', held: [] }

  const ctx = await contextFor(payload, undefined, liveConn, task)
  const states = assess(baseOf(link), task, fresh, ctx)
  const held: Held[] = SYNC_FIELDS.filter((f) => states[f] === 'conflict').map((f) => ({ field: f, why: 'conflict' as const }))
  const changes: TrackerChanges = { labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }
  const custom: { fieldId: number; value: string | number | null }[] = []
  const sending: SyncField[] = []
  /** Sent in part (a status whose step didn't go): kept unsent afterwards, never settled. */
  const partly: SyncField[] = []
  const has = (list: string[], x: string) => list.some((y) => foldName(y) === foldName(x))
  const lists = sendLists(task, ctx, fresh)
  // While the status is read, the blocked label is its own, not one of the labels.
  const rawLabels = statusRead(fresh) ? raw.labels.filter((l) => !isBlockedLabel(l)) : raw.labels
  for (const f of SYNC_FIELDS) {
    if (states[f] !== 'unsent') continue
    switch (f) {
      case 'title':
        changes.title = String(task.title ?? '')
        break
      case 'description': {
        const editable = bodyEditable(fresh)
        if (!editable.ok) {
          held.push({ field: f, why: editable.why })
          continue
        }
        changes.body = (task.description ?? null) as NoteDoc | null
        break
      }
      case 'status': {
        // Done closes as completed, cancelled as not planned; open work has its step in the built-in status.
        const closed = task.status === 'done' ? 'completed' : task.status === 'cancelled' ? 'not_planned' : null
        const remoteClosed = raw.state === 'closed' ? closedReason(raw.stateReason) : null
        if (closed !== remoteClosed) changes.state = closed ? { value: 'closed', reason: closed } : { value: 'open' }
        if (!closed && statusRead(fresh) && raw.status !== undefined) {
          // A reopen starts at Backlog on the tracker; otherwise only a step that differs goes.
          const want = stepName(task.status)!
          const stepNamed = (name: string) => stepOf({ ...fresh, statusName: name, statusCategory: null })
          if (stepNamed(changes.state ? 'Backlog' : (raw.status ?? '')) !== stepNamed(want)) changes.step = want
        }
        break
      }
      case 'assignees':
        changes.assigneesAdd = lists.logins.filter((l) => !has(raw.assignees, l))
        // Only matched logins are the task's to remove: someone with no profile here stays assigned.
        changes.assigneesRemove = raw.assignees.filter((l) => ctx.profileOf.has(foldName(l)) && !has(lists.logins, l))
        break
      case 'labels':
        changes.labelsAdd = lists.labels.filter((l) => !has(rawLabels, l))
        // Only labels the task could hold: a task keeps the first TASK_LIMITS.labels, and those past them
        // were never the task's to remove.
        changes.labelsRemove = rawLabels.slice(0, TASK_LIMITS.labels).filter((l) => !has(lists.labels, l))
        break
      case 'milestone': {
        if (!ctx.milestoneTitle) {
          changes.milestone = null
          break
        }
        // One of the tracker's milestones goes by its number, whatever it is called here.
        const entry = ctx.milestoneIn(repo)
        if (entry) {
          changes.milestone = { title: entry.title, id: entry.number }
          break
        }
        // Milestones stay local unless the repository has one of that title (the owner's choice).
        const list = provider.milestones ? await provider.milestones(accountId, repo).catch(() => null) : null
        if (list) repoMilestones.set(milestonesKey(conn.id, repo), list.map((m) => m.title))
        const found = list?.find((m) => foldName(m.title) === foldName(ctx.milestoneTitle!))
        if (!found) {
          held.push({ field: f, why: 'only-here' })
          continue
        }
        changes.milestone = { title: found.title, id: found.id }
        break
      }
      default: {
        const value = customToSend(f, task, ctx)
        if ('none' in value || !writer.customFields) {
          held.push({ field: f, why: 'none' in value ? value.none : 'not-yet' })
          continue
        }
        custom.push(value)
      }
    }
    sending.push(f)
  }
  if (sending.includes('status') && statusRead(fresh)) {
    // Blocked is In progress with the label; leaving it, or closing, takes the label off.
    const on = raw.labels.filter(isBlockedLabel)
    if (task.status !== 'blocked') changes.labelsRemove = [...changes.labelsRemove, ...on]
    else if (!on.length) changes.labelsAdd = [...changes.labelsAdd, BLOCKED_LABEL]
  }
  if (custom.length) changes.fields = custom
  if (!sending.length) return { kind: held.some((h) => h.why === 'conflict') ? 'conflict' : 'nothing', held }

  const target = { accountId, repo, repoId: where.repo.repoId, number }
  const outcome = await writer.send(target, changes, raw, held)
  switch (outcome.kind) {
    case 'saved':
      for (const f of sending) await logSent(payload, taskId, `remote:${f}`, { value: shownRemote(f, fresh, ctx) }, { value: shownLocal(f, task, ctx) }, opts.profileId ?? null)
      // The task follows what the tracker holds now.
      // A step is never settled: one the tracker ignored or refused stays the task's, unsent.
      if (outcome.stepUnsent) {
        partly.push('status')
        held.push({ field: 'status', why: 'no-status' })
      }
      await refresh(deps, conn.id, repo, number, { settle: sending.filter((f) => !partly.includes(f) && !(f === 'status' && changes.step)), keepUnsent: partly })
      return { kind: 'sent', sent: sending, held }
    case 'conflict':
      await refresh(deps, conn.id, repo, number)
      return { kind: 'conflict', held }
    case 'not_sent':
      return { kind: 'not-sent', reason: outcome.reason, ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}), held }
    case 'unknown':
      for (const f of sending) await logSent(payload, taskId, `remote:${f}:unsure`, null, { value: shownLocal(f, task, ctx) }, opts.profileId ?? null)
      await refresh(deps, conn.id, repo, number, { keepUnsent: partly })
      return { kind: 'unknown', held }
  }
}

/** The person's choice in a conflict: keep mine (sent by the next Send) or take the tracker's. No network. */
export async function resolveConflict(deps: WriteDeps, taskId: number, field: SyncField, choice: 'mine' | 'theirs', profileId: number | null = null): Promise<{ ok: boolean; why?: 'no-match' }> {
  const { payload } = deps
  if (!(await one(payload, COLLECTIONS.links, { task: { equals: taskId } }))) return { ok: false }
  // Before the transaction: the change log is written on its own (one writer at a time).
  if (choice === 'mine') await logSent(payload, taskId, `remote:${field}:mine-kept`, null, null, profileId)
  return inTransaction(payload, async (req) => {
    const link = (await payload.find({ collection: COLLECTIONS.links as never, where: { task: { equals: taskId } } as never, limit: 1, depth: 0, req })).docs[0] as unknown as Doc | undefined
    if (!link) return { ok: false }
    const find1 = async (collection: string, id: unknown) => (await payload.find({ collection: collection as never, where: { id: { equals: idOf(id) } } as never, limit: 1, depth: 0, req })).docs[0] as unknown as Doc | undefined
    const [conn, task, item] = [await find1(COLLECTIONS.connections, link.connection), await find1('tasks', link.task), await find1(COLLECTIONS.items, link.remoteItem)]
    if (!conn || !task || !item) return { ok: false }
    const context = { ggSync: true, ggSource: 'github', ...(profileId != null ? { ggProfileId: profileId } : {}) }
    return (await resolveField(payload, req, conn, link, task, item, field, choice, context)) === 'ok' ? { ok: true } : { ok: false, why: 'no-match' as const }
  })
}
