/**
 * Explicit milestone writes (docs/integrations/comments-sync.md §"Milestones: the write side"):
 * create, update, delete, and unsure-create resolution, all through TaskWriter and Electron main's
 * confirmation window. Tracker-neutral: zero hardcoded tracker names. Server only.
 */
import type { Payload } from 'payload'

import { nameKeyOf } from '../../collections/TaskCollections'
import { inTransaction } from '../../model/tx'
import type {
  MilestoneCreateInput,
  MilestoneExpected,
  MilestoneUpdateInput,
  TrackerNotSentReason,
  WriteTarget,
} from '../providers/types'
import { idOf } from '../validate'
import { COLLECTIONS, reposOf } from './engine'
import {
  assessMilestone,
  entriesOf,
  entryIn,
  keyOf,
  MILESTONE_FIELDS,
  sourceOf,
  usable,
  type MilestoneEntry,
  type MilestoneField,
  type MilestoneValues,
} from './milestoneEntries'
import type {
  MilestoneDeleteAnswer,
  MilestoneRepoWriteResult,
  MilestoneResolveUnsureAnswer,
  MilestoneSendAnswer,
} from './screenTypes'
import { clearKnownMilestones, writability, type WriteDeps } from './writes'

type Doc = Record<string, unknown> & { id: number }

const fold = (s: string) => s.toLowerCase()

const STOP_BATCH_REASONS: ReadonlySet<TrackerNotSentReason> = new Set([
  'cancelled',
  'offline',
  'signed-out',
  'stopped',
  'no-grant',
  'rate-limited',
  'cooling-down',
  'expired',
  'busy',
  'no-input',
])

const one = async (payload: Payload, collection: string, where: Record<string, unknown>): Promise<Doc | undefined> =>
  (await payload.find({ collection: collection as never, where: where as never, limit: 1, depth: 0, overrideAccess: true } as never)).docs[0] as unknown as Doc | undefined

const milestoneValuesOf = (m: Doc): MilestoneValues => ({
  title: String(m.title ?? ''),
  description: typeof m.description === 'string' && m.description ? m.description : null,
  dueOn: typeof m.dueOn === 'string' && m.dueOn ? m.dueOn : null,
  state: m.state === 'closed' ? 'closed' : 'open',
})

const agreedBaseOf = (v: MilestoneValues): MilestoneEntry['base'] => {
  const local: Partial<Record<MilestoneField, string>> = {}
  const remote: Partial<Record<MilestoneField, string>> = {}
  for (const f of MILESTONE_FIELDS) {
    const k = keyOf(v[f])
    local[f] = k
    remote[f] = k
  }
  return { local, remote }
}

const sameRepoEntry = (e: MilestoneEntry, connectionId: number, repoId: number) => e.connection === connectionId && e.repoId === repoId

async function saveRemote(payload: Payload, milestoneId: number, remote: MilestoneEntry[]): Promise<Doc> {
  return (await payload.update({
    collection: 'milestones',
    id: milestoneId,
    data: { remote } as never,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Doc
}

/**
 * Sends a milestone's creation or unsent field edits to one or more connected repositories.
 * Default target: the source repository when already synced, or the single granted repository when
 * local-only. Additional repositories are only written when explicitly requested in `opts.repos` / `opts.repo`.
 */
export async function sendMilestone(
  deps: WriteDeps,
  milestoneId: number,
  opts: { repo?: string; repos?: string[] } = {},
): Promise<MilestoneSendAnswer> {
  const { payload, writer } = deps
  const now = deps.now ?? (() => new Date())
  let milestone = await one(payload, 'milestones', { id: { equals: milestoneId } })
  if (!milestone) return { kind: 'not-sent', reason: 'not-found', results: [] }
  const conn = await one(payload, COLLECTIONS.connections, { project: { equals: idOf(milestone.project) } })
  if (!conn) return { kind: 'not-sent', reason: 'not-found', results: [] }

  const can = await writability(writer, conn)
  if (can.edits === 'off') return { kind: 'not-sent', reason: 'no-grant', results: [] }
  if (can.edits === 'stopped') return { kind: 'not-sent', reason: 'stopped', results: [] }
  if (can.edits === 'unknown') return { kind: 'not-sent', reason: 'grant-unknown', results: [] }
  if (!writer?.createMilestone || !writer.updateMilestone) return { kind: 'not-sent', reason: 'stopped', results: [] }

  const allRepos = can.repos
  const grantedRepos = allRepos.filter((r) => !r.noGrant)
  const repoIds = allRepos.map((r) => r.repoId)
  const source = sourceOf(milestone, conn.id, repoIds)

  const requestedNames: string[] = []
  if (opts.repos?.length) {
    for (const r of opts.repos) if (r && !requestedNames.some((x) => fold(x) === fold(r))) requestedNames.push(r)
  } else if (opts.repo) {
    requestedNames.push(opts.repo)
  } else if (source) {
    const srcRepo = allRepos.find((r) => r.repoId === source.repoId)
    if (srcRepo) requestedNames.push(srcRepo.fullName)
  } else if (grantedRepos.length === 1) {
    requestedNames.push(grantedRepos[0]!.fullName)
  } else if (grantedRepos.length === 0) {
    return { kind: 'not-sent', reason: 'no-grant', results: [] }
  } else {
    return { kind: 'not-sent', reason: 'invalid', results: [] }
  }

  const results: MilestoneRepoWriteResult[] = []
  const accountId = String(conn.accountId)

  for (const name of requestedNames) {
    const repo = allRepos.find((r) => fold(r.fullName) === fold(name))
    if (!repo) {
      results.push({ repo: name, kind: 'not-sent', reason: 'not-found' })
      continue
    }
    if (repo.noGrant) {
      results.push({ repo: repo.fullName, kind: 'not-sent', reason: 'no-grant' })
      continue
    }

    const entries = entriesOf(milestone)
    const unsure = entries.find((e) => sameRepoEntry(e, conn.id, repo.repoId) && e.unsureCreate)
    if (unsure) {
      // Never auto-resend an uncertain create until the user resolves it.
      results.push({ repo: repo.fullName, kind: 'unknown' })
      continue
    }

    const existing = entryIn(milestone, conn.id, repo.repoId)
    const target: WriteTarget = { accountId, repo: repo.fullName, repoId: repo.repoId }
    const localVals = milestoneValuesOf(milestone)

    if (!existing) {
      const createInput: MilestoneCreateInput = {
        title: localVals.title,
        ...(localVals.description !== null ? { description: localVals.description } : {}),
        ...(localVals.dueOn !== null ? { dueOn: localVals.dueOn } : {}),
        ...(localVals.state !== 'open' ? { state: localVals.state } : {}),
      }
      const outcome = await writer.createMilestone(target, createInput)
      const at = now().toISOString()
      if (outcome.kind === 'saved') {
        const savedVals: MilestoneValues = {
          title: outcome.title ?? localVals.title,
          description: outcome.description !== undefined ? outcome.description : localVals.description,
          dueOn: outcome.dueOn !== undefined ? outcome.dueOn : localVals.dueOn,
          state: outcome.state ?? localVals.state,
        }
        const freshEntry: MilestoneEntry = {
          connection: conn.id,
          repoId: repo.repoId,
          number: outcome.number,
          title: savedVals.title,
          values: savedVals,
          counts: null,
          base: agreedBaseOf(savedVals),
          readAt: at,
        }
        const nextEntries = [...entries.filter((e) => !(sameRepoEntry(e, conn.id, repo.repoId) && (e.gone || e.clash || e.unsureCreate))), freshEntry]
        milestone = await saveRemote(payload, milestone.id, nextEntries)
        clearKnownMilestones(conn.id, repo.fullName)
        results.push({ repo: repo.fullName, kind: 'sent', action: 'created', number: outcome.number })
      } else if (outcome.kind === 'unknown') {
        const unsureEntry: MilestoneEntry = {
          connection: conn.id,
          repoId: repo.repoId,
          number: 0,
          title: localVals.title,
          values: localVals,
          counts: null,
          base: { local: {}, remote: {} },
          readAt: at,
          unsureCreate: true,
          unsureAt: at,
        }
        const nextEntries = [...entries.filter((e) => !(sameRepoEntry(e, conn.id, repo.repoId) && e.unsureCreate)), unsureEntry]
        milestone = await saveRemote(payload, milestone.id, nextEntries)
        results.push({ repo: repo.fullName, kind: 'unknown' })
      } else if (outcome.kind === 'conflict') {
        results.push({ repo: repo.fullName, kind: 'conflict' })
      } else {
        results.push({ repo: repo.fullName, kind: 'not-sent', reason: outcome.reason, ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}) })
        if (STOP_BATCH_REASONS.has(outcome.reason)) break
      }
      continue
    }

    // Update existing remote milestone in this repository.
    const isSource = source !== undefined && sameRepoEntry(source, conn.id, repo.repoId) && source.number === existing.number
    const changed: MilestoneField[] = []
    if (isSource) {
      const states = assessMilestone(milestone, existing)
      const conflicts = MILESTONE_FIELDS.filter((f) => states[f] === 'conflict')
      if (conflicts.length) {
        results.push({ repo: repo.fullName, kind: 'conflict', fields: conflicts })
        continue
      }
      for (const f of MILESTONE_FIELDS) if (states[f] === 'local') changed.push(f)
    } else {
      for (const f of MILESTONE_FIELDS) {
        if (keyOf(milestone[f]) !== keyOf(existing.values[f])) changed.push(f)
      }
    }

    if (!changed.length) {
      results.push({ repo: repo.fullName, kind: 'nothing' })
      continue
    }

    const input: MilestoneUpdateInput = { number: existing.number }
    const expected: MilestoneExpected = {}
    for (const f of changed) {
      if (f === 'title') {
        input.title = localVals.title
        expected.title = existing.values.title
      } else if (f === 'description') {
        input.description = localVals.description
        expected.description = existing.values.description
      } else if (f === 'dueOn') {
        input.dueOn = localVals.dueOn
        expected.dueOn = existing.values.dueOn
      } else if (f === 'state') {
        input.state = localVals.state
        expected.state = existing.values.state
      }
    }

    const outcome = await writer.updateMilestone(target, input, expected)
    const at = now().toISOString()
    if (outcome.kind === 'saved') {
      const nextVals: MilestoneValues = {
        title: outcome.title ?? (input.title !== undefined ? input.title : existing.values.title),
        description: outcome.description !== undefined ? outcome.description : input.description !== undefined ? input.description : existing.values.description,
        dueOn: outcome.dueOn !== undefined ? outcome.dueOn : input.dueOn !== undefined ? input.dueOn : existing.values.dueOn,
        state: outcome.state ?? (input.state !== undefined ? input.state : existing.values.state),
      }
      const nextBase: MilestoneEntry['base'] = {
        local: { ...existing.base.local },
        remote: { ...existing.base.remote },
      }
      for (const f of changed) {
        const k = keyOf(nextVals[f])
        nextBase.local[f] = k
        nextBase.remote[f] = k
      }
      const oldTitle = existing.title
      const updatedEntry: MilestoneEntry = {
        ...existing,
        title: nextVals.title,
        values: nextVals,
        base: nextBase,
        readAt: at,
      }
      const nextEntries = entries.map((e) => (e === existing ? updatedEntry : e))
      milestone = await saveRemote(payload, milestone.id, nextEntries)
      if (oldTitle !== nextVals.title) {
        await payload
          .update({
            collection: COLLECTIONS.items as never,
            where: { and: [{ connection: { equals: conn.id } }, { repo: { equals: repo.fullName } }, { milestone: { equals: oldTitle } }] } as never,
            data: { milestone: nextVals.title } as never,
            depth: 0,
            overrideAccess: true,
          } as never)
          .catch(() => undefined)
      }
      clearKnownMilestones(conn.id, repo.fullName)
      results.push({ repo: repo.fullName, kind: 'sent', action: 'updated', number: existing.number })
    } else if (outcome.kind === 'conflict') {
      const cur = outcome.current
      const mergedVals: MilestoneValues = {
        title: cur.title !== undefined ? cur.title : existing.values.title,
        description: cur.description !== undefined ? cur.description : existing.values.description,
        dueOn: cur.dueOn !== undefined ? cur.dueOn : existing.values.dueOn,
        state: cur.state !== undefined ? cur.state : existing.values.state,
      }
      const updatedEntry: MilestoneEntry = {
        ...existing,
        title: mergedVals.title,
        values: mergedVals,
        readAt: at,
      }
      milestone = await saveRemote(payload, milestone.id, entries.map((e) => (e === existing ? updatedEntry : e)))
      results.push({ repo: repo.fullName, kind: 'conflict', fields: changed })
    } else if (outcome.kind === 'unknown') {
      if (outcome.current) {
        const cur = outcome.current
        const mergedVals: MilestoneValues = {
          title: cur.title !== undefined ? cur.title : existing.values.title,
          description: cur.description !== undefined ? cur.description : existing.values.description,
          dueOn: cur.dueOn !== undefined ? cur.dueOn : existing.values.dueOn,
          state: cur.state !== undefined ? cur.state : existing.values.state,
        }
        milestone = await saveRemote(payload, milestone.id, entries.map((e) => (e === existing ? { ...existing, title: mergedVals.title, values: mergedVals, readAt: at } : e)))
      }
      results.push({ repo: repo.fullName, kind: 'unknown' })
    } else {
      if (outcome.reason === 'not-found') {
        milestone = await saveRemote(payload, milestone.id, entries.map((e) => (e === existing ? { ...existing, gone: true as const } : e)))
      }
      results.push({ repo: repo.fullName, kind: 'not-sent', reason: outcome.reason, ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}) })
      if (STOP_BATCH_REASONS.has(outcome.reason)) break
    }
  }

  if (results.some((r) => r.kind === 'sent')) return { kind: 'sent', results }
  const firstConflict = results.find((r) => r.kind === 'conflict')
  if (firstConflict) return { kind: 'conflict', results }
  if (results.some((r) => r.kind === 'unknown')) return { kind: 'unknown', results }
  const firstNotSent = results.find((r): r is Extract<MilestoneRepoWriteResult, { kind: 'not-sent' }> => r.kind === 'not-sent')
  if (firstNotSent) {
    return {
      kind: 'not-sent',
      reason: firstNotSent.reason,
      ...(firstNotSent.retryAt ? { retryAt: firstNotSent.retryAt } : {}),
      results,
    }
  }
  return { kind: 'nothing', results }
}

/**
 * Deletes a milestone with explicit user choice:
 *  - 'local-only': deletes the local milestone; remote repositories are untouched.
 *  - 'remote-only': deletes on chosen repo(s) (default: source repo) via main's window, keeping local milestone & tasks intact.
 *  - 'also-remote': deletes on chosen repo(s) via main's window first; deletes local milestone only if all remote deletes succeed.
 */
export async function deleteMilestoneSync(
  deps: { payload: Payload; writer?: WriteDeps['writer']; provider?: WriteDeps['provider'] },
  milestoneId: number,
  opts: { choice: 'local-only' | 'remote-only' | 'also-remote'; repos?: string[] },
): Promise<MilestoneDeleteAnswer> {
  const { payload, writer } = deps
  let milestone = await one(payload, 'milestones', { id: { equals: milestoneId } })
  if (!milestone) return { ok: false, deletedLocal: false, results: [], reason: 'not-found' }

  if (opts.choice === 'local-only') {
    await payload.delete({ collection: 'milestones', id: milestone.id, depth: 0, overrideAccess: true } as never)
    return { ok: true, deletedLocal: true, results: [] }
  }

  const conn = await one(payload, COLLECTIONS.connections, { project: { equals: idOf(milestone.project) } })
  if (!conn) {
    if (opts.choice === 'also-remote') {
      await payload.delete({ collection: 'milestones', id: milestone.id, depth: 0, overrideAccess: true } as never)
      return { ok: true, deletedLocal: true, results: [] }
    }
    return { ok: false, deletedLocal: false, results: [], reason: 'not-found' }
  }

  const can = await writability(writer, conn)
  const allRepos = can.repos
  const repoIds = allRepos.map((r) => r.repoId)
  const source = sourceOf(milestone, conn.id, repoIds)
  const usableEntries = entriesOf(milestone).filter((e) => e.connection === conn.id && usable(e))

  const targets: { repo: (typeof allRepos)[number]; entry: MilestoneEntry }[] = []
  if (opts.repos?.length) {
    for (const name of opts.repos) {
      const repo = allRepos.find((r) => fold(r.fullName) === fold(name))
      const entry = repo ? usableEntries.find((e) => e.repoId === repo.repoId) : undefined
      if (repo && entry && !targets.some((t) => t.repo.repoId === repo.repoId)) targets.push({ repo, entry })
    }
  } else if (source) {
    const repo = allRepos.find((r) => r.repoId === source.repoId)
    if (repo) targets.push({ repo, entry: source })
  }

  if (!targets.length) {
    if (opts.choice === 'also-remote') {
      await payload.delete({ collection: 'milestones', id: milestone.id, depth: 0, overrideAccess: true } as never)
      return { ok: true, deletedLocal: true, results: [] }
    }
    return { ok: false, deletedLocal: false, results: [], reason: 'not-found' }
  }

  if (can.edits === 'off') return { ok: false, deletedLocal: false, results: [], reason: 'no-grant' }
  if (can.edits === 'stopped') return { ok: false, deletedLocal: false, results: [], reason: 'stopped' }
  if (can.edits === 'unknown') return { ok: false, deletedLocal: false, results: [], reason: 'grant-unknown' }
  if (!writer?.deleteMilestone) return { ok: false, deletedLocal: false, results: [], reason: 'stopped' }

  const results: MilestoneRepoWriteResult[] = []
  const accountId = String(conn.accountId)

  for (const { repo, entry } of targets) {
    if (repo.noGrant) {
      results.push({ repo: repo.fullName, kind: 'not-sent', reason: 'no-grant' })
      break
    }
    const outcome = await writer.deleteMilestone({ accountId, repo: repo.fullName, repoId: repo.repoId }, entry.number, entry.title)
    if (outcome.kind === 'saved' || (outcome.kind === 'not_sent' && outcome.reason === 'not-found')) {
      const nextEntries = entriesOf(milestone).filter((e) => !(sameRepoEntry(e, conn.id, repo.repoId) && e.number === entry.number))
      milestone = await saveRemote(payload, milestone.id, nextEntries)
      clearKnownMilestones(conn.id, repo.fullName)
      results.push({ repo: repo.fullName, kind: 'sent', action: 'deleted', number: entry.number })
    } else if (outcome.kind === 'conflict') {
      const cur = outcome.current
      const mergedVals: MilestoneValues = {
        title: cur.title !== undefined ? cur.title : entry.values.title,
        description: cur.description !== undefined ? cur.description : entry.values.description,
        dueOn: cur.dueOn !== undefined ? cur.dueOn : entry.values.dueOn,
        state: cur.state !== undefined ? cur.state : entry.values.state,
      }
      milestone = await saveRemote(
        payload,
        milestone.id,
        entriesOf(milestone).map((e) => (sameRepoEntry(e, conn.id, repo.repoId) && e.number === entry.number ? { ...e, title: mergedVals.title, values: mergedVals } : e)),
      )
      results.push({ repo: repo.fullName, kind: 'conflict' })
      break
    } else if (outcome.kind === 'unknown') {
      results.push({ repo: repo.fullName, kind: 'unknown' })
      break
    } else {
      results.push({ repo: repo.fullName, kind: 'not-sent', reason: outcome.reason, ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}) })
      break
    }
  }

  const allSucceeded = results.length === targets.length && results.every((r) => r.kind === 'sent')
  const firstNotSent = results.find((r): r is Extract<MilestoneRepoWriteResult, { kind: 'not-sent' }> => r.kind === 'not-sent')

  if (opts.choice === 'also-remote' && allSucceeded) {
    await payload.delete({ collection: 'milestones', id: milestone.id, depth: 0, overrideAccess: true } as never)
    return { ok: true, deletedLocal: true, results }
  }

  return {
    ok: allSucceeded,
    deletedLocal: false,
    results,
    ...(firstNotSent ? { reason: firstNotSent.reason, ...(firstNotSent.retryAt ? { retryAt: firstNotSent.retryAt } : {}) } : {}),
  }
}

/**
 * Resolves an unsure milestone.create on a repository:
 *  - 'retry': removes the unsure marker so the next explicit Send tries creating again.
 *  - 'already-sent': reads the repo's milestones list, matches by title (case-insensitive), and links it without creating a duplicate.
 */
export async function resolveUnsureMilestone(
  deps: { payload: Payload; provider?: WriteDeps['provider']; now?: () => Date },
  milestoneId: number,
  repoName: string,
  choice: 'retry' | 'already-sent',
): Promise<MilestoneResolveUnsureAnswer> {
  const { payload, provider } = deps
  const now = deps.now ?? (() => new Date())
  const milestone = await one(payload, 'milestones', { id: { equals: milestoneId } })
  if (!milestone) return { ok: false, why: 'not-found' }
  const conn = await one(payload, COLLECTIONS.connections, { project: { equals: idOf(milestone.project) } })
  if (!conn) return { ok: false, why: 'not-found' }
  const repo = reposOf(conn).find((r) => fold(r.fullName) === fold(repoName))
  if (!repo) return { ok: false, why: 'not-found' }

  const entries = entriesOf(milestone)
  const unsure = entries.find((e) => sameRepoEntry(e, conn.id, repo.repoId) && e.unsureCreate)
  if (!unsure) return { ok: false, why: 'not-unsure' }

  if (choice === 'retry') {
    await saveRemote(payload, milestone.id, entries.filter((e) => e !== unsure))
    return { ok: true }
  }

  // 'already-sent': read the repo's milestones and match by title without creating a duplicate.
  if (!provider?.milestoneList) return { ok: false, why: 'not-found-on-remote' }
  const list = await provider.milestoneList(String(conn.accountId), repo.fullName)
  const wantKey = nameKeyOf(String(milestone.title ?? ''))
  const found = list.items.find((it) => nameKeyOf(it.title) === wantKey)
  if (!found) return { ok: false, why: 'not-found-on-remote' }

  const at = now().toISOString()
  const matchedEntry: MilestoneEntry = {
    connection: conn.id,
    repoId: repo.repoId,
    number: found.number,
    title: found.title,
    values: { title: found.title, description: found.description, dueOn: found.dueOn, state: found.state },
    counts: found.counts,
    base: agreedBaseOf({ title: found.title, description: found.description, dueOn: found.dueOn, state: found.state }),
    readAt: at,
  }
  await inTransaction(payload, async (req) => {
    const live = (await payload.findByID({ collection: 'milestones', id: milestone.id, depth: 0, req, overrideAccess: true } as never)) as unknown as Doc
    const next = [...entriesOf(live).filter((e) => !(sameRepoEntry(e, conn.id, repo.repoId) && (e.unsureCreate || e.gone || e.clash || e.number === found.number))), matchedEntry]
    await payload.update({ collection: 'milestones', id: milestone.id, data: { remote: next } as never, depth: 0, req, overrideAccess: true } as never)
  })
  clearKnownMilestones(conn.id, repo.fullName)
  return { ok: true, matchedNumber: found.number }
}
