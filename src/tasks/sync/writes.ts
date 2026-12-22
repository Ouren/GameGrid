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

import { descriptorFor, trackerFor } from '../providers/registry'
import { describeTracker, type TrackerKind } from '../providers/tracker'
import { ProviderError, type BrokerAccount, type RawIssueFields, type TaskProvider, type TaskWriter, type TrackerNotSentReason, type TrackerOutcome } from '../providers/types'
import { inTransaction } from '../../model/tx'
import { baseOf, contextFor, isBlockedLabel, isCustom, optionsOf, resolveField, shownLocal, shownRemote, statusRead, SYNC_FIELDS, wrongTypeOf, type SyncField } from './hybrid'
import { idOf } from '../validate'
import { COLLECTIONS, linkCreated, markMissing, pendingCreatesOf, readFieldDefs, refreshItem, reposOf, rereadBodies, setPendingCreates, type ConnectionRepo, type PendingCreate } from './engine'
import { historyEventsOf, planCommentsForTask, sendCommentsForTask, syncIssueComments } from './comments'
import { enqueueResend, pendingSendsOf, setPendingSends, snapshotForItem } from './resendQueue'
import { changesFor, planCreate, planLinked, sendVerdict, type CreatePlan, type Edits, type Held, type LinkedInput, type RepoMilestones } from './sendPlan'
import type { SaveAnswer, SendAnswer, TaskSyncView } from './screenTypes'

export { bodyEditable } from './sendPlan'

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

/** Reasons where a create never reached the tracker and should stay queued as 'pending-create' until online/retried. */
const OFFLINE_QUEUE_REASONS: ReadonlySet<TrackerNotSentReason> = new Set(['offline', 'signed-out', 'rate-limited'])

/** Resolves a project's default online create target (or null when unconfigured / ambiguous across multiple repos). */
export async function resolveDefaultCreateTarget(
  payload: Payload,
  projectId: number,
): Promise<{ connectionId: number; kind: TrackerKind; repo: string } | null> {
  const proj = await one(payload, 'projects', { id: { equals: projectId } })
  const conns = (
    await payload.find({
      collection: COLLECTIONS.connections as never,
      where: { project: { equals: projectId } } as never,
      limit: 20,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as unknown as Doc[]
  const twoWay = conns.filter((c) => c.mode === 'two-way')
  if (!twoWay.length) return null
  const defConnId = proj && typeof proj.defaultConnection === 'number' ? proj.defaultConnection : null
  const defRepo = proj && typeof proj.defaultRepo === 'string' && proj.defaultRepo.trim() ? proj.defaultRepo.trim() : null
  if (defConnId !== null && defRepo) {
    const conn = twoWay.find((c) => c.id === defConnId)
    const repo = conn ? reposOf(conn).find((r) => !r.noGrant && fold(r.fullName) === fold(defRepo)) : undefined
    if (conn && repo) {
      const kind: TrackerKind = typeof conn.provider === 'string' && conn.provider ? conn.provider : 'unknown'
      return { connectionId: conn.id, kind, repo: repo.fullName }
    }
  }
  // When no explicit default is set, only auto-select if there is a single unambiguous granted repo across all two-way connections.
  const granted: { connectionId: number; kind: TrackerKind; repo: string }[] = []
  for (const conn of twoWay) {
    const kind: TrackerKind = typeof conn.provider === 'string' && conn.provider ? conn.provider : 'unknown'
    for (const r of reposOf(conn)) {
      if (!r.noGrant) granted.push({ connectionId: conn.id, kind, repo: r.fullName })
    }
  }
  return granted.length === 1 ? granted[0]! : null
}

/**
 * Creates the task's issue in `repo` through main's window, then links it (§1, §3.4). A create started
 * and never answered (the app stopped mid-create) leaves a marker: the next Create warns "This issue may
 * already exist" and needs `anyway`. When the broker answers offline / signed-out / rate-limited, the
 * marker stays with `queued: true` so the task stays local with "Will create on <name>" and retries cleanly.
 */
export async function createIssue(
  deps: WriteDeps,
  taskId: number,
  repo?: string,
  opts: { anyway?: boolean; profileId?: number | null; connectionId?: number } = {},
): Promise<SaveAnswer> {
  return (await create(deps, taskId, repo, opts)).answer
}

/** The server's own verdict on writing: edits on and the repository granted here; main checks its grants itself in its window. */
const serverEdits = (conn: Doc | undefined, writer: TaskWriter | undefined): Edits => (!conn || conn.mode !== 'two-way' ? 'off' : !writer ? 'stopped' : 'on')

/**
 * What the tracker didn't take of a create it saved: the step (`stepUnsent`) and custom values
 * (`fieldsUnsent`) are held, as a linked Send holds them, and stay unsent once linked.
 */
function createHolds(plan: CreatePlan, outcome: TrackerOutcome): { sent: SyncField[]; held: Held[] } {
  const held: Held[] = []
  if (outcome.kind === 'saved' && outcome.stepUnsent && plan.sending.includes('status')) held.push({ field: 'status', why: 'no-status' })
  if (outcome.kind === 'saved' && outcome.fieldsUnsent) for (const f of plan.sending) if (isCustom(f)) held.push({ field: f, why: 'not-read' })
  return { sent: plan.sending.filter((f) => !held.some((h) => h.field === f)), held }
}

/** createIssue, with what the create carried (Send's `sent`) and what the tracker didn't take (`held`). */
async function create(
  deps: WriteDeps,
  taskId: number,
  repo?: string,
  opts: { anyway?: boolean; profileId?: number | null; connectionId?: number } = {},
): Promise<{ answer: SaveAnswer; sent: SyncField[]; held: Held[] }> {
  const { payload, writer } = deps
  const none = (answer: SaveAnswer) => ({ answer, sent: [] as SyncField[], held: [] as Held[] })
  const task = await one(payload, 'tasks', { id: { equals: taskId } })
  if (!task) return none(notSent('not-found'))
  if (await one(payload, COLLECTIONS.links, { task: { equals: taskId } })) return none(notSent('invalid'))
  const projId = idOf(task.project)
  let targetRepo = typeof repo === 'string' && repo.trim() ? repo.trim() : ''
  let targetConnId = opts.connectionId
  if (!targetRepo && projId !== null) {
    const resolved = await resolveDefaultCreateTarget(payload, projId)
    if (resolved) {
      targetRepo = resolved.repo
      targetConnId ??= resolved.connectionId
    }
  }
  const projectConns = (
    await payload.find({
      collection: COLLECTIONS.connections as never,
      where: { project: { equals: projId } } as never,
      limit: 20,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as unknown as Doc[]
  const conn =
    (targetConnId !== undefined ? projectConns.find((c) => c.id === targetConnId) : undefined) ??
    (targetRepo ? projectConns.find((c) => reposOf(c).some((r) => fold(r.fullName) === fold(targetRepo))) : undefined) ??
    projectConns[0]
  const target = conn && targetRepo ? reposOf(conn).find((r) => fold(r.fullName) === fold(targetRepo)) : undefined
  const refused = sendVerdict(serverEdits(conn, writer), !!target && !target.noGrant)
  if (refused || !conn || !writer || !target) return none(notSent(refused ?? 'no-grant'))
  // The field definitions, if none were read lately: the first Create comes before any sync that reads them.
  // Before the marker is looked at, so nothing slow stands between that and setting it.
  await readFieldDefs({ payload, provider: deps.provider, now: deps.now }, conn)
  const fieldConn = (await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } })) ?? conn
  // What Create carries (sendPlan.ts planCreate): custom values only once the writer sends them. Never
  // planned between reading the marker and setting it: an await there would let a second Create through.
  const planNow = async () => planCreate(task, await contextFor(payload, undefined, fieldConn, task), { customFields: writer.customFields })
  const same = (p: PendingCreate) => p.task === taskId && fold(p.repo) === fold(target.fullName)
  const issuesUrl = writer.issueUrl(target.fullName)
  const pending = pendingCreatesOf(fieldConn).find(same)
  // Created before, and only the link is left: link it now, never create again.
  if (pending?.number !== undefined) {
    // Only the link is left, so nothing is created and an await here opens no race.
    const plan = await planNow()
    return { answer: await finishCreate(deps, taskId, conn.id, target.fullName, pending.number), sent: plan.sending, held: [] }
  }
  if (pending && !pending.queued && !opts.anyway) return none({ kind: 'unknown', create: { issuesUrl } })

  await setPendingCreates(payload, conn.id, (list) => [...list.filter((p) => !same(p)), { task: taskId, repo: target.fullName, at: new Date().toISOString() }])
  const plan = await planNow()
  const outcome = await writer.create({ accountId: String(conn.accountId), repo: target.fullName, repoId: target.repoId }, plan.create)
  const clear = () => setPendingCreates(payload, conn.id, (list) => list.filter((p) => !same(p)))

  if (outcome.kind === 'not_sent') {
    if (OFFLINE_QUEUE_REASONS.has(outcome.reason)) {
      await setPendingCreates(payload, conn.id, (list) =>
        list.map((p) => (same(p) ? { task: taskId, repo: target.fullName, at: p.at, queued: true as const } : p)),
      )
    } else {
      await clear()
    }
    return none(notSent(outcome.reason, outcome.retryAt))
  }
  const number = outcome.kind === 'saved' ? outcome.number : undefined
  // May exist: the marker stays, and the next Create of this task warns (never sent again by itself).
  if (!number) return none({ kind: 'unknown', create: { issuesUrl } })
  // The issue exists: the marker now names it, and goes only once it is linked (here, or by the next sync).
  await setPendingCreates(payload, conn.id, (list) => list.map((p) => (same(p) ? { ...p, number } : p)))
  await logSent(payload, taskId, 'remote-created', null, { repo: target.fullName, number, url: writer.issueUrl(target.fullName, number) }, opts.profileId ?? null)
  return { answer: await finishCreate(deps, taskId, conn.id, target.fullName, number), ...createHolds(plan, outcome) }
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

/**
 * Each repository's milestones as the last Send in this process read them (by connection and repo):
 * what the page knows of a repository the milestone read hasn't stored yet. Filled by sendTask, read
 * by knownMilestones; the plan itself only ever gets the list as an input.
 */
const sendRead = new Map<string, RepoMilestones>()
const sendReadKey = (connection: unknown, repo: unknown) => `${idOf(connection)}:${fold(String(repo))}`

/** Drops the cached repo milestone list after a milestone write creates, renames, or deletes one. */
export function clearKnownMilestones(connectionId: number, repo: string): void {
  sendRead.delete(sendReadKey(connectionId, repo))
}

/**
 * The repository's milestones as far as the page knows them, without a network call: what the last
 * Send in this process read, or null (not known: the milestone counts as sendable, and Send reads the
 * list itself). The milestone read's stored entries are not used: they can lack one the repository has.
 */
function knownMilestones(conn: Doc, repo: unknown): RepoMilestones {
  return sendRead.get(sendReadKey(conn.id, repo)) ?? null
}

/** The plan, with the repository's milestones fetched by `milestones` only when the plan needs them. */
async function planWith(input: LinkedInput, milestones: () => Promise<RepoMilestones>) {
  const plan = planLinked(input)
  if (!plan.needsMilestones) return { plan, input }
  const known = { ...input, caps: { ...input.caps, milestones: await milestones() } }
  return { plan: planLinked(known), input: known }
}

/** The page's view of a task's fields against its issue, and whether Send can go: the Send plan, shown. */
export async function syncView(
  payload: Payload,
  writer: TaskWriter | undefined,
  link: Doc,
  item: Doc,
  opts: { signedInLogin?: string | null; actingProfileId?: number | null } = {},
): Promise<TaskSyncView> {
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: idOf(link.connection) } })
  const task = await one(payload, 'tasks', { id: { equals: idOf(link.task) } })
  const kind = typeof conn?.provider === 'string' && conn.provider ? conn.provider : 'unknown'
  const registered = trackerFor(kind)
  const desc = registered?.descriptor ?? descriptorFor(kind) ?? describeTracker(kind)
  const unavailable = !registered && !writer
  const tracker: TaskSyncView['tracker'] = {
    kind,
    name: desc.name,
    itemNoun: desc.itemNoun,
    containerNoun: desc.containerNoun,
    capabilities: desc.capabilities,
    ...(unavailable ? { unavailable: true } : {}),
    label: `${String(item.repo)}#${Number(item.number)}`,
    repo: String(item.repo),
    number: Number(item.number),
    url: String(item.url ?? ''),
  }
  if (!conn || !task) return { tracker, lastRead: null, reachable: null, fields: {}, pending: [], held: [], conflicts: [], canSend: { ok: false, why: 'not-found' } }
  const ctx = await contextFor(payload, undefined, conn, task)
  const effectiveWriter = writer ?? registered?.writer
  const allowCustom = desc.capabilities.customFields && effectiveWriter?.customFields === true
  const { plan } = await planWith({ base: baseOf(link), task, item, ctx, caps: { customFields: allowCustom, milestones: null } }, async () => knownMilestones(conn, item.repo))
  const fields: TaskSyncView['fields'] = {}
  for (const f of SYNC_FIELDS) {
    const p = plan.fields[f]
    const options = optionsOf(f, ctx)
    fields[f] = {
      local: shownLocal(f, task, ctx),
      remote: p.view === 'local-only' ? null : shownRemote(f, item, ctx),
      state: p.view,
      ...(p.note ? { note: p.note } : {}),
      ...(f === 'status' && statusRead(item) && [...ctx.labelNames.values()].some(isBlockedLabel) ? { labelStays: true as const } : {}),
      ...(p.note === 'wrong-type' ? { fieldType: wrongTypeOf(f, ctx) } : {}),
      ...(options ? { options } : {}),
    }
  }
  const can = await writability(effectiveWriter, conn)
  const repo = can.repos.find((r) => r.fullName.toLowerCase() === String(item.repo).toLowerCase())
  const why = unavailable ? ('not-found' as const) : sendVerdict(can.edits, !!repo && !repo.noGrant, item)
  const lastError = String(conn.lastError ?? '')
  const queuedResend = pendingSendsOf(conn).some((p) => p.task === task.id)
  const history = historyEventsOf(item)
  const taskMilestoneId = idOf(task.milestone)
  const knownMs = knownMilestones(conn, item.repo)
  const msTitle = ctx.milestoneTitle
  const msOnlyHere =
    taskMilestoneId !== null &&
    Boolean(msTitle) &&
    !ctx.milestoneIn(item.repo) &&
    fold(String(item.milestone ?? '')) !== fold(msTitle!) &&
    !(knownMs?.some((m) => fold(m.title) === fold(msTitle!)) ?? false)
  const localOnlyMilestone = msOnlyHere
    ? {
        id: taskMilestoneId!,
        title: msTitle!,
        repo: String(item.repo),
        canSend: !why && desc.capabilities.milestones && Boolean(effectiveWriter?.createMilestone),
      }
    : undefined
  const commentPlan =
    desc.capabilities.comments && item.kind === 'issue'
      ? await planCommentsForTask(payload, conn, link, task.id, {
          signedInLogin: opts.signedInLogin,
          actingProfileId: opts.actingProfileId,
        })
      : null
  return {
    tracker,
    lastRead: (link.lastSyncedAt as string | null) ?? null,
    reachable: lastError === 'network' || /network/.test(lastError) ? false : conn.lastPolledAt ? true : null,
    fields,
    pending: SYNC_FIELDS.filter((f) => plan.fields[f].view === 'changed'),
    // The changed fields Send holds back, and why: the same plan sendTask runs.
    held: plan.held.filter((h) => h.why !== 'conflict'),
    conflicts: plan.conflicts,
    canSend: why ? { ok: false, why } : { ok: true },
    ...(queuedResend ? { queuedResend: true } : {}),
    ...(commentPlan
      ? {
          comments: commentPlan.items,
          pendingComments: commentPlan.pendingCount,
          heldComments: commentPlan.heldCount,
        }
      : {}),
    ...(history.length ? { history } : {}),
    ...(localOnlyMilestone ? { localOnlyMilestone } : {}),
  }
}

/**
 * `sync` for a task not linked yet: nothing is "changed here" (there is no issue to differ from, so no
 * Undo), and `pending` is exactly what Create sends (the Create plan). A Done or Cancelled status isn't
 * sent by Create: once linked it shows unsent, and the next Send closes the issue.
 */
export async function createSyncView(payload: Payload, writer: TaskWriter | undefined, task: Doc): Promise<TaskSyncView | null> {
  const conn = await one(payload, COLLECTIONS.connections, { project: { equals: idOf(task.project) } })
  if (!conn) return null
  const ctx = await contextFor(payload, undefined, conn, task)
  const plan = planCreate(task, ctx, { customFields: writer?.customFields === true })
  const fields: TaskSyncView['fields'] = {}
  for (const f of SYNC_FIELDS) {
    const p = plan.fields[f]
    const options = optionsOf(f, ctx)
    fields[f] = { local: shownLocal(f, task, ctx), remote: null, state: p.view, ...(p.note ? { note: p.note } : {}), ...(p.note === 'wrong-type' ? { fieldType: wrongTypeOf(f, ctx) } : {}), ...(options ? { options } : {}) }
  }
  const can = await writability(writer, conn)
  const granted = can.repos.filter((r) => !r.noGrant).map((r) => r.fullName)
  const why = sendVerdict(can.edits, granted.length > 0)
  const pending = pendingCreatesOf(conn).find((p) => p.task === task.id)
  return {
    tracker: null,
    lastRead: null,
    reachable: null,
    fields,
    pending: plan.sending,
    held: [],
    conflicts: [],
    canSend: why ? { ok: false, why } : { ok: true },
    create: {
      repos: granted,
      // With a number the issue exists and only its link is left (Create links it); with queued it waits to send; otherwise it may exist.
      pending:
        pending && writer
          ? {
              repo: pending.repo,
              at: pending.at,
              issuesUrl: writer.issueUrl(pending.repo),
              ...(pending.number !== undefined ? { number: pending.number, issueUrl: writer.issueUrl(pending.repo, pending.number) } : {}),
              ...(pending.queued ? { queued: true as const } : {}),
            }
          : null,
    },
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
export async function sendTask(
  deps: WriteDeps,
  taskId: number,
  opts: { repo?: string; anyway?: boolean; profileId?: number | null; connectionId?: number; skipOfflineEnqueue?: boolean } = {},
): Promise<SendAnswer> {
  const { payload, provider, writer } = deps
  const where = await linkedIssue(deps, taskId)
  if (!where) {
    if (await one(payload, COLLECTIONS.links, { task: { equals: taskId } })) return { kind: 'not-sent', reason: 'not-found', held: [] }
    let repo = opts.repo
    let connectionId = opts.connectionId
    if (!repo) {
      const task = await one(payload, 'tasks', { id: { equals: taskId } })
      const projId = task ? idOf(task.project) : null
      const resolved = projId !== null ? await resolveDefaultCreateTarget(payload, projId) : null
      if (resolved) {
        repo = resolved.repo
        connectionId ??= resolved.connectionId
      }
    }
    if (!repo) return { kind: 'not-sent', reason: 'invalid', held: [] }
    const { answer: made, sent, held } = await create(deps, taskId, repo, { anyway: opts.anyway, profileId: opts.profileId, connectionId })
    // `sent` is what the Create plan gave the issue and the tracker took, never a fixed list.
    if (made.kind === 'saved') return { kind: 'sent', sent, held, ...(made.issue ? { issue: made.issue } : {}) }
    if (made.kind === 'not-sent') return { kind: 'not-sent', reason: made.reason, ...(made.retryAt ? { retryAt: made.retryAt } : {}), held: [] }
    return { kind: 'unknown', held: [], ...(made.kind === 'unknown' && made.create ? { create: made.create } : {}) }
  }
  const { conn, item } = where
  // The issue is read again below, so a mirror marked missing doesn't refuse here.
  const refused = sendVerdict(serverEdits(conn, writer), !!where.repo && !where.repo.noGrant, { kind: item.kind })
  if (refused || !writer || !where.repo) return { kind: 'not-sent', reason: refused ?? 'no-grant', held: [] }
  const repo = String(item.repo)
  const number = Number(item.number)
  const accountId = String(conn.accountId)

  // GameGrid's read: stored, and the tracker's changes taken where the task has none.
  let got
  try {
    got = await provider.get(accountId, repo, number)
  } catch (e) {
    const fail = readFailure(e) as { kind: 'not-sent'; reason: TrackerNotSentReason; retryAt?: string }
    if (fail.reason === 'offline' && !opts.skipOfflineEnqueue) {
      await enqueueResend(conn.id, taskId, snapshotForItem(item), { payload, profileId: opts.profileId ?? null, now: deps.now }).catch(() => undefined)
    }
    return { ...fail, held: [] }
  }
  if ('missing' in got) {
    await markMissing(payload, item.id, got.reason, (deps.now ?? (() => new Date()))().toISOString())
    return { kind: 'not-sent', reason: got.reason === 'moved' ? 'moved' : 'not-found', held: [] }
  }
  if (!got.raw) {
    if (!opts.skipOfflineEnqueue) {
      await enqueueResend(conn.id, taskId, snapshotForItem(item), { payload, profileId: opts.profileId ?? null, now: deps.now }).catch(() => undefined)
    }
    return { kind: 'not-sent', reason: 'offline', held: [] }
  }
  const values = await readValues(deps, accountId, repo, number)
  const raw: RawIssueFields = { ...got.raw, ...(values ? { fields: values } : {}) }
  const fresh = await refresh(deps, conn.id, repo, number, { got })
  const link = await one(payload, COLLECTIONS.links, { task: { equals: taskId } })
  const task = await one(payload, 'tasks', { id: { equals: taskId } })
  const liveConn = await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } })
  if (!fresh || !link || !task || !liveConn) return { kind: 'not-sent', reason: 'not-found', held: [] }

  const ctx = await contextFor(payload, undefined, liveConn, task)
  // Sync issue comments before planning so remote edits / conflicts are seen before sending.
  if (fresh.kind === 'issue' && provider.issueComments) {
    await syncIssueComments({ payload, provider }, liveConn, repo, number, 'user').catch(() => undefined)
  }
  const signedInAccount = deps.accounts ? (await deps.accounts().catch(() => [])).find((a) => a.accountId === accountId) : undefined
  const signedInLogin = signedInAccount?.login || null
  const commentPlan =
    fresh.kind === 'issue'
      ? await planCommentsForTask(payload, liveConn, link, taskId, { signedInLogin, actingProfileId: opts.profileId ?? null })
      : null
  const hasPendingComments = (commentPlan?.pendingCount ?? 0) > 0

  // The same plan the page showed, on the fresh read. A milestone not known to be the repository's is
  // looked up in its list; one that can't be read stays here (only-here), as when it lacks the title.
  const { plan, input } = await planWith({ base: baseOf(link), task, item: fresh, ctx, caps: { customFields: writer.customFields, milestones: null } }, async () => {
    const list = provider.milestones ? await provider.milestones(accountId, repo).catch(() => null) : null
    if (list) sendRead.set(sendReadKey(conn.id, repo), list)
    return list ?? []
  })
  const held = [...plan.held]
  const sending = plan.sending
  /** Sent in part (a status whose step didn't go): kept unsent afterwards, never settled. */
  const partly: SyncField[] = []
  const changes = changesFor(plan, input, raw)
  const target = { accountId, repo, repoId: where.repo.repoId, number }
  const heldMilestoneId = held.some((h) => h.field === 'milestone' && h.why === 'only-here') ? idOf(task.milestone) : null
  const localOnlyMilestone =
    heldMilestoneId !== null && ctx.milestoneTitle
      ? {
          id: heldMilestoneId,
          title: ctx.milestoneTitle,
          repo,
          canSend: Boolean(writer.createMilestone),
        }
      : undefined
  const msHint = localOnlyMilestone ? { localOnlyMilestone } : {}

  const runComments = async () =>
    hasPendingComments
      ? sendCommentsForTask({ payload, writer }, liveConn, link, target, taskId, {
          signedInLogin,
          actingProfileId: opts.profileId ?? null,
        })
      : undefined

  if (!sending.length && !hasPendingComments) {
    const hasCommentConflict = commentPlan?.items.some((c) => c.state === 'conflict') ?? false
    return { kind: held.some((h) => h.why === 'conflict') || hasCommentConflict ? 'conflict' : 'nothing', held, ...msHint }
  }

  if (!sending.length) {
    const comments = await runComments()
    const totalDone = (comments?.created ?? 0) + (comments?.updated ?? 0) + (comments?.deleted ?? 0)
    if (totalDone > 0) {
      await setPendingSends(payload, conn.id, (list) => list.filter((e) => e.task !== taskId)).catch(() => undefined)
      return { kind: 'sent', sent: [], held, ...(comments ? { comments } : {}), ...msHint }
    }
    if (comments?.stoppedReason) {
      if (comments.stoppedReason === 'offline' && !opts.skipOfflineEnqueue) {
        await enqueueResend(conn.id, taskId, snapshotForItem(fresh), { payload, profileId: opts.profileId ?? null, now: deps.now }).catch(() => undefined)
      }
      return { kind: 'not-sent', reason: comments.stoppedReason, ...(comments.retryAt ? { retryAt: comments.retryAt } : {}), held, comments, ...msHint }
    }
    if (comments && comments.conflicts > 0) return { kind: 'conflict', held, comments, ...msHint }
    if (comments && comments.unsure > 0) return { kind: 'unknown', held, comments, ...msHint }
    return { kind: 'nothing', held, ...(comments ? { comments } : {}), ...msHint }
  }

  const outcome = await writer.send(target, changes, raw, held)
  switch (outcome.kind) {
    case 'saved': {
      for (const f of sending) await logSent(payload, taskId, `remote:${f}`, { value: shownRemote(f, fresh, ctx) }, { value: shownLocal(f, task, ctx) }, opts.profileId ?? null)
      // The task follows what the tracker holds now.
      // A step is never settled: one the tracker ignored or refused stays the task's, unsent.
      if (outcome.stepUnsent) {
        partly.push('status')
        held.push({ field: 'status', why: 'no-status' })
      }
      await refresh(deps, conn.id, repo, number, { settle: sending.filter((f) => !partly.includes(f) && !(f === 'status' && changes.step)), keepUnsent: partly })
      await setPendingSends(payload, conn.id, (list) => list.filter((e) => e.task !== taskId)).catch(() => undefined)
      const comments = await runComments()
      return { kind: 'sent', sent: sending, held, ...(comments ? { comments } : {}), ...msHint }
    }
    case 'conflict':
      await refresh(deps, conn.id, repo, number)
      return { kind: 'conflict', held, ...msHint }
    case 'not_sent':
      if (outcome.reason === 'offline' && !opts.skipOfflineEnqueue) {
        await enqueueResend(conn.id, taskId, snapshotForItem(fresh), { payload, profileId: opts.profileId ?? null, now: deps.now }).catch(() => undefined)
      }
      if (outcome.reason === 'label-gone') {
        await provider.labels?.(accountId, repo, { refresh: true }).catch(() => undefined)
      }
      return { kind: 'not-sent', reason: outcome.reason, ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}), held, ...msHint }
    case 'unknown':
      for (const f of sending) await logSent(payload, taskId, `remote:${f}:unsure`, null, { value: shownLocal(f, task, ctx) }, opts.profileId ?? null)
      await refresh(deps, conn.id, repo, number, { keepUnsent: partly })
      return { kind: 'unknown', held, ...msHint }
  }
}

/** The person's choice in a conflict: keep mine (sent by the next Send) or take the tracker's. No network. */
export async function resolveConflict(deps: { payload: Payload }, taskId: number, field: SyncField, choice: 'mine' | 'theirs', profileId: number | null = null): Promise<{ ok: boolean; why?: 'no-match' }> {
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
    const sourceKind = typeof conn.provider === 'string' && conn.provider ? conn.provider : 'remote'
    const context = { ggSync: true, ggSource: sourceKind, ...(profileId != null ? { ggProfileId: profileId } : {}) }
    return (await resolveField(payload, req, conn, link, task, item, field, choice, context)) === 'ok' ? { ok: true } : { ok: false, why: 'no-match' as const }
  })
}
