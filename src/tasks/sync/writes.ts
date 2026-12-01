/**
 * GitHub issue writes from the server (docs/integrations/github-two-way-sync.md, revision 7, §2–§4).
 * Online only, one write at a time, each confirmed by the person in main's window: nothing is queued
 * or resent. Server only; main does the writing (src/github/writeOps.ts is the contract).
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

import type { FieldValue, GitHubWriterLike, NotSentReason, WriteOp, WriteOutcome, WriteRequest } from '../../github/writeOps'
import { normalState } from '../../github/writeOps'
import { inTransaction } from '../../model/tx'
import type { NoteDoc } from '../../model/noteBody'
import { docToMarkdown, normaliseMarkdown } from '../markdownOut'
import { ProviderError, type BrokerAccount, type RawIssueFields, type RemoteItemData, type TaskProvider } from '../providers/types'
import { idOf } from '../validate'
import { bodyIsComplete, COLLECTIONS, refreshItem, reposOf, rereadBodies } from './engine'
import type { SaveAnswer, SideValue } from './screenTypes'

export interface WriteDeps {
  payload: Payload
  provider: TaskProvider
  /** Main's writer; absent where this copy can't write to GitHub. */
  writer?: GitHubWriterLike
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
const notSent = (reason: NotSentReason, retryAt?: string): SaveAnswer => ({ kind: 'not-sent', reason, ...(retryAt ? { retryAt } : {}) })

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

/** The op and its arguments for an edit. */
function opOf(edit: FieldEdit, repoId: number, number: number): { op: WriteOp; args: Record<string, unknown> } {
  switch (edit.field) {
    case 'title':
      return { op: 'issue.setTitle', args: { repoId, number, title: edit.value } }
    case 'body':
      // GameGrid's own Markdown, with `\n` endings: outbound text never holds a carriage return.
      return { op: 'issue.setBody', args: { repoId, number, body: docToMarkdown(edit.value) } }
    case 'state':
      return { op: 'issue.setState', args: { repoId, number, state: edit.value, stateReason: edit.value === 'closed' ? (edit.reason ?? 'completed') : null } }
    case 'labels':
      return { op: edit.present ? 'issue.labels.add' : 'issue.labels.remove', args: { repoId, number, label: edit.element } }
    case 'assignees':
      return { op: edit.present ? 'issue.assignees.add' : 'issue.assignees.remove', args: { repoId, number, login: edit.element } }
  }
}

/** The op's field as GitHub holds it, raw: main compares its own raw read with this. */
function expectedOf(edit: FieldEdit, raw: RawIssueFields): FieldValue {
  switch (edit.field) {
    case 'title':
      return { title: raw.title }
    case 'body':
      return { body: raw.body }
    case 'state':
      return normalState(raw.state, raw.stateReason)
    case 'labels':
      return { labels: [...raw.labels] }
    case 'assignees':
      return { assignees: [...raw.assignees] }
  }
}

/**
 * Whether a description can be edited here (§3.3): read in full, and GameGrid's own document of it
 * writes the same Markdown back (it round-trips). The document was made by the sync, in the Markdown
 * worker, so nothing is parsed here.
 */
export function bodyEditable(item: Record<string, unknown>): { ok: true } | { ok: false; why: 'cut' | 'not-read-yet' | 'does-not-round-trip' } {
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

async function callMain(writer: GitHubWriterLike, req: WriteRequest): Promise<WriteOutcome> {
  try {
    return await writer.write(req)
  } catch {
    // The call may have reached main: never resent by itself; the page shows what GitHub holds.
    return { kind: 'unknown' }
  }
}

/** Saves one edit of a linked task's issue through main's window. Never throws for GitHub's or main's answers. */
export async function saveField(deps: WriteDeps, taskId: number, edit: FieldEdit, profileId: number | null = null): Promise<SaveAnswer> {
  const { payload, provider, writer } = deps
  const where = await linkedIssue(deps, taskId)
  if (!where) return notSent('not-found')
  const { conn, item } = where
  if (conn.mode !== 'two-way') return notSent('no-grant')
  if (!writer) return notSent('stopped')
  if (!where.repo) return notSent('no-grant')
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
  const now = shownValue(edit, fresh.item)
  const element = 'element' in edit ? { element: edit.element } : {}
  if (JSON.stringify(now) !== JSON.stringify(beganValue(edit))) {
    return { kind: 'conflict', field: edit.field, ...element, mine: mineOf(edit), github: sideOf(edit, edit.field === 'body' ? fresh.item.bodyMarkdown : now) }
  }

  const { op, args } = opOf(edit, where.repo.repoId, Number(item.number))
  const outcome = await callMain(writer, { accountId: String(conn.accountId), op, args: args as never, expected: expectedOf(edit, fresh.raw) })
  const target = `github:${edit.field}${'element' in edit ? `:${fold(edit.element)}` : ''}`

  switch (outcome.kind) {
    case 'conflict':
      return { kind: 'conflict', field: edit.field, ...element, mine: mineOf(edit), github: sideOf(edit, currentValue(edit, outcome.current)) }
    case 'not_sent':
      return notSent(outcome.reason, outcome.retryAt)
    case 'sent': {
      await logSent(payload, taskId, target, outcome.before === null ? { unknown: true } : { value: outcome.before }, { value: mineOf(edit) }, profileId)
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

function currentValue(edit: FieldEdit, current: FieldValue): unknown {
  const c = current as Record<string, unknown>
  if (edit.field === 'labels' || edit.field === 'assignees') return ((c[edit.field] as string[]) ?? []).some((x) => fold(x) === fold(edit.element))
  if (edit.field === 'state') return { state: c.state, stateReason: c.stateReason ?? null }
  return c[edit.field]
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
async function refresh(deps: WriteDeps, connectionId: number, repo: string, number: number): Promise<Doc | null> {
  try {
    const r = await refreshItem({ payload: deps.payload, provider: deps.provider, now: deps.now }, connectionId, repo, number)
    return r && 'item' in r ? r.item : null
  } catch {
    return null
  }
}

// ---- creating an issue from a task ------------------------------------------------------------------

type Pending = { task: number; repo: string; at: string }
const pendingOf = (conn: Doc): Pending[] => (Array.isArray(conn.pendingCreates) ? (conn.pendingCreates as Pending[]) : [])
const issuesUrl = (repo: string) => `https://github.com/${repo}/issues`

async function setPending(payload: Payload, connectionId: number, change: (list: Pending[]) => Pending[]): Promise<void> {
  await inTransaction(payload, async (req) => {
    const conn = (await payload.find({ collection: COLLECTIONS.connections as never, where: { id: { equals: connectionId } } as never, limit: 1, depth: 0, req })).docs[0] as unknown as Doc | undefined
    if (!conn) return
    await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { pendingCreates: change(pendingOf(conn)).slice(-200) } as never, req, depth: 0 })
  })
}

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
  if (!target) return notSent('no-grant')
  const same = (p: Pending) => p.task === taskId && fold(p.repo) === fold(target.fullName)
  if (pendingOf(conn).some(same) && !opts.anyway) return { kind: 'unknown', create: { issuesUrl: issuesUrl(target.fullName) } }

  // Assignees GitHub can take: the logins mapped to the task's profiles.
  const loginMap = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
  const profiles = new Set((Array.isArray(task.assignees) ? task.assignees : []).map((p) => idOf(p)))
  const assignees = loginMap.filter((e) => profiles.has(Number(e.profile))).map((e) => e.login).slice(0, 10)
  const args = { repoId: target.repoId, title: String(task.title ?? '').slice(0, 256), body: docToMarkdown((task.description ?? null) as NoteDoc | null), labels: [], assignees }

  await setPending(payload, conn.id, (list) => [...list.filter((p) => !same(p)), { task: taskId, repo: target.fullName, at: new Date().toISOString() }])
  const outcome = await callMain(writer, { accountId: String(conn.accountId), op: 'issue.create', args: args as never, expected: null })
  const clear = () => setPending(payload, conn.id, (list) => list.filter((p) => !same(p)))

  if (outcome.kind === 'not_sent') {
    await clear()
    return notSent(outcome.reason, outcome.retryAt)
  }
  const number = outcome.kind === 'sent' ? outcome.applied.number : undefined
  // May exist: the marker stays, and the next Create of this task warns (never sent again by itself).
  if (!number) return { kind: 'unknown', create: { issuesUrl: issuesUrl(target.fullName) } }
  await clear()
  const url = `https://github.com/${target.fullName}/issues/${number}`
  await logSent(payload, taskId, 'github-created', null, { repo: target.fullName, number, url }, opts.profileId ?? null)
  const row = await refresh(deps, conn.id, target.fullName, number)
  if (row) await linkIfStillHere(payload, taskId, conn.id, row.id)
  return { kind: 'saved', github: {}, issue: { number, url } }
}

/** Links the created issue to its task if the task is still here, still in the connection's project, and unlinked. */
async function linkIfStillHere(payload: Payload, taskId: number, connectionId: number, itemId: number): Promise<boolean> {
  return inTransaction(payload, async (req) => {
    const find = async (collection: string, where: Record<string, unknown>) => (await payload.find({ collection: collection as never, where: where as never, limit: 1, depth: 0, req })).docs[0] as unknown as Doc | undefined
    const task = await find('tasks', { id: { equals: taskId } })
    const conn = await find(COLLECTIONS.connections, { id: { equals: connectionId } })
    if (!task || !conn || idOf(task.project) !== idOf(conn.project)) return false
    if (await find(COLLECTIONS.links, { or: [{ task: { equals: taskId } }, { remoteItem: { equals: itemId } }] })) return false
    await payload.create({ collection: COLLECTIONS.links as never, data: { task: taskId, connection: connectionId, remoteItem: itemId, linkedAt: new Date().toISOString() } as never, req, depth: 0 })
    return true
  })
}

// ---- turning edits on and off -----------------------------------------------------------------------

/**
 * Turns "Allow edits to GitHub" on or off for a connection (§2). On: main's grant window for all its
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
  await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { mode: 'two-way' } as never, depth: 0, overrideAccess: true } as never)
  // Descriptions stored by T2 may be cut: read again in full before any is editable (a failure leaves them read-only).
  await rereadBodies({ payload, provider: deps.provider, accounts: deps.accounts, now: deps.now }, conn.id).catch(() => undefined)
  return { on: true, granted: true }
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
 * The conflict prompt's Use GitHub's (§3.2): the person's value is kept in the change log, restorable,
 * and the task takes what GitHub holds now.
 */
export async function useGithub(deps: WriteDeps, taskId: number, field: string, element: string | undefined, mine: SideValue, profileId: number | null = null): Promise<SaveAnswer> {
  const where = await linkedIssue(deps, taskId)
  if (!where) return notSent('not-found')
  await logSent(deps.payload, taskId, `github:${field}${element ? `:${fold(element)}` : ''}:mine-kept`, null, { value: mine }, profileId)
  let result: Awaited<ReturnType<typeof refreshItem>>
  try {
    result = await refreshItem({ payload: deps.payload, provider: deps.provider, now: deps.now }, where.conn.id, String(where.item.repo), Number(where.item.number))
  } catch (e) {
    return readFailure(e)
  }
  if (result && 'item' in result) return { kind: 'saved', github: {} }
  return notSent(result && 'missing' in result ? 'not-found' : 'offline')
}
