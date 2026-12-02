/**
 * The T2 routes (docs/contracts/tasks-t2.md §7), all under /runtime: connections, the repo picker,
 * Sync now, the mirror search, import, link and unlink, and a task's GitHub view. Writes check the
 * origin. Remote text leaves here only as the safe document (§6) or as cleaned plain text. Server only.
 */
import { sql } from '@payloadcms/db-sqlite'
import { ValidationError, type Payload } from 'payload'

import { rowReader } from '../lib/pagedRows'
import { getCurrentProfile, IN_USE } from '../profiles'
import { assertSameOrigin } from '../runtime/http'
import { HttpError, json, queryError, readBody } from '../runtime/jsonRoute'
import { mirrorBodyDoc } from './markdownBody'
import { ProviderError } from './providers/types'
import { isRepoName } from './refs'
import { cleanOneLine } from './remoteText'
import { COLLECTIONS, SyncError, connectionsOf, disconnect, fieldReadError, foldLabel, importItems, linkTask, readFieldDefs, refreshItem, reposOf, setRepos, syncConnection, unlinkTask } from './sync/engine'
import type { ConnectionRepo, ImportFilter } from './sync/engine'
import { commitsForTask, pullsForTask } from './sync/links'
import { getTaskSyncRuntime } from './sync/runtime'
import { forgetLogins } from './sync/forget'
import { inTransaction } from '../model/tx'
import { MILESTONE_FIELDS, type MilestoneField } from './sync/milestoneEntries'
import { resolveMilestone } from './sync/milestones'
import { contextFor, customToSend, optionsOf, shownLocal, stepName, SYNC_FIELDS, wrongTypeOf, type SyncField } from './sync/hybrid'
import type { HeldWhy, TaskSyncView } from './sync/screenTypes'
import { grantAdded, resolveConflict, revokeFor, sendTask, setEdits, syncView, writability, type WriteDeps } from './sync/writes'
import type { AssignableAnswer } from './sync/screenTypes'

type Doc = Record<string, unknown> & { id: number }

const ID = /^[1-9]\d{0,14}$/
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const query = (req: Request) => new URL(req.url).searchParams
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The sync pieces, or a 503 when this build has none (before step S4, or GitHub not set up). */
function runtime() {
  const rt = getTaskSyncRuntime()
  if (!rt) throw new HttpError('GitHub is not set up in this copy of GameGrid.', 503)
  return rt
}

/** Unique indexes two racing requests can hit: the first one won (review nit). */
const RACE_409: Record<string, string> = {
  [COLLECTIONS.connections]: 'This project already has a GitHub connection.',
  [COLLECTIONS.links]: 'That task or issue is already linked.',
}

function raceMessage(e: unknown): string | null {
  if (!(e instanceof ValidationError)) return null
  const data = (e as { data?: { collection?: string; errors?: { message?: string }[] } }).data
  const unique = (data?.errors ?? []).some((x) => /unique/i.test(String(x.message ?? '')))
  return unique && data?.collection ? (RACE_409[data.collection] ?? null) : null
}

/** Engine and provider errors as HTTP errors with safe messages. */
async function guard(run: () => Promise<Response>): Promise<Response> {
  return queryError('task-sync', async () => {
    try {
      return await run()
    } catch (e) {
      if (e instanceof SyncError) throw new HttpError(e.message, e.status)
      if (e instanceof ProviderError) {
        if (e.kind === 'unauthorized' || e.kind === 'not_configured') throw new HttpError('Sign in to GitHub again.', 409)
        if (e.kind === 'rate_limited') throw new HttpError('GitHub asked us to wait. Try again in a minute.', 429)
        if (e.kind === 'not_found') throw new HttpError('GitHub has no such repo or issue, or it has moved.', 404)
        throw new HttpError('GitHub could not be reached or answered oddly. Try again later.', 502)
      }
      const race = raceMessage(e)
      if (race) throw new HttpError(race, 409)
      throw e
    }
  })
}

const idParam = (raw: string, what: string) => {
  if (!ID.test(raw)) throw new HttpError(`no such ${what}`, 404)
  return Number(raw)
}

async function connection(payload: Payload, id: number): Promise<Doc> {
  const doc = (await payload.find({ collection: COLLECTIONS.connections as never, where: { id: { equals: id } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
  if (!doc) throw new HttpError('no such connection', 404)
  return doc
}

/** What a connection looks like to the browser: no cursor internals, and its edits as main has them now. */
async function connectionOut(c: Doc) {
  const { edits, repos } = await writability(getTaskSyncRuntime()?.writer, c)
  return { ...connectionRow(c), repos, edits }
}
const connectionRow = (c: Doc) => ({
  id: c.id,
  project: c.project,
  provider: c.provider,
  accountId: c.accountId,
  mode: c.mode,
  pollSec: c.pollSec,
  loginMap: c.loginMap ?? [],
  state: c.state,
  lastPolledAt: c.lastPolledAt ?? null,
  lastError: c.lastError ?? null,
  fieldsError: fieldReadError(c),
})

function parseRepos(v: unknown): ConnectionRepo[] {
  if (!Array.isArray(v) || v.length > 20) throw new HttpError('repos must be a list of at most 20 { fullName, repoId }')
  const out: ConnectionRepo[] = []
  for (const r of v) {
    if (!isObj(r) || typeof r.fullName !== 'string' || !isRepoName(r.fullName) || !Number.isInteger(r.repoId) || (r.repoId as number) < 1) throw new HttpError('each repo needs fullName (owner/name) and repoId')
    if (!out.some((x) => x.fullName.toLowerCase() === (r.fullName as string).toLowerCase())) out.push({ fullName: r.fullName, repoId: r.repoId as number })
  }
  return out
}

async function parseLoginMap(payload: Payload, v: unknown): Promise<{ login: string; profile: number }[]> {
  if (!Array.isArray(v) || v.length > 100) throw new HttpError('loginMap must be a list of at most 100 { login, profile }')
  const out: { login: string; profile: number }[] = []
  for (const e of v) {
    if (!isObj(e) || typeof e.login !== 'string' || !LOGIN.test(e.login) || !Number.isInteger(e.profile)) throw new HttpError('each loginMap entry needs a GitHub login and a profile id')
    if (!out.some((x) => x.login.toLowerCase() === (e.login as string).toLowerCase())) out.push({ login: e.login, profile: e.profile as number })
  }
  if (out.length) {
    const found = await payload.find({ collection: 'profiles', where: { and: [{ id: { in: out.map((e) => e.profile) } }, IN_USE] }, limit: 0, pagination: false, depth: 0 })
    if (new Set(found.docs.map((d) => Number(d.id))).size !== new Set(out.map((e) => e.profile)).size) throw new HttpError('a profile in loginMap does not exist')
  }
  return out
}

const profileId = async (payload: Payload, req: Request) => Number((await getCurrentProfile(req, payload)).id)

// ---- connections -------------------------------------------------------------------------------------

/** GET /runtime/task-connections?project= */
export function handleListConnections(payload: Payload, req: Request): Promise<Response> {
  return guard(async () => {
    const project = idParam(query(req).get('project') ?? '', 'project')
    return json({ connections: await Promise.all((await connectionsOf(payload, project)).map(connectionOut)) })
  })
}

/** POST /runtime/task-connections { project, accountId, repos } */
export function handleCreateConnection(payload: Payload, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const body = await readBody(req)
    if (!isObj(body)) throw new HttpError('expected { project, accountId, repos }')
    const project = Number(body.project)
    if (!Number.isInteger(project) || project < 1) throw new HttpError('project must be a project id')
    if (!(await payload.find({ collection: 'projects', where: { id: { equals: project } }, limit: 1, depth: 0 })).docs.length) throw new HttpError('no such project', 404)
    if (typeof body.accountId !== 'string' || !body.accountId) throw new HttpError('accountId is required')
    const account = (await runtime().accounts()).find((a) => a.accountId === body.accountId)
    if (!account) throw new HttpError('no such GitHub account', 404)
    if (account.state !== 'signed-in') throw new HttpError('Sign in to GitHub first.', 409)
    const repos = parseRepos(body.repos ?? [])
    if ((await connectionsOf(payload, project)).length) throw new HttpError('This project is already connected to GitHub.', 409)
    const created = (await payload.create({
      collection: COLLECTIONS.connections as never,
      data: { project, provider: 'github', accountId: account.accountId, ...(account.userId !== undefined ? { accountUserId: account.userId } : {}), repos } as never,
      depth: 0,
    })) as unknown as Doc
    return json({ connection: await connectionOut(created) }, 201)
  })
}

/** PATCH /runtime/task-connections/:id { repos?, pollSec?, loginMap? } */
export function handleUpdateConnection(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'connection')
    await connection(payload, id)
    const body = await readBody(req)
    if (!isObj(body)) throw new HttpError('expected { repos?, pollSec?, loginMap?, edits?, allowRepo? }')
    const data: Record<string, unknown> = {}
    if (body.pollSec !== undefined) {
      if (!Number.isInteger(body.pollSec) || (body.pollSec as number) < 60 || (body.pollSec as number) > 86_400) throw new HttpError('pollSec must be 60 to 86400 seconds')
      data.pollSec = body.pollSec
    }
    if (body.loginMap !== undefined) data.loginMap = await parseLoginMap(payload, body.loginMap)
    let unlinked = 0
    let grants: { granted: boolean } | undefined
    if (body.repos !== undefined) {
      const before = await connection(payload, id)
      const had = new Map(reposOf(before).map((r) => [r.repoId, r]))
      const twoWay = before.mode === 'two-way'
      // A repo added while edits are on has no grant yet: it is marked so until main grants it.
      const next = parseRepos(body.repos).map((r) => (!had.has(r.repoId) ? (twoWay ? { ...r, noGrant: true as const } : r) : had.get(r.repoId)!.noGrant ? { ...r, noGrant: true as const } : r))
      unlinked = (await setRepos(payload, id, next, await profileId(payload, req))).unlinked
      // Repos removed: main's grant for them goes too, unless another connection with edits on uses them.
      const kept = new Set(next.map((r) => r.repoId))
      if (getTaskSyncRuntime()?.writer) await revokeFor(writeDeps(payload), before, reposOf(before).map((r) => r.repoId).filter((r) => !kept.has(r)))
      // Then main's grant window for the added ones (it waits for the person).
      const added = next.filter((r) => !had.has(r.repoId)).map((r) => r.repoId)
      if (twoWay && added.length && getTaskSyncRuntime()?.writer) grants = await grantAdded(writeDeps(payload), id, added)
    }
    // "Allow edits for this repo": main's grant window for one repo it holds no grant for (added while edits were
    // on, or lost at a sign-out).
    if (body.allowRepo !== undefined) {
      if (!Number.isInteger(body.allowRepo)) throw new HttpError('allowRepo is a repo id')
      const conn = await connection(payload, id)
      if (!(await writability(getTaskSyncRuntime()?.writer, conn)).repos.some((r) => r.repoId === body.allowRepo && r.noGrant)) throw new HttpError('That repo is not waiting for a grant.', 409)
      grants = await grantAdded(writeDeps(payload), id, [body.allowRepo as number])
    }
    let edits: { on: boolean; granted?: boolean } | undefined
    if (body.edits !== undefined) {
      if (typeof body.edits !== 'boolean') throw new HttpError('edits must be true or false')
      // Turning on opens main's grant window and waits for the person.
      edits = await setEdits(writeDeps(payload), id, body.edits)
    }
    if (Object.keys(data).length)
      await inTransaction(payload, async (req) => {
        if (data.loginMap) {
          // A login no longer matched, or matched to someone else: what the links last agreed on forgets it, so
          // the change of match never looks as if the task had taken that person off.
          const was = ((await payload.findByID({ collection: COLLECTIONS.connections as never, id, depth: 0, req })) as unknown as Doc).loginMap
          const now = new Map((data.loginMap as { login: string; profile: number }[]).map((e) => [e.login.toLowerCase(), Number(e.profile)]))
          const changed = (Array.isArray(was) ? (was as { login: string; profile: number }[]) : []).filter((e) => now.get(String(e.login).toLowerCase()) !== Number(e.profile))
          if (changed.length) await forgetLogins(payload, req, id, changed.map((e) => String(e.login)))
        }
        await payload.update({ collection: COLLECTIONS.connections as never, id, data: data as never, depth: 0, req })
      })
    return json({ connection: await connectionOut(await connection(payload, id)), unlinked, ...(edits ? { edits } : {}), ...(grants ? { addedGranted: grants.granted } : {}) })
  })
}

/** DELETE /runtime/task-connections/:id — disconnect (§4.4). */
export function handleDeleteConnection(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'connection')
    const conn = await connection(payload, id)
    // Disconnecting takes main's grant for its repos too, unless another connection with edits on uses them.
    if (getTaskSyncRuntime()?.writer) await revokeFor(writeDeps(payload), conn, reposOf(conn).map((r) => r.repoId))
    return json(await disconnect(payload, id, await profileId(payload, req)))
  })
}

/**
 * For a GET that calls GitHub: only this app's own pages may ask. A browser sends no Origin on a
 * same-origin GET, but it does send Sec-Fetch-Site (Chromium, so Electron, sends it to localhost).
 * Anything else, a cross-site <img> or fetch, or a request with neither header, is refused: such a
 * request could not read the answer, but it could spend the shared GitHub budget (review finding 4).
 */
function assertOwnPage(req: Request): Response | null {
  if (req.headers.get('sec-fetch-site') === 'same-origin') return null
  return assertSameOrigin(req)
}

/** GET /runtime/task-connections/repos?account= — the repo picker. */
export function handleListRepos(_payload: Payload, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertOwnPage(req)
    if (refused) return refused
    const accountId = query(req).get('account') ?? ''
    if (!accountId) throw new HttpError('account is required')
    if (!(await runtime().accounts()).some((a) => a.accountId === accountId)) throw new HttpError('no such GitHub account', 404)
    return json({ repos: await runtime().provider.listRepos(accountId) })
  })
}

/** POST /runtime/task-connections/:id/sync — Sync now. */
export function handleSyncNow(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'connection')
    await connection(payload, id)
    const rt = runtime()
    const result = rt.scheduler ? await rt.scheduler.syncNow(id) : await syncConnection({ payload, provider: rt.provider, accounts: rt.accounts }, id, { forceFields: true })
    return json({ result: result ?? null, connection: await connectionOut(await connection(payload, id)) })
  })
}

// ---- the mirror: search and import --------------------------------------------------------------------

export const ITEMS_MAX_LIMIT = 100

const parseLabels = (raw: string | null): string[] => {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown
    return Array.isArray(v) ? v.map((l) => cleanOneLine(String(l), 50)).filter(Boolean) : []
  } catch {
    return []
  }
}

/** GET /runtime/task-connections/:id/items?q=&state=&kind=&label=&cursor=&limit= — newest first. */
export function handleSearchItems(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const id = idParam(rawId, 'connection')
    await connection(payload, id)
    const q = query(req)
    const limit = Number(q.get('limit') ?? '30')
    if (!Number.isInteger(limit) || limit < 1 || limit > ITEMS_MAX_LIMIT) throw new HttpError(`limit must be 1 to ${ITEMS_MAX_LIMIT}`)
    const state = q.get('state')
    if (state && !['open', 'closed'].includes(state)) throw new HttpError('state must be open or closed')
    const kind = q.get('kind')
    if (kind && !['issue', 'pull'].includes(kind)) throw new HttpError('kind must be issue or pull')
    const cursor = q.get('cursor')
    if (cursor && !ID.test(cursor)) throw new HttpError('cursor is not valid')
    const text = (q.get('q') ?? '').trim().slice(0, 200)
    const label = foldLabel((q.get('label') ?? '').slice(0, 50))
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    const number = /^#?(\d{1,9})$/.exec(text)
    const rows = await rowReader(payload).all<{ id: number; repo: string; number: number; title: string | null; state: string; kind: string; labels: string | null; milestone: string | null; url: string; missing: number | null; task_id: number | null }>(
      sql`SELECT i.id, i.repo, i.number, i.title, i.state, i.kind, i.labels, i.milestone, i.url, i.missing, l.task_id
          FROM remote_items i LEFT JOIN task_links l ON l.remote_item_id = i.id
          WHERE i.connection_id = ${id}
            ${state ? sql`AND i.state = ${state}` : sql``}
            ${kind ? sql`AND i.kind = ${kind}` : sql``}
            ${cursor ? sql`AND i.id < ${Number(cursor)}` : sql``}
            ${text ? (number ? sql`AND (i.number = ${Number(number[1])} OR i.title LIKE ${like} ESCAPE '\\')` : sql`AND i.title LIKE ${like} ESCAPE '\\'`) : sql``}
            ${label ? sql`AND EXISTS (SELECT 1 FROM json_each(i.labels) WHERE lower(value) = ${label})` : sql``}
          ORDER BY i.id DESC LIMIT ${limit + 1}`,
    )
    const more = rows.length > limit
    const shown = rows.slice(0, limit)
    return json({
      rows: shown.map((r) => ({
        id: r.id,
        repo: r.repo,
        number: r.number,
        title: cleanOneLine(r.title ?? '', 256),
        state: r.state,
        kind: r.kind,
        labels: parseLabels(r.labels),
        milestone: r.milestone ? cleanOneLine(r.milestone, 120) : null,
        url: r.url,
        missing: Boolean(r.missing),
        linkedTask: r.task_id,
      })),
      nextCursor: more ? String(shown[shown.length - 1].id) : null,
    })
  })
}

function parseImportFilter(v: unknown): ImportFilter {
  if (v === undefined) return {}
  if (!isObj(v)) throw new HttpError('filter must be an object')
  const f: ImportFilter = {}
  if (v.repo !== undefined) {
    if (typeof v.repo !== 'string' || !isRepoName(v.repo)) throw new HttpError('filter.repo must be owner/name')
    f.repo = v.repo
  }
  if (v.state !== undefined) {
    if (!['open', 'closed', 'all'].includes(v.state as string)) throw new HttpError('filter.state must be open, closed or all')
    f.state = v.state as ImportFilter['state']
  }
  if (v.labels !== undefined) {
    if (!Array.isArray(v.labels) || v.labels.length > 10 || v.labels.some((l) => typeof l !== 'string' || !l || l.length > 50)) throw new HttpError('filter.labels must be up to 10 label names')
    f.labels = v.labels as string[]
  }
  if (v.milestone !== undefined) {
    if (typeof v.milestone !== 'string' || !v.milestone || v.milestone.length > 120) throw new HttpError('filter.milestone must be a milestone title')
    f.milestone = v.milestone
  }
  return f
}

/** POST /runtime/task-connections/:id/import { filter, dryRun } — reads the mirror only, no network. */
export function handleImport(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'connection')
    const body = await readBody(req)
    if (!isObj(body) || typeof body.dryRun !== 'boolean') throw new HttpError('expected { filter, dryRun: true | false }')
    const provider = getTaskSyncRuntime()?.provider ?? (null as never)
    return json(await importItems({ payload, provider }, id, parseImportFilter(body.filter), body.dryRun, await profileId(payload, req)))
  })
}

// ---- a task's link ---------------------------------------------------------------------------------------

/** POST /runtime/tasks/:id/link { connection, ref, dryRun } */
export function handleLink(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = await readBody(req)
    if (!isObj(body) || typeof body.ref !== 'string' || !Number.isInteger(body.connection) || typeof body.dryRun !== 'boolean') {
      throw new HttpError('expected { connection, ref, dryRun: true | false }')
    }
    const rt = runtime()
    return json(
      await linkTask(
        { payload, provider: rt.provider, accounts: rt.accounts },
        { taskId, connectionId: body.connection as number, ref: body.ref.slice(0, 300), dryRun: body.dryRun, profileId: await profileId(payload, req) },
      ),
    )
  })
}

/** POST /runtime/tasks/:id/unlink */
export function handleUnlink(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    return json(await unlinkTask(payload, idParam(rawId, 'task'), await profileId(payload, req)))
  })
}

/** GET /runtime/tasks/:id/github — the link, the remote item (body as a safe document), PRs and commits. */
export function handleTaskGithub(payload: Payload, rawId: string): Promise<Response> {
  return guard(async () => {
    const taskId = idParam(rawId, 'task')
    const task = (await payload.find({ collection: 'tasks', where: { id: { equals: taskId } }, limit: 1, depth: 0 })).docs[0]
    if (!task) throw new HttpError('no such task', 404)
    const link = (await payload.find({ collection: COLLECTIONS.links as never, where: { task: { equals: taskId } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
    const commits = await commitsForTask(payload, taskId)
    if (!link) {
      const writes = await createView(payload, task as unknown as Doc)
      return json({ link: null, item: null, pulls: [], commits, willClose: [], sync: writes ? await createSyncView(payload, task as unknown as Doc, writes) : null })
    }
    const item = (await payload.findByID({ collection: COLLECTIONS.items as never, id: Number(link.remoteItem), depth: 0 }).catch(() => null)) as unknown as Doc | null
    const pulls = await pullsForTask(payload, taskId)
    const list = (v: unknown, max: number) => (Array.isArray(v) ? v.map((x) => cleanOneLine(String(x), max)).filter(Boolean) : [])
    return json({
      link: { syncState: link.syncState, linkedAt: link.linkedAt, lastSyncedAt: link.lastSyncedAt ?? null, lastError: link.lastError ?? null, connection: link.connection },
      item: item && {
        repo: item.repo,
        number: item.number,
        kind: item.kind,
        state: item.state,
        title: cleanOneLine(String(item.title ?? ''), 256),
        url: item.url,
        labels: list(item.labels, 50),
        assignees: list(item.assignees, 39),
        milestone: item.milestone ? cleanOneLine(String(item.milestone), 120) : null,
        missing: Boolean(item.missing),
        body: mirrorBodyDoc(item),
      },
      // One task, one issue: the fields not in step, for the Send button.
      sync: item ? await syncView(payload, getTaskSyncRuntime()?.writer, link, item) : null,
      pulls: pulls.map((p) => ({ ...p, title: cleanOneLine(p.title, 256) })),
      commits,
      willClose: [...commits.filter((c) => c.closes).map((c) => `commit ${c.oid.slice(0, 7)}`), ...pulls.filter((p) => p.closes).map((p) => `${p.repo}#${p.number}`)],
    })
  })
}

// ---- GitHub issue writes (design revision 7) ------------------------------------------------------------

/** The write pieces: the sync runtime's provider and main's writer. */
function writeDeps(payload: Payload): WriteDeps {
  const rt = runtime()
  return { payload, provider: rt.provider, writer: rt.writer, accounts: rt.accounts }
}

/**
 * `sync` for a task not linked yet: nothing is "changed here" (there is no issue to differ from, so no
 * Undo), and `pending` is exactly what Create sends (createIssue in ./sync/writes.ts). A Done or Cancelled
 * status isn't sent by Create: once linked it shows unsent, and the next Send closes the issue.
 */
async function createSyncView(payload: Payload, task: Doc, writes: NonNullable<Awaited<ReturnType<typeof createView>>>): Promise<TaskSyncView> {
  const conn = (await payload.find({ collection: COLLECTIONS.connections as never, where: { project: { equals: Number(task.project) } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc
  const ctx = await contextFor(payload, undefined, conn, task)
  const customOn = getTaskSyncRuntime()?.writer?.customFields === true
  const loginMap = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
  const profiles = new Set((Array.isArray(task.assignees) ? task.assignees : []).map((p) => Number(typeof p === 'object' && p ? (p as Doc).id : p)))
  const fields: TaskSyncView['fields'] = {}
  const pending: SyncField[] = []
  for (const f of SYNC_FIELDS) {
    const local = shownLocal(f, task, ctx)
    const custom = f === 'priority' || f === 'startDate' || f === 'dueDate' || f === 'effort' || f === 'asset' ? customToSend(f, task, ctx) : null
    let note: HeldWhy | undefined = custom && 'none' in custom ? custom.none : f === 'milestone' && local ? 'only-here' : undefined
    let sends = false
    if (!note) {
      if (f === 'title' || f === 'description' || f === 'labels') sends = !(local === null || local === '' || (Array.isArray(local) && !local.length))
      else if (f === 'assignees') sends = loginMap.some((e) => profiles.has(Number(e.profile)))
      else if (f === 'status') sends = stepName(task.status) !== null
      else if (custom && !('none' in custom) && custom.value !== null) {
        if (customOn) sends = true
        else note = 'not-yet'
      }
    }
    if (sends) pending.push(f)
    const options = optionsOf(f, ctx)
    const localOnly = note !== undefined && note !== 'not-yet'
    fields[f] = { local, remote: null, state: localOnly ? 'local-only' : 'same', ...(note ? { note } : {}), ...(note === 'wrong-type' ? { fieldType: wrongTypeOf(f, ctx) } : {}), ...(options ? { options } : {}) }
  }
  return {
    tracker: null,
    lastRead: null,
    reachable: null,
    fields,
    pending,
    held: [],
    conflicts: [],
    canSend: writes.canWrite as TaskSyncView['canSend'],
    create: { repos: writes.repos, pending: writes.createPending },
  }
}

async function createView(payload: Payload, task: Doc) {
  const conn = (await payload.find({ collection: COLLECTIONS.connections as never, where: { project: { equals: Number(task.project) } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
  if (!conn) return null
  const pending = (Array.isArray(conn.pendingCreates) ? (conn.pendingCreates as { task: number; repo: string; at: string; number?: number }[]) : []).find((p) => p.task === task.id)
  const rt = getTaskSyncRuntime()
  const can = await writability(rt?.writer, conn)
  const granted = can.repos.filter((r) => !r.noGrant).map((r) => r.fullName)
  return {
    canWrite: can.edits === 'off' || !granted.length ? { ok: false, why: 'no-grant' } : can.edits === 'stopped' ? { ok: false, why: 'stopped' } : can.edits === 'unknown' ? { ok: false, why: 'grant-unknown' } : { ok: true },
    repos: granted,
    // With a number the issue exists and only its link is left (Create links it); without, it may exist.
    createPending: pending && rt?.writer ? { repo: pending.repo, at: pending.at, issuesUrl: rt.writer.issueUrl(pending.repo), ...(pending.number !== undefined ? { number: pending.number, issueUrl: rt.writer.issueUrl(pending.repo, pending.number) } : {}) } : null,
  }
}

/** POST /runtime/milestones/:id/remote — { field, choice: 'mine' | 'theirs' }: the person's choice where a milestone differs. No network. */
export function handleResolveMilestone(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'milestone')
    const body = await readBody(req)
    if (!isObj(body) || !(MILESTONE_FIELDS as readonly unknown[]).includes(body.field) || (body.choice !== 'mine' && body.choice !== 'theirs')) throw new HttpError('expected { field, choice: mine | theirs }')
    const done = await resolveMilestone(payload, id, body.field as MilestoneField, body.choice)
    if (!done.ok) throw done.why === 'title-taken' ? new HttpError('Another milestone of this project has that title.', 409) : new HttpError('This milestone is not on GitHub.', 404)
    return json(done)
  })
}

const HYBRID_FIELDS: ReadonlySet<string> = new Set(SYNC_FIELDS)

/** POST /runtime/tasks/:id/github/send — { repo?, anyway?, closeReason? }: every unsent change, in one confirmation (github-hybrid-tasks.md). */
export function handleGithubSend(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = (await readBody(req)) ?? {}
    if (!isObj(body)) throw new HttpError('expected { repo?, anyway?, closeReason? }')
    if (body.repo !== undefined && (typeof body.repo !== 'string' || !isRepoName(body.repo))) throw new HttpError('repo is owner/name')
    if (body.anyway !== undefined && typeof body.anyway !== 'boolean') throw new HttpError('anyway is true or false')
    if (body.closeReason !== undefined && body.closeReason !== 'completed' && body.closeReason !== 'not_planned') throw new HttpError('a close is completed or not planned')
    const answer = await sendTask(writeDeps(payload), taskId, {
      ...(body.repo ? { repo: body.repo as string } : {}),
      anyway: body.anyway === true,
      ...(body.closeReason ? { closeReason: body.closeReason as 'completed' | 'not_planned' } : {}),
      profileId: await profileId(payload, req),
    })
    return json(answer)
  })
}

/** POST /runtime/tasks/:id/github/resolve — { field, choice: 'mine' | 'theirs' }: the person's choice in a conflict. No network. */
export function handleGithubResolve(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = await readBody(req)
    if (!isObj(body) || typeof body.field !== 'string' || !HYBRID_FIELDS.has(body.field) || (body.choice !== 'mine' && body.choice !== 'theirs')) throw new HttpError('expected { field, choice: mine | theirs }')
    const done = await resolveConflict(writeDeps(payload), taskId, body.field as never, body.choice, await profileId(payload, req))
    if (!done.ok && done.why === 'no-match') throw new HttpError('GameGrid has nothing matching GitHub’s value here: change it in GameGrid or on GitHub.', 409)
    if (!done.ok) throw new HttpError('This task is not linked.', 404)
    return json(done)
  })
}

/** Assignable people per repo, kept a day (§1, T3c); "Refresh list" asks again. */
const ASSIGNABLE_MAX = 500
const assignableCache = new Map<string, { at: number; logins: string[]; capped: boolean }>()

/** GET /runtime/task-connections/:id/assignable?repo=&refresh=1 — the people picker's list. */
export function handleAssignable(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertOwnPage(req)
    if (refused) return refused
    const conn = await connection(payload, idParam(rawId, 'connection'))
    const repo = query(req).get('repo') ?? ''
    if (!reposOf(conn).some((r) => r.fullName.toLowerCase() === repo.toLowerCase())) throw new HttpError('That repo is not in this connection.', 404)
    const rt = runtime()
    if (!rt.provider.assignees) throw new HttpError('GitHub is not set up in this copy of GameGrid.', 503)
    const key = `${conn.id}:${repo.toLowerCase()}`
    let hit = assignableCache.get(key)
    if (!hit || query(req).get('refresh') === '1' || Date.now() - hit.at > 86_400_000) {
      const got = await rt.provider.assignees(String(conn.accountId), repo, ASSIGNABLE_MAX)
      hit = { at: Date.now(), ...got }
      assignableCache.set(key, hit)
    }
    const map = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
    const profiles = new Map((await payload.find({ collection: 'profiles', where: { and: [{ id: { in: map.map((e) => e.profile) } }, IN_USE] }, limit: 0, depth: 0 })).docs.map((p) => [Number(p.id), String((p as { name?: unknown }).name ?? '')]))
    const byLogin = new Map(map.map((e) => [e.login.toLowerCase(), e.profile]))
    const people = hit.logins.map((login) => {
      const id = byLogin.get(login.toLowerCase())
      return id !== undefined && profiles.has(id) ? { login, profile: { id, name: profiles.get(id)! } } : { login }
    })
    // Matched profiles first, then the others (UX §2).
    people.sort((a, b) => Number(!('profile' in a)) - Number(!('profile' in b)) || a.login.localeCompare(b.login))
    const answer: AssignableAnswer = { people, fetchedAt: new Date(hit.at).toISOString(), capped: hit.capped }
    return json(answer)
  })
}

/** GET /runtime/task-connections/:id/check — setup's permission check (§2): the App's Issues permission, each repo's visibility and push access. */
export function handleWriteCheck(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertOwnPage(req)
    if (refused) return refused
    const conn = await connection(payload, idParam(rawId, 'connection'))
    const rt = runtime()
    const p = rt.provider
    // First, and never throws: why the fields can't be read is kept even when the checks below fail.
    await readFieldDefs({ payload, provider: p }, conn, true)
    const issuesWrite = p.appCanWriteIssues ? await p.appCanWriteIssues(String(conn.accountId)) : null
    const repos = []
    for (const r of reposOf(conn)) {
      const info = p.repoInfo ? await p.repoInfo(String(conn.accountId), r.fullName) : null
      repos.push({ fullName: r.fullName, visibility: info?.visibility ?? null, push: info?.push ?? null })
    }
    return json({ issuesWrite, repos, canWrite: Boolean(rt.writer), connection: await connectionOut(await connection(payload, conn.id)) })
  })
}
