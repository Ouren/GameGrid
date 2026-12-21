/**
 * The T2 routes (docs/contracts/tasks-t2.md §7), all under /runtime: connections, the repo picker,
 * Sync now, the mirror search, import, link and unlink, and a task's GitHub view. Writes check the
 * origin. Remote text leaves here only as the safe document (§6) or as cleaned plain text. Server only.
 */
import { sql } from 'drizzle-orm'
import { ValidationError, type Payload } from 'payload'

import { rowReader } from '../lib/pagedRows'
import { getCurrentProfile, IN_USE } from '../profiles'
import { assertSameOrigin } from '../runtime/http'
import { HttpError, json, queryError, readBody } from '../runtime/jsonRoute'
import { handleMilestoneProgress, handleMoveTask } from './http'
import { mirrorBodyDoc } from './markdownBody'
import { descriptorFor, trackerFor } from './providers/registry'
import { describeTracker } from './providers/tracker'
import { ProviderError } from './providers/types'
import { isRepoName } from './refs'
import { cleanOneLine } from './remoteText'
import { COLLECTIONS, SyncError, autoImportModeOf, connectionsOf, disconnect, fieldReadError, foldLabel, importItems, importableCounts, linkTask, readFieldDefs, repoSyncStatus, reposOf, setRepos, syncConnection, unlinkTask } from './sync/engine'
import { runSerializedWithSync, updateProviderConfigTx } from './sync/taskConnection'
import type { AutoImportMode, ConnectionRepo, ImportFilter, SyncResult } from './sync/engine'
import { commitsForTask, pullsWithStatusForTask } from './sync/links'
import { getTaskSyncRuntime, getTrackerRuntime } from './sync/runtime'
import { forgetLogins } from './sync/forget'
import { inTransaction } from '../model/tx'
import { MILESTONE_FIELDS, type MilestoneField } from './sync/milestoneEntries'
import { resolveMilestone } from './sync/milestones'
import { SYNC_FIELDS, issueFieldsStatus } from './sync/hybrid'
import { versionTasks } from './sync/versionTasks'
import { createSyncView, grantAdded, resolveConflict, revokeFor, sendTask, setEdits, syncView, writability, type WriteDeps } from './sync/writes'
import { deleteLinkedComment, ensureIssueCommentsFresh, resolveCommentChoice, setCommentOptIn } from './sync/comments'
import { deleteMilestoneSync, resolveUnsureMilestone, sendMilestone } from './sync/milestoneWrites'
import type { AssignableAnswer } from './sync/screenTypes'

type Doc = Record<string, unknown> & { id: number }

const ID = /^[1-9]\d{0,14}$/
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const query = (req: Request) => new URL(req.url).searchParams
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The sync pieces for a tracker kind, or a 503 when this build has none. */
function runtime(kind?: string) {
  const reg = getTrackerRuntime(kind)
  const rt = getTaskSyncRuntime()
  if (reg) {
    return {
      descriptor: reg.descriptor,
      provider: reg.provider,
      writer: reg.writer,
      accounts: reg.accounts ?? rt?.accounts ?? (async () => []),
      scheduler: rt && rt.provider.id === reg.descriptor.kind ? rt.scheduler : undefined,
    }
  }
  if (!kind && rt) {
    return {
      descriptor: rt.provider.describe?.() ?? describeTracker(rt.provider.id),
      provider: rt.provider,
      writer: rt.writer,
      accounts: rt.accounts,
      scheduler: rt.scheduler,
    }
  }
  const desc = kind ? descriptorFor(kind) : null
  const label = desc ? `${desc.name} is not set up in this copy of GameGrid.` : kind ? 'This tracker is not available in this copy of GameGrid.' : 'GitHub is not set up in this copy of GameGrid.'
  throw new HttpError(label, 503)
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

/**
 * What a connection looks like to the browser: no cursor internals, its edits as main has them now, each
 * repo's last read and last error (from the cursor), and how many of the mirror's issues an import would
 * bring in (importItems' own rules).
 */
async function connectionOut(payload: Payload, c: Doc) {
  const kind = typeof c.provider === 'string' && c.provider ? c.provider : 'github'
  const reg = trackerFor(kind)
  const desc = reg?.descriptor ?? descriptorFor(kind) ?? describeTracker(kind)
  const writer = reg?.writer ?? (getTaskSyncRuntime()?.provider.id === kind ? getTaskSyncRuntime()?.writer : undefined)
  const { edits, repos } = await writability(writer, c)
  const importable = await importableCounts(payload, c)
  return {
    ...connectionRow(c),
    tracker: { kind: desc.kind, name: desc.name, itemNoun: desc.itemNoun, containerNoun: desc.containerNoun, capabilities: desc.capabilities, unavailable: !reg && !writer },
    autoImport: autoImportModeOf(c),
    repos: repos.map((r) => ({ ...r, sync: repoSyncStatus(c, r.fullName) })),
    edits,
    importable,
    fieldsOnGithub: issueFieldsStatus(c),
  }
}
const connectionRow = (c: Doc) => ({
  id: c.id,
  project: c.project,
  provider: c.provider,
  instanceUrl: typeof c.instanceUrl === 'string' ? c.instanceUrl : null,
  accountId: c.accountId,
  mode: c.mode,
  pollSec: c.pollSec,
  loginMap: c.loginMap ?? [],
  state: c.state,
  lastPolledAt: c.lastPolledAt ?? null,
  lastError: c.lastError ?? null,
  fieldsError: fieldReadError(c),
})

function parseAutoImport(v: unknown): AutoImportMode {
  if (v === 'off' || v === 'open' || v === 'all') return v
  throw new HttpError('autoImport must be off, open, or all')
}

/** GitHub owner/name slugs suggested by Git repositories inside folders belonging to `project`. */
async function suggestedReposForProject(payload: Payload, project: number): Promise<string[]> {
  try {
    const sourcesRes = await payload.find({
      collection: 'folder-sources',
      where: { project: { equals: project } },
      limit: 100,
      pagination: false,
      depth: 0,
    })
    const sourceIds = sourcesRes.docs.map((s) => String(s.id)).filter(Boolean)
    if (!sourceIds.length) return []
    const reposRes = await payload.find({
      collection: 'git-repos',
      where: { sourceId: { in: sourceIds } },
      limit: 200,
      pagination: false,
      depth: 0,
    })
    const out: string[] = []
    const seen = new Set<string>()
    const add = (cand: unknown) => {
      if (typeof cand !== 'string') return
      const clean = cand.trim()
      if (!isRepoName(clean) || seen.has(clean.toLowerCase())) return
      seen.add(clean.toLowerCase())
      out.push(clean)
    }
    for (const r of reposRes.docs) add((r as { githubRepo?: unknown }).githubRepo)
    for (const r of reposRes.docs) add((r as { originSuggestion?: unknown }).originSuggestion)
    return out
  } catch {
    return []
  }
}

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
    const proj = (await payload.find({ collection: 'projects', where: { id: { equals: project } }, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
    const defaultConnection = proj && typeof proj.defaultConnection === 'number' ? proj.defaultConnection : null
    const defaultRepo = proj && typeof proj.defaultRepo === 'string' && proj.defaultRepo ? proj.defaultRepo : null
    return json({
      connections: await Promise.all((await connectionsOf(payload, project)).map((c) => connectionOut(payload, c))),
      defaultConnection,
      defaultRepo,
      suggestedRepos: await suggestedReposForProject(payload, project),
    })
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
    const requestedProvider = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim().toLowerCase() : 'github'
    const rt = runtime(requestedProvider)
    const account = (await rt.accounts()).find((a) => a.accountId === body.accountId)
    if (!account) throw new HttpError(`no such ${rt.descriptor.name} account`, 404)
    if (account.state !== 'signed-in') throw new HttpError(`Sign in to ${rt.descriptor.name} first.`, 409)
    const repos = parseRepos(body.repos ?? [])
    if ((await connectionsOf(payload, project)).some((c) => String(c.provider) === requestedProvider)) throw new HttpError(`This project is already connected to ${rt.descriptor.name}.`, 409)
    const autoImport = body.autoImport !== undefined ? parseAutoImport(body.autoImport) : 'off'
    const autoMapLogin = body.autoMapLogin === true
    const loginMap =
      autoMapLogin && typeof account.login === 'string' && LOGIN.test(account.login)
        ? [{ login: account.login, profile: await profileId(payload, req) }]
        : []
    const instanceUrl = typeof body.instanceUrl === 'string' && body.instanceUrl.trim() ? body.instanceUrl.trim() : account.instanceUrl
    const created = (await payload.create({
      collection: COLLECTIONS.connections as never,
      data: {
        project,
        provider: requestedProvider,
        ...(instanceUrl ? { instanceUrl } : {}),
        accountId: account.accountId,
        ...(typeof account.userId === 'number' ? { accountUserId: account.userId } : {}),
        repos,
        ...(loginMap.length ? { loginMap } : {}),
        ...(autoImport !== 'off' ? { providerConfig: { autoImport } } : {}),
      } as never,
      depth: 0,
    })) as unknown as Doc
    // Connecting adds repos: they are read at once, as a save that adds repos is, and nothing is imported by itself.
    const added = repos.map((r) => r.fullName)
    const sync = added.length ? await syncAfterSave(payload, created.id) : undefined
    return json({ connection: await connectionOut(payload, await connection(payload, created.id)), ...(added.length ? { added, sync } : {}) }, 201)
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
    if (!isObj(body)) throw new HttpError('expected { repos?, pollSec?, loginMap?, edits?, allowRepo?, autoImport? }')
    const data: Record<string, unknown> = {}
    let requestedAutoImport: AutoImportMode | undefined
    if (body.autoImport !== undefined) {
      requestedAutoImport = parseAutoImport(body.autoImport)
    }
    if (body.pollSec !== undefined) {
      if (!Number.isInteger(body.pollSec) || (body.pollSec as number) < 60 || (body.pollSec as number) > 86_400) throw new HttpError('pollSec must be 60 to 86400 seconds')
      data.pollSec = body.pollSec
    }
    if (body.loginMap !== undefined) data.loginMap = await parseLoginMap(payload, body.loginMap)
    const parsedRepos = body.repos !== undefined ? parseRepos(body.repos) : undefined
    if (body.allowRepo !== undefined && !Number.isInteger(body.allowRepo)) throw new HttpError('allowRepo is a repo id')
    if (body.edits !== undefined && typeof body.edits !== 'boolean') throw new HttpError('edits must be true or false')
    const actingProfile = await profileId(payload, req)

    // Persist providerConfig (re-read inside tx to prevent clobber), pollSec, and loginMap BEFORE
    // setRepos / grantAdded / setEdits so no racing scheduler tick sees new repos with old autoImport.
    if (requestedAutoImport !== undefined || Object.keys(data).length) {
      await inTransaction(payload, async (txReq) => {
        if (requestedAutoImport !== undefined) {
          await updateProviderConfigTx(payload, txReq, id, (prev) => ({ ...prev, autoImport: requestedAutoImport }))
        }
        if (Object.keys(data).length) {
          if (data.loginMap) {
            const was = ((await payload.findByID({ collection: COLLECTIONS.connections as never, id, depth: 0, req: txReq })) as unknown as Doc).loginMap
            const now = new Map((data.loginMap as { login: string; profile: number }[]).map((e) => [e.login.toLowerCase(), Number(e.profile)]))
            const changed = (Array.isArray(was) ? (was as { login: string; profile: number }[]) : []).filter((e) => now.get(String(e.login).toLowerCase()) !== Number(e.profile))
            if (changed.length) await forgetLogins(payload, txReq, id, changed.map((e) => String(e.login)))
          }
          await payload.update({ collection: COLLECTIONS.connections as never, id, data: data as never, depth: 0, req: txReq })
        }
      })
    }

    let unlinked = 0
    let added: string[] = []
    let grants: { granted: boolean } | undefined
    if (parsedRepos !== undefined) {
      const before = await connection(payload, id)
      const had = new Map(reposOf(before).map((r) => [r.repoId, r]))
      const twoWay = before.mode === 'two-way'
      // A repo added while edits are on has no grant yet: it is marked so until main grants it.
      const next = parsedRepos.map((r) => (!had.has(r.repoId) ? (twoWay ? { ...r, noGrant: true as const } : r) : had.get(r.repoId)!.noGrant ? { ...r, noGrant: true as const } : r))
      const set = await setRepos(payload, id, next, actingProfile)
      unlinked = set.unlinked
      added = set.added
      // Repos removed: main's grant for them goes too, unless another connection with edits on uses them.
      const kept = new Set(next.map((r) => r.repoId))
      if (getTaskSyncRuntime()?.writer) await revokeFor(writeDeps(payload), before, reposOf(before).map((r) => r.repoId).filter((r) => !kept.has(r)))
      // Then main's grant window for the added ones (it waits for the person).
      const addedIds = next.filter((r) => !had.has(r.repoId)).map((r) => r.repoId)
      if (twoWay && addedIds.length && getTaskSyncRuntime()?.writer) grants = await grantAdded(writeDeps(payload), id, addedIds)
    }
    // "Allow edits for this repo": main's grant window for one repo it holds no grant for (added while edits were
    // on, or lost at a sign-out).
    if (body.allowRepo !== undefined) {
      const conn = await connection(payload, id)
      if (!(await writability(getTaskSyncRuntime()?.writer, conn)).repos.some((r) => r.repoId === body.allowRepo && r.noGrant)) throw new HttpError('That repo is not waiting for a grant.', 409)
      grants = await grantAdded(writeDeps(payload), id, [body.allowRepo as number])
    }
    let edits: { on: boolean; granted?: boolean } | undefined
    if (body.edits !== undefined) {
      // Turning on opens main's grant window and waits for the person.
      edits = await setEdits(writeDeps(payload), id, body.edits as boolean)
    }

    // A repo added: it is read at once, through the same queue as Sync now, so the page can offer its issues.
    const sync = added.length ? await syncAfterSave(payload, id) : undefined
    let imported: number | undefined
    let importError: string | undefined
    const syncRanAutoImport = Boolean(sync && 'items' in sync && sync.state === 'idle')
    if (requestedAutoImport && requestedAutoImport !== 'off' && !syncRanAutoImport) {
      try {
        const imp = await runSerializedWithSync(async () => {
          const updatedConn = await connection(payload, id)
          const rt = getTaskSyncRuntime()
          return importItems(
            { payload, provider: rt?.provider ?? ({ id: String(updatedConn.provider ?? 'github') } as never), accounts: rt?.accounts },
            id,
            { state: requestedAutoImport },
            false,
            actingProfile,
            { excludeDismissed: true, skipComments: true },
          )
        })
        imported = imp.created ?? 0
      } catch (e) {
        importError = e instanceof SyncError ? e.message : 'Could not import existing issues.'
      }
    }
    return json({
      connection: await connectionOut(payload, await connection(payload, id)),
      unlinked,
      ...(added.length ? { added, sync } : {}),
      ...(edits ? { edits } : {}),
      ...(grants ? { addedGranted: grants.granted } : {}),
      ...(imported !== undefined ? { imported } : {}),
      ...(importError ? { importError } : {}),
    })
  })
}

/**
 * The read after a save that added repos. The save already stands: a read that fails is told in the answer
 * (and on each repo's line), never as a failed save.
 */
async function syncAfterSave(payload: Payload, id: number): Promise<SyncResult | { state: 'error'; error: string } | null> {
  const rt = getTaskSyncRuntime()
  if (!rt) return null
  try {
    return (rt.scheduler ? await rt.scheduler.syncNow(id) : await syncConnection({ payload, provider: rt.provider, accounts: rt.accounts }, id, { forceFields: true })) ?? null
  } catch (e) {
    return { state: 'error', error: e instanceof ProviderError ? e.kind : 'internal' }
  }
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
    return json({ result: result ?? null, connection: await connectionOut(payload, await connection(payload, id)) })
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
    const filter = parseImportFilter(body.filter)
    const acting = await profileId(payload, req)
    const result = body.dryRun
      ? await importItems({ payload, provider }, id, filter, true, acting)
      : await runSerializedWithSync(() => importItems({ payload, provider }, id, filter, false, acting))
    return json(result)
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

/** GET /runtime/tasks/:id/tracker (alias /github) — the link, remote item (safe doc), PRs and commits. */
export function handleTaskTracker(payload: Payload, rawId: string, req?: Request): Promise<Response> {
  return guard(async () => {
    const taskId = idParam(rawId, 'task')
    const task = (await payload.find({ collection: 'tasks', where: { id: { equals: taskId } }, limit: 1, depth: 0 })).docs[0]
    if (!task) throw new HttpError('no such task', 404)
    const link = (await payload.find({ collection: COLLECTIONS.links as never, where: { task: { equals: taskId } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
    const commits = await commitsForTask(payload, taskId)
    if (!link) {
      return json({ link: null, item: null, pulls: [], commits, willClose: [], sync: await createSyncView(payload, getTaskSyncRuntime()?.writer, task as unknown as Doc) })
    }
    const item = (await payload.findByID({ collection: COLLECTIONS.items as never, id: Number(link.remoteItem), depth: 0 }).catch(() => null)) as unknown as Doc | null
    const conn = (await payload.findByID({ collection: COLLECTIONS.connections as never, id: Number(link.connection), depth: 0 }).catch(() => null)) as unknown as Doc | null
    const connProvider = typeof conn?.provider === 'string' && conn.provider ? conn.provider : undefined
    const reg = connProvider ? trackerFor(connProvider) : null
    const writer = reg?.writer ?? getTaskSyncRuntime()?.writer
    const provider = reg?.provider ?? getTaskSyncRuntime()?.provider
    const accountsFn = reg?.accounts ?? getTaskSyncRuntime()?.accounts
    const signedInLogin =
      conn && accountsFn
        ? ((await accountsFn().catch(() => [])).find((a) => a.accountId === String(conn.accountId))?.login ?? null)
        : null
    const actingProfileId = req ? await profileId(payload, req).catch(() => null) : null
    const { pulls, waitingUntil } = await pullsWithStatusForTask(payload, taskId, provider ? { provider } : undefined)
    if (item && conn && provider?.issueComments && item.kind === 'issue' && !item.missing) {
      await ensureIssueCommentsFresh({ payload, provider }, conn, String(item.repo), Number(item.number)).catch(() => undefined)
    }
    const sync = item ? await syncView(payload, writer, link, item, { signedInLogin, actingProfileId }) : null
    if (sync && waitingUntil) sync.waitingUntil = waitingUntil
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
      sync,
      pulls: pulls.map((p) => ({ ...p, title: cleanOneLine(p.title, 256) })),
      ...(waitingUntil ? { waitingUntil } : {}),
      commits,
      willClose: [...commits.filter((c) => c.closes).map((c) => `commit ${c.oid.slice(0, 7)}`), ...pulls.filter((p) => p.closes).map((p) => `${p.repo}#${p.number}`)],
    })
  })
}
export const handleTaskGithub = handleTaskTracker

/** GET /runtime/versions/:id/tasks — the version's linked tasks, each with its issue and Send state (read only). */
export function handleVersionTasks(payload: Payload, rawId: string): Promise<Response> {
  return guard(async () => {
    const id = idParam(rawId, 'version')
    const out = await versionTasks(payload, getTaskSyncRuntime()?.writer, id)
    if (!out) throw new HttpError('no such version', 404)
    return json(out)
  })
}

// ---- GitHub issue writes (design revision 7) ------------------------------------------------------------

/** The write pieces: the sync runtime's provider and main's writer. */
function writeDeps(payload: Payload): WriteDeps {
  const rt = runtime()
  return { payload, provider: rt.provider, writer: rt.writer, accounts: rt.accounts }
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

function parseOptionalRepos(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > 20 || raw.some((r) => typeof r !== 'string' || !isRepoName(r))) {
    throw new HttpError('repos must be a list of up to 20 owner/name strings')
  }
  return raw as string[]
}

/** POST /runtime/milestones/:id/send — { repo?, repos? }: explicitly create or update a milestone on chosen repo(s). */
export function handleMilestoneSend(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'milestone')
    const body = (await readBody(req)) ?? {}
    if (!isObj(body)) throw new HttpError('expected { repo?, repos? }')
    if (body.repo !== undefined && (typeof body.repo !== 'string' || !isRepoName(body.repo))) {
      throw new HttpError('repo must be owner/name')
    }
    const repos = parseOptionalRepos(body.repos)
    const answer = await sendMilestone(writeDeps(payload), id, {
      ...(typeof body.repo === 'string' ? { repo: body.repo } : {}),
      ...(repos ? { repos } : {}),
    })
    return json(answer)
  })
}

/** POST /runtime/milestones/:id/delete — { choice: 'local-only' | 'remote-only' | 'also-remote', repos? }. */
export function handleMilestoneDelete(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'milestone')
    const body = await readBody(req)
    if (
      !isObj(body) ||
      (body.choice !== 'local-only' && body.choice !== 'remote-only' && body.choice !== 'also-remote')
    ) {
      throw new HttpError('expected { choice: local-only | remote-only | also-remote, repos? }')
    }
    const repos = parseOptionalRepos(body.repos)
    const deps: WriteDeps =
      body.choice === 'local-only'
        ? { payload, provider: getTaskSyncRuntime()?.provider ?? (null as never), writer: getTaskSyncRuntime()?.writer }
        : writeDeps(payload)
    const answer = await deleteMilestoneSync(deps, id, {
      choice: body.choice,
      ...(repos ? { repos } : {}),
    })
    return json(answer)
  })
}

/** POST /runtime/milestones/:id/resolve-unsure — { repo, choice: 'retry' | 'already-sent' }. */
export function handleMilestoneResolveUnsure(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = idParam(rawId, 'milestone')
    const body = await readBody(req)
    if (
      !isObj(body) ||
      typeof body.repo !== 'string' ||
      !isRepoName(body.repo) ||
      (body.choice !== 'retry' && body.choice !== 'already-sent')
    ) {
      throw new HttpError('expected { repo: owner/name, choice: retry | already-sent }')
    }
    const deps: WriteDeps =
      body.choice === 'retry'
        ? { payload, provider: getTaskSyncRuntime()?.provider ?? (null as never), writer: getTaskSyncRuntime()?.writer }
        : writeDeps(payload)
    const answer = await resolveUnsureMilestone(deps, id, body.repo, body.choice)
    if (!answer.ok) {
      if (answer.why === 'not-found') throw new HttpError('No such milestone or repository.', 404)
      if (answer.why === 'not-unsure') throw new HttpError('This milestone is not waiting on an uncertain create.', 409)
      throw new HttpError('No milestone with that title was found on the tracker yet.', 404)
    }
    return json(answer)
  })
}

const HYBRID_FIELDS: ReadonlySet<string> = new Set(SYNC_FIELDS)

/**
 * POST /runtime/tasks/:id/tracker/send (alias /github/send) — { repo?, anyway? }: every unsent change, in one confirmation.
 */
export function handleTrackerSend(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = (await readBody(req)) ?? {}
    if (!isObj(body)) throw new HttpError('expected { repo?, anyway? }')
    if (body.repo !== undefined && (typeof body.repo !== 'string' || !isRepoName(body.repo))) throw new HttpError('repo is owner/name')
    if (body.anyway !== undefined && typeof body.anyway !== 'boolean') throw new HttpError('anyway is true or false')
    const answer = await sendTask(writeDeps(payload), taskId, {
      ...(body.repo ? { repo: body.repo as string } : {}),
      anyway: body.anyway === true,
      profileId: await profileId(payload, req),
    })
    return json(answer)
  })
}
export const handleGithubSend = handleTrackerSend

/** POST /runtime/tasks/:id/tracker/resolve (alias /github/resolve) — { field, choice: 'mine' | 'theirs' }: no network. */
export function handleTrackerResolve(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = await readBody(req)
    if (!isObj(body) || typeof body.field !== 'string' || !HYBRID_FIELDS.has(body.field) || (body.choice !== 'mine' && body.choice !== 'theirs')) throw new HttpError('expected { field, choice: mine | theirs }')
    const done = await resolveConflict(writeDeps(payload), taskId, body.field as never, body.choice, await profileId(payload, req))
    if (!done.ok && done.why === 'no-match') throw new HttpError('GameGrid has nothing matching the tracker’s value here: change it in GameGrid or on the tracker.', 409)
    if (!done.ok) throw new HttpError('This task is not linked.', 404)
    return json(done)
  })
}
export const handleGithubResolve = handleTrackerResolve

/** POST /runtime/tasks/:id/tracker/comments/opt-in — { noteId, optIn }: toggle per-comment tracker opt-in. */
export function handleCommentOptIn(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = await readBody(req)
    if (!isObj(body) || !Number.isInteger(body.noteId) || (body.noteId as number) < 1 || typeof body.optIn !== 'boolean') {
      throw new HttpError('expected { noteId, optIn: true | false }')
    }
    const res = await setCommentOptIn(payload, taskId, body.noteId as number, body.optIn)
    if (!res.ok) {
      if (res.why === 'already-synced') throw new HttpError('This comment is already synced to the tracker.', 409)
      if (res.why === 'deleted') throw new HttpError('A deleted comment cannot be opted in.', 409)
      throw new HttpError('No such linked task or note.', 404)
    }
    return json(res)
  })
}

/** POST /runtime/tasks/:id/tracker/comments/delete — { noteId, choice: 'local-only' | 'also-remote' }. */
export function handleCommentDelete(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = await readBody(req)
    if (
      !isObj(body) ||
      !Number.isInteger(body.noteId) ||
      (body.noteId as number) < 1 ||
      (body.choice !== 'local-only' && body.choice !== 'also-remote')
    ) {
      throw new HttpError('expected { noteId, choice: local-only | also-remote }')
    }
    const res = await deleteLinkedComment(payload, taskId, body.noteId as number, body.choice)
    if (!res.ok) throw new HttpError('No such linked task or note.', 404)
    return json(res)
  })
}

/** POST /runtime/tasks/:id/tracker/comments/resolve — { noteId, choice: 'mine' | 'theirs' | 'retry' | 'already-sent', remoteId? }. */
export function handleCommentResolve(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const body = await readBody(req)
    if (
      !isObj(body) ||
      !Number.isInteger(body.noteId) ||
      (body.noteId as number) < 1 ||
      (body.choice !== 'mine' && body.choice !== 'theirs' && body.choice !== 'retry' && body.choice !== 'already-sent')
    ) {
      throw new HttpError('expected { noteId, choice: mine | theirs | retry | already-sent }')
    }
    if (body.remoteId !== undefined && (typeof body.remoteId !== 'string' || !/^[1-9]\d{0,15}$/.test(body.remoteId))) {
      throw new HttpError('remoteId must be a positive numeric string')
    }
    const res = await resolveCommentChoice(payload, taskId, body.noteId as number, body.choice, {
      ...(typeof body.remoteId === 'string' ? { remoteId: body.remoteId } : {}),
    })
    if (!res.ok) {
      if (res.why === 'invalid-state') throw new HttpError('This comment is not in a conflict or uncertain state.', 409)
      throw new HttpError('No such linked task or comment.', 404)
    }
    return json(res)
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
    return json({ issuesWrite, repos, canWrite: Boolean(rt.writer), connection: await connectionOut(payload, await connection(payload, conn.id)) })
  })
}

async function labelsForConnection(conn: Doc, repo: string, refresh: boolean) {
  const kind = typeof conn.provider === 'string' && conn.provider ? conn.provider : 'github'
  const reg = trackerFor(kind)
  const desc = reg?.descriptor ?? descriptorFor(kind) ?? describeTracker(kind)
  const provider = reg?.provider ?? (getTaskSyncRuntime()?.provider.id === kind ? getTaskSyncRuntime()?.provider : undefined)
  if (!reposOf(conn).some((r) => r.fullName.toLowerCase() === repo.toLowerCase())) throw new HttpError('That repo is not in this connection.', 404)
  if (!provider?.labels) return { labels: [], repo, capabilities: { labels: desc.capabilities.labels } }
  const labels = await provider.labels(String(conn.accountId), repo, { refresh })
  return { labels, repo, capabilities: { labels: desc.capabilities.labels } }
}

/** GET /runtime/task-connections/:id/labels?repo=&refresh=1 — ETag-cached repository labels (Plan 3, Task 3). */
export function handleConnectionLabels(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertOwnPage(req)
    if (refused) return refused
    const conn = await connection(payload, idParam(rawId, 'connection'))
    const q = query(req)
    const repo = q.get('repo') ?? reposOf(conn)[0]?.fullName ?? ''
    if (!repo) return json({ labels: [], repo: '', capabilities: { labels: 'none' } })
    return json(await labelsForConnection(conn, repo, q.get('refresh') === '1'))
  })
}

/** GET /runtime/tasks/:id/tracker/labels?repo=&refresh=1 — repo labels for a task's linked or project tracker (Plan 3, Task 3). */
export function handleTaskTrackerLabels(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guard(async () => {
    const refused = assertOwnPage(req)
    if (refused) return refused
    const taskId = idParam(rawId, 'task')
    const task = (await payload.find({ collection: 'tasks', where: { id: { equals: taskId } }, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
    if (!task) throw new HttpError('no such task', 404)
    const q = query(req)
    const refresh = q.get('refresh') === '1'
    const link = (await payload.find({ collection: COLLECTIONS.links as never, where: { task: { equals: taskId } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
    let conn: Doc | undefined
    let repo = (q.get('repo') ?? '').trim()
    if (link) {
      conn = (await payload.findByID({ collection: COLLECTIONS.connections as never, id: Number(link.connection), depth: 0 }).catch(() => undefined)) as unknown as Doc | undefined
      if (!repo) {
        const item = (await payload.findByID({ collection: COLLECTIONS.items as never, id: Number(link.remoteItem), depth: 0 }).catch(() => undefined)) as unknown as Doc | undefined
        if (item?.repo) repo = String(item.repo)
      }
    } else {
      const projectId = Number(typeof task.project === 'object' && task.project ? (task.project as { id: number }).id : task.project)
      const conns = await connectionsOf(payload, projectId)
      if (repo) conn = conns.find((c) => reposOf(c).some((r) => r.fullName.toLowerCase() === repo.toLowerCase()))
      if (!conn) {
        const proj = (await payload.findByID({ collection: 'projects', id: projectId, depth: 0 }).catch(() => undefined)) as unknown as Doc | undefined
        const defConn = proj && typeof proj.defaultConnection === 'number' ? conns.find((c) => c.id === proj.defaultConnection) : undefined
        conn = defConn ?? conns[0]
        if (!repo && proj && typeof proj.defaultRepo === 'string' && proj.defaultRepo) repo = proj.defaultRepo
      }
      if (!repo && conn) repo = reposOf(conn)[0]?.fullName ?? ''
    }
    if (!conn || !repo) return json({ labels: [], repo: '', capabilities: { labels: 'none' } })
    return json(await labelsForConnection(conn, repo, refresh))
  })
}

const routeMethodNotAllowed = () => json({ error: 'method not allowed' }, 405)
const routeNotFound = () => json({ error: 'not found' }, 404)

/** Single in-process HTTP dispatcher for `/runtime/task-connections[[...path]]`. */
export async function dispatchTaskConnectionsRequest(
  payload: Payload,
  req: Request,
  segments: readonly string[] = [],
): Promise<Response> {
  const method = req.method.toUpperCase()
  const parts = segments.map((s) => s.trim()).filter(Boolean)

  if (parts.length === 0) {
    if (method === 'GET') return handleListConnections(payload, req)
    if (method === 'POST') return handleCreateConnection(payload, req)
    return routeMethodNotAllowed()
  }
  if (parts.length === 1 && parts[0] === 'repos') {
    return method === 'GET' ? handleListRepos(payload, req) : routeMethodNotAllowed()
  }
  if (parts.length === 1) {
    if (method === 'PATCH') return handleUpdateConnection(payload, parts[0]!, req)
    if (method === 'DELETE') return handleDeleteConnection(payload, parts[0]!, req)
    return routeMethodNotAllowed()
  }
  if (parts.length === 2) {
    const [id, action] = parts as [string, string]
    if (action === 'assignable') return method === 'GET' ? handleAssignable(payload, id, req) : routeMethodNotAllowed()
    if (action === 'check') return method === 'GET' ? handleWriteCheck(payload, id, req) : routeMethodNotAllowed()
    if (action === 'import') return method === 'POST' ? handleImport(payload, id, req) : routeMethodNotAllowed()
    if (action === 'items') return method === 'GET' ? handleSearchItems(payload, id, req) : routeMethodNotAllowed()
    if (action === 'labels') return method === 'GET' ? handleConnectionLabels(payload, id, req) : routeMethodNotAllowed()
    if (action === 'sync') return method === 'POST' ? handleSyncNow(payload, id, req) : routeMethodNotAllowed()
  }
  return routeNotFound()
}

/** Single in-process HTTP dispatcher for `/runtime/milestones/[id]/[...path]`. */
export async function dispatchMilestoneRequest(
  payload: Payload,
  id: string,
  req: Request,
  segments: readonly string[] = [],
): Promise<Response> {
  const method = req.method.toUpperCase()
  const parts = segments.map((s) => s.trim()).filter(Boolean)

  if (parts.length === 1) {
    const action = parts[0]!
    if (action === 'delete') return method === 'POST' ? handleMilestoneDelete(payload, id, req) : routeMethodNotAllowed()
    if (action === 'progress') return method === 'GET' ? handleMilestoneProgress(payload, id) : routeMethodNotAllowed()
    if (action === 'remote') return method === 'POST' ? handleResolveMilestone(payload, id, req) : routeMethodNotAllowed()
    if (action === 'resolve-unsure') return method === 'POST' ? handleMilestoneResolveUnsure(payload, id, req) : routeMethodNotAllowed()
    if (action === 'send') return method === 'POST' ? handleMilestoneSend(payload, id, req) : routeMethodNotAllowed()
  }
  return routeNotFound()
}

/** Single in-process HTTP dispatcher for `/runtime/tasks/[id]/[...path]` (including legacy `github/*` aliases). */
export async function dispatchTaskItemRequest(
  payload: Payload,
  id: string,
  req: Request,
  segments: readonly string[] = [],
): Promise<Response> {
  const method = req.method.toUpperCase()
  const parts = segments.map((s) => s.trim()).filter(Boolean)

  if (parts.length === 1) {
    const action = parts[0]!
    if (action === 'link') return method === 'POST' ? handleLink(payload, id, req) : routeMethodNotAllowed()
    if (action === 'unlink') return method === 'POST' ? handleUnlink(payload, id, req) : routeMethodNotAllowed()
    if (action === 'move') return method === 'POST' ? handleMoveTask(payload, id, req) : routeMethodNotAllowed()
    if (action === 'github') return method === 'GET' ? handleTaskGithub(payload, id, req) : routeMethodNotAllowed()
    if (action === 'tracker') return method === 'GET' ? handleTaskTracker(payload, id, req) : routeMethodNotAllowed()
    return routeNotFound()
  }
  if (parts.length === 2) {
    const [ns, action] = parts as [string, string]
    if (ns === 'github') {
      if (action === 'send') return method === 'POST' ? handleGithubSend(payload, id, req) : routeMethodNotAllowed()
      if (action === 'resolve') return method === 'POST' ? handleGithubResolve(payload, id, req) : routeMethodNotAllowed()
      return routeNotFound()
    }
    if (ns === 'tracker') {
      if (action === 'send') return method === 'POST' ? handleTrackerSend(payload, id, req) : routeMethodNotAllowed()
      if (action === 'resolve') return method === 'POST' ? handleTrackerResolve(payload, id, req) : routeMethodNotAllowed()
      if (action === 'labels') return method === 'GET' ? handleTaskTrackerLabels(payload, id, req) : routeMethodNotAllowed()
      return routeNotFound()
    }
  }
  if (parts.length === 3 && parts[0] === 'tracker' && parts[1] === 'comments') {
    const action = parts[2]!
    if (action === 'opt-in') return method === 'POST' ? handleCommentOptIn(payload, id, req) : routeMethodNotAllowed()
    if (action === 'delete') return method === 'POST' ? handleCommentDelete(payload, id, req) : routeMethodNotAllowed()
    if (action === 'resolve') return method === 'POST' ? handleCommentResolve(payload, id, req) : routeMethodNotAllowed()
  }
  return routeNotFound()
}
