/**
 * The sync engine, read mode (docs/contracts/tasks-t2.md §4). It owns the mirror (`remote-items`),
 * the links (`task-links`) and the connections' cursors, and applies remote values to linked tasks:
 * the remote wins on title, description, open/closed and mapped assignees (§4.1). Every write runs
 * in a transaction through the local API, so the task hooks (validation, change log) still run; the
 * engine's own writes carry `ggSync` so the read-mode locks (§4.2) let them through. Nothing is
 * deleted silently (§4.4): remote deletions only mark links missing. Server only.
 */
import { ValidationError, type Payload, type PayloadRequest } from 'payload'

import { chunked, inTransaction } from '../../model/tx'
import { publishTaskSync } from '../../runtime/events'
import { dropMilestoneEntries, syncMilestones } from './milestones'
import { writeTaskEvents } from '../events'
import { REPO_PART, parseIssueRef } from '../refs'
import type { NoteDoc } from '../../model/noteBody'
import { bodyToDocSafe, mirrorBodyDoc, type ParsePriority } from '../markdownBody'
import { taskTitleFromRemote } from '../remoteText'
import { idOf, idsOf } from '../validate'
import { descriptorFor } from '../providers/registry'
import { MIRROR_BODY_MAX, ProviderError } from '../providers/types'
import type { BrokerAccount, GetResult, ItemError, RemoteItemData, ProviderErrorKind, RepoCursor, TaskProvider } from '../providers/types'
import { reconcile as reconcileFields, type SyncField } from './hybrid'
import { markEventsEtagStale, reconcileCommentsForConnection, syncIssueComments, syncIssueHistoryForConnection, syncRepoComments } from './comments'
import { clearAutoImportDismissal, clearDismissedInTx, dismissedAutoImportOf, recordAutoImportDismissal } from './taskConnection'

type Doc = Record<string, unknown> & { id: number }

export const COLLECTIONS = { connections: 'task-connections', items: 'remote-items', links: 'task-links', comments: 'task-link-comments' } as const
export const IMPORT_MAX = 500
export const IMPORT_PREVIEW = 20
export const RECONCILE_STALE_DAYS = 7
export const RECONCILE_MAX_PER_PASS = 50

export class SyncError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'SyncError'
  }
}

export interface EngineDeps {
  payload: Payload
  provider: TaskProvider
  /** The broker's accounts (contract §2): signed in, and the same GitHub user. */
  accounts?: () => Promise<BrokerAccount[]>
  now?: () => Date
}

export interface LoginMapEntry {
  login: string
  profile: number
}

export type AutoImportMode = 'off' | 'open' | 'all'

/** Reads the automatic issue import setting stored in `task-connections.providerConfig`. */
export function autoImportModeOf(conn: Record<string, unknown>): AutoImportMode {
  const cfg = conn.providerConfig
  if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
    const mode = (cfg as { autoImport?: unknown }).autoImport
    if (mode === 'open' || mode === 'all' || mode === 'off') return mode
  }
  return 'off'
}

export interface ConnectionRepo {
  fullName: string
  repoId: number
  /** Added while edits were on, and main has not granted writes to it (yet): it is read, never written. */
  noGrant?: true
}

/** The synced fields (§4.1). */
export interface SyncedFields {
  title: string
  description: unknown | null
  status: string
  assignees: number[]
}

export interface FieldChange {
  field: keyof SyncedFields
  from: unknown
  to: unknown
}

// ---- small helpers ---------------------------------------------------------------------------------

const find = async (payload: Payload, collection: string, where: Record<string, unknown>, req?: PayloadRequest, limit = 0) =>
  (await payload.find({ collection: collection as never, where: where as never, limit, pagination: false, depth: 0, req })).docs as unknown as Doc[]

const one = async (payload: Payload, collection: string, where: Record<string, unknown>, req?: PayloadRequest) =>
  (await find(payload, collection, where, req, 1))[0] as Doc | undefined

/**
 * Tells the shell's sync summary (GET /runtime/tasks/sync-summary) that a project's links changed: one `taskSync`
 * event with the project id only. A rolled-back write only costs the client one extra read.
 */
const announce = (conn: Doc | null | undefined): void => {
  const project = conn ? idOf(conn.project) : null
  if (project !== null) publishTaskSync(project)
}

async function announceConnection(payload: Payload, connectionId: unknown, req?: PayloadRequest): Promise<void> {
  const id = idOf(connectionId)
  if (id === null) return
  try {
    announce(await one(payload, COLLECTIONS.connections, { id: { equals: id } }, req))
  } catch {
    // a missed notice only delays the summary until the next focus or page change
  }
}

/** Runs fn with extra req.context keys set, then restores them. */
async function withContext<T>(req: PayloadRequest, ctx: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const c = ((req as { context?: Record<string, unknown> }).context ??= {})
  const before = Object.fromEntries(Object.keys(ctx).map((k) => [k, c[k]]))
  Object.assign(c, ctx)
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete c[k]
      else c[k] = v
    }
  }
}

/** Provider kind of a connection document. */
const providerOf = (conn: Doc): string => (typeof conn.provider === 'string' && conn.provider ? conn.provider : 'github')

/** Context for writes the engine makes on behalf of the remote tracker. */
const remoteCtx = (source: string, profileId?: number | null, keepOld = false) => ({
  ggSync: true,
  ggSource: source,
  ...(profileId != null ? { ggProfileId: profileId } : {}),
  ...(keepOld ? { ggKeepOld: true } : {}),
})

export const reposOf = (conn: Doc): ConnectionRepo[] => (Array.isArray(conn.repos) ? (conn.repos as ConnectionRepo[]) : [])
const loginMapOf = (conn: Doc): LoginMapEntry[] => (Array.isArray(conn.loginMap) ? (conn.loginMap as LoginMapEntry[]) : [])
const cursorOf = (conn: Doc): Record<string, RepoCursor> =>
  conn.cursor && typeof conn.cursor === 'object' && !Array.isArray(conn.cursor) ? (conn.cursor as Record<string, RepoCursor>) : {}

// ---- the synced fields --------------------------------------------------------------------------------

/**
 * What a linked task's synced fields become, given the remote item (§4.1):
 *  - title and description: the remote's;
 *  - status: closed means done; open moves done back to todo and otherwise keeps the local status;
 *  - assignees: remote logins mapped to profiles win; local assignees whose profile is not in the
 *    login map are kept (they have no GitHub side to disagree with). Only profiles in `known` (the
 *    ones that still exist) are ever assigned, so a deleted profile never fails a sync (review 12).
 */
export function targetFields(item: Record<string, unknown>, task: Record<string, unknown> | null, loginMap: LoginMapEntry[], known?: ReadonlySet<number>): SyncedFields {
  const status = item.state === 'closed' ? 'done' : !task || task.status === 'done' ? 'todo' : String(task.status)
  const byLogin = new Map(loginMap.map((e) => [String(e.login).toLowerCase(), Number(e.profile)]))
  const mapped = new Set(loginMap.map((e) => Number(e.profile)))
  const keep = idsOf(task?.assignees).filter((p) => !mapped.has(p))
  const remote = (Array.isArray(item.assignees) ? (item.assignees as string[]) : [])
    .map((l) => byLogin.get(String(l).toLowerCase()))
    .filter((p): p is number => p !== undefined && (!known || known.has(p)))
  const assignees = [...new Set([...keep, ...remote])].slice(0, 20)
  return {
    title: taskTitleFromRemote(String(item.title ?? ''), Number(item.number)),
    description: mirrorBodyDoc(item),
    status,
    assignees,
  }
}

/** The login map's profiles that are in use. */
export async function knownProfiles(payload: Payload, loginMap: LoginMapEntry[], req?: PayloadRequest): Promise<Set<number>> {
  const ids = [...new Set(loginMap.map((e) => Number(e.profile)).filter((n) => Number.isInteger(n) && n > 0))]
  if (!ids.length) return new Set()
  return new Set((await find(payload, 'profiles', { and: [{ id: { in: ids } }, { deletedAt: { exists: false } }] }, req)).map((p) => p.id))
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const sortedIds = (v: unknown) => idsOf(v).sort((a, b) => a - b)

/** Which synced fields would change on the task. */
export function diffSynced(task: Doc, target: SyncedFields): FieldChange[] {
  const out: FieldChange[] = []
  if (String(task.title ?? '') !== target.title) out.push({ field: 'title', from: task.title ?? null, to: target.title })
  if (!sameJson(task.description, target.description)) out.push({ field: 'description', from: task.description ?? null, to: target.description })
  if (String(task.status ?? '') !== target.status) out.push({ field: 'status', from: task.status ?? null, to: target.status })
  if (!sameJson(sortedIds(task.assignees), sortedIds(target.assignees))) out.push({ field: 'assignees', from: idsOf(task.assignees), to: target.assignees })
  return out
}

const patchOf = (changes: FieldChange[]) => Object.fromEntries(changes.map((c) => [c.field, c.to]))

/** A short, safe error text for a link or repo: the validation message or the error kind, never a stack. */
export function errorText(e: unknown): string {
  const data = (e as { data?: { errors?: { message?: unknown }[] } } | undefined)?.data
  const msg = data?.errors?.[0]?.message
  if (typeof msg === 'string') return msg.slice(0, 200)
  if (e instanceof ProviderError) return e.kind
  return e instanceof Error ? e.name.slice(0, 60) : 'error'
}

// ---- the mirror ------------------------------------------------------------------------------------------

/** A remote item, with its body already made into a note document when it changed. */
export type PreparedItem = RemoteItemData & { bodyDoc?: NoteDoc | null }

/**
 * Makes the bodies that changed into note documents (contract §6), BEFORE any transaction: the parse
 * runs in a worker with a time limit (markdownBody.ts), and no transaction waits on it. A body the
 * mirror already holds unchanged is not parsed again.
 */
export async function prepareBodies(payload: Payload, connectionId: number, items: RemoteItemData[], priority: ParsePriority = 'background'): Promise<PreparedItem[]> {
  if (!items.length) return items
  const out: PreparedItem[] = []
  for (const part of chunked(items, 100)) {
    const existing = await find(payload, COLLECTIONS.items, { and: [{ connection: { equals: connectionId } }, { remoteId: { in: part.map((i) => i.remoteId) } }] })
    const byRemote = new Map(existing.map((d) => [String(d.remoteId), d]))
    let skipped = 0
    for (const item of part) {
      const doc = byRemote.get(item.remoteId)
      const same = doc !== undefined && doc.bodyDoc != null && String(doc.bodyMarkdown ?? '') === String(item.bodyMarkdown ?? '')
      out.push(same ? item : { ...item, bodyDoc: await bodyToDocSafe(String(item.bodyMarkdown ?? ''), { priority }) })
      // A body the pre-check refuses is made into plain text right here, on this thread: let other
      // requests run between parsed items (or every 25 unchanged items), so a page never blocks them.
      if (!same || ++skipped % 25 === 0) {
        await new Promise((r) => setImmediate(r))
      }
    }
  }
  return out
}

/** Writes items into the mirror (insert or update by remoteId, then by repo and number). Returns their docs. */
export async function upsertItems(payload: Payload, req: PayloadRequest, connectionId: number, items: PreparedItem[], at: string): Promise<Doc[]> {
  const out: Doc[] = []
  for (const part of chunked(items, 100)) {
    const ids = part.map((i) => i.remoteId)
    const existing = await find(payload, COLLECTIONS.items, { and: [{ connection: { equals: connectionId } }, { remoteId: { in: ids } }] }, req)
    const byRemote = new Map(existing.map((d) => [String(d.remoteId), d]))
    for (const item of part) {
      let doc = byRemote.get(item.remoteId)
      if (!doc) doc = await one(payload, COLLECTIONS.items, { and: [{ connection: { equals: connectionId } }, { repo: { equals: item.repo } }, { number: { equals: item.number } }] }, req)
      // Nothing is parsed here, inside the transaction: prepareBodies made the changed bodies first. A
      // changed body that was not prepared is stored without a document (shown as plain text) and
      // made on the next sync.
      const sameBody = doc !== undefined && doc.bodyDoc != null && String(doc.bodyMarkdown ?? '') === String(item.bodyMarkdown ?? '')
      const changedRemote = doc !== undefined && String(doc.remoteUpdatedAt ?? '') !== String(item.remoteUpdatedAt ?? '')
      const staleEtag = changedRemote ? markEventsEtagStale(doc?.eventsEtag, Array.isArray(doc?.events)) : undefined
      const data = {
        connection: connectionId,
        ...item,
        ...(sameBody || item.bodyDoc !== undefined ? {} : { bodyDoc: null }),
        ...(staleEtag !== undefined ? { eventsEtag: staleEtag } : {}),
        missing: false,
        lastSeenAt: at,
      }
      const saved = doc
        ? await payload.update({ collection: COLLECTIONS.items as never, id: doc.id, data: data as never, req, depth: 0 })
        : await payload.create({ collection: COLLECTIONS.items as never, data: data as never, req, depth: 0 })
      out.push(saved as unknown as Doc)
    }
  }
  return out
}

/**
 * Applies mirror items to the tasks linked to them, each link in ITS OWN transaction, after the
 * page's mirror rows are committed. Payload rolls back the whole request transaction when any
 * operation in it fails (updateByID calls killTransaction), so a task that fails validation must
 * never share a transaction with other work: here it rolls back only its own task and link
 * update, and is recorded on its link as syncState 'error' (lead S1 verification, finding 5/12).
 * Returns how many tasks changed.
 */
async function applyToLinked(payload: Payload, conn: Doc, items: Doc[], at: string, opts: { settle?: SyncField[]; keepUnsent?: SyncField[]; quietAnnounce?: boolean } = {}): Promise<number> {
  if (!items.length) return 0
  const links = await find(payload, COLLECTIONS.links, { remoteItem: { in: items.map((i) => i.id) } })
  if (!links.length) return 0
  const itemById = new Map(items.map((i) => [i.id, i]))
  let changed = 0
  try {
    for (const link of links) {
      const item = itemById.get(idOf(link.remoteItem) as number)
      if (!item) continue
      try {
        const did = await inTransaction(payload, async (req) => {
          // The link may have gone meanwhile (unlink, repo removed): then there is nothing to apply.
          const live = await one(payload, COLLECTIONS.links, { id: { equals: link.id } }, req)
          const task = live ? await one(payload, 'tasks', { id: { equals: idOf(live.task) } }, req) : undefined
          if (!live || !task) return false
          // One task, one issue: the tracker's value where only it changed; unsent changes and conflicts stay.
          const { changed } = await reconcileFields(payload, req, conn, live, task, item, { context: remoteCtx(providerOf(conn)), settle: opts.settle, keepUnsent: opts.keepUnsent })
          await payload.update({ collection: COLLECTIONS.links as never, id: live.id, data: { syncState: 'linked', lastSyncedAt: at, ...CLEAR_ERROR } as never, req, depth: 0 })
          return changed
        })
        if (did) changed++
      } catch (e) {
        // An apply error: retried from the mirror with a back-off (retryErroredLinks). If even this mark
        // fails, the error goes up: the repo turns 'internal' and its cursor is not saved, so the
        // update is fetched again rather than lost (lead S2 item A). Written BY ID: Payload's update by
        // `where` records a failed document in result.errors and resolves, which would hide it (review
        // finding 5). A link deleted meanwhile (unlinked) answers 404: then there is nothing to mark.
        const again = link.syncState === 'error' && link.errorKind === 'apply'
        try {
          await payload.update({
            collection: COLLECTIONS.links as never,
            id: link.id,
            data: { syncState: 'error', errorKind: 'apply', lastError: errorText(e), lastErrorAt: at, errorCount: again ? (Number(link.errorCount) || 0) + 1 : 1 } as never,
            depth: 0,
          })
        } catch (markError) {
          if ((markError as { status?: number }).status === 404 && !(await one(payload, COLLECTIONS.links, { id: { equals: link.id } }))) continue
          throw markError
        }
      }
    }
  } finally {
    // Every link above was written (a sync time at least): the summary reads again.
    if (!opts.quietAnnounce) announce(conn)
  }
  return changed
}

// ---- reading bodies in full (two-way design §2.4) ----------------------------------------------------------

/**
 * Whether the mirror holds an issue's whole description, so that it may be edited. False for every
 * row T2 stored (it cut long bodies without saying so) until the body has been read in full, and for
 * a body longer than the cap. Anything but a plain `false` counts as cut.
 */
export const bodyIsComplete = (item: object): boolean => (item as { bodyTruncated?: unknown }).bodyTruncated === false

/**
 * Flagged, and as long as the mirror keeps: the tracker's description is over the limit, so a full read
 * would store it cut again. (A cut never splits a character, so it may end one short.) Never read again
 * for editing; it is edited on the tracker.
 */
export const bodyOverLimit = (item: object): boolean => {
  const i = item as { bodyTruncated?: unknown; bodyMarkdown?: unknown }
  return i.bodyTruncated === true && String(i.bodyMarkdown ?? '').length >= MIRROR_BODY_MAX - 1
}

export interface RereadResult {
  /** Linked rows flagged as possibly cut when the read began. */
  wanted: number
  /** Now stored in full. */
  cleared: number
  /** Read, and longer than the cap: they stay read-only. */
  stillCut: number
  /** Not read (missing, moved, or gone from the mirror meanwhile): they stay flagged. */
  notRead: number
}

/**
 * Reads again, in full, the bodies of linked issues the mirror may hold cut: for turning two-way
 * sync on. It pages through each repo's issues list from the start (full bodies, 100 a call; the
 * normal feed's cursor is not touched), then asks one by one for what the list left out. A row's
 * flag clears only because a full body was stored over it. Each page is saved as it is read, so a
 * rate limit or a sign-out (thrown to the caller) loses nothing: call it again for the rest.
 */
export async function rereadBodies(deps: EngineDeps, connectionId: number): Promise<RereadResult> {
  const { payload, provider } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  // The same GitHub user as when connected, as for a sync pass.
  if (deps.accounts) {
    const account = (await deps.accounts()).find((a) => a.accountId === conn.accountId)
    if (!account || account.state !== 'signed-in') throw new SyncError('Sign in to GitHub again.', 409)
    if (conn.accountUserId != null && account.userId !== undefined && Number(conn.accountUserId) !== account.userId) {
      throw new SyncError('A different GitHub account is signed in.', 409)
    }
  }
  const result: RereadResult = { wanted: 0, cleared: 0, stillCut: 0, notRead: 0 }
  const accountId = String(conn.accountId)

  for (const repo of reposOf(conn)) {
    const flagged = await find(payload, COLLECTIONS.items, { and: [{ connection: { equals: conn.id } }, { repo: { equals: repo.fullName } }, { bodyTruncated: { not_equals: false } }] })
    const linked = new Set<number>()
    for (const part of chunked(flagged.map((i) => i.id), 400)) {
      for (const l of await find(payload, COLLECTIONS.links, { remoteItem: { in: part } })) linked.add(idOf(l.remoteItem) as number)
    }
    /** By remote id: what is still to be read. */
    const wanted = new Map(flagged.filter((i) => linked.has(i.id) && !bodyOverLimit(i)).map((i) => [String(i.remoteId), i]))
    result.wanted += wanted.size
    if (!wanted.size) continue

    const store = async (items: RemoteItemData[]) => {
      const mine = items.filter((i) => wanted.has(i.remoteId))
      if (!mine.length) return
      const at = now().toISOString()
      const prepared = await prepareBodies(payload, conn.id, mine)
      const write = (part: PreparedItem[]) => inTransaction(payload, async (req) => {
        const current = await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } }, req)
        if (!current || !reposOf(current).some((r) => r.fullName === repo.fullName)) return null
        // Only rows still in the mirror: one unlinked or removed meanwhile is never brought back.
        const live = await find(payload, COLLECTIONS.items, { and: [{ connection: { equals: conn.id } }, { remoteId: { in: part.map((i) => i.remoteId) } }] }, req)
        const stored = new Map(live.map((d) => [String(d.remoteId), String(d.remoteUpdatedAt ?? '')]))
        // Never an older version over a newer one that a sync pass stored meanwhile.
        const fresh = part.filter((i) => stored.has(i.remoteId) && !(Date.parse(i.remoteUpdatedAt) < Date.parse(stored.get(i.remoteId)!)))
        return { current, docs: await upsertItems(payload, req, conn.id, fresh, at) }
      })
      let parts = [prepared]
      try {
        await keep(await write(prepared), at)
        parts = []
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e
      }
      // One item was refused: each by itself. A refused one stays flagged and is counted as not read.
      for (const item of parts.length ? prepared : []) {
        try {
          await keep(await write([item]), at)
        } catch (e) {
          if (!(e instanceof ValidationError)) throw e
        }
      }
    }
    const keep = async (saved: { current: Doc; docs: Doc[] } | null, at: string) => {
      if (!saved) return
      for (const doc of saved.docs) {
        if (bodyIsComplete(doc)) result.cleared++
        else result.stillCut++
        wanted.delete(String(doc.remoteId))
      }
      await applyToLinked(payload, saved.current, saved.docs, at)
    }

    let cursor: RepoCursor = {}
    for (;;) {
      const page = await provider.changes(accountId, repo.fullName, cursor)
      await store(page.items)
      // A cursor that did not move would read the same issues for ever: the rest are asked for singly.
      if (!wanted.size || !page.more || page.cursor.since === cursor.since) break
      cursor = { since: page.cursor.since }
    }
    for (const item of [...wanted.values()]) {
      const got = await provider.get(accountId, repo.fullName, Number(item.number))
      if ('item' in got) await store([got.item])
    }
    result.notRead += wanted.size
  }
  return result
}

// ---- one sync pass ---------------------------------------------------------------------------------------

/** How many items a repo's record of failed ones keeps: the newest. */
export const ITEM_ERRORS_KEPT = 20

type StoredPage = { state: 'gone' } | { state: 'removed' } | { state: 'ok'; current: Doc; docs: Doc[]; failed: ItemError[] }

/**
 * Saves a page's mirror rows. In one transaction, unless one of its items is refused as invalid:
 * then each item is saved in a transaction of its own, so that one bad item never stops a repo's
 * sync. Any other failure (the database busy, the disk) is not about an item: it fails the page and
 * the cursor stays. So does a page of several items that are ALL refused, which means the fault is
 * not theirs.
 */
async function storePage(payload: Payload, connectionId: number, repo: string, items: PreparedItem[], at: string): Promise<StoredPage> {
  const store = (part: PreparedItem[]) =>
    inTransaction(payload, async (req) => {
      const current = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } }, req)
      if (!current) return { state: 'gone' as const }
      if (!reposOf(current).some((r) => r.fullName === repo)) return { state: 'removed' as const }
      return { state: 'ok' as const, current, docs: await upsertItems(payload, req, connectionId, part, at) }
    })
  try {
    const all = await store(items)
    return all.state === 'ok' ? { ...all, failed: [] } : all
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e
    const docs: Doc[] = []
    const failed: ItemError[] = []
    let current: Doc | undefined
    let first: unknown
    for (const item of items) {
      try {
        const saved = await store([item])
        if (saved.state !== 'ok') return saved
        current = saved.current
        docs.push(...saved.docs)
      } catch (itemError) {
        if (!(itemError instanceof ValidationError)) throw itemError
        first ??= itemError
        const error = invalidText(itemError)
        failed.push({ number: item.number, error, at })
        await markUnstored(payload, connectionId, item, error, at)
      }
    }
    if (failed.length > 1 && !docs.length) throw first
    current ??= await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
    return current ? { state: 'ok', current, docs, failed } : { state: 'gone' }
  }
}

/** Which field was refused and why. Payload's messages name the rule, never the value. */
function invalidText(e: unknown): string {
  const first = (e as { data?: { errors?: { label?: unknown; path?: unknown; message?: unknown }[] } }).data?.errors?.[0]
  return `${String(first?.label ?? first?.path ?? 'item')}: ${errorText(e)}`.slice(0, 200)
}

/** A linked task whose item could not be saved says so, as for an item that could not be fetched. */
async function markUnstored(payload: Payload, connectionId: number, item: RemoteItemData, error: string, at: string): Promise<void> {
  const rows = await find(payload, COLLECTIONS.items, { and: [{ connection: { equals: connectionId } }, { remoteId: { equals: item.remoteId } }] })
  if (!rows.length) return
  for (const link of await find(payload, COLLECTIONS.links, { remoteItem: { in: rows.map((r) => r.id) } })) {
    // By id: Payload's update by `where` records a failed row in its result and resolves.
    await payload.update({ collection: COLLECTIONS.links as never, id: link.id, data: { syncState: 'error', errorKind: 'fetch', lastError: error, lastErrorAt: at, errorCount: 0 } as never, depth: 0 })
  }
  await announceConnection(payload, connectionId)
}

/** The repo's record after a page: items stored now come off it, newly failed ones go on. */
function nextItemErrors(before: ItemError[] | undefined, stored: Doc[], failed: ItemError[]): ItemError[] {
  const settled = new Set([...stored.map((d) => Number(d.number)), ...failed.map((f) => f.number)])
  return [...(before ?? []).filter((e) => !settled.has(e.number)), ...failed].slice(-ITEM_ERRORS_KEPT)
}

export interface SyncResult {
  /**
   * idle: done (some repos may have failed: see repoErrors). waiting: GitHub asked us to wait until
   * retryAt; this is not a failure (review 2). error: every repo failed. needs-signin / paused: the
   * account. gone: the connection was disconnected during the pass.
   */
  state: 'idle' | 'waiting' | 'needs-signin' | 'paused' | 'error' | 'gone'
  items: number
  tasksChanged: number
  tasksImported?: number
  more: boolean
  error?: string
  retryAt?: string
  /** Per repo: the error kind for a repo that failed this pass (the others carried on, review 4). */
  repoErrors?: Record<string, string>
}

/** Errors that stop the whole pass: the account, or GitHub asking us to wait. Others are per repo. */
const ACCOUNT_LEVEL = new Set(['unauthorized', 'not_configured', 'rate_limited', 'refused', 'store_unavailable'])

/**
 * One pass over a connection: check the account, then each repo's change feed into the mirror and
 * onto linked tasks.
 *  - Each repo's page is one transaction. Inside it the connection is read again: a repo removed
 *    meanwhile (setRepos) is skipped, a disconnected connection ends the pass, and the cursor is
 *    merged into the stored value rather than overwritten (review 15).
 *  - A failing repo is recorded on its cursor and the next repo is polled (review 4); only account
 *    errors and rate limits end the pass.
 *  - A rate limit returns state 'waiting' with retryAt and is never stored as an error (review 2).
 */
export async function syncConnection(deps: EngineDeps, connectionId: number, opts: { forceFields?: boolean } = {}): Promise<SyncResult> {
  const { payload, provider } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  const previousState = String(conn.state ?? 'idle')
  const setConn = async (data: Record<string, unknown>) => {
    // The connection may have been disconnected meanwhile: then there is nothing to update.
    if (!(await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } }))) return false
    await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: data as never, depth: 0 })
    return true
  }
  const result: SyncResult = { state: 'idle', items: 0, tasksChanged: 0, more: false }

  // The account: signed in, and the same GitHub user as when connected (§2).
  if (deps.accounts) {
    const account = (await deps.accounts()).find((a) => a.accountId === conn.accountId)
    if (!account || account.state !== 'signed-in') {
      await setConn({ state: 'needs-signin', lastError: 'unauthorized' })
      announce(conn)
      return { ...result, state: 'needs-signin', error: 'unauthorized' }
    }
    if (account.userId !== undefined) {
      if (conn.accountUserId == null) await setConn({ accountUserId: account.userId })
      else if (Number(conn.accountUserId) !== account.userId) {
        await setConn({ state: 'paused', lastError: 'account-changed' })
        announce(conn)
        return { ...result, state: 'paused', error: 'account-changed' }
      }
    }
  }

  await setConn({ state: 'polling' })
  const repoErrors: Record<string, string> = {}
  const changedItemIds = new Set<number>()
  let tried = 0
  for (const repo of reposOf(conn)) {
    tried++
    const before = cursorOf(conn)[repo.fullName] ?? {}
    try {
      let page
      try {
        page = await provider.changes(String(conn.accountId), repo.fullName, {
          etag: before.etag,
          since: before.since,
          ...(before.pageCursor ? { pageCursor: before.pageCursor } : {}),
          ...(before.pendingSince ? { pendingSince: before.pendingSince } : {}),
        })
      } catch (e) {
        if (e instanceof ProviderError && e.kind === 'not_found') {
          const renamed = await findRename(provider, String(conn.accountId), repo)
          if (renamed) {
            await renameRepo(payload, conn.id, repo.fullName, renamed)
            continue // the next pass polls it under its new name
          }
        }
        throw e
      }
      if (page.notModified) {
        // Nothing changed, but the repo was read: its read time moves on, and an earlier error clears.
        const keepComments = {
          ...(before.commentsEtag ? { commentsEtag: before.commentsEtag } : {}),
          ...(before.commentsSince ? { commentsSince: before.commentsSince } : {}),
        }
        await saveRepoCursor(payload, conn.id, repo.fullName, { etag: before.etag, since: before.since, ...keepComments, readAt: now().toISOString(), ...(before.itemErrors ? { itemErrors: before.itemErrors } : {}) })
      } else {
        const at = now().toISOString()
        const prepared = await prepareBodies(payload, conn.id, page.items)
        // The page's mirror rows commit on their own. Then each linked task in its own transaction.
        // The cursor moves LAST, so a crash or failure in between only re-reads the page next pass.
        const status = await storePage(payload, conn.id, repo.fullName, prepared, at)
        if (status.state === 'gone') return { ...result, state: 'gone' }
        if (status.state === 'ok') {
          for (const d of status.docs) changedItemIds.add(d.id)
          await readFieldValues(deps, conn, status.docs)
          result.tasksChanged += await applyToLinked(payload, status.current, status.docs, at)
          await readMissingStatuses(deps, conn.id, repo.fullName, prepared, status.docs)
          const unreadable = (page.unreadable ?? []).map((number) => ({ number, error: 'unreadable', at }))
          const itemErrors = nextItemErrors(before.itemErrors, status.docs, [...unreadable, ...status.failed])
          const keepComments = {
            ...(before.commentsEtag ? { commentsEtag: before.commentsEtag } : {}),
            ...(before.commentsSince ? { commentsSince: before.commentsSince } : {}),
          }
          await saveRepoCursor(payload, conn.id, repo.fullName, { ...page.cursor, ...keepComments, readAt: at, ...(itemErrors.length ? { itemErrors } : {}) })
          result.items += status.docs.length
          result.more ||= page.more
        }
      }
      // Poll issue comments for linked issues in this repo (best-effort on per-repo errors; account-level stops pass).
      if (provider.comments) {
        const liveConn = (await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } })) ?? conn
        const cur = cursorOf(liveConn)[repo.fullName] ?? before
        try {
          const cRes = await syncRepoComments(deps, liveConn, repo.fullName, { etag: cur.commentsEtag, since: cur.commentsSince })
          if (cRes.cursor.etag !== cur.commentsEtag || cRes.cursor.since !== cur.commentsSince) {
            await saveRepoCursor(payload, conn.id, repo.fullName, {
              ...cur,
              ...(cRes.cursor.etag !== undefined ? { commentsEtag: cRes.cursor.etag } : {}),
              ...(cRes.cursor.since !== undefined ? { commentsSince: cRes.cursor.since } : {}),
            })
          }
        } catch (ce) {
          if (ce instanceof ProviderError && ACCOUNT_LEVEL.has(ce.kind)) throw ce
        }
      }
    } catch (e) {
      const kind = e instanceof ProviderError ? e.kind : 'internal'
      if (e instanceof ProviderError && ACCOUNT_LEVEL.has(kind)) {
        if (kind === 'rate_limited') {
          // Waiting is not a failure: keep the connection's state, say when to come back.
          const retryAt = new Date(Math.max((e.retryAt ?? new Date(0)).getTime(), now().getTime() + 60_000)).toISOString()
          // The UI shows when sync resumes: lastError carries the time (the state stays idle: not a failure).
          await setConn({ state: 'idle', lastError: `rate_limited until ${retryAt}` })
          return { ...result, state: 'waiting', error: kind, retryAt }
        }
        await setConn({ state: 'needs-signin', lastError: kind })
        announce(conn)
        return { ...result, state: 'needs-signin', error: kind }
      }
      repoErrors[repo.fullName] = kind
      await saveRepoCursor(payload, conn.id, repo.fullName, { ...before, error: kind, errorAt: now().toISOString() })
    }
  }
  // A create whose link was never made (the read after it failed): its issue is in the mirror now.
  await completePendingCreates(deps, conn.id).catch(() => 0)
  // With edits on: descriptions still cut or unread become editable once read in full (§2.3).
  await rereadIfNeeded(deps, conn.id)
  // The custom field definitions, at most hourly (Sync now: always), for a connection with linked tasks or
  // one that can create issues: after the feed, so a rate limit or a sign-out is met there first. This
  // pass's values map with the last ones read.
  if (opts.forceFields || conn.mode === 'two-way' || (await one(payload, COLLECTIONS.links, { connection: { equals: conn.id } }))) await readFieldDefs(deps, conn, opts.forceFields)
  // The milestones, read only (at most every 15 minutes; Sync now: always).
  await syncMilestones(deps, conn.id, opts.forceFields)
  // Read-only issue history for changed linked issues + bounded backfill (capped at newest 200 per issue; 0 calls on 304 steady state).
  await syncIssueHistoryForConnection(deps, conn.id, 50, { changedItemIds, backfillMax: 15, concurrency: 4 }).catch(() => undefined)
  // Links whose last apply failed get another try from the mirror, so a refused update is never
  // lost behind the cursor: it lands as soon as the task can take it (lead S1 verification).
  result.tasksChanged += await retryErroredLinks(payload, conn.id, now().toISOString())
  const failed = Object.keys(repoErrors).length
  const allFailed = tried > 0 && failed === tried
  // A non-provider fault (a database error, a bug) is never hidden as a repo problem: it fails the pass.
  const internal = Object.values(repoErrors).includes('internal')
  const state = allFailed || internal ? 'error' : 'idle'
  const lastError = failed ? (allFailed ? Object.values(repoErrors)[0] : `${failed} of ${tried} repos failed`) : null
  await setConn({ state, lastPolledAt: now().toISOString(), lastError })
  const live = (await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } })) ?? conn
  if (state === 'idle') {
    const mode = autoImportModeOf(live)
    if (mode !== 'off') {
      try {
        const imp = await importItems(deps, conn.id, { state: mode }, false, undefined, { excludeDismissed: true, skipComments: true })
        result.tasksImported = imp.created ?? 0
      } catch {
        result.tasksImported = 0
      }
    }
    if (previousState !== 'idle' || result.items > 0 || result.tasksChanged > 0 || (result.tasksImported ?? 0) > 0) {
      announce(live)
    }
  } else {
    announce(live)
  }
  return { ...result, state, ...(failed ? { repoErrors, error: lastError ?? undefined } : {}) }
}

/**
 * How labels compare, in import (here) and in search (httpSync, in SQL): A-Z fold to a-z and nothing
 * else, as SQLite's lower() does, so the two always agree (review nit). A label with other capital
 * letters matches when typed as it is.
 */
export const foldLabel = (s: string) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase())

export const RETRY_ERRORED_MAX = 50
/** A link's error fields once it applies cleanly again. */
const CLEAR_ERROR = { lastError: null, errorKind: null, lastErrorAt: null, errorCount: 0 } as const
/** First retry delay after an apply error; it doubles with each failure in a row, up to RETRY_BACKOFF_MAX_MS. */
export const RETRY_BACKOFF_MS = 5 * 60_000
export const RETRY_BACKOFF_MAX_MS = 6 * 3_600_000

/** When a link that failed to apply `count` times in a row may be tried again. */
export function retryDueAt(lastErrorAt: string, count: number): number {
  const wait = Math.min(RETRY_BACKOFF_MS * 2 ** Math.max(0, Math.min(count, 20) - 1), RETRY_BACKOFF_MAX_MS)
  return new Date(lastErrorAt).getTime() + wait
}

/**
 * Re-applies the mirror to links whose last APPLY failed (never fetch errors: those wait for fresh
 * data). Oldest failure first, so no link is starved behind 50 others, and only once its back-off
 * has passed (lead S2 items B and C). At most 50 a pass. Missing items are left alone.
 */
async function retryErroredLinks(payload: Payload, connectionId: number, at: string): Promise<number> {
  const current = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!current) return 0
  const nowMs = new Date(at).getTime()
  const errored = (
    await payload.find({
      collection: COLLECTIONS.links as never,
      where: { and: [{ connection: { equals: connectionId } }, { syncState: { equals: 'error' } }, { errorKind: { equals: 'apply' } }] } as never,
      sort: 'lastErrorAt',
      pagination: false,
      depth: 0,
    })
  ).docs
    .map((d) => d as unknown as Doc)
    .filter((l) => !l.lastErrorAt || retryDueAt(String(l.lastErrorAt), Number(l.errorCount) || 1) <= nowMs)
    .slice(0, RETRY_ERRORED_MAX)
  if (!errored.length) return 0
  const connected = new Set(reposOf(current).map((r) => r.fullName))
  const items = (await find(payload, COLLECTIONS.items, { id: { in: errored.map((l) => idOf(l.remoteItem)) } })).filter((i) => !i.missing && connected.has(String(i.repo)))
  return applyToLinked(payload, current, items, at)
}

/** Saves one repo's cursor into the stored map (merged, never a stale snapshot), if it is still connected. */
async function saveRepoCursor(payload: Payload, connectionId: number, repo: string, cursor: RepoCursor): Promise<void> {
  await inTransaction(payload, async (req) => {
    const current = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } }, req)
    if (!current || !reposOf(current).some((r) => r.fullName === repo)) return
    await payload.update({ collection: COLLECTIONS.connections as never, id: connectionId, data: { cursor: { ...cursorOf(current), [repo]: cursor } } as never, req, depth: 0 })
  })
}

/**
 * Where a repo went, when its feed answered not found. GitHub's redirect for a renamed repo names
 * its id (/repositories/{id}); the new name is found in the installation's repo list by that id,
 * which must be the id stored for this repo (review 3).
 */
async function findRename(provider: TaskProvider, accountId: string, repo: ConnectionRepo): Promise<string | null> {
  const r = await provider.resolveRepo(accountId, repo.fullName)
  if ('repo' in r) return r.repo.repoId === repo.repoId && r.repo.fullName !== repo.fullName ? r.repo.fullName : null
  if ('movedToId' in r) {
    if (r.movedToId !== repo.repoId) return null
    const found = (await provider.listRepos(accountId)).find((x) => x.repoId === repo.repoId)
    return found && found.fullName !== repo.fullName ? found.fullName : null
  }
  if ('movedTo' in r) {
    const m = new RegExp(`^/repos/(${REPO_PART})(?:[/?].*)?$`).exec(r.movedTo)
    return m ? m[1] : null
  }
  return null
}

/** A repo was renamed on the remote: update the connection and the mirror rows, in one transaction. */
async function renameRepo(payload: Payload, connectionId: number, from: string, to: string): Promise<void> {
  await inTransaction(payload, async (req) => {
    const current = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } }, req)
    if (!current || !reposOf(current).some((r) => r.fullName === from)) return
    const repos = reposOf(current).map((r) => (r.fullName === from ? { ...r, fullName: to } : r))
    const cursors = { ...cursorOf(current) }
    const kept = cursors[from]
    delete cursors[from]
    // The read time goes with it (the repo was read under its old name); an error doesn't.
    if (kept) cursors[to] = { etag: kept.etag, since: kept.since, ...(kept.readAt ? { readAt: kept.readAt } : {}) }
    await payload.update({ collection: COLLECTIONS.connections as never, id: connectionId, data: { repos, cursor: cursors } as never, req, depth: 0 })
    await payload.update({ collection: COLLECTIONS.items as never, where: { and: [{ connection: { equals: connectionId } }, { repo: { equals: from } }] } as never, data: { repo: to } as never, req, depth: 0 })
  })
}


// ---- link, unlink, import ------------------------------------------------------------------------------

export interface LinkInput {
  taskId: number
  connectionId: number
  ref: string
  dryRun: boolean
  profileId?: number | null
}

export interface LinkResult {
  linked: boolean
  changes: FieldChange[]
  item: { repo: string; number: number; title: string; url: string; kind: string; state: string }
}

/**
 * Links a task to an issue (§4.5). `dryRun` returns the changes the link would make and writes
 * nothing, not even the mirror. The real link writes the link, applies the remote values and logs
 * every replaced value with its old value kept (lead decision 2).
 */
export async function linkTask(deps: EngineDeps, input: LinkInput): Promise<LinkResult> {
  const { payload, provider } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: input.connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  const task = await one(payload, 'tasks', { id: { equals: input.taskId } })
  if (!task) throw new SyncError('no such task', 404)
  if (idOf(task.project) !== idOf(conn.project)) throw new SyncError('The task and the connection belong to different projects.')
  if (await one(payload, COLLECTIONS.links, { task: { equals: task.id } })) throw new SyncError('This task is already linked. Unlink it first.', 409)
  const repoNames = reposOf(conn).map((r) => r.fullName)
  const desc = provider.describe?.() ?? descriptorFor(provider.id)
  const parsed = desc ? desc.parseRef(input.ref, repoNames, typeof conn.instanceUrl === 'string' ? conn.instanceUrl : undefined) : null
  const ref = parsed && parsed.number !== undefined ? { repo: parsed.container, number: parsed.number } : parseIssueRef(input.ref, repoNames)
  if ('error' in ref) throw new SyncError(ref.error)

  const stored = await one(payload, COLLECTIONS.items, { and: [{ connection: { equals: conn.id } }, { repo: { equals: ref.repo } }, { number: { equals: ref.number } }] })
  let fetched: PreparedItem | undefined
  if (!stored || stored.missing) {
    const got = await provider.get(String(conn.accountId), ref.repo, ref.number)
    if ('missing' in got) throw new SyncError(`No issue #${ref.number} in ${ref.repo}.`, 404)
    fetched = (await prepareBodies(payload, conn.id, [got.item], 'user'))[0] // someone is waiting: ahead of the sync
  }
  // Any mirror row for this issue, missing or not, may already be linked to another task (review 11).
  if (stored && (await one(payload, COLLECTIONS.links, { remoteItem: { equals: stored.id } }))) throw new SyncError('That issue is already linked to another task.', 409)
  const source = (fetched ?? stored) as Doc
  const target = targetFields(source, task, loginMapOf(conn), await knownProfiles(payload, loginMapOf(conn)))
  const changes = diffSynced(task, target)
  const summary = { repo: String(source.repo), number: Number(source.number), title: String(source.title), url: String(source.url), kind: String(source.kind), state: String(source.state) }
  if (input.dryRun) return { linked: false, changes, item: summary }

  const at = now().toISOString()
  await inTransaction(payload, async (req) => {
    const doc = fetched ? (await upsertItems(payload, req, conn.id, [fetched], at))[0] : (stored as Doc)
    const link = (await payload.create({ collection: COLLECTIONS.links as never, data: { task: task.id, connection: conn.id, remoteItem: doc.id, base: target, syncState: 'linked', linkedAt: at, lastSyncedAt: at } as never, req, depth: 0 })) as unknown as Doc
    const sourceKind = providerOf(conn)
    if (changes.length) {
      await withContext(req, remoteCtx(sourceKind, input.profileId, true), () => payload.update({ collection: 'tasks', id: task.id, data: patchOf(changes) as never, req, depth: 0 }))
    }
    await settleNewLink(payload, req, conn, link, task.id, doc)
    if (typeof doc.remoteId === 'string' && doc.remoteId) {
      await clearAutoImportDismissal(payload, req, conn.id, [doc.remoteId])
    }
    await withContext(req, { ggSource: sourceKind, ...(input.profileId != null ? { ggProfileId: input.profileId } : {}) }, () =>
      writeTaskEvents(payload, req, task, [{ field: 'link', from: null, to: { repo: summary.repo, number: summary.number } }]),
    )
  })
  if (summary.kind === 'issue' && provider.issueComments) {
    await syncIssueComments({ payload, provider }, conn, summary.repo, summary.number, 'user').catch(() => undefined)
  }
  announce(conn)
  return { linked: true, changes, item: summary }
}

/** Unlinks a task: it keeps its current values and becomes local (§4.5). The remote is untouched. */
export async function unlinkTask(payload: Payload, taskId: number, profileId?: number | null): Promise<{ unlinked: boolean }> {
  const link = await one(payload, COLLECTIONS.links, { task: { equals: taskId } })
  if (!link) return { unlinked: false }
  const task = await one(payload, 'tasks', { id: { equals: taskId } })
  const item = await one(payload, COLLECTIONS.items, { id: { equals: idOf(link.remoteItem) } })
  await inTransaction(payload, async (req) => {
    await payload.delete({ collection: COLLECTIONS.links as never, id: link.id, req })
    // Issue history is read-only cached remote data: cleared on unlink (local notes stay untouched).
    if (item) {
      await payload.update({
        collection: COLLECTIONS.items as never,
        id: item.id,
        data: { events: null, eventsEtag: null } as never,
        req,
        depth: 0,
      })
      const connId = idOf(link.connection)
      if (connId !== null && typeof item.remoteId === 'string' && item.remoteId) {
        await recordAutoImportDismissal(payload, req, connId, [item.remoteId])
      }
    }
    if (task) {
      await withContext(req, profileId != null ? { ggProfileId: profileId } : {}, () =>
        writeTaskEvents(payload, req, task, [{ field: 'unlink', from: item ? { repo: item.repo, number: item.number } : null, to: null }]),
      )
    }
  })
  await announceConnection(payload, link.connection)
  return { unlinked: true }
}

export interface ImportFilter {
  repo?: string
  state?: 'open' | 'closed' | 'all'
  labels?: string[]
  milestone?: string
}

export interface ImportResult {
  count: number
  skippedLinked: number
  capped: boolean
  first: { repo: string; number: number; title: string }[]
  created?: number
  /** Items that could not become tasks (skipped, the rest imported). */
  failed?: number
  failures?: { number: number; error: string }[]
}

/** Mirror items an import would bring in: issues only, not missing, not linked, matching the filter, by number. */
async function importCandidates(
  payload: Payload,
  conn: Doc,
  filter: ImportFilter,
  select?: Record<string, true>,
  opts?: { excludeRemoteIds?: ReadonlySet<string> },
): Promise<{ items: Doc[]; skippedLinked: number; capped: boolean }> {
  const and: Record<string, unknown>[] = [{ connection: { equals: conn.id } }, { kind: { equals: 'issue' } }, { missing: { not_equals: true } }]
  if (filter.repo) and.push({ repo: { equals: filter.repo } })
  if (filter.state && filter.state !== 'all') and.push({ state: { equals: filter.state } })
  if (filter.milestone) and.push({ milestone: { equals: filter.milestone } })
  const lightCols: Record<string, true> = {
    number: true,
    repo: true,
    state: true,
    remoteId: true,
    ...(filter.labels?.length ? { labels: true } : {}),
    ...(select ?? {}),
  }
  const all = (
    await payload.find({
      collection: COLLECTIONS.items as never,
      where: { and } as never,
      sort: 'number',
      limit: 0,
      pagination: false,
      depth: 0,
      select: lightCols as never,
    } as never)
  ).docs as unknown as Doc[]
  const wanted = (filter.labels ?? []).map(foldLabel)
  const matching = wanted.length
    ? all.filter((i) => wanted.every((w) => (Array.isArray(i.labels) ? (i.labels as string[]) : []).some((l) => foldLabel(l) === w)))
    : all
  const linked = new Set<number>()
  for (const part of chunked(matching.map((i) => i.id), 400)) {
    const links = (
      await payload.find({
        collection: COLLECTIONS.links as never,
        where: { remoteItem: { in: part } } as never,
        select: { remoteItem: true } as never,
        limit: 0,
        pagination: false,
        depth: 0,
      } as never)
    ).docs as unknown as Doc[]
    for (const l of links) linked.add(idOf(l.remoteItem) as number)
  }
  const unlinked = matching.filter((i) => !linked.has(i.id))
  const filtered = opts?.excludeRemoteIds && opts.excludeRemoteIds.size
    ? unlinked.filter((i) => typeof i.remoteId !== 'string' || !opts.excludeRemoteIds!.has(i.remoteId))
    : unlinked
  if (select) return { items: filtered, skippedLinked: linked.size, capped: filtered.length > IMPORT_MAX }
  const chosenIds = filtered.slice(0, IMPORT_MAX).map((i) => i.id)
  if (!chosenIds.length) return { items: [], skippedLinked: linked.size, capped: false }
  const fullById = new Map<number, Doc>()
  for (const part of chunked(chosenIds, 400)) {
    for (const doc of await find(payload, COLLECTIONS.items, { id: { in: part } })) {
      fullById.set(doc.id, doc)
    }
  }
  const hydrated = chosenIds.map((id) => fullById.get(id)).filter((d): d is Doc => Boolean(d))
  return { items: hydrated, skippedLinked: linked.size, capped: filtered.length > IMPORT_MAX }
}

/** What one repo's sync looks like on the settings page, from its cursor alone. */
export interface RepoSyncStatus {
  /** When the repo was last read without an error; null when never. */
  lastSyncedAt: string | null
  /** The last read's error kind and when, until a read succeeds. */
  error: { kind: string; at: string | null } | null
  /** No read has reached this repo yet (added since the last pass). */
  unread: boolean
}

export function repoSyncStatus(conn: Doc, fullName: string): RepoSyncStatus {
  const c = cursorOf(conn)[fullName]
  if (!c) return { lastSyncedAt: null, error: null, unread: true }
  return { lastSyncedAt: c.readAt ?? null, error: c.error ? { kind: c.error, at: c.errorAt ?? null } : null, unread: false }
}

/**
 * The mirror's issues an import would bring in, counted as importItems counts them (the same candidates and
 * the same cap): in all, and per repo. An issue already imported is linked, so it is never counted.
 */
export async function importableCounts(payload: Payload, conn: Doc): Promise<{
  count: number
  openCount: number
  capped: boolean
  byRepo: Record<string, number>
  openByRepo: Record<string, number>
}> {
  const { items } = await importCandidates(payload, conn, {}, { repo: true, state: true })
  const byRepo: Record<string, number> = {}
  const openByRepo: Record<string, number> = {}
  let openTotal = 0
  for (const i of items) {
    const repo = String(i.repo)
    byRepo[repo] = (byRepo[repo] ?? 0) + 1
    if (i.state === 'open') {
      openTotal++
      openByRepo[repo] = (openByRepo[repo] ?? 0) + 1
    }
  }
  for (const k of Object.keys(byRepo)) byRepo[k] = Math.min(byRepo[k]!, IMPORT_MAX)
  for (const k of Object.keys(openByRepo)) openByRepo[k] = Math.min(openByRepo[k]!, IMPORT_MAX)
  return {
    count: Math.min(items.length, IMPORT_MAX),
    openCount: Math.min(openTotal, IMPORT_MAX),
    capped: items.length > IMPORT_MAX,
    byRepo,
    openByRepo,
  }
}

export interface ImportOptions {
  /** Skip `remoteId`s previously unlinked or deleted by the user (automatic import only). */
  excludeDismissed?: boolean
  /** Skip per-issue comment hydration (used during automatic import to prevent API call storms). */
  skipComments?: boolean
}

/** Import (§4.5): dry-run gives the count and the first titles; the real run creates tasks and links. */
export async function importItems(
  deps: EngineDeps,
  connectionId: number,
  filter: ImportFilter,
  dryRun: boolean,
  profileId?: number | null,
  opts?: ImportOptions,
): Promise<ImportResult> {
  const { payload } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  if (filter.repo && !reposOf(conn).some((r) => r.fullName === filter.repo)) throw new SyncError('That repo is not connected to this project.')
  const dismissed = opts?.excludeDismissed ? dismissedAutoImportOf(conn) : undefined
  const raw = await importCandidates(payload, conn, filter, undefined, dismissed && dismissed.size ? { excludeRemoteIds: dismissed } : undefined)
  const items = raw.items
  const skippedLinked = raw.skippedLinked
  const chosen = items.slice(0, IMPORT_MAX)
  const result: ImportResult = {
    count: chosen.length,
    skippedLinked,
    capped: raw.capped,
    first: chosen.slice(0, IMPORT_PREVIEW).map((i) => ({ repo: String(i.repo), number: Number(i.number), title: taskTitleFromRemote(String(i.title), Number(i.number)) })),
  }
  if (dryRun) return result
  // Each item is its own transaction: one item that cannot become a task is counted and skipped,
  // and never undoes or stops the others (review 12).
  const known = await knownProfiles(payload, loginMapOf(conn))
  let created = 0
  const importedRemoteIds: string[] = []
  const importedIssues: { repo: string; number: number }[] = []
  const failures: { number: number; error: string }[] = []
  for (const part of chunked(chosen, 50)) {
    for (const item of part) {
      const at = now().toISOString()
      try {
        await inTransaction(payload, async (req) => {
          const target = targetFields(item, null, loginMapOf(conn), known)
          const task = (await withContext(req, remoteCtx(providerOf(conn), profileId), () =>
            payload.create({ collection: 'tasks', data: { project: idOf(conn.project), ...target, priority: 'none' } as never, req, depth: 0 }),
          )) as unknown as Doc
          const link = (await payload.create({ collection: COLLECTIONS.links as never, data: { task: task.id, connection: conn.id, remoteItem: item.id, base: target, syncState: 'linked', linkedAt: at, lastSyncedAt: at } as never, req, depth: 0 })) as unknown as Doc
          await settleNewLink(payload, req, conn, link, task.id, item)
        })
        created++
        if (typeof item.remoteId === 'string' && item.remoteId) importedRemoteIds.push(item.remoteId)
        if (item.kind === 'issue') importedIssues.push({ repo: String(item.repo), number: Number(item.number) })
      } catch (e) {
        failures.push({ number: Number(item.number), error: errorText(e) })
      }
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  // Manual imports clear dismissal so explicitly re-imported issues resume automatic tracking.
  if (!opts?.excludeDismissed && importedRemoteIds.length) {
    await clearDismissedInTx(payload, conn.id, importedRemoteIds).catch(() => undefined)
  }
  // Manual imports hydrate pre-existing issue comments (stopping immediately on account/rate-limit errors);
  // automatic imports skip this loop and rely on the single repo-level `syncRepoComments` feed.
  if (!opts?.skipComments && deps.provider.issueComments && importedIssues.length) {
    for (const target of importedIssues.slice(0, 50)) {
      try {
        await syncIssueComments({ payload, provider: deps.provider }, conn, target.repo, target.number, 'background')
      } catch (e) {
        if (e instanceof ProviderError && ACCOUNT_LEVEL.has(e.kind)) break
      }
    }
  }
  if (created) announce(conn)
  return { ...result, created, failed: failures.length, ...(failures.length ? { failures: failures.slice(0, 20) } : {}) }
}

// ---- disconnecting, removing a repo, reconciling ----------------------------------------------------------

/**
 * Unlinks every task of a connection (or of one of its repos) and deletes the matching mirror rows
 * (lead decision 1: they are a cache). Tasks, their history and their notes stay; nothing remote is touched.
 */
async function dropLinksAndMirror(payload: Payload, req: PayloadRequest, conn: Doc, repo: string | null, profileId?: number | null): Promise<number> {
  const itemWhere: Record<string, unknown> = repo ? { and: [{ connection: { equals: conn.id } }, { repo: { equals: repo } }] } : { connection: { equals: conn.id } }
  const items = await find(payload, COLLECTIONS.items, itemWhere, req)
  const itemById = new Map(items.map((i) => [i.id, i]))
  const links: Doc[] = []
  for (const part of chunked(items.map((i) => i.id), 400)) links.push(...(await find(payload, COLLECTIONS.links, { remoteItem: { in: part } }, req)))
  let unlinked = 0
  for (const part of chunked(links, 400)) {
    for (const link of part) {
      const task = await one(payload, 'tasks', { id: { equals: idOf(link.task) } }, req)
      const item = itemById.get(idOf(link.remoteItem) as number)
      await payload.delete({ collection: COLLECTIONS.links as never, id: link.id, req })
      if (task) {
        await withContext(req, profileId != null ? { ggProfileId: profileId } : {}, () =>
          writeTaskEvents(payload, req, task, [{ field: 'unlink', from: item ? { repo: item.repo, number: item.number } : null, to: null }]),
        )
      }
      unlinked++
    }
  }
  await payload.delete({ collection: COLLECTIONS.items as never, where: itemWhere as never, req })
  return unlinked
}

/** Disconnects a project from its provider (§4.4). Returns how many tasks became local. */
export async function disconnect(payload: Payload, connectionId: number, profileId?: number | null): Promise<{ unlinked: number }> {
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  const out = await inTransaction(payload, async (req) => {
    const unlinked = await dropLinksAndMirror(payload, req, conn, null, profileId)
    await dropMilestoneEntries(payload, req, conn, null)
    const projId = idOf(conn.project)
    if (projId !== null) {
      const proj = await one(payload, 'projects', { id: { equals: projId } }, req)
      if (proj && Number(proj.defaultConnection) === Number(conn.id)) {
        await payload.update({ collection: 'projects', id: proj.id, data: { defaultConnection: null, defaultRepo: null } as never, req, depth: 0 })
      }
    }
    await payload.delete({ collection: COLLECTIONS.connections as never, id: conn.id, req })
    return { unlinked }
  })
  announce(conn)
  return out
}

/**
 * Sets a connection's repos. Removed repos are unlinked and their mirror rows deleted (§4.4), and their
 * creates left to finish are dropped: nothing is left to link them to. With a repo added, the last pass
 * no longer covers the list, so lastPolledAt clears and the timer counts from the next read.
 */
export async function setRepos(payload: Payload, connectionId: number, repos: ConnectionRepo[], profileId?: number | null): Promise<{ unlinked: number; added: string[] }> {
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  if (repos.length > 20) throw new SyncError('A project can connect at most 20 repos.')
  const keep = new Set(repos.map((r) => r.fullName))
  const out = await inTransaction(payload, async (req) => {
    let unlinked = 0
    for (const old of reposOf(conn)) if (!keep.has(old.fullName)) unlinked += await dropLinksAndMirror(payload, req, conn, old.fullName, profileId)
    const removed = reposOf(conn).filter((r) => !keep.has(r.fullName)).map((r) => r.repoId)
    if (removed.length) await dropMilestoneEntries(payload, req, conn, removed)
    // The cursor and the create markers from the connection as it is now, inside this transaction: a Create
    // that committed a marker since `conn` was read keeps it (a lost marker could mean a duplicate issue).
    const fresh = (await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } }, req)) ?? conn
    const cursors = Object.fromEntries(Object.entries(cursorOf(fresh)).filter(([k]) => keep.has(k)))
    const kept = new Set(repos.map((r) => r.fullName.toLowerCase()))
    const pendingCreates = pendingCreatesOf(fresh).filter((p) => kept.has(String(p.repo).toLowerCase()))
    const had = new Set(reposOf(conn).map((r) => r.fullName))
    const added = repos.filter((r) => !had.has(r.fullName)).map((r) => r.fullName)
    await payload.update({
      collection: COLLECTIONS.connections as never,
      id: conn.id,
      data: { repos, cursor: cursors, pendingCreates, ...(added.length ? { lastPolledAt: null } : {}) } as never,
      req,
      depth: 0,
    })
    const projId = idOf(conn.project)
    if (projId !== null) {
      const proj = await one(payload, 'projects', { id: { equals: projId } }, req)
      if (proj && Number(proj.defaultConnection) === Number(conn.id) && typeof proj.defaultRepo === 'string' && !kept.has(proj.defaultRepo.toLowerCase())) {
        await payload.update({ collection: 'projects', id: proj.id, data: { defaultRepo: null } as never, req, depth: 0 })
      }
    }
    return { unlinked, added }
  })
  announce(conn)
  return out
}

/**
 * A list that doesn't carry the built-in status: a linked open issue known to have one is read on its own,
 * so a step changed on the tracker still comes in. One that can't be read keeps its last.
 */
async function readMissingStatuses(deps: EngineDeps, connectionId: number, repo: string, items: readonly RemoteItemData[], docs: readonly Doc[]): Promise<void> {
  const said = new Set(items.filter((i) => 'statusName' in i).map((i) => i.number))
  const known = docs.filter((d) => d.statusName && d.state === 'open' && d.kind === 'issue' && !said.has(Number(d.number)))
  if (!known.length) return
  const linked = new Set((await find(deps.payload, COLLECTIONS.links, { remoteItem: { in: known.map((d) => d.id) } })).map((l) => idOf(l.remoteItem)))
  const targets = known.filter((d) => linked.has(d.id))
  let stop = false
  for (const part of chunked(targets, 4)) {
    if (stop) break
    await Promise.all(
      part.map(async (d) => {
        try {
          await refreshItem(deps, connectionId, repo, Number(d.number))
        } catch (e) {
          if (e instanceof ProviderError && ACCOUNT_LEVEL.has(e.kind)) stop = true
        }
      }),
    )
  }
}

/**
 * An issue its own read says is gone (404, 410, moved): the mirror row and its link say so, and the task
 * is kept. Only a read of that one issue says this; its absence from a list never does. A later read
 * that finds it again clears both (upsertItems, applyToLinked).
 */
export async function markMissing(payload: Payload, itemId: number, reason: string, at: string, req?: PayloadRequest): Promise<void> {
  await payload.update({ collection: COLLECTIONS.items as never, id: itemId, data: { missing: true, lastSeenAt: at } as never, req, depth: 0 })
  await payload.update({ collection: COLLECTIONS.links as never, where: { remoteItem: { equals: itemId } } as never, data: { syncState: 'remote-missing', ...CLEAR_ERROR, lastError: reason } as never, req, depth: 0 })
  const item = await one(payload, COLLECTIONS.items, { id: { equals: itemId } }, req).catch(() => undefined)
  if (item) await announceConnection(payload, item.connection, req)
}

/**
 * The reconcile (§4.3): linked items get one GET each, at most `max`, the longest unseen first. The
 * daily one takes only items not seen for 7 days; the one after "Sync now" (`all`) takes every linked
 * item, so a deletion shows at once. A 404, 410 or a move marks the item missing and its link
 * `remote-missing`: the task is kept (§4.4).
 */
export async function reconcile(deps: EngineDeps, connectionId: number, max = RECONCILE_MAX_PER_PASS, opts: { all?: boolean } = {}): Promise<{ checked: number; missing: number; failed: number }> {
  const { payload, provider } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  const connected = new Set(reposOf(conn).map((r) => r.fullName))
  const stale = new Date(now().getTime() - RECONCILE_STALE_DAYS * 86_400_000).toISOString()
  const links = await find(payload, COLLECTIONS.links, { connection: { equals: conn.id } })
  const linked = { id: { in: links.map((l) => idOf(l.remoteItem)) } }
  const items = links.length ? await find(payload, COLLECTIONS.items, opts.all ? linked : { and: [linked, { lastSeenAt: { less_than: stale } }] }) : []
  const seen = (i: Doc) => String(i.lastSeenAt ?? '')
  const targets = items.filter((i) => connected.has(String(i.repo))).sort((a, b) => seen(a).localeCompare(seen(b))).slice(0, max)
  let missing = 0
  let checked = 0
  let failed = 0
  let touched = false
  let fatal: unknown = null
  for (const part of chunked(targets, 5)) {
    if (fatal) break
    const fetched = await Promise.all(
      part.map(async (item) => {
        const at = now().toISOString()
        try {
          const got = await provider.get(String(conn.accountId), String(item.repo), Number(item.number))
          return { item, at, got, err: undefined }
        } catch (e) {
          if (e instanceof ProviderError && ACCOUNT_LEVEL.has(e.kind)) {
            fatal ??= e
            return null
          }
          return { item, at, got: undefined, err: e }
        }
      }),
    )
    for (const entry of fetched) {
      if (!entry) continue
      const { item, at, got, err } = entry
      checked++
      touched = true
      if (err !== undefined || !got) {
        failed++
        // A fetch error: not retried from the (old) mirror; the next reconcile or sync reads it again.
        await payload
          .update({ collection: COLLECTIONS.links as never, where: { remoteItem: { equals: item.id } } as never, data: { syncState: 'error', errorKind: 'fetch', lastError: errorText(err), lastErrorAt: at, errorCount: 0 } as never, depth: 0 })
          .catch(() => undefined)
        continue
      }
      let fresh: { current: Doc; docs: Doc[] } | null = null
      try {
        const ready = 'item' in got ? (await prepareBodies(payload, conn.id, [got.item]))[0] : null
        fresh = await inTransaction(payload, async (req) => {
          // The same re-read as a sync page: never bring back a removed repo's or a gone connection's rows.
          const current = await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } }, req)
          if (!current || !reposOf(current).some((r) => r.fullName === String(item.repo))) return null
          if ('item' in got) return { current, docs: await upsertItems(payload, req, conn.id, [ready ?? got.item], at) }
          {
            missing++
            await markMissing(payload, item.id, got.reason, at, req)
          }
          return null
        })
      } catch (e) {
        if (e instanceof ProviderError && ACCOUNT_LEVEL.has(e.kind)) throw e
        failed++
        await payload
          .update({ collection: COLLECTIONS.links as never, where: { remoteItem: { equals: item.id } } as never, data: { syncState: 'error', errorKind: 'fetch', lastError: errorText(e), lastErrorAt: at, errorCount: 0 } as never, depth: 0 })
          .catch(() => undefined)
        continue
      }
      if (fresh) await applyToLinked(payload, fresh.current, fresh.docs, at, { quietAnnounce: true })
    }
    if (fatal) {
      if (touched) announce(conn)
      throw fatal
    }
  }
  if (touched) announce(conn)
  // Single-comment reconcile: a 404 or 410 marks goneOnRemote: true while keeping the local note intact.
  await reconcileCommentsForConnection(deps, conn.id)
  return { checked, missing, failed }
}

/**
 * One issue read again from GitHub into the mirror, and onto its linked task if one is still linked
 * (as a reconcile does for one item). Used after a write: the task follows what GitHub holds. A
 * connection or repo removed meanwhile stores nothing, and a task unlinked, moved or deleted meanwhile
 * gets nothing (applyToLinked finds no link). Returns the stored mirror row, `missing` with GitHub's
 * reason, or null when nothing was stored. Provider errors are thrown to the caller.
 */
export async function refreshItem(
  deps: EngineDeps,
  connectionId: number,
  repo: string,
  number: number,
  opts: { settle?: SyncField[]; keepUnsent?: SyncField[]; got?: GetResult; values?: boolean } = {},
): Promise<{ item: Doc } | { missing: string } | null> {
  const { payload, provider } = deps
  const at = (deps.now ?? (() => new Date()))().toISOString()
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) return null
  // `got`: a read the caller has just made (Send needs its raw values), stored rather than read twice.
  const got = opts.got ?? (await provider.get(String(conn.accountId), repo, number))
  if ('missing' in got) {
    const row = await one(payload, COLLECTIONS.items, { and: [{ connection: { equals: conn.id } }, { repo: { equals: repo } }, { number: { equals: number } }] })
    if (row) await markMissing(payload, row.id, got.reason, at)
    return { missing: got.reason }
  }
  const [ready] = await prepareBodies(payload, conn.id, [got.item], 'user')
  const stored = await inTransaction(payload, async (req) => {
    const current = await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } }, req)
    if (!current || !reposOf(current).some((r) => r.fullName.toLowerCase() === repo.toLowerCase())) return null
    return { current, docs: await upsertItems(payload, req, conn.id, [ready ?? got.item], at) }
  })
  if (!stored) return null
  // `values`: read them even before a link (an issue just created, about to be linked from this read).
  await readFieldValues(deps, stored.current, stored.docs, opts.values)
  await applyToLinked(payload, stored.current, stored.docs, at, { settle: opts.settle, keepUnsent: opts.keepUnsent })
  return stored.docs[0] ? { item: stored.docs[0] } : null
}

/** Connections of a project. */
export const connectionsOf = (payload: Payload, project: number) => find(payload, COLLECTIONS.connections, { project: { equals: project } })

// ---- creates and bodies that a write left to finish ---------------------------------------------------

/**
 * A create started from a task (writes.ts createIssue): kept on the connection until its issue is linked.
 * Without `number` the tracker's answer never came ("this issue may already exist"); with it, the issue
 * exists and only the link is left, which the next sync (or the next Create) completes.
 */
export type PendingCreate = { task: number; repo: string; at: string; number?: number; queued?: true }
export const pendingCreatesOf = (conn: Record<string, unknown>): PendingCreate[] => (Array.isArray(conn.pendingCreates) ? (conn.pendingCreates as PendingCreate[]) : [])

export async function setPendingCreates(payload: Payload, connectionId: number, change: (list: PendingCreate[]) => PendingCreate[]): Promise<void> {
  await inTransaction(payload, async (req) => {
    const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } }, req)
    if (!conn) return
    await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { pendingCreates: change(pendingCreatesOf(conn)).slice(-200) } as never, req, depth: 0 })
    announce(conn)
  })
}

/** Links a created issue to its task if the task is still here, still in the connection's project, and unlinked. */
export async function linkCreated(payload: Payload, taskId: number, connectionId: number, itemId: number): Promise<boolean> {
  return inTransaction(payload, async (req) => {
    const task = await one(payload, 'tasks', { id: { equals: taskId } }, req)
    const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } }, req)
    if (!task || !conn || idOf(task.project) !== idOf(conn.project)) return false
    if (await one(payload, COLLECTIONS.links, { or: [{ task: { equals: taskId } }, { remoteItem: { equals: itemId } }] }, req)) return false
    // A v2 base from the start: the task is the issue's source, so the read-mode rule (the tracker
    // wins) never applies to it. What GitHub doesn't hold yet (a Done task's close) is unsent.
    const link = (await payload.create({ collection: COLLECTIONS.links as never, data: { task: taskId, connection: connectionId, remoteItem: itemId, linkedAt: new Date().toISOString(), base: { v: 2, local: {}, remote: {} } } as never, req, depth: 0 })) as unknown as Doc
    const item = await one(payload, COLLECTIONS.items, { id: { equals: itemId } }, req)
    if (item) await settleNewLink(payload, req, conn, link, taskId, item, { preferLocal: true })
    announce(conn)
    return true
  })
}

/**
 * A link just made starts from what both sides hold now (one task, one issue): the agreement is
 * recorded at once, so the task's first edit counts as unsent, never as a conflict.
 */
async function settleNewLink(payload: Payload, req: PayloadRequest, conn: Doc, link: Doc, taskId: number, item: Doc, opts: { preferLocal?: boolean } = {}): Promise<void> {
  const task = await one(payload, 'tasks', { id: { equals: taskId } }, req)
  if (task) await reconcileFields(payload, req, conn, link, task, item, { context: remoteCtx(providerOf(conn)), ...opts })
}

/**
 * Finishes the creates whose issue exists but whose link was never made (the read after the create
 * failed). A marker goes once its issue is in the mirror: linked, or left for Import when the task was
 * deleted or linked meanwhile. One the tracker says is missing or moved goes too. One whose issue the
 * mirror doesn't hold yet, and that can't be read, waits for a later pass.
 */
export async function completePendingCreates(deps: EngineDeps, connectionId: number): Promise<number> {
  const { payload, provider } = deps
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) return 0
  const done: PendingCreate[] = []
  let linked = 0
  for (const p of pendingCreatesOf(conn)) {
    if (p.number === undefined) continue
    const row = await one(payload, COLLECTIONS.items, { and: [{ connection: { equals: conn.id } }, { repo: { equals: p.repo } }, { number: { equals: p.number } }] })
    if (!row) {
      // Deleted, transferred, or its repo renamed before it was linked: nothing is left to link, and
      // the task may be created again. A read that fails keeps the marker for a later pass.
      const got = await provider.get(String(conn.accountId), p.repo, p.number).catch(() => null)
      if (got && 'missing' in got) done.push(p)
      continue
    }
    if (await linkCreated(payload, p.task, conn.id, row.id)) linked++
    done.push(p)
  }
  if (done.length) await setPendingCreates(payload, conn.id, (list) => list.filter((p) => !done.some((d) => d.task === p.task && d.repo === p.repo && d.number === p.number)))
  return linked
}

/** Per connection: the flagged linked rows last asked for, and when. In memory: an app start asks again. */
const rereadAsked = new Map<number, { key: string; at: number }>()
const REREAD_AGAIN_MS = 24 * 3_600_000

/**
 * For a connection with edits on: reads again in full the linked descriptions the mirror holds cut or
 * unread (1.0's rows, or an issue linked after edits were turned on), so they become editable (§2.3).
 * The same set is asked for at most once a day: a description over the size limit stays cut.
 * Never throws: what isn't read stays read-only, and a later pass tries again.
 */
export async function rereadIfNeeded(deps: EngineDeps, connectionId: number): Promise<void> {
  const { payload } = deps
  const now = (deps.now ?? (() => new Date()))().getTime()
  try {
    const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
    if (!conn || conn.mode !== 'two-way') return
    const flagged = (await find(payload, COLLECTIONS.items, { and: [{ connection: { equals: conn.id } }, { bodyTruncated: { not_equals: false } }] })).filter((i) => !bodyOverLimit(i))
    const ids: number[] = []
    for (const part of chunked(flagged.map((i) => i.id), 400)) {
      for (const l of await find(payload, COLLECTIONS.links, { remoteItem: { in: part } })) ids.push(idOf(l.remoteItem) as number)
    }
    if (!ids.length) return
    const key = ids.sort((a, b) => a - b).join(',')
    const last = rereadAsked.get(conn.id)
    if (last && last.key === key && now - last.at < REREAD_AGAIN_MS) return
    rereadAsked.set(conn.id, { key, at: now })
    await rereadBodies(deps, conn.id)
  } catch {
    // Signed out, rate limited, offline: the next pass asks again.
    rereadAsked.delete(connectionId)
  }
}

// ---- Issue Fields (one task, one issue) -----------------------------------------------------------------

/** How often a connection's Issue Field definitions are read again. */
export const FIELD_DEFS_EVERY_MS = 60 * 60_000

/**
 * Reads the Issue Field definitions onto the connection (`issueFields.defs`), at most once an hour; a
 * failed read is tried again on the next pass. Never throws: unread definitions leave the fields local,
 * the last ones read stay, and why it failed is kept (`issueFields.error`: an error kind, an HTTP status
 * and the names of the permissions GitHub asked for, nothing else).
 */
export async function readFieldDefs(deps: EngineDeps, conn: Doc, force = false): Promise<void> {
  const { payload, provider } = deps
  if (!provider.issueFieldDefs) return
  const now = (deps.now ?? (() => new Date()))()
  const current = (conn.issueFields && typeof conn.issueFields === 'object' ? conn.issueFields : {}) as { readAt?: string }
  if (!force && current.readAt && now.getTime() - Date.parse(current.readAt) < FIELD_DEFS_EVERY_MS) return
  let found: Record<string, unknown>
  try {
    found = { defs: await provider.issueFieldDefs(String(conn.accountId)), readAt: now.toISOString(), error: null }
  } catch (e) {
    const { status, needs } = e instanceof ProviderError ? e : ({} as { status?: number; needs?: string })
    found = { error: { kind: e instanceof ProviderError ? e.kind : 'internal', ...(status !== undefined ? { status } : {}), ...(needs ? { needs } : {}), at: now.toISOString() } satisfies FieldReadError }
  }
  try {
    const live = await one(payload, COLLECTIONS.connections, { id: { equals: conn.id } })
    if (!live) return
    const was = (live.issueFields && typeof live.issueFields === 'object' ? live.issueFields : {}) as Record<string, unknown>
    await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { issueFields: { ...was, ...found } } as never, depth: 0 })
  } catch {
    // Not stored (disconnected meanwhile, a busy database): the next pass reads them.
  }
}

/** Why the last definitions read failed, as stored and shown: never a token, a name or GitHub's text. */
export type FieldReadError = { kind: ProviderErrorKind | 'internal'; status?: number; needs?: string; at: string }
/** The connection's last failed definitions read, or null when the last one worked (or none ran). */
export function fieldReadError(conn: Record<string, unknown>): FieldReadError | null {
  const e = (conn.issueFields as { error?: FieldReadError | null } | null | undefined)?.error
  return e && typeof e.kind === 'string' ? e : null
}

/**
 * Reads the Issue Field values of linked issues among `docs` into their mirror rows, before the sync
 * applies them. A value that can't be read leaves the row's last one. Pull requests have none.
 */
async function readFieldValues(deps: EngineDeps, conn: Doc, docs: Doc[], unlinkedToo = false): Promise<void> {
  const { payload, provider } = deps
  if (!provider.issueFieldValues || !docs.length) return
  const f = conn.issueFields && typeof conn.issueFields === 'object' ? (conn.issueFields as { readAt?: unknown; defs?: unknown; error?: { kind?: unknown } | null }) : null
  if (!unlinkedToo && f && ((f.readAt && (!Array.isArray(f.defs) || f.defs.length === 0)) || f.error?.kind === 'forbidden' || f.error?.kind === 'not_found')) return
  const linked = new Set((await find(payload, COLLECTIONS.links, { remoteItem: { in: docs.map((d) => d.id) } })).map((l) => idOf(l.remoteItem)))
  const eligible = docs.filter((doc) => (unlinkedToo || linked.has(doc.id)) && doc.kind !== 'pull' && !doc.missing)
  if (!eligible.length) return
  let stop = false
  for (const part of chunked(eligible, 4)) {
    if (stop) break
    await Promise.all(
      part.map(async (doc) => {
        try {
          const values = await provider.issueFieldValues!(String(conn.accountId), String(doc.repo), Number(doc.number))
          await payload.update({ collection: COLLECTIONS.items as never, id: doc.id, data: { fieldValues: values } as never, depth: 0 })
          doc.fieldValues = values
        } catch (e) {
          if (e instanceof ProviderError && (ACCOUNT_LEVEL.has(e.kind) || e.kind === 'forbidden')) stop = true
          // Kept as last read; the next pass tries again.
        }
      }),
    )
  }
}
