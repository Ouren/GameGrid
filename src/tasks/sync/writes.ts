/**
 * Issue writes from the server (docs/integrations/github-two-way-sync.md, revision 7, §2–§4), through the
 * tracker-neutral TaskWriter (src/tasks/providers/types.ts; GitHub's is providers/githubWriter.ts, and
 * docs/integrations/adding-a-tracker.md says what another tracker provides). Online only, one write at a
 * time, each confirmed by the person in main's window: nothing is queued or resent. Server only.
 *
 * One save:
 *  1. Checks with no network: the task is linked, edits are on for its connection, this copy can write,
 *     and a description is editable.
 *  2. GameGrid reads the issue (the provider, outside any transaction). If the field no longer holds
 *     the value the person edited from (as shown, so the mirror's cleaned value), that is a conflict:
 *     both values go back to the page and nothing is sent.
 *  3. Main's write, with `expected` from GitHub's raw read (main compares raw values). The call waits
 *     for the person, up to 10 minutes (main's window).
 *  4. Main's answer. Sent: GitHub's replaced value goes to the change log (source 'sent', restorable),
 *     and the issue is read again into the mirror and onto the task, which follows GitHub. A task
 *     deleted, moved or unlinked while the window was open gets nothing (refreshItem finds no link).
 *     Lost (unknown): the same read shows what GitHub holds now; the person's value stays in the form
 *     and in the change log. Never resent by itself.
 */
import { createHash } from 'node:crypto'

import type { Payload } from 'payload'

import type { NoteDoc } from '../../model/noteBody'
import { docToMarkdown, normaliseMarkdown } from '../markdownOut'
import { ProviderError, type BrokerAccount, type RawIssueFields, type RemoteItemData, type TaskProvider, type TaskWriter, type TrackerChanges, type TrackerEdit, type TrackerNotSentReason } from '../providers/types'
import { inTransaction } from '../../model/tx'
import { assess, availability, baseOf, contextFor, customToSend, foldName, optionsOf, resolveField, sendLists, shownLocal, shownRemote, stageOption, SYNC_FIELDS, type SyncField } from './hybrid'
import { idOf, idsOf } from '../validate'
import { bodyIsComplete, bodyOverLimit, COLLECTIONS, linkCreated, pendingCreatesOf, refreshItem, reposOf, rereadBodies, setPendingCreates, type PendingCreate } from './engine'
import type { HeldWhy, SaveAnswer, SendAnswer, SideValue, TaskSyncView } from './screenTypes'

export interface WriteDeps {
  payload: Payload
  provider: TaskProvider
  /** The tracker's writer, over main's; absent where this copy can't write. */
  writer?: TaskWriter
  accounts?: () => Promise<BrokerAccount[]>
  now?: () => Date
}

/**
 * One edit of a linked task's issue, with the value the person edited from (as the page showed it).
 * For a description that is bodyHash() of the mirror's Markdown: GitHub's raw text never goes to the page.
 */
export type FieldEdit =
  | { field: 'title'; value: string; began: string }
  | { field: 'body'; value: NoteDoc | null; began: string }
  | { field: 'state'; value: 'open' | 'closed'; reason?: 'completed' | 'not_planned'; began: { state: 'open' | 'closed'; stateReason: string | null } }
  | { field: 'labels' | 'assignees'; element: string; present: boolean; began: boolean }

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

/** What a page holds for a description it edits from: a hash of the mirror's Markdown, never the text. */
export const bodyHash = (markdown: string): string => createHash('sha256').update(String(markdown ?? '')).digest('hex')

/** The field as the mirror shows it (cleaned): what the page's `began` is compared with. */
function shownValue(edit: FieldEdit, item: RemoteItemData): unknown {
  switch (edit.field) {
    case 'title':
      return item.title
    case 'body':
      return bodyHash(item.bodyMarkdown)
    case 'state':
      return { state: item.state, stateReason: item.state === 'closed' ? (item.stateReason ?? 'completed') : null }
    default: {
      const list = edit.field === 'labels' ? item.labels : item.assignees
      return list.some((x) => fold(x) === fold(edit.element))
    }
  }
}

const beganValue = (edit: FieldEdit): unknown => (edit.field === 'state' ? { state: edit.began.state, stateReason: edit.began.state === 'closed' ? (edit.began.stateReason ?? 'completed') : null } : edit.began)

function sideOf(edit: FieldEdit, v: unknown): SideValue {
  if (edit.field === 'labels' || edit.field === 'assignees') return { kind: 'present', present: Boolean(v) }
  if (edit.field === 'state') {
    const s = v as { state: 'open' | 'closed'; stateReason: string | null }
    return { kind: 'state', state: s.state, stateReason: (s.stateReason ?? null) as 'completed' | 'not_planned' | 'duplicate' | null }
  }
  return { kind: 'text', text: String(v ?? '') }
}

function mineOf(edit: FieldEdit): SideValue {
  switch (edit.field) {
    case 'title':
      return { kind: 'text', text: edit.value }
    case 'body':
      return { kind: 'text', text: docToMarkdown(edit.value) }
    case 'state':
      return { kind: 'state', state: edit.value, stateReason: edit.value === 'closed' ? (edit.reason ?? 'completed') : null }
    default:
      return { kind: 'present', present: edit.present }
  }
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

/** The edit as the tracker writes it: without the value it was edited from (the writer takes that from the raw read). */
function trackerEdit(edit: FieldEdit): TrackerEdit {
  switch (edit.field) {
    case 'title':
      return { field: 'title', value: edit.value }
    case 'body':
      return { field: 'body', value: edit.value }
    case 'state':
      return { field: 'state', value: edit.value, ...(edit.reason ? { reason: edit.reason } : {}) }
    default:
      return { field: edit.field, element: edit.element, present: edit.present }
  }
}

/** Saves one edit of a linked task's issue through main's window. Never throws for the tracker's or main's answers. */
export async function saveField(deps: WriteDeps, taskId: number, edit: FieldEdit, profileId: number | null = null): Promise<SaveAnswer> {
  const { payload, provider, writer } = deps
  const where = await linkedIssue(deps, taskId)
  if (!where) return notSent('not-found')
  const { conn, item } = where
  if (conn.mode !== 'two-way') return notSent('no-grant')
  if (!writer) return notSent('stopped')
  if (!where.repo || where.repo.noGrant) return notSent('no-grant')
  if (edit.field === 'body' && !bodyEditable(item).ok) return notSent('invalid')

  // GameGrid's read: has GitHub changed since the edit began?
  let fresh: { item: RemoteItemData; raw?: RawIssueFields }
  try {
    const got = await provider.get(String(conn.accountId), String(item.repo), Number(item.number))
    if ('missing' in got) return notSent(got.reason === 'moved' ? 'moved' : 'not-found')
    fresh = got
  } catch (e) {
    return readFailure(e)
  }
  if (!fresh.raw) return notSent('offline')
  // GitHub's description has grown past what GameGrid reads in full: sending ours would replace text it never showed.
  if (edit.field === 'body' && fresh.item.bodyTruncated !== false) {
    await refresh(deps, conn.id, String(item.repo), Number(item.number))
    return notSent('too-long')
  }
  const now = shownValue(edit, fresh.item)
  const element = 'element' in edit ? { element: edit.element } : {}
  if (JSON.stringify(now) !== JSON.stringify(beganValue(edit))) {
    return { kind: 'conflict', field: edit.field, ...element, mine: mineOf(edit), github: sideOf(edit, edit.field === 'body' ? fresh.item.bodyMarkdown : now) }
  }

  const outcome = await writer.save({ accountId: String(conn.accountId), repo: where.repo.fullName, repoId: where.repo.repoId, number: Number(item.number) }, trackerEdit(edit), fresh.raw)
  const target = `remote:${edit.field}${'element' in edit ? `:${fold(edit.element)}` : ''}`

  switch (outcome.kind) {
    case 'conflict':
      return { kind: 'conflict', field: edit.field, ...element, mine: mineOf(edit), github: sideOf(edit, outcome.current) }
    case 'not_sent':
      return notSent(outcome.reason, outcome.retryAt)
    case 'saved': {
      await logSent(payload, taskId, target, outcome.before === null || outcome.before === undefined ? { unknown: true } : { value: outcome.before }, { value: mineOf(edit) }, profileId)
      const after = await refresh(deps, conn.id, String(item.repo), Number(item.number))
      const github = after ? sideOf(edit, edit.field === 'body' ? itemData(after).bodyMarkdown : shownValue(edit, itemData(after))) : mineOf(edit)
      // GitHub dropped part of it (no push access drops labels and assignees). A description is compared by
      // its text as sent, which GitHub keeps; formatting differences are not a partial apply.
      const partly = after && edit.field !== 'body' && JSON.stringify(github) !== JSON.stringify(mineOf(edit)) ? [edit.field] : undefined
      return { kind: 'saved', github: { [edit.field]: github }, ...(partly ? { partly } : {}) }
    }
    case 'unknown': {
      // The person's value is kept, restorable; the task shows what GitHub holds now.
      await logSent(payload, taskId, `${target}:unsure`, null, { value: mineOf(edit) }, profileId)
      const after = await refresh(deps, conn.id, String(item.repo), Number(item.number))
      return { kind: 'unknown', ...(after ? { github: sideOf(edit, edit.field === 'body' ? itemData(after).bodyMarkdown : shownValue(edit, itemData(after))) } : {}) }
    }
  }
}

/** The mirror row as RemoteItemData-shaped values (the fields shownValue reads). */
function itemData(row: Doc): RemoteItemData {
  return {
    title: String(row.title ?? ''),
    bodyMarkdown: String(row.bodyMarkdown ?? ''),
    state: row.state === 'closed' ? 'closed' : 'open',
    stateReason: (row.stateReason as string | null) ?? null,
    labels: Array.isArray(row.labels) ? (row.labels as string[]) : [],
    assignees: Array.isArray(row.assignees) ? (row.assignees as string[]) : [],
  } as RemoteItemData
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
  const same = (p: PendingCreate) => p.task === taskId && fold(p.repo) === fold(target.fullName)
  const issuesUrl = writer.issueUrl(target.fullName)
  const pending = pendingCreatesOf(conn).find(same)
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
  const labels = labelDocs.map((l) => String(l.name))
  // And its custom field values (stage, priority, dates, effort, the asset's name), where the tracker has the field and option.
  const ctx = await contextFor(payload, undefined, conn, task)
  const custom = (['priority', 'startDate', 'dueDate', 'effort', 'asset'] as const).flatMap((f) => {
    const v = customToSend(f, task, ctx)
    return 'none' in v || v.value === null ? [] : [v]
  })
  const stage = ctx.defs.stage ? stageOption(ctx.defs.stage, task.status) : null
  if (stage && ctx.defs.stage) custom.push({ fieldId: ctx.defs.stage.id, value: stage })
  // Not until the tracker's writer sends them: a create never carries them by surprise.
  if (!writer.customFields) custom.length = 0
  const outcome = await writer.create(
    { accountId: String(conn.accountId), repo: target.fullName, repoId: target.repoId },
    { title: String(task.title ?? ''), body: (task.description ?? null) as NoteDoc | null, assignees, labels, custom },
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
    read = await refreshItem({ payload: deps.payload, provider: deps.provider, now: deps.now }, connectionId, repo, number)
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

/**
 * The conflict prompt's "use theirs" (§3.2; Use GitHub's): the person's value is kept in the change log,
 * restorable, and the task takes what the tracker holds now.
 */
export async function useRemote(deps: WriteDeps, taskId: number, field: string, element: string | undefined, mine: SideValue, profileId: number | null = null): Promise<SaveAnswer> {
  const where = await linkedIssue(deps, taskId)
  if (!where) return notSent('not-found')
  await logSent(deps.payload, taskId, `remote:${field}${element ? `:${fold(element)}` : ''}:mine-kept`, null, { value: mine }, profileId)
  let result: Awaited<ReturnType<typeof refreshItem>>
  try {
    result = await refreshItem({ payload: deps.payload, provider: deps.provider, now: deps.now }, where.conn.id, String(where.item.repo), Number(where.item.number))
  } catch (e) {
    return readFailure(e)
  }
  if (result && 'item' in result) return { kind: 'saved', github: {} }
  return notSent(result && 'missing' in result ? 'not-found' : 'offline')
}

// ---- one task, one issue: Send, the conflict choice and the view (github-hybrid-tasks.md) -------------

type Held = { field: SyncField; why: HeldWhy }

/** The page's view of a task's fields against its issue, and whether Send can go. */
export async function syncView(payload: Payload, writer: TaskWriter | undefined, link: Doc, item: Doc): Promise<TaskSyncView> {
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: idOf(link.connection) } })
  const task = await one(payload, 'tasks', { id: { equals: idOf(link.task) } })
  const tracker = { kind: 'github' as const, label: `${String(item.repo)}#${Number(item.number)}`, repo: String(item.repo), number: Number(item.number), url: String(item.url ?? '') }
  if (!conn || !task) return { tracker, lastRead: null, reachable: null, fields: {}, pending: [], conflicts: [], canSend: { ok: false, why: 'not-found' } }
  const ctx = await contextFor(payload, undefined, conn, task)
  const states = assess(baseOf(link), task, item, ctx)
  const editable = bodyEditable(item)
  const fields: TaskSyncView['fields'] = {}
  for (const f of SYNC_FIELDS) {
    const s = states[f]
    const note = availability(f, item, ctx) ?? (f === 'description' && !editable.ok ? editable.why : undefined)
    const options = optionsOf(f, ctx)
    fields[f] = {
      local: shownLocal(f, task, ctx),
      remote: s === 'local-only' ? null : shownRemote(f, item, ctx),
      state: s === 'unsent' ? 'changed' : s === 'take' ? 'same' : s,
      ...(note ? { note } : {}),
      ...(options ? { options } : {}),
    }
  }
  const repo = reposOf(conn).find((r) => r.fullName.toLowerCase() === String(item.repo).toLowerCase())
  const why: TrackerNotSentReason | null = conn.mode !== 'two-way' || !repo || repo.noGrant ? 'no-grant' : !writer ? 'stopped' : item.kind === 'pull' ? 'invalid' : null
  const lastError = String(conn.lastError ?? '')
  return {
    tracker,
    lastRead: (link.lastSyncedAt as string | null) ?? null,
    reachable: lastError === 'network' || /network/.test(lastError) ? false : conn.lastPolledAt ? true : null,
    fields,
    pending: SYNC_FIELDS.filter((f) => fields[f]?.state === 'changed'),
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
  if ('missing' in got) return { kind: 'not-sent', reason: got.reason === 'moved' ? 'moved' : 'not-found', held: [] }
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
  const has = (list: string[], x: string) => list.some((y) => foldName(y) === foldName(x))
  const lists = sendLists(task, ctx)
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
        // Done closes as completed, cancelled as not planned; open work keeps its step in the stage field.
        const closed = task.status === 'done' ? 'completed' : task.status === 'cancelled' ? 'not_planned' : null
        const remoteClosed = raw.state === 'closed' ? (raw.stateReason === 'not_planned' ? 'not_planned' : 'completed') : null
        if (closed !== remoteClosed) changes.state = closed ? { value: 'closed', reason: closed } : { value: 'open' }
        if (!closed && ctx.defs.stage) {
          const option = stageOption(ctx.defs.stage, task.status)
          if (option && writer.customFields) custom.push({ fieldId: ctx.defs.stage.id, value: option })
          else if (!changes.state) {
            held.push({ field: f, why: option ? 'not-yet' : 'no-option' })
            continue
          }
        }
        break
      }
      case 'assignees':
        changes.assigneesAdd = lists.logins.filter((l) => !has(raw.assignees, l))
        // Only matched logins are the task's to remove: someone with no profile here stays assigned.
        changes.assigneesRemove = raw.assignees.filter((l) => ctx.profileOf.has(foldName(l)) && !has(lists.logins, l))
        break
      case 'labels':
        changes.labelsAdd = lists.labels.filter((l) => !has(raw.labels, l))
        changes.labelsRemove = raw.labels.filter((l) => !has(lists.labels, l))
        break
      case 'milestone': {
        if (!ctx.milestoneTitle) {
          changes.milestone = null
          break
        }
        // Milestones stay local unless the repository has one of that title (the owner's choice).
        const list = provider.milestones ? await provider.milestones(accountId, repo).catch(() => null) : null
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
  if (custom.length) changes.fields = custom
  if (!sending.length) return { kind: held.some((h) => h.why === 'conflict') ? 'conflict' : 'nothing', held }

  const target = { accountId, repo, repoId: where.repo.repoId, number }
  const outcome = await writer.send(target, changes, raw)
  switch (outcome.kind) {
    case 'saved':
      for (const f of sending) await logSent(payload, taskId, `remote:${f}`, { value: shownRemote(f, fresh, ctx) }, { value: shownLocal(f, task, ctx) }, opts.profileId ?? null)
      // The task follows what the tracker holds now.
      await refresh(deps, conn.id, repo, number, { settle: sending })
      return { kind: 'sent', sent: sending, held }
    case 'conflict':
      await refresh(deps, conn.id, repo, number)
      return { kind: 'conflict', held }
    case 'not_sent':
      return { kind: 'not-sent', reason: outcome.reason, ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}), held }
    case 'unknown':
      for (const f of sending) await logSent(payload, taskId, `remote:${f}:unsure`, null, { value: shownLocal(f, task, ctx) }, opts.profileId ?? null)
      await refresh(deps, conn.id, repo, number)
      return { kind: 'unknown', held }
  }
}

/** The person's choice in a conflict: keep mine (sent by the next Send) or take the tracker's. No network. */
export async function resolveConflict(deps: WriteDeps, taskId: number, field: SyncField, choice: 'mine' | 'theirs', profileId: number | null = null): Promise<{ ok: boolean }> {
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
    await resolveField(payload, req, conn, link, task, item, field, choice, context)
    return { ok: true }
  })
}
