/**
 * Reading a connection's milestones into its project (docs/integrations/github-hybrid-tasks.md, 1a): matched
 * by a stored entry, the first time by title; values compared per field with the source; nothing is ever
 * sent. Tracker-neutral: the provider lists them. Server only.
 */
import type { Payload, PayloadRequest } from 'payload'

import { nameKeyOf } from '../../collections/TaskCollections'
import { inTransaction } from '../../model/tx'
import { descriptorFor, trackerFor } from '../providers/registry'
import { describeTracker } from '../providers/tracker'
import type { RemoteMilestone, TaskProvider, TaskWriter } from '../providers/types'
import { idOf } from '../validate'
import { COLLECTIONS, reposOf } from './engine'
import { assessMilestone, entriesOf, keepMine, keyOf, MILESTONE_FIELDS, nextBase, sourceOf, type MilestoneEntry, type MilestoneField, type MilestoneFieldState, type MilestoneStates } from './milestoneEntries'
import { getTaskSyncRuntime } from './runtime'
import { writability } from './writes'

type Doc = Record<string, unknown> & { id: number }
type Deps = { payload: Payload; provider: TaskProvider; now?: () => Date }

/** A repository's milestones are read at most this often; Sync now reads at once. */
export const MILESTONES_EVERY_MS = 15 * 60_000
/** When each repository's were last read, in this process. */
const lastRead = new Map<string, number>()

const milestonesOf = async (payload: Payload, project: number, req?: PayloadRequest) =>
  (await payload.find({ collection: 'milestones', where: { project: { equals: project } }, limit: 0, pagination: false, depth: 0, sort: 'id', req } as never)).docs as unknown as Doc[]
const connectionOf = async (payload: Payload, id: number, req?: PayloadRequest) =>
  (await payload.find({ collection: COLLECTIONS.connections as never, where: { id: { equals: id } } as never, limit: 1, depth: 0, req })).docs[0] as unknown as Doc | undefined
const save = (payload: Payload, req: PayloadRequest | undefined, id: number, data: Record<string, unknown>) =>
  payload.update({ collection: 'milestones', id, data: data as never, depth: 0, req, overrideAccess: true } as never) as unknown as Promise<Doc>
const sameEntry = (a: MilestoneEntry, b: MilestoneEntry) => a.connection === b.connection && a.repoId === b.repoId && a.number === b.number && !a.clash === !b.clash

/** One pass over the connection's repositories. Never throws: a list that can't be read changes nothing. */
export async function syncMilestones(deps: Deps, connectionId: number, force = false): Promise<void> {
  const { payload, provider } = deps
  if (!provider.milestoneList) return
  const conn = await connectionOf(payload, connectionId)
  if (!conn) return
  const now = deps.now ?? (() => new Date())
  for (const repo of reposOf(conn)) {
    const key = `${conn.id}:${repo.repoId}`
    const at = now()
    if (!force && at.getTime() - (lastRead.get(key) ?? -Infinity) < MILESTONES_EVERY_MS) continue
    try {
      const list = await provider.milestoneList(String(conn.accountId), repo.fullName)
      await inTransaction(payload, (req) => storeList(payload, req, conn.id, repo.repoId, list, at.toISOString()))
      lastRead.set(key, at.getTime())
    } catch {
      // Signed out, rate limited, offline, refused: the next pass reads them.
    }
  }
}

type Put = (m: Doc, entries: MilestoneEntry[], more?: Record<string, unknown>) => Promise<void>

async function storeList(payload: Payload, req: PayloadRequest, connectionId: number, repoId: number, list: { items: RemoteMilestone[]; complete: boolean }, at: string): Promise<void> {
  // As it is now: never bring back a removed repository's, or a gone connection's.
  const conn = await connectionOf(payload, connectionId, req)
  const repos = conn ? reposOf(conn) : []
  const repo = repos.find((r) => r.repoId === repoId)
  if (!conn || !repo) return
  const project = idOf(conn.project) as number
  const all = await milestonesOf(payload, project, req)
  const here = (e: MilestoneEntry) => e.connection === conn.id && e.repoId === repoId
  const byNumber = new Map<number, Doc>()
  for (const m of all) for (const e of entriesOf(m)) if (here(e) && !e.clash && !e.unsureCreate) byNumber.set(e.number, m)
  const byTitle = new Map(all.map((m) => [nameKeyOf(String(m.title)), m]))
  const put: Put = async (m, entries, more = {}) => void Object.assign(m, await save(payload, req, m.id, { remote: entries, ...more }))

  for (const item of list.items) {
    const fresh = (old?: MilestoneEntry): MilestoneEntry => ({
      connection: conn.id,
      repoId,
      number: item.number,
      title: item.title,
      values: { title: item.title, description: item.description, dueOn: item.dueOn, state: item.state },
      counts: item.counts,
      base: old?.base ?? { local: {}, remote: {} },
      readAt: at,
    })
    let m = byNumber.get(item.number)
    if (m) {
      const old = entriesOf(m).find((e) => here(e) && !e.clash && !e.unsureCreate && e.number === item.number)!
      // A rename there: the mirrored issues follow at once, so no task shows as changed by it.
      if (old.title !== item.title)
        await payload.update({ collection: COLLECTIONS.items as never, where: { and: [{ connection: { equals: conn.id } }, { repo: { equals: repo.fullName } }, { milestone: { equals: old.title } }] } as never, data: { milestone: item.title } as never, depth: 0, req })
      await put(m, entriesOf(m).map((e) => (e === old ? fresh(old) : e)))
    } else {
      const named = byTitle.get(nameKeyOf(item.title))
      if (named && entriesOf(named).some((e) => here(e) && !e.clash && !e.gone && !e.unsureCreate)) {
        // That title is taken here by another of this repository's milestones: told on it, never merged or doubled.
        await put(named, [...entriesOf(named).filter((e) => !(here(e) && e.clash && e.number === item.number)), { ...fresh(), clash: true }])
        continue
      }
      if (named) {
        m = named
        await put(m, [...entriesOf(m).filter((e) => !(here(e) && (e.gone || e.clash || e.unsureCreate))), fresh()])
      } else {
        const e = fresh()
        m = (await payload.create({ collection: 'milestones', data: { project, ...e.values, remote: [e] } as never, depth: 0, req, overrideAccess: true } as never)) as unknown as Doc
        byTitle.set(nameKeyOf(item.title), m)
        all.push(m)
      }
      byNumber.set(item.number, m)
    }
    await follow(conn, repos.map((r) => r.repoId), m, repoId, put, byTitle)
  }

  // Gone only when the whole list was read. A clash is over once its number is placed, or no longer listed.
  const listed = new Set(list.items.map((i) => i.number))
  const missing = (e: MilestoneEntry) => list.complete && here(e) && !listed.has(e.number)
  for (const m of all) {
    const was = entriesOf(m)
    const now = was
      .filter((e) => !(e.clash && here(e) && (byNumber.has(e.number) || missing(e))))
      .map((e) => (!e.gone && !e.clash && !e.unsureCreate && missing(e) ? { ...e, gone: true as const } : e))
    if (now.length !== was.length || now.some((e, i) => e !== was[i])) await put(m, now)
  }
}

/** The source's values into the milestone, where only the source changed them. */
async function follow(conn: Doc, repoIds: number[], m: Doc, repoId: number, put: Put, byTitle: Map<string, Doc>): Promise<void> {
  const source = sourceOf(m, conn.id, repoIds)
  if (!source || source.repoId !== repoId) return
  const states = statesOf(m, source, byTitle)
  const more: Record<string, unknown> = {}
  for (const f of MILESTONE_FIELDS) if (states[f] === 'take') more[f] = source.values[f]
  const base = nextBase(source, states)
  const oldKey = nameKeyOf(String(m.title))
  await put(m, entriesOf(m).map((e) => (sameEntry(e, source) ? { ...e, base } : e)), more)
  if (more.title !== undefined) {
    byTitle.delete(oldKey)
    byTitle.set(nameKeyOf(String(m.title)), m)
  }
}

/** assessMilestone, and a rename onto a title another milestone of the project has is the person's to settle. */
function statesOf(m: Doc, e: MilestoneEntry, byTitle: ReadonlyMap<string, Doc>): MilestoneStates {
  const states = assessMilestone(m, e)
  const holder = byTitle.get(nameKeyOf(e.values.title))
  if (states.title === 'take' && holder && holder.id !== m.id) states.title = 'conflict'
  return states
}

/** A removed repository's, or a disconnected connection's, entries: gone from the milestones, which stay. */
export async function dropMilestoneEntries(payload: Payload, req: PayloadRequest, conn: Doc, repoIds: readonly number[] | null): Promise<void> {
  for (const m of await milestonesOf(payload, idOf(conn.project) as number, req)) {
    const was = entriesOf(m)
    const now = was.filter((e) => e.connection !== conn.id || (repoIds !== null && !repoIds.includes(e.repoId)))
    if (now.length !== was.length) await save(payload, req, m.id, { remote: now })
  }
}

/** What the Milestones pages show of the tracker. Text is GitHub's: drawn only as text. */
export interface MilestoneRemoteView {
  /** The repository its values come from; null: only in GameGrid, or gone from every repository. */
  source: { repo: string; number: number; counts: { open: number; closed: number } | null; readAt: string } | null
  /** Every repository of the connection that has it. */
  repos: string[]
  /** It was on the tracker and is deleted there: it stays in GameGrid. */
  gone: boolean
  /** Other milestones of the same title there, as 'owner/name #n': not merged. */
  clashes: string[]
  /** Fields that differ: 'local' stays in GameGrid until sent, 'conflict' is the person's to choose. */
  fields: Partial<Record<MilestoneField, { state: Exclude<MilestoneFieldState, 'same'>; local: string | null; remote: string | null }>>
  /** Repositories where a milestone.create returned 'unknown' and waits for user resolution. */
  unsureCreates?: { repo: string; at: string }[]
}
export interface ProjectMilestonesView {
  /** null: the project has no connection, so milestones come from GameGrid only. */
  connection: { id: number; repos: string[] } | null
  milestones: Record<number, MilestoneRemoteView>
  /** Display name of the project's connected tracker (e.g. 'GitHub'). */
  trackerName?: string
  /** True when the connection has two-way edits on and at least one granted repository. */
  canWrite?: boolean
  /** Repositories granted for writes on this connection. */
  grantedRepos?: string[]
}

const text = (v: unknown) => (typeof v === 'string' && v ? v : null)

/** GET side of the Milestones pages: each milestone's tracker side. No network. */
export async function projectMilestonesView(payload: Payload, project: number, writer?: TaskWriter): Promise<ProjectMilestonesView> {
  const conn = (await payload.find({ collection: COLLECTIONS.connections as never, where: { project: { equals: project } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
  if (!conn) return { connection: null, milestones: {} }
  const repos = reposOf(conn)
  const nameOf = (id: number) => repos.find((r) => r.repoId === id)?.fullName
  const kind = typeof conn.provider === 'string' && conn.provider ? conn.provider : 'unknown'
  const reg = trackerFor(kind)
  const desc = reg?.descriptor ?? descriptorFor(kind) ?? describeTracker(kind)
  const effectiveWriter = writer ?? reg?.writer ?? (getTaskSyncRuntime()?.provider.id === kind ? getTaskSyncRuntime()?.writer : undefined)
  const can = await writability(effectiveWriter, conn)
  const grantedRepos = can.edits === 'on' ? can.repos.filter((r) => !r.noGrant).map((r) => r.fullName) : []
  const canWrite = can.edits === 'on' && grantedRepos.length > 0 && desc.capabilities.milestones && Boolean(effectiveWriter?.createMilestone)
  const all = await milestonesOf(payload, project)
  const byTitle = new Map(all.map((m) => [nameKeyOf(String(m.title)), m]))
  const milestones: Record<number, MilestoneRemoteView> = {}
  for (const m of all) {
    const mine = entriesOf(m).filter((e) => e.connection === conn.id && nameOf(e.repoId))
    if (!mine.length) continue
    const source = sourceOf(m, conn.id, repos.map((r) => r.repoId))
    const fields: MilestoneRemoteView['fields'] = {}
    if (source) {
      const states = statesOf(m, source, byTitle)
      for (const f of MILESTONE_FIELDS) {
        const s = states[f]
        if (s === 'local' || s === 'conflict') fields[f] = { state: s, local: text(m[f]), remote: text(source.values[f]) }
      }
    }
    const unsureCreates = mine
      .filter((e) => e.unsureCreate)
      .map((e) => ({ repo: nameOf(e.repoId)!, at: e.unsureAt ?? e.readAt }))
    milestones[m.id] = {
      source: source ? { repo: nameOf(source.repoId)!, number: source.number, counts: source.counts, readAt: source.readAt } : null,
      repos: mine.filter((e) => !e.gone && !e.clash && !e.unsureCreate).map((e) => nameOf(e.repoId)!),
      gone: !source && !unsureCreates.length && mine.some((e) => e.gone),
      clashes: mine.filter((e) => e.clash).map((e) => `${nameOf(e.repoId)!} #${e.number}`),
      fields,
      ...(unsureCreates.length ? { unsureCreates } : {}),
    }
  }
  return {
    connection: { id: conn.id, repos: repos.map((r) => r.fullName) },
    milestones,
    trackerName: desc.name,
    canWrite,
    grantedRepos,
  }
}

/** The person's choice where a milestone differs: the source's value, or their own (which stays in GameGrid). No network. */
export async function resolveMilestone(payload: Payload, id: number, field: MilestoneField, choice: 'mine' | 'theirs'): Promise<{ ok: true } | { ok: false; why: 'not-linked' | 'title-taken' }> {
  return inTransaction(payload, async (req) => {
    const m = (await payload.find({ collection: 'milestones', where: { id: { equals: id } }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
    const conn = m ? ((await payload.find({ collection: COLLECTIONS.connections as never, where: { project: { equals: idOf(m.project) } } as never, limit: 1, depth: 0, req })).docs[0] as unknown as Doc | undefined) : undefined
    const source = m && conn ? sourceOf(m, conn.id, reposOf(conn).map((r) => r.repoId)) : undefined
    if (!m || !source) return { ok: false, why: 'not-linked' }
    if (choice === 'theirs' && field === 'title') {
      const taken = (await milestonesOf(payload, idOf(m.project) as number, req)).some((x) => x.id !== m.id && nameKeyOf(String(x.title)) === nameKeyOf(source.values.title))
      if (taken) return { ok: false, why: 'title-taken' }
    }
    const value = keyOf(source.values[field])
    const base = choice === 'mine' ? keepMine(source, field) : { local: { ...source.base.local, [field]: value }, remote: { ...source.base.remote, [field]: value } }
    const remote = entriesOf(m).map((e) => (sameEntry(e, source) ? { ...e, base } : e))
    await save(payload, req, m.id, { remote, ...(choice === 'theirs' ? { [field]: source.values[field] } : {}) })
    return { ok: true }
  })
}
