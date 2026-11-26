/**
 * A small pool of Node worker threads for CPU-heavy, side-effect-free work (parsing a byte buffer).
 * Keeps that work off the server's event loop so requests like /files stay fast.
 *
 * Protocol: the main side posts `{ id, payload }`; the worker script answers
 * `{ id, ok: true, result }` or `{ id, ok: false, error: { name, message } }` through parentPort.
 * Buffers are transferred, not copied. Aborting a running task, or running past its `timeoutMs`,
 * terminates its worker (a parse cannot be interrupted any other way) and a fresh one is started on
 * demand.
 *
 * Workers get no file access from here: callers read bytes through FileAccess and pass them in.
 */
import { Worker } from 'node:worker_threads'

import { JobCancelledError } from './queue'

/** A task that ran past its `timeoutMs`. Its worker has been stopped. */
export class WorkerTimeoutError extends Error {
  constructor() {
    super('worker task ran past its time limit')
    this.name = 'WorkerTimeoutError'
  }
}

export interface WorkerPoolOptions {
  /** Path or file URL of the worker script, or its source code when `eval` is true. */
  script: string | URL
  eval?: boolean
  /** Max workers alive at once. Default 1: parsing one big buffer at a time is the point. */
  size?: number
  /** V8 heap cap per worker in MiB. A worker over it dies and the task fails; the app lives. */
  maxOldGenerationSizeMb?: number
}

export interface RunOptions {
  transfer?: ArrayBuffer[]
  signal?: AbortSignal
  /**
   * The task's time limit in ms, counted from when it is posted to a worker, not while it waits for
   * one (a new worker's start-up counts). Past it the worker is stopped and the task fails with
   * WorkerTimeoutError. Left out: no limit.
   */
  timeoutMs?: number
}

/** The longest delay a Node timer takes; a longer one fires almost at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

interface Busy {
  id: number
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
  off?: () => void
}

interface Slot {
  worker: Worker
  /** Set as soon as acquire() hands the slot out, so no other run() can take it. */
  taken: boolean
  busy?: Busy
}

export class WorkerPool {
  private readonly slots: Slot[] = []
  private readonly waiting: (() => void)[] = []
  private nextId = 0
  private closed = false

  constructor(private readonly opts: WorkerPoolOptions) {}

  async run<T>(payload: unknown, run: RunOptions = {}): Promise<T> {
    if (this.closed) throw new Error('worker pool is closed')
    if (run.signal?.aborted) throw new JobCancelledError()
    const { timeoutMs } = run
    if (timeoutMs !== undefined && !(timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS)) throw new RangeError('timeoutMs is out of range')
    const slot = await this.acquire(run.signal)
    // The pool may have closed, or the caller cancelled, between the hand-out and this line. An
    // abort listener added now would never fire.
    if (this.closed || run.signal?.aborted) {
      this.release(slot)
      throw this.closed ? new Error('worker pool is closed') : new JobCancelledError()
    }
    return new Promise<T>((resolve, reject) => {
      const id = ++this.nextId
      let timer: ReturnType<typeof setTimeout> | undefined
      const stop = (reason: unknown) => {
        const b = slot.busy
        if (b?.id !== id) return
        this.dropSlot(slot)
        b.reject(reason)
      }
      const onAbort = () => stop(new JobCancelledError())
      run.signal?.addEventListener('abort', onAbort, { once: true })
      slot.busy = {
        id,
        resolve: resolve as (v: unknown) => void,
        reject,
        off: () => {
          run.signal?.removeEventListener('abort', onAbort)
          clearTimeout(timer)
        },
      }
      try {
        slot.worker.postMessage({ id, payload }, run.transfer ?? [])
      } catch (e) {
        stop(e)
        return
      }
      // After a stall of the main thread, due timers run before waiting messages are read. One more
      // turn lets an answer that is already here settle the task first.
      if (timeoutMs !== undefined) timer = setTimeout(() => setImmediate(() => stop(new WorkerTimeoutError())), timeoutMs)
    })
  }

  /** Stops every worker. Every task, running or waiting, rejects. */
  async close(): Promise<void> {
    this.closed = true
    for (const wake of this.waiting.splice(0)) wake()
    await Promise.all(this.slots.splice(0).map((s) => s.worker.terminate()))
  }

  private async acquire(signal?: AbortSignal): Promise<Slot> {
    for (;;) {
      if (this.closed) throw new Error('worker pool is closed')
      // A cancelled caller passes its turn on.
      if (signal?.aborted) {
        this.wake()
        throw new JobCancelledError()
      }
      let slot = this.slots.find((s) => !s.taken)
      if (!slot && this.slots.length < (this.opts.size ?? 1)) {
        try {
          slot = this.spawn()
        } catch (e) {
          this.wake() // the next in line must not wait for a worker that never started
          throw e
        }
      }
      if (slot) {
        slot.taken = true
        return slot
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const i = this.waiting.indexOf(wake)
          if (i >= 0) this.waiting.splice(i, 1)
          reject(new JobCancelledError())
        }
        const wake = () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        this.waiting.push(wake)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }

  private spawn(): Slot {
    const worker = new Worker(this.opts.script, {
      eval: this.opts.eval,
      resourceLimits: this.opts.maxOldGenerationSizeMb ? { maxOldGenerationSizeMb: this.opts.maxOldGenerationSizeMb } : undefined,
    })
    const slot: Slot = { worker, taken: false }
    worker.on('message', (m: { id: number; ok: boolean; result?: unknown; error?: { name?: string; message?: string } }) => {
      const b = slot.busy
      if (!b || b.id !== m.id) return
      slot.busy = undefined
      slot.taken = false
      b.off?.()
      if (m.ok) b.resolve(m.result)
      else {
        const err = new Error(m.error?.message ?? 'worker task failed')
        err.name = m.error?.name ?? 'Error'
        b.reject(err)
      }
      this.wake()
    })
    const die = (e: unknown) => {
      const b = slot.busy
      this.dropSlot(slot)
      b?.reject(e instanceof Error ? e : new Error('worker stopped'))
    }
    worker.on('error', die)
    worker.on('exit', () => die(new Error('worker exited')))
    this.slots.push(slot)
    return slot
  }

  private dropSlot(slot: Slot): void {
    slot.busy?.off?.()
    slot.busy = undefined
    const i = this.slots.indexOf(slot)
    // Already dropped (a stopped worker's 'exit' comes later): a second wake-up would reorder the line.
    if (i < 0) return
    this.slots.splice(i, 1)
    void slot.worker.terminate().catch(() => undefined)
    this.wake()
  }

  /** Gives back a slot that was handed out but never used. */
  private release(slot: Slot): void {
    slot.taken = false
    this.wake()
  }

  private wake(): void {
    this.waiting.shift()?.()
  }
}
