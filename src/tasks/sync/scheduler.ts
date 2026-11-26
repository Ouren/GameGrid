/**
 * The task sync scheduler (docs/contracts/tasks-t2.md §4.3), on the pattern of src/github/poller.ts:
 * one pass at a time, each connection on its own `pollSec`, a per-connection wait after errors with
 * exponential back-off, a pause after 3 failures, a daily reconcile, and the shared GitHub budget.
 * Runs only while the app is open; nothing starts by itself (step S4 wires it to the real broker).
 * Server only.
 */
import type { Payload } from 'payload'

import { ProviderError } from '../providers/types'
import { COLLECTIONS, reconcile, syncConnection, type EngineDeps, type SyncResult } from './engine'

export const TICK_MS = 30_000
export const MAX_FAILURES = 3
export const RECONCILE_EVERY_MS = 24 * 3600_000

/** What the scheduler reads from the shared budget (Connections' src/github/budget.ts). */
export interface BudgetLike {
  /** ms to wait before the next call; 0 when free. */
  waitMs(now: Date): number
  /** Poll-interval multiplier: 1 normally, more when the budget runs low. */
  stretch(): number
}

const freeBudget: BudgetLike = { waitMs: () => 0, stretch: () => 1 }

export interface SchedulerDeps extends EngineDeps {
  budget?: BudgetLike
  tickMs?: number
  /** Injected for tests; defaults to setTimeout. Must return a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void
}

export interface ConnectionStatus {
  waitingUntil?: string
  failures: number
  lastReconcileAt?: string
  last?: SyncResult
}

export function createTaskSyncScheduler(deps: SchedulerDeps) {
  const now = deps.now ?? (() => new Date())
  const budget = deps.budget ?? freeBudget
  const tickMs = deps.tickMs ?? TICK_MS
  const schedule =
    deps.schedule ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return () => clearTimeout(t)
    })
  const status = new Map<number, ConnectionStatus>()
  let running = false
  let cancel: (() => void) | undefined
  let inFlight: Promise<void> | undefined

  const statusOf = (id: number) => {
    let s = status.get(id)
    if (!s) status.set(id, (s = { failures: 0 }))
    return s
  }

  async function runOne(payload: Payload, conn: Record<string, unknown> & { id: number }, force: boolean): Promise<void> {
    const s = statusOf(conn.id)
    const t = now()
    if (!force) {
      if (conn.state === 'paused' || conn.state === 'needs-signin') return
      if (s.waitingUntil && new Date(s.waitingUntil) > t) return
      const last = conn.lastPolledAt ? new Date(String(conn.lastPolledAt)).getTime() : 0
      const every = Math.max(60, Number(conn.pollSec ?? 300)) * 1000 * budget.stretch()
      if (t.getTime() - last < every) return
    }
    try {
      const r = await syncConnection(deps, conn.id)
      s.last = r
      if (r.state === 'idle') {
        s.failures = 0
        delete s.waitingUntil
        if (!s.lastReconcileAt || t.getTime() - new Date(s.lastReconcileAt).getTime() >= RECONCILE_EVERY_MS) {
          await reconcile(deps, conn.id)
          s.lastReconcileAt = t.toISOString()
        }
        return
      }
      if (r.state === 'error') failed(payload, conn.id, s, t)
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'rate_limited' && e.retryAt) {
        s.waitingUntil = e.retryAt.toISOString() // waiting is not a failure
        return
      }
      failed(payload, conn.id, s, t)
    }
  }

  function failed(payload: Payload, id: number, s: ConnectionStatus, t: Date) {
    s.failures++
    s.waitingUntil = new Date(t.getTime() + tickMs * 2 ** (s.failures - 1)).toISOString()
    if (s.failures >= MAX_FAILURES) {
      void payload.update({ collection: COLLECTIONS.connections as never, id, data: { state: 'paused' } as never, depth: 0 }).catch(() => undefined)
    }
  }

  /** One pass over every connection. Safe to call by hand. */
  async function tick(): Promise<void> {
    if (inFlight) return inFlight
    inFlight = (async () => {
      if (budget.waitMs(now()) > 0) return
      const conns = (await deps.payload.find({ collection: COLLECTIONS.connections as never, limit: 0, pagination: false, depth: 0 })).docs as unknown as (Record<string, unknown> & { id: number })[]
      for (const c of conns) {
        if (budget.waitMs(now()) > 0) return
        await runOne(deps.payload, c, false)
      }
    })()
    try {
      await inFlight
    } finally {
      inFlight = undefined
    }
  }

  /** "Sync now": resumes a paused or failing connection and polls it right away. */
  async function syncNow(connectionId: number): Promise<SyncResult | undefined> {
    status.set(connectionId, { failures: 0 })
    await deps.payload.update({ collection: COLLECTIONS.connections as never, id: connectionId, data: { state: 'idle' } as never, depth: 0 })
    if (inFlight) await inFlight
    const conn = (await deps.payload.findByID({ collection: COLLECTIONS.connections as never, id: connectionId, depth: 0 })) as unknown as Record<string, unknown> & { id: number }
    await runOne(deps.payload, conn, true)
    return statusOf(connectionId).last
  }

  function loop() {
    if (!running) return
    cancel = schedule(() => {
      void tick()
        .catch(() => undefined)
        .finally(loop)
    }, tickMs)
  }

  return {
    tick,
    syncNow,
    status: (id: number): ConnectionStatus => ({ ...statusOf(id) }),
    start() {
      if (running) return
      running = true
      loop()
    },
    stop() {
      running = false
      cancel?.()
      cancel = undefined
    },
  }
}

export type TaskSyncScheduler = ReturnType<typeof createTaskSyncScheduler>
