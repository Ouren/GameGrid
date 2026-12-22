/**
 * Persisted offline resend queue (Plan 3, Task 4): linked tasks whose Send failed with 'offline'
 * are stored on `task-connections.pendingSends` with the remote item snapshot they were edited
 * against. When the tracker is reachable again, `drainResends` verifies `matchesSnapshot` against
 * a fresh remote read (skipping if the issue changed remotely so the user chooses) and calls
 * `sendTask` — which STILL requires Electron main's confirmation window. Never auto-sends silently.
 */
import type { Payload } from 'payload'

import { inTransaction } from '../../model/tx'
import { ProviderError, type RemoteItemData } from '../providers/types'
import { idOf } from '../validate'
import { COLLECTIONS, refreshItem } from './engine'
import { resolveConnectionRuntime } from './runtime'
import { sendTask, type WriteDeps } from './writes'

export const MAX_RESENDS_PER_TICK = 5
const MAX_STORED_RESENDS = 200

export interface IssueSnapshot {
  remoteUpdatedAt?: string | null
  title?: string
  body?: string
  state?: string
  stateReason?: string | null
  labels?: string[]
  assignees?: string[]
  milestone?: string | null
}

export interface PendingSend {
  task: number
  at: string
  expected: IssueSnapshot
  profileId?: number | null
}

const G = globalThis as unknown as { __ggResendQueueDeps?: WriteDeps }

/** Registers default runtime deps so `enqueueResend(connId, taskId, expected)` and `drainResends(connId)` work without passing deps. */
export function setResendQueueDeps(deps: WriteDeps | undefined): void {
  G.__ggResendQueueDeps = deps
}

export const getResendQueueDeps = (): WriteDeps | undefined => G.__ggResendQueueDeps

const normList = (xs: unknown): string[] =>
  (Array.isArray(xs) ? xs.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : []).sort()

/** Builds an IssueSnapshot from a remote-items doc or RemoteItemData. */
export function snapshotForItem(item: Record<string, unknown> | RemoteItemData): IssueSnapshot {
  const rec = item as Record<string, unknown>
  return {
    remoteUpdatedAt: typeof rec.remoteUpdatedAt === 'string' ? rec.remoteUpdatedAt : null,
    title: typeof rec.title === 'string' ? rec.title : '',
    body: typeof rec.bodyMarkdown === 'string' ? rec.bodyMarkdown : '',
    state: typeof rec.state === 'string' ? rec.state : 'open',
    stateReason: typeof rec.stateReason === 'string' ? rec.stateReason : null,
    labels: normList(rec.labels),
    assignees: normList(rec.assignees),
    milestone: typeof rec.milestone === 'string' ? rec.milestone : null,
  }
}

/**
 * Checks whether the current remote item still matches the snapshot captured when the send was
 * queued. Any remote change returns false so `drainResends` skips instead of forcing over it.
 */
export function matchesSnapshot(expected: IssueSnapshot, current: Record<string, unknown> | RemoteItemData): boolean {
  const rec = current as Record<string, unknown>
  if (rec.missing) return false
  if (expected.remoteUpdatedAt !== undefined && expected.remoteUpdatedAt !== null) {
    if (typeof rec.remoteUpdatedAt === 'string' && rec.remoteUpdatedAt !== expected.remoteUpdatedAt) return false
  }
  if (expected.title !== undefined && String(rec.title ?? '') !== expected.title) return false
  if (expected.body !== undefined && String(rec.bodyMarkdown ?? '') !== expected.body) return false
  if (expected.state !== undefined && String(rec.state ?? '') !== expected.state) return false
  if (expected.stateReason !== undefined && (rec.stateReason ?? null) !== expected.stateReason) return false
  if (expected.milestone !== undefined && (rec.milestone ?? null) !== expected.milestone) return false
  if (expected.labels !== undefined && JSON.stringify(normList(rec.labels)) !== JSON.stringify(normList(expected.labels))) return false
  if (expected.assignees !== undefined && JSON.stringify(normList(rec.assignees)) !== JSON.stringify(normList(expected.assignees))) return false
  return true
}

export function pendingSendsOf(conn: Record<string, unknown>): PendingSend[] {
  if (!Array.isArray(conn.pendingSends)) return []
  return (conn.pendingSends as unknown[]).flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return []
    const o = raw as Record<string, unknown>
    const task = Number(o.task)
    if (!Number.isInteger(task) || task < 1) return []
    const expected = o.expected && typeof o.expected === 'object' ? (o.expected as IssueSnapshot) : {}
    return [
      {
        task,
        at: typeof o.at === 'string' ? o.at : '',
        expected,
        ...(typeof o.profileId === 'number' || o.profileId === null ? { profileId: o.profileId } : {}),
      },
    ]
  })
}

export async function setPendingSends(
  payload: Payload,
  connectionId: number,
  change: (list: PendingSend[]) => PendingSend[],
): Promise<void> {
  await inTransaction(payload, async (req) => {
    const conn = (await payload.find({ collection: COLLECTIONS.connections as never, where: { id: { equals: connectionId } } as never, limit: 1, depth: 0, req })).docs[0] as
      | (Record<string, unknown> & { id: number })
      | undefined
    if (!conn) return
    const next = change(pendingSendsOf(conn)).slice(-MAX_STORED_RESENDS)
    await payload.update({
      collection: COLLECTIONS.connections as never,
      id: conn.id,
      data: { pendingSends: next } as never,
      req,
      depth: 0,
    })
  })
}

/** Persists a task in the connection's offline resend queue (deduplicated per task). */
export async function enqueueResend(
  connectionId: string | number,
  taskId: string | number,
  expected: IssueSnapshot,
  opts?: { payload?: Payload; profileId?: number | null; now?: () => Date },
): Promise<void> {
  const payload = opts?.payload ?? G.__ggResendQueueDeps?.payload
  if (!payload) throw new Error('enqueueResend requires payload or configured resend queue runtime')
  const connId = Number(connectionId)
  const tid = Number(taskId)
  if (!Number.isInteger(connId) || connId < 1 || !Number.isInteger(tid) || tid < 1) return
  const at = (opts?.now ?? G.__ggResendQueueDeps?.now ?? (() => new Date()))().toISOString()
  await setPendingSends(payload, connId, (list) => [
    ...list.filter((e) => e.task !== tid),
    { task: tid, at, expected, ...(opts?.profileId !== undefined ? { profileId: opts.profileId } : {}) },
  ])
}

const TRANSIENT_REASONS = new Set(['offline', 'rate-limited', 'signed-out', 'no-input', 'busy', 'cooling-down'])

/**
 * Offers up to MAX_RESENDS_PER_TICK queued offline sends for `connectionId` through `sendTask`
 * (and therefore through Electron main's confirmation window). Skips any entry whose remote item
 * changed since enqueue, refreshing the mirror so the task surfaces as "Needs a choice".
 * With `checkOnly: true`, verifies snapshots and refreshes conflicts without attempting un-armed writes.
 */
export async function drainResends(
  connectionId: string | number,
  depsOverride?: WriteDeps,
  opts?: { checkOnly?: boolean },
): Promise<{ offered: number; skipped: number }> {
  const fallback = depsOverride ?? G.__ggResendQueueDeps
  const connId = Number(connectionId)
  if (!Number.isInteger(connId) || connId < 1) return { offered: 0, skipped: 0 }

  const lookupPayload = fallback?.payload
  if (!lookupPayload) return { offered: 0, skipped: 0 }

  const conn = (await lookupPayload.find({ collection: COLLECTIONS.connections as never, where: { id: { equals: connId } } as never, limit: 1, depth: 0 })).docs[0] as
    | (Record<string, unknown> & { id: number })
    | undefined
  if (!conn) return { offered: 0, skipped: 0 }

  const resolved = depsOverride ? null : resolveConnectionRuntime(conn)
  const deps: WriteDeps | undefined =
    depsOverride ??
    (resolved ? { payload: lookupPayload, provider: resolved.provider, writer: resolved.writer, accounts: resolved.accounts } : fallback)
  if (!deps || (!opts?.checkOnly && !deps.writer)) return { offered: 0, skipped: 0 }
  const { payload, provider } = deps

  // Deduplicate by task id (preserving order) so a task is never offered twice across restarts.
  const seen = new Set<number>()
  const queue = pendingSendsOf(conn).filter((e) => (seen.has(e.task) ? false : (seen.add(e.task), true)))
  if (!queue.length) return { offered: 0, skipped: 0 }

  let offered = 0
  let skipped = 0
  const remove = (tid: number) => setPendingSends(payload, connId, (list) => list.filter((e) => e.task !== tid))

  for (const entry of queue.slice(0, MAX_RESENDS_PER_TICK)) {
    const link = (await payload.find({ collection: COLLECTIONS.links as never, where: { task: { equals: entry.task } } as never, limit: 1, depth: 0 })).docs[0] as
      | (Record<string, unknown> & { id: number })
      | undefined
    if (!link || idOf(link.connection) !== connId) {
      await remove(entry.task)
      skipped++
      continue
    }
    const item = (await payload.findByID({ collection: COLLECTIONS.items as never, id: idOf(link.remoteItem) as number, depth: 0 }).catch(() => null)) as
      | (Record<string, unknown> & { id: number })
      | null
    if (!item) {
      await remove(entry.task)
      skipped++
      continue
    }

    // Read the live remote item to check snapshot freshness before asking main's window.
    let got
    try {
      got = await provider.get(String(conn.accountId), String(item.repo), Number(item.number))
    } catch (e) {
      if (e instanceof ProviderError && (e.kind === 'network' || e.kind === 'rate_limited' || e.kind === 'unauthorized')) {
        // Still offline / rate-limited / signed-out: keep queued entries intact for the next online tick.
        break
      }
      await remove(entry.task)
      skipped++
      continue
    }

    if ('missing' in got) {
      await remove(entry.task)
      skipped++
      continue
    }

    if (!matchesSnapshot(entry.expected, got.item)) {
      // Remote changed while offline: refresh mirror so the task surfaces as conflict ("Needs a choice"), never force.
      await refreshItem({ payload, provider, now: deps.now }, connId, String(item.repo), Number(item.number), { got }).catch(() => undefined)
      await remove(entry.task)
      skipped++
      continue
    }

    if (opts?.checkOnly) continue

    const answer = await sendTask(deps, entry.task, { profileId: entry.profileId ?? null, skipOfflineEnqueue: true })
    if (answer.kind === 'not-sent' && TRANSIENT_REASONS.has(answer.reason)) {
      // Back offline mid-drain: keep remaining entries queued.
      break
    }
    await remove(entry.task)
    if (answer.kind === 'sent' || (answer.kind === 'not-sent' && answer.reason === 'cancelled')) {
      offered++
    } else {
      skipped++
    }
  }

  return { offered, skipped }
}
