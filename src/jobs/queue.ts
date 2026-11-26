/**
 * Background job queue (backlog B9). Pure scheduling: no fs, no payload, no Electron. Callers hand
 * it async functions; it decides when they start.
 *
 * - Priority 0 = the item the user has open, 1 = the rest of the visible list, 2 = everything else.
 *   Lower runs first; first come, first served inside a priority.
 * - Each kind has its own concurrency limit, and CPU-heavy kinds also share one global limit.
 * - Pause reasons stack ('busy', 'modal', 'manual'). While 'busy' only priority 0 may start; 'modal'
 *   and 'manual' stop every start. Running jobs are never frozen; they finish or are cancelled.
 * - Cancelling a queued job removes it; cancelling a running one aborts its signal.
 * - The status feed carries ids, kinds and counts only: never paths, never OS error text.
 */
import { cpus } from 'node:os'

import { debugLog } from '../runtime/logs'

export type JobKind = 'analysis' | 'analysis-small' | 'analysis-big' | 'poster' | 'git-poll' | 'audit'
export type JobPriority = 0 | 1 | 2
export type PauseReason = 'busy' | 'modal' | 'manual'

export const JOB_KINDS: readonly JobKind[] = ['analysis', 'analysis-small', 'analysis-big', 'poster', 'git-poll', 'audit']

export interface KindConfig {
  /** How many jobs of this kind may run at once. */
  limit: number
  /** Counts toward the shared CPU limit. */
  cpu: boolean
}

export interface QueueOptions {
  kinds?: Partial<Record<JobKind, Partial<KindConfig>>>
  /** Shared limit for kinds with cpu: true. Default max(1, min(4, cpus - 2)). */
  cpuLimit?: number
  /** Status feed is emitted at most once per this many ms. Default 250 (4 a second). */
  feedIntervalMs?: number
  /** After the last noteUserActivity(), pause 'busy' for this long. Default 400. */
  busyQuietMs?: number
}

export const DEFAULT_KINDS: Record<JobKind, KindConfig> = {
  analysis: { limit: 2, cpu: true },
  'analysis-small': { limit: 4, cpu: true },
  // The runner's one-at-a-time slot for files over BIG_FILE_BYTES.
  'analysis-big': { limit: 1, cpu: true },
  poster: { limit: 1, cpu: true },
  'git-poll': { limit: 1, cpu: false },
  // Audit runs and full naming passes: one at a time; at priority 2 they wait while the app is busy.
  audit: { limit: 1, cpu: true },
}

export class JobCancelledError extends Error {
  constructor() {
    super('job cancelled')
    this.name = 'JobCancelledError'
  }
}

export interface JobContext {
  signal: AbortSignal
}

export interface EnqueueOptions {
  /** Opaque id, e.g. the file record id. Jobs with the same kind and key are merged while pending. */
  key: string
  priority?: JobPriority
}

export interface JobHandle<T> {
  id: number
  kind: JobKind
  key: string
  promise: Promise<T>
  cancel(): void
}

export interface QueueStatus {
  paused: PauseReason[]
  kinds: Record<JobKind, { queued: number; running: number }>
  queued: number
  running: number
  /** Jobs finished since the queue was created. */
  completed: number
  failed: number
  cancelled: number
}

type Listener = (s: QueueStatus) => void

interface Job {
  id: number
  kind: JobKind
  key: string
  base: JobPriority
  prio: JobPriority
  fn: (ctx: JobContext) => Promise<unknown>
  controller: AbortController
  promise: Promise<unknown>
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
  state: 'queued' | 'running' | 'done'
}

const defaultCpuLimit = (): number => Math.max(1, Math.min(4, cpus().length - 2))

export class JobQueue {
  private readonly cfg: Record<JobKind, KindConfig>
  private readonly cpuLimit: number
  private readonly feedMs: number
  private readonly busyQuietMs: number

  private seq = 0
  private readonly buckets: Record<JobKind, [Set<Job>, Set<Job>, Set<Job>]>
  private readonly running: Record<JobKind, Set<Job>>
  private readonly byKey = new Map<string, Job>() // queued or running: `${kind}\0${key}`
  private readonly reasons = new Set<PauseReason>()
  private visible = new Set<string>()
  private focusKey: string | undefined

  private counts = { completed: 0, failed: 0, cancelled: 0 }
  private readonly listeners = new Set<Listener>()
  private feedTimer: ReturnType<typeof setTimeout> | undefined
  private lastEmit = 0
  private busyTimer: ReturnType<typeof setTimeout> | undefined
  private pumping = false
  private idleWaiters: (() => void)[] = []

  constructor(opts: QueueOptions = {}) {
    this.cfg = { ...DEFAULT_KINDS }
    for (const k of JOB_KINDS) this.cfg[k] = { ...DEFAULT_KINDS[k], ...opts.kinds?.[k] }
    this.cpuLimit = Math.max(1, opts.cpuLimit ?? defaultCpuLimit())
    this.feedMs = opts.feedIntervalMs ?? 250
    this.busyQuietMs = opts.busyQuietMs ?? 400
    this.buckets = Object.fromEntries(JOB_KINDS.map((k) => [k, [new Set(), new Set(), new Set()]])) as typeof this.buckets
    this.running = Object.fromEntries(JOB_KINDS.map((k) => [k, new Set()])) as typeof this.running
  }

  /**
   * Adds a job. A pending job with the same kind and key is reused (and bumped if this call is more
   * urgent). A cancelled job that is still stopping is not reused: the new one stays queued, using no
   * limit, until the old one ends.
   */
  enqueue<T>(kind: JobKind, opts: EnqueueOptions, fn: (ctx: JobContext) => Promise<T>): JobHandle<T> {
    const mapKey = `${kind}\0${opts.key}`
    const prio = opts.priority ?? 2
    const dup = this.byKey.get(mapKey)
    if (dup && !dup.controller.signal.aborted) {
      if (dup.state === 'queued' && prio < dup.base) {
        dup.base = prio
        this.reprioritize(dup)
        this.pump()
      }
      return this.handleFor<T>(dup)
    }
    let resolve!: (v: unknown) => void
    let reject!: (e: unknown) => void
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res
      reject = rej
    })
    promise.catch(() => undefined) // a caller that ignores the handle must not cause unhandled rejections
    const job: Job = {
      id: ++this.seq,
      kind,
      key: opts.key,
      base: prio,
      prio,
      fn: fn as Job['fn'],
      controller: new AbortController(),
      promise,
      resolve,
      reject,
      state: 'queued',
    }
    job.prio = this.effective(job)
    this.byKey.set(mapKey, job)
    this.buckets[kind][job.prio].add(job)
    this.pump()
    this.scheduleFeed()
    return this.handleFor<T>(job)
  }

  /** The user opened this item: its pending jobs jump to priority 0. Pass undefined to clear. */
  focus(key: string | undefined): void {
    const prev = this.focusKey
    this.focusKey = key
    for (const k of [prev, key]) if (k !== undefined) this.refreshKey(k)
    this.pump()
  }

  /** The keys currently on screen. Their pending jobs run before the rest (priority 1). */
  setVisible(keys: Iterable<string>): void {
    const next = new Set(keys)
    const changed: string[] = []
    for (const k of this.visible) if (!next.has(k)) changed.push(k)
    for (const k of next) if (!this.visible.has(k)) changed.push(k)
    this.visible = next
    for (const k of changed) this.refreshKey(k)
    this.pump()
  }

  cancel(kind: JobKind, key: string): void {
    const job = this.byKey.get(`${kind}\0${key}`)
    if (job) this.cancelJob(job)
  }

  /** Cancels every queued job of a kind (or all kinds) and aborts the running ones. */
  cancelAll(kind?: JobKind): void {
    for (const job of [...this.byKey.values()]) if (!kind || job.kind === kind) this.cancelJob(job)
  }

  pause(reason: PauseReason): void {
    if (this.reasons.has(reason)) return
    this.reasons.add(reason)
    this.scheduleFeed()
  }

  resume(reason: PauseReason): void {
    if (!this.reasons.delete(reason)) return
    this.pump()
    this.scheduleFeed()
  }

  /** Call on each user input burst. Pauses 'busy' until input has been quiet for busyQuietMs. */
  noteUserActivity(): void {
    this.pause('busy')
    if (this.busyTimer) clearTimeout(this.busyTimer)
    this.busyTimer = setTimeout(() => {
      this.busyTimer = undefined
      this.resume('busy')
    }, this.busyQuietMs)
    this.busyTimer.unref?.()
  }

  status(): QueueStatus {
    const kinds = {} as QueueStatus['kinds']
    let queued = 0
    let running = 0
    for (const k of JOB_KINDS) {
      const q = this.buckets[k][0].size + this.buckets[k][1].size + this.buckets[k][2].size
      kinds[k] = { queued: q, running: this.running[k].size }
      queued += q
      running += this.running[k].size
    }
    return { paused: [...this.reasons], kinds, queued, running, ...this.counts }
  }

  /** Throttled status feed. The listener is called once right away with the current status. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    listener(this.status())
    return () => void this.listeners.delete(listener)
  }

  /** Resolves when nothing is queued or running (for shutdown and tests). */
  idle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve()
    return new Promise((r) => this.idleWaiters.push(r))
  }

  /** Cancels everything and clears timers. */
  dispose(): void {
    this.cancelAll()
    if (this.busyTimer) clearTimeout(this.busyTimer)
    if (this.feedTimer) clearTimeout(this.feedTimer)
    this.listeners.clear()
  }

  // ---- internals ----

  private handleFor<T>(job: Job): JobHandle<T> {
    return { id: job.id, kind: job.kind, key: job.key, promise: job.promise as Promise<T>, cancel: () => this.cancelJob(job) }
  }

  private effective(job: Job): JobPriority {
    if (this.focusKey === job.key) return 0
    if (this.visible.has(job.key)) return Math.min(job.base, 1) as JobPriority
    return job.base
  }

  private refreshKey(key: string): void {
    for (const kind of JOB_KINDS) {
      const job = this.byKey.get(`${kind}\0${key}`)
      if (job) this.reprioritize(job)
    }
  }

  private reprioritize(job: Job): void {
    if (job.state !== 'queued') return
    const next = this.effective(job)
    if (next === job.prio) return
    this.buckets[job.kind][job.prio].delete(job)
    job.prio = next
    this.buckets[job.kind][next].add(job)
  }

  private cancelJob(job: Job): void {
    if (job.state === 'queued') {
      this.buckets[job.kind][job.prio].delete(job)
      this.finish(job, 'cancelled')
      job.reject(new JobCancelledError())
    } else if (job.state === 'running') {
      job.controller.abort()
    }
  }

  private finish(job: Job, outcome: 'completed' | 'failed' | 'cancelled'): void {
    job.state = 'done'
    // A newer job may have taken the key while this cancelled one was stopping.
    const mapKey = `${job.kind}\0${job.key}`
    if (this.byKey.get(mapKey) === job) this.byKey.delete(mapKey)
    this.running[job.kind].delete(job)
    this.counts[outcome]++
    this.scheduleFeed()
    if (this.isIdle()) {
      const w = this.idleWaiters
      this.idleWaiters = []
      for (const r of w) r()
    }
  }

  private isIdle(): boolean {
    for (const k of JOB_KINDS) if (this.running[k].size || this.buckets[k].some((s) => s.size)) return false
    return true
  }

  private cpuRunning(): number {
    let n = 0
    for (const k of JOB_KINDS) if (this.cfg[k].cpu) n += this.running[k].size
    return n
  }

  /** One key never runs twice at once within a kind. */
  private blocked(job: Job): boolean {
    for (const r of this.running[job.kind]) if (r.key === job.key) return true
    return false
  }

  /** The oldest job of a bucket that may run now. */
  private firstReady(bucket: Set<Job>): Job | undefined {
    for (const job of bucket) if (!this.blocked(job)) return job
    return undefined
  }

  /** May a job of this priority start under the current pause reasons? */
  private allowed(prio: JobPriority): boolean {
    if (this.reasons.has('modal') || this.reasons.has('manual')) return false
    if (this.reasons.has('busy')) return prio === 0
    return true
  }

  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    try {
      for (;;) {
        let best: Job | undefined
        for (const kind of JOB_KINDS) {
          if (this.running[kind].size >= this.cfg[kind].limit) continue
          if (this.cfg[kind].cpu && this.cpuRunning() >= this.cpuLimit) continue
          for (const prio of [0, 1, 2] as const) {
            const first = this.firstReady(this.buckets[kind][prio])
            if (!first) continue
            if (this.allowed(prio) && (!best || prio < best.prio || (prio === best.prio && first.id < best.id))) best = first
            break // this kind's lower buckets are less urgent than this one
          }
        }
        if (!best) return
        this.start(best)
      }
    } finally {
      this.pumping = false
    }
  }

  private start(job: Job): void {
    this.buckets[job.kind][job.prio].delete(job)
    job.state = 'running'
    this.running[job.kind].add(job)
    this.scheduleFeed()
    // Kinds and ids only, like the status feed: never paths or error text.
    const startedAt = Date.now()
    debugLog('jobs', `${job.kind} ${job.key} started`)
    const ended = (outcome: string) => debugLog('jobs', `${job.kind} ${job.key} ${outcome} after ${Date.now() - startedAt} ms`)
    let p: Promise<unknown>
    try {
      p = Promise.resolve(job.fn({ signal: job.controller.signal }))
    } catch (e) {
      p = Promise.reject(e)
    }
    p.then(
      (v) => {
        ended(job.controller.signal.aborted ? 'cancelled' : 'finished')
        this.finish(job, job.controller.signal.aborted ? 'cancelled' : 'completed')
        job.resolve(v)
        this.pump()
      },
      (e) => {
        const aborted = job.controller.signal.aborted
        ended(aborted ? 'cancelled' : `failed (${e instanceof Error ? e.name : 'unknown error'})`)
        this.finish(job, aborted ? 'cancelled' : 'failed')
        job.reject(aborted && !(e instanceof Error) ? new JobCancelledError() : e)
        this.pump()
      },
    )
  }

  private scheduleFeed(): void {
    if (this.listeners.size === 0 || this.feedTimer) return
    const wait = Math.max(0, this.lastEmit + this.feedMs - Date.now())
    this.feedTimer = setTimeout(() => {
      this.feedTimer = undefined
      this.lastEmit = Date.now()
      const s = this.status()
      for (const l of this.listeners) {
        try {
          l(s)
        } catch {
          // a broken listener must not stop the queue
        }
      }
    }, wait)
    this.feedTimer.unref?.()
  }
}
