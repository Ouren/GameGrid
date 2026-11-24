/**
 * A small pool of Node worker threads for CPU-heavy, side-effect-free work (parsing a byte buffer).
 * Keeps that work off the server's event loop so requests like /files stay fast.
 *
 * Protocol: the main side posts `{ id, payload }`; the worker script answers
 * `{ id, ok: true, result }` or `{ id, ok: false, error: { name, message } }` through parentPort.
 * Buffers are transferred, not copied. Aborting a running task terminates its worker (a parse
 * cannot be interrupted any other way) and a fresh one is started on demand.
 *
 * Workers get no file access from here: callers read bytes through FileAccess and pass them in.
 */
import { Worker } from 'node:worker_threads'

import { JobCancelledError } from './queue'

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
}

interface Busy {
  id: number
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
  off?: () => void
}

interface Slot {
  worker: Worker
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
    const slot = await this.acquire(run.signal)
    return new Promise<T>((resolve, reject) => {
      const id = ++this.nextId
      const onAbort = () => {
        const b = slot.busy
        this.dropSlot(slot)
        b?.reject(new JobCancelledError())
      }
      run.signal?.addEventListener('abort', onAbort, { once: true })
      slot.busy = {
        id,
        resolve: resolve as (v: unknown) => void,
        reject,
        off: () => run.signal?.removeEventListener('abort', onAbort),
      }
      try {
        slot.worker.postMessage({ id, payload }, run.transfer ?? [])
      } catch (e) {
        const b = slot.busy
        this.dropSlot(slot)
        b?.reject(e)
      }
    })
  }

  async close(): Promise<void> {
    this.closed = true
    await Promise.all(this.slots.splice(0).map((s) => s.worker.terminate()))
  }

  private async acquire(signal?: AbortSignal): Promise<Slot> {
    for (;;) {
      if (this.closed) throw new Error('worker pool is closed')
      const idle = this.slots.find((s) => !s.busy)
      if (idle) return idle
      if (this.slots.length < (this.opts.size ?? 1)) return this.spawn()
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
    const slot: Slot = { worker }
    worker.on('message', (m: { id: number; ok: boolean; result?: unknown; error?: { name?: string; message?: string } }) => {
      const b = slot.busy
      if (!b || b.id !== m.id) return
      slot.busy = undefined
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
    const i = this.slots.indexOf(slot)
    if (i >= 0) this.slots.splice(i, 1)
    slot.busy?.off?.()
    slot.busy = undefined
    void slot.worker.terminate().catch(() => undefined)
    this.wake()
  }

  private wake(): void {
    this.waiting.shift()?.()
  }
}
