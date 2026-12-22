/**
 * The task sync scheduler (docs/contracts/tasks-t2.md §4.3), on the pattern of src/github/poller.ts:
 * one pass at a time, each connection on its own `pollSec`, a per-connection wait after errors with
 * exponential back-off, a pause after 3 failures, a daily reconcile, a reconcile of every linked
 * item after "Sync now" (at most once per 10 minutes per connection), and the shared GitHub budget.
 * Runs only while the app is open; nothing starts by itself (step S4 wires it to the real broker).
 *
 *  - Every pass, timer or "Sync now", runs through ONE queue, so a connection is never synced twice
 *    at the same time (review 2).
 *  - A rate limit is a wait until GitHub's retry time (at least 60 s), never a failure (review 1).
 *  - Reconcile errors are separate from sync failures and never pause a connection (review 13).
 * Server only.
 */

import { publishTaskSync } from '../../runtime/events'
import { ProviderError, type TaskWriter } from '../providers/types'
import { idOf } from '../validate'
import { refreshPeople } from '../people'
import { COLLECTIONS, reconcile, syncConnection, type EngineDeps, type SyncResult } from './engine'
import { drainResends, pendingSendsOf } from './resendQueue'
import { getTrackerRuntime } from './runtime'

export const TICK_MS = 30_000
export const CATCHUP_TICK_MS = 2_000
const MAX_CONSECUTIVE_CATCHUPS = 10
export const MAX_FAILURES = 3
export const RECONCILE_EVERY_MS = 24 * 3600_000
/** "Sync now" also reconciles every linked item, so a deleted issue shows at once: at most this often per connection. */
export const SYNC_NOW_RECONCILE_MS = 10 * 60_000
/** The least a rate limit waits, whatever GitHub's headers say. */
export const MIN_RATE_WAIT_MS = 60_000

/** What the scheduler reads from the shared budget (Connections' src/github/budget.ts). */
export interface BudgetLike {
  /** ms to wait before the next call; 0 when free. */
  waitMs(now?: Date): number
  /** Poll-interval multiplier: 1 normally, more when the budget runs low. */
  stretch(now?: Date): number
}

const freeBudget: BudgetLike = { waitMs: () => 0, stretch: () => 1 }

export interface SchedulerDeps extends EngineDeps {
  budget?: BudgetLike
  tickMs?: number
  /** Optional writer for draining queued offline sends after a successful sync tick. */
  writer?: TaskWriter
  /** Injected for tests; defaults to setTimeout. Must return a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void
}

export interface ConnectionStatus {
  waitingUntil?: string
  failures: number
  hasMore?: boolean
  lastReconcileAt?: string
  /** The last reconcile that "Sync now" ran. */
  lastSyncNowReconcileAt?: string
  lastReconcileError?: string
  last?: SyncResult
}

type Conn = Record<string, unknown> & { id: number }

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
  const catchupsByConn = new Map<number, number>()
  let running = false
  let cancel: (() => void) | undefined
  /** The one queue every pass goes through. */
  let queue: Promise<unknown> = Promise.resolve()
  let ticking = false

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn)
    queue = next.catch(() => undefined)
    return next
  }

  const statusOf = (id: number) => {
    let s = status.get(id)
    if (!s) status.set(id, (s = { failures: 0 }))
    return s
  }

  const setState = async (id: number, state: string) => {
    try {
      const updated = (await deps.payload.update({ collection: COLLECTIONS.connections as never, id, data: { state } as never, depth: 0 })) as unknown as Record<string, unknown>
      if (state === 'paused' || state === 'error' || state === 'idle') {
        const project = idOf(updated?.project)
        if (project !== null) publishTaskSync(project)
      }
    } catch {
      // connection may have been removed concurrently
    }
  }

  function waitFor(s: ConnectionStatus, retryAt: string | Date | undefined, t: Date) {
    const at = retryAt ? new Date(retryAt).getTime() : 0
    s.waitingUntil = new Date(Math.max(Number.isFinite(at) ? at : 0, t.getTime() + MIN_RATE_WAIT_MS)).toISOString()
  }

  async function failed(id: number, s: ConnectionStatus, t: Date) {
    s.failures++
    s.waitingUntil = new Date(t.getTime() + tickMs * 2 ** (s.failures - 1)).toISOString()
    if (s.failures >= MAX_FAILURES) await setState(id, 'paused')
  }

  /** Runs inside the queue only. */
  async function runOne(conn: Conn, force: boolean): Promise<void> {
    const connKind = typeof conn.provider === 'string' && conn.provider ? conn.provider : deps.provider.id
    let connDeps: EngineDeps = deps
    let connWriter: TaskWriter | undefined = deps.writer ?? getTrackerRuntime(connKind)?.writer
    if (connKind !== deps.provider.id) {
      const reg = getTrackerRuntime(connKind)
      if (!reg) return
      connDeps = { ...deps, provider: reg.provider, accounts: reg.accounts }
      connWriter = reg.writer
    }
    const s = statusOf(conn.id)
    const t = now()
    if (!force) {
      if (conn.state === 'paused' || conn.state === 'needs-signin' || conn.state === 'polling') {
        s.hasMore = false
        catchupsByConn.delete(conn.id)
        return
      }
      if (s.waitingUntil && new Date(s.waitingUntil) > t) return
      const last = conn.lastPolledAt ? new Date(String(conn.lastPolledAt)).getTime() : 0
      const every = Math.max(60, Number(conn.pollSec ?? 300)) * 1000 * budget.stretch(t)
      if (!s.hasMore && t.getTime() - last < every) return
    }
    let r: SyncResult
    try {
      r = await syncConnection(connDeps, conn.id, { forceFields: force })
    } catch (e) {
      // The pass threw after marking the connection 'polling': clear that, or every later tick would
      // skip it as busy (lead S1 verification). A rate limit is a wait, never a failure: the state
      // goes back to idle (lead S2 item D). Anything else is 'error', retried, and counts toward the pause.
      s.hasMore = false
      catchupsByConn.delete(conn.id)
      if (e instanceof ProviderError && e.kind === 'rate_limited') {
        await setState(conn.id, 'idle')
        waitFor(s, e.retryAt, t)
        return
      }
      await setState(conn.id, 'error')
      await failed(conn.id, s, t)
      return
    }
    s.last = r
    if (r.state === 'waiting') {
      s.hasMore = false
      catchupsByConn.delete(conn.id)
      waitFor(s, r.retryAt, t) // waiting is not a failure
      return
    }
    if (r.state === 'error') {
      s.hasMore = false
      catchupsByConn.delete(conn.id)
      await failed(conn.id, s, t)
      return
    }
    if (r.state !== 'idle') {
      s.hasMore = false
      catchupsByConn.delete(conn.id)
      return // needs-signin, paused, gone: nothing more to do
    }
    if (r.more && r.items > 0) {
      const n = (catchupsByConn.get(conn.id) ?? 0) + 1
      if (n >= MAX_CONSECUTIVE_CATCHUPS) {
        s.hasMore = false
        catchupsByConn.delete(conn.id)
      } else {
        catchupsByConn.set(conn.id, n)
        s.hasMore = true
      }
    } else {
      s.hasMore = false
      catchupsByConn.delete(conn.id)
    }
    s.failures = 0
    delete s.waitingUntil
    // Who the people are and their avatars, for the Assignees column: at most every few hours, in the background.
    void refreshPeople(connDeps, conn as unknown as Parameters<typeof refreshPeople>[1]).catch(() => undefined)
    // Offer persisted offline sends once the tracker is reachable again (every send still asks main's window).
    const freshConn = (await deps.payload.findByID({ collection: COLLECTIONS.connections as never, id: conn.id, depth: 0 }).catch(() => null)) as Conn | null
    if (freshConn && pendingSendsOf(freshConn).length > 0) {
      // Background timer only checks snapshots and surfaces conflicts; explicit syncNow (force) drains queued resends.
      await drainResends(
        conn.id,
        { payload: deps.payload, provider: connDeps.provider, writer: connWriter, accounts: connDeps.accounts, now: deps.now },
        { checkOnly: !force },
      ).catch(() => undefined)
    }
    // "Sync now": every linked item, at most once per 10 minutes, and only while the budget is free.
    const byHand = force && (!s.lastSyncNowReconcileAt || t.getTime() - new Date(s.lastSyncNowReconcileAt).getTime() >= SYNC_NOW_RECONCILE_MS) && budget.waitMs(t) === 0
    if (byHand || !s.lastReconcileAt || t.getTime() - new Date(s.lastReconcileAt).getTime() >= RECONCILE_EVERY_MS) {
      // Reconcile on its own: its errors never count as sync failures, and it is not retried every pass.
      if (byHand) s.lastSyncNowReconcileAt = t.toISOString()
      else s.lastReconcileAt = t.toISOString()
      try {
        const done = await reconcile(connDeps, conn.id, undefined, { all: byHand })
        // One that asked GitHub nothing (no linked items yet) cost nothing: the 10 minutes start with the first real one.
        if (byHand && !done.checked) delete s.lastSyncNowReconcileAt
        delete s.lastReconcileError
      } catch (e) {
        s.lastReconcileError = e instanceof ProviderError ? e.kind : 'internal'
        if (e instanceof ProviderError && e.kind === 'rate_limited') waitFor(s, e.retryAt, t)
      }
    }
  }

  const connections = async () =>
    (await deps.payload.find({ collection: COLLECTIONS.connections as never, limit: 0, pagination: false, depth: 0 })).docs as unknown as Conn[]

  /** One pass over every due connection, through the queue. A second tick while one is queued is skipped. */
  async function tick(): Promise<void> {
    if (ticking) return
    ticking = true
    try {
      await serial(async () => {
        if (budget.waitMs(now()) > 0) return
        const list = await connections()
        const liveIds = new Set(list.map((c) => c.id))
        for (const id of [...status.keys()]) {
          if (!liveIds.has(id)) {
            status.delete(id)
            catchupsByConn.delete(id)
          }
        }
        for (const c of list) {
          if (budget.waitMs(now()) > 0) return
          await runOne(c, false)
        }
      })
    } finally {
      ticking = false
    }
  }

  /** "Sync now": resumes a paused or failing connection and polls it, through the same queue. */
  async function syncNow(connectionId: number): Promise<SyncResult | undefined> {
    return serial(async () => {
      const was = status.get(connectionId)
      catchupsByConn.delete(connectionId)
      status.set(connectionId, { failures: 0, lastReconcileAt: was?.lastReconcileAt, lastSyncNowReconcileAt: was?.lastSyncNowReconcileAt })
      await deps.payload.update({ collection: COLLECTIONS.connections as never, id: connectionId, data: { state: 'idle' } as never, depth: 0 })
      const conn = (await deps.payload.findByID({ collection: COLLECTIONS.connections as never, id: connectionId, depth: 0 })) as unknown as Conn
      await runOne(conn, true)
      return statusOf(connectionId).last
    })
  }

  function loop() {
    if (!running) return
    const needsCatchup = budget.waitMs(now()) === 0 && [...status.values()].some((s) => s.hasMore === true)
    const delay = needsCatchup ? Math.min(tickMs, CATCHUP_TICK_MS) : tickMs
    cancel = schedule(() => {
      void tick()
        .catch(() => undefined)
        .finally(loop)
    }, delay)
  }

  return {
    tick,
    syncNow,
    runSerialized: serial,
    status: (id: number): ConnectionStatus => ({ ...statusOf(id) }),
    /** Starts the timer. A 'polling' state left by an earlier run of the app is cleared first. */
    async start() {
      if (running) return
      running = true
      await serial(async () => {
        for (const c of await connections()) if (c.state === 'polling') await setState(c.id, 'idle')
      })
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
