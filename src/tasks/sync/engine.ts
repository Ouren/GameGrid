/**
 * The sync engine, read mode (docs/contracts/tasks-t2.md §4). It owns the mirror (`remote-items`),
 * the links (`task-links`) and the connections' cursors, and applies remote values to linked tasks:
 * the remote wins on title, description, open/closed and mapped assignees (§4.1). Every write runs
 * in a transaction through the local API, so the task hooks (validation, change log) still run; the
 * engine's own writes carry `ggSync` so the read-mode locks (§4.2) let them through. Nothing is
 * deleted silently (§4.4): remote deletions only mark links missing. Server only.
 */
import type { Payload, PayloadRequest } from 'payload'

import { chunked, inTransaction } from '../../model/tx'
import { writeTaskEvents } from '../events'
import { parseIssueRef } from '../refs'
import { bodyToDoc, taskTitleFromRemote } from '../remoteText'
import { idOf, idsOf } from '../validate'
import { ProviderError } from '../providers/types'
import type { BrokerAccount, RemoteItemData, RepoCursor, TaskProvider } from '../providers/types'

type Doc = Record<string, unknown> & { id: number }

export const COLLECTIONS = { connections: 'task-connections', items: 'remote-items', links: 'task-links' } as const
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

export interface ConnectionRepo {
  fullName: string
  repoId: number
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

/** Context for writes the engine makes on behalf of the remote. */
const remoteCtx = (profileId?: number | null, keepOld = false) => ({
  ggSync: true,
  ggSource: 'github',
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
 *    login map are kept (they have no GitHub side to disagree with).
 */
export function targetFields(item: Record<string, unknown>, task: Record<string, unknown> | null, loginMap: LoginMapEntry[]): SyncedFields {
  const status = item.state === 'closed' ? 'done' : !task || task.status === 'done' ? 'todo' : String(task.status)
  const byLogin = new Map(loginMap.map((e) => [String(e.login).toLowerCase(), Number(e.profile)]))
  const mapped = new Set(loginMap.map((e) => Number(e.profile)))
  const keep = idsOf(task?.assignees).filter((p) => !mapped.has(p))
  const remote = (Array.isArray(item.assignees) ? (item.assignees as string[]) : []).map((l) => byLogin.get(String(l).toLowerCase())).filter((p): p is number => p !== undefined)
  const assignees = [...new Set([...keep, ...remote])].slice(0, 20)
  return {
    title: taskTitleFromRemote(String(item.title ?? ''), Number(item.number)),
    description: bodyToDoc(String(item.bodyMarkdown ?? '')),
    status,
    assignees,
  }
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

// ---- the mirror ------------------------------------------------------------------------------------------

/** Writes items into the mirror (insert or update by remoteId, then by repo and number). Returns their docs. */
export async function upsertItems(payload: Payload, req: PayloadRequest, connectionId: number, items: RemoteItemData[], at: string): Promise<Doc[]> {
  const out: Doc[] = []
  for (const part of chunked(items, 100)) {
    const ids = part.map((i) => i.remoteId)
    const existing = await find(payload, COLLECTIONS.items, { and: [{ connection: { equals: connectionId } }, { remoteId: { in: ids } }] }, req)
    const byRemote = new Map(existing.map((d) => [String(d.remoteId), d]))
    for (const item of part) {
      const data = { connection: connectionId, ...item, missing: false, lastSeenAt: at }
      let doc = byRemote.get(item.remoteId)
      if (!doc) doc = await one(payload, COLLECTIONS.items, { and: [{ connection: { equals: connectionId } }, { repo: { equals: item.repo } }, { number: { equals: item.number } }] }, req)
      const saved = doc
        ? await payload.update({ collection: COLLECTIONS.items as never, id: doc.id, data: data as never, req, depth: 0 })
        : await payload.create({ collection: COLLECTIONS.items as never, data: data as never, req, depth: 0 })
      out.push(saved as unknown as Doc)
    }
  }
  return out
}

/** Applies mirror items to the tasks linked to them. Returns how many tasks changed. */
async function applyToLinked(payload: Payload, req: PayloadRequest, conn: Doc, items: Doc[], at: string): Promise<number> {
  if (!items.length) return 0
  const links = await find(payload, COLLECTIONS.links, { remoteItem: { in: items.map((i) => i.id) } }, req)
  const itemById = new Map(items.map((i) => [i.id, i]))
  let changed = 0
  for (const link of links) {
    const item = itemById.get(idOf(link.remoteItem) as number)
    const task = (await one(payload, 'tasks', { id: { equals: idOf(link.task) } }, req)) as Doc | undefined
    if (!item || !task) continue
    const target = targetFields(item, task, loginMapOf(conn))
    const changes = diffSynced(task, target)
    if (changes.length) {
      await withContext(req, remoteCtx(), () => payload.update({ collection: 'tasks', id: task.id, data: patchOf(changes) as never, req, depth: 0 }))
      changed++
    }
    await payload.update({ collection: COLLECTIONS.links as never, id: link.id, data: { base: target, syncState: 'linked', lastSyncedAt: at, lastError: null } as never, req, depth: 0 })
  }
  return changed
}

// ---- one sync pass ---------------------------------------------------------------------------------------

export interface SyncResult {
  state: 'idle' | 'needs-signin' | 'paused' | 'error'
  items: number
  tasksChanged: number
  more: boolean
  error?: string
}

const repoFromMovedPath = (path: string | undefined): string | null => {
  const m = /^\/repos\/([A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100})(?:[/?].*)?$/.exec(path ?? '')
  return m ? m[1] : null
}

/**
 * One pass over a connection: check the account, then each repo's change feed into the mirror and
 * onto linked tasks. Each repo's page is one transaction, and the cursor moves in that same
 * transaction. Provider errors come back as a state; anything unexpected is thrown.
 */
export async function syncConnection(deps: EngineDeps, connectionId: number): Promise<SyncResult> {
  const { payload, provider } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  const setConn = (data: Record<string, unknown>) => payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: data as never, depth: 0 })

  // The account: signed in, and the same GitHub user as when connected (§2).
  if (deps.accounts) {
    const account = (await deps.accounts()).find((a) => a.accountId === conn.accountId)
    if (!account || account.state !== 'signed-in') {
      await setConn({ state: 'needs-signin', lastError: 'unauthorized' })
      return { state: 'needs-signin', items: 0, tasksChanged: 0, more: false, error: 'unauthorized' }
    }
    if (account.userId !== undefined) {
      if (conn.accountUserId == null) await setConn({ accountUserId: account.userId })
      else if (Number(conn.accountUserId) !== account.userId) {
        await setConn({ state: 'paused', lastError: 'account-changed' })
        return { state: 'paused', items: 0, tasksChanged: 0, more: false, error: 'account-changed' }
      }
    }
  }

  let items = 0
  let tasksChanged = 0
  let more = false
  const cursors = { ...cursorOf(conn) }
  await setConn({ state: 'polling' })
  try {
    for (const repo of reposOf(conn)) {
      let page
      try {
        page = await provider.changes(String(conn.accountId), repo.fullName, cursors[repo.fullName] ?? {})
      } catch (e) {
        if (e instanceof ProviderError && e.kind === 'not_found') {
          // A renamed repo answers with a redirect on /repos/{o}/{r}: follow the rename, record it.
          const r = await provider.resolveRepo(String(conn.accountId), repo.fullName)
          const renamed = 'movedTo' in r ? repoFromMovedPath(r.movedTo) : 'repo' in r && r.repo.fullName !== repo.fullName ? r.repo.fullName : null
          if (renamed) {
            await renameRepo(payload, conn, repo.fullName, renamed)
            if (cursors[repo.fullName]) {
              cursors[renamed] = cursors[repo.fullName]
              delete cursors[repo.fullName]
            }
            continue
          }
        }
        throw e
      }
      if (page.notModified) continue
      const at = now().toISOString()
      await inTransaction(payload, async (req) => {
        const docs = await upsertItems(payload, req, conn.id, page.items, at)
        tasksChanged += await applyToLinked(payload, req, conn, docs, at)
        cursors[repo.fullName] = page.cursor
        await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { cursor: cursors } as never, req, depth: 0 })
      })
      items += page.items.length
      more ||= page.more
    }
    await setConn({ state: 'idle', lastPolledAt: now().toISOString(), lastError: null })
    return { state: 'idle', items, tasksChanged, more }
  } catch (e) {
    const kind = e instanceof ProviderError ? e.kind : 'network'
    const state = kind === 'unauthorized' || kind === 'not_configured' ? 'needs-signin' : 'error'
    await setConn({ state, lastError: kind })
    if (e instanceof ProviderError) return { state, items, tasksChanged, more, error: kind }
    throw e
  }
}

/** A repo was renamed on the remote: update the connection and the mirror rows, in one transaction. */
async function renameRepo(payload: Payload, conn: Doc, from: string, to: string): Promise<void> {
  await inTransaction(payload, async (req) => {
    const repos = reposOf(conn).map((r) => (r.fullName === from ? { ...r, fullName: to } : r))
    const cursors = cursorOf(conn)
    const moved = { ...cursors, [to]: cursors[from] ?? {} }
    delete moved[from]
    await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { repos, cursor: moved } as never, req, depth: 0 })
    await payload.update({ collection: COLLECTIONS.items as never, where: { and: [{ connection: { equals: conn.id } }, { repo: { equals: from } }] } as never, data: { repo: to } as never, req, depth: 0 })
    conn.repos = repos
    conn.cursor = moved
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
  const ref = parseIssueRef(input.ref, reposOf(conn).map((r) => r.fullName))
  if ('error' in ref) throw new SyncError(ref.error)

  let stored = await one(payload, COLLECTIONS.items, { and: [{ connection: { equals: conn.id } }, { repo: { equals: ref.repo } }, { number: { equals: ref.number } }] })
  let fetched: RemoteItemData | undefined
  if (!stored || stored.missing) {
    const got = await provider.get(String(conn.accountId), ref.repo, ref.number)
    if ('missing' in got) throw new SyncError(`No issue #${ref.number} in ${ref.repo}.`, 404)
    fetched = got.item
    if (stored?.missing) stored = undefined
  }
  if (stored && (await one(payload, COLLECTIONS.links, { remoteItem: { equals: stored.id } }))) throw new SyncError('That issue is already linked to another task.', 409)
  const source = (fetched ?? stored) as Doc
  const target = targetFields(source, task, loginMapOf(conn))
  const changes = diffSynced(task, target)
  const summary = { repo: String(source.repo), number: Number(source.number), title: String(source.title), url: String(source.url), kind: String(source.kind), state: String(source.state) }
  if (input.dryRun) return { linked: false, changes, item: summary }

  const at = now().toISOString()
  await inTransaction(payload, async (req) => {
    const doc = fetched ? (await upsertItems(payload, req, conn.id, [fetched], at))[0] : (stored as Doc)
    await payload.create({ collection: COLLECTIONS.links as never, data: { task: task.id, connection: conn.id, remoteItem: doc.id, base: target, syncState: 'linked', linkedAt: at, lastSyncedAt: at } as never, req, depth: 0 })
    if (changes.length) {
      await withContext(req, remoteCtx(input.profileId, true), () => payload.update({ collection: 'tasks', id: task.id, data: patchOf(changes) as never, req, depth: 0 }))
    }
    await withContext(req, { ggSource: 'github', ...(input.profileId != null ? { ggProfileId: input.profileId } : {}) }, () =>
      writeTaskEvents(payload, req, task, [{ field: 'link', from: null, to: { repo: summary.repo, number: summary.number } }]),
    )
  })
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
    if (task) {
      await withContext(req, profileId != null ? { ggProfileId: profileId } : {}, () =>
        writeTaskEvents(payload, req, task, [{ field: 'unlink', from: item ? { repo: item.repo, number: item.number } : null, to: null }]),
      )
    }
  })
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
}

/** Mirror items an import would bring in: issues only, not missing, not linked, matching the filter, by number. */
async function importCandidates(payload: Payload, conn: Doc, filter: ImportFilter): Promise<{ items: Doc[]; skippedLinked: number }> {
  const and: Record<string, unknown>[] = [{ connection: { equals: conn.id } }, { kind: { equals: 'issue' } }, { missing: { not_equals: true } }]
  if (filter.repo) and.push({ repo: { equals: filter.repo } })
  if (filter.state && filter.state !== 'all') and.push({ state: { equals: filter.state } })
  if (filter.milestone) and.push({ milestone: { equals: filter.milestone } })
  const all = (await payload.find({ collection: COLLECTIONS.items as never, where: { and } as never, sort: 'number', limit: 0, pagination: false, depth: 0 })).docs as unknown as Doc[]
  const wanted = (filter.labels ?? []).map((l) => l.toLowerCase())
  const matching = wanted.length ? all.filter((i) => wanted.every((w) => (Array.isArray(i.labels) ? (i.labels as string[]) : []).some((l) => l.toLowerCase() === w))) : all
  const linked = new Set<number>()
  for (const part of chunked(matching.map((i) => i.id), 400)) {
    for (const l of await find(payload, COLLECTIONS.links, { remoteItem: { in: part } })) linked.add(idOf(l.remoteItem) as number)
  }
  return { items: matching.filter((i) => !linked.has(i.id)), skippedLinked: linked.size }
}

/** Import (§4.5): dry-run gives the count and the first titles; the real run creates tasks and links. */
export async function importItems(deps: EngineDeps, connectionId: number, filter: ImportFilter, dryRun: boolean, profileId?: number | null): Promise<ImportResult> {
  const { payload } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  if (filter.repo && !reposOf(conn).some((r) => r.fullName === filter.repo)) throw new SyncError('That repo is not connected to this project.')
  const { items, skippedLinked } = await importCandidates(payload, conn, filter)
  const chosen = items.slice(0, IMPORT_MAX)
  const result: ImportResult = {
    count: chosen.length,
    skippedLinked,
    capped: items.length > IMPORT_MAX,
    first: chosen.slice(0, IMPORT_PREVIEW).map((i) => ({ repo: String(i.repo), number: Number(i.number), title: taskTitleFromRemote(String(i.title), Number(i.number)) })),
  }
  if (dryRun) return result
  let created = 0
  for (const part of chunked(chosen, 50)) {
    const at = now().toISOString()
    await inTransaction(payload, async (req) => {
      for (const item of part) {
        const target = targetFields(item, null, loginMapOf(conn))
        const task = (await withContext(req, remoteCtx(profileId), () =>
          payload.create({ collection: 'tasks', data: { project: idOf(conn.project), ...target, priority: 'none' } as never, req, depth: 0 }),
        )) as unknown as Doc
        await payload.create({ collection: COLLECTIONS.links as never, data: { task: task.id, connection: conn.id, remoteItem: item.id, base: target, syncState: 'linked', linkedAt: at, lastSyncedAt: at } as never, req, depth: 0 })
        created++
      }
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return { ...result, created }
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
  let unlinked = 0
  for (const part of chunked(items.map((i) => i.id), 400)) {
    for (const link of await find(payload, COLLECTIONS.links, { remoteItem: { in: part } }, req)) {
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
  return inTransaction(payload, async (req) => {
    const unlinked = await dropLinksAndMirror(payload, req, conn, null, profileId)
    await payload.delete({ collection: COLLECTIONS.connections as never, id: conn.id, req })
    return { unlinked }
  })
}

/** Sets a connection's repos. Removed repos are unlinked and their mirror rows deleted (§4.4). */
export async function setRepos(payload: Payload, connectionId: number, repos: ConnectionRepo[], profileId?: number | null): Promise<{ unlinked: number }> {
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  if (repos.length > 20) throw new SyncError('A project can connect at most 20 repos.')
  const keep = new Set(repos.map((r) => r.fullName))
  return inTransaction(payload, async (req) => {
    let unlinked = 0
    for (const old of reposOf(conn)) if (!keep.has(old.fullName)) unlinked += await dropLinksAndMirror(payload, req, conn, old.fullName, profileId)
    const cursors = Object.fromEntries(Object.entries(cursorOf(conn)).filter(([k]) => keep.has(k)))
    await payload.update({ collection: COLLECTIONS.connections as never, id: conn.id, data: { repos, cursor: cursors } as never, req, depth: 0 })
    return { unlinked }
  })
}

/**
 * The daily reconcile (§4.3): linked items not seen for 7 days get one GET each. A 404, 410 or a
 * move marks the item missing and its link `remote-missing`: the task is kept (§4.4).
 */
export async function reconcile(deps: EngineDeps, connectionId: number, max = RECONCILE_MAX_PER_PASS): Promise<{ checked: number; missing: number }> {
  const { payload, provider } = deps
  const now = deps.now ?? (() => new Date())
  const conn = await one(payload, COLLECTIONS.connections, { id: { equals: connectionId } })
  if (!conn) throw new SyncError('no such connection', 404)
  const stale = new Date(now().getTime() - RECONCILE_STALE_DAYS * 86_400_000).toISOString()
  const links = await find(payload, COLLECTIONS.links, { connection: { equals: conn.id } })
  const items = links.length ? await find(payload, COLLECTIONS.items, { and: [{ id: { in: links.map((l) => idOf(l.remoteItem)) } }, { lastSeenAt: { less_than: stale } }] }) : []
  let missing = 0
  let checked = 0
  for (const item of items.slice(0, max)) {
    checked++
    const got = await provider.get(String(conn.accountId), String(item.repo), Number(item.number))
    const at = now().toISOString()
    await inTransaction(payload, async (req) => {
      if ('item' in got) {
        const docs = await upsertItems(payload, req, conn.id, [got.item], at)
        await applyToLinked(payload, req, conn, docs, at)
      } else {
        missing++
        await payload.update({ collection: COLLECTIONS.items as never, id: item.id, data: { missing: true, lastSeenAt: at } as never, req, depth: 0 })
        await payload.update({ collection: COLLECTIONS.links as never, where: { remoteItem: { equals: item.id } } as never, data: { syncState: 'remote-missing', lastError: got.reason } as never, req, depth: 0 })
      }
    })
  }
  return { checked, missing }
}

/** Connections of a project. */
export const connectionsOf = (payload: Payload, project: number) => find(payload, COLLECTIONS.connections, { project: { equals: project } })
