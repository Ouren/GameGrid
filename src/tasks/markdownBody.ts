/**
 * The one entry point for turning a remote issue body into a task description (contract §6):
 * GitHub Markdown through markdownParse.ts and the mapping in markdown.ts, which always gives a
 * document that passes validateNoteBody and never holds HTML. Server only.
 *
 * The parser is synchronous and can be very slow on hostile text, so it NEVER runs on the server's
 * event loop (lead S2 review round 3). It runs in a worker thread (src/jobs/workers/markdown.worker.ts,
 * found through GG_WORKER_DIR as the FBX worker is) with a hard time limit: past PARSE_TIMEOUT_MS
 * the worker is terminated and the plain fallback (remoteText.bodyToDoc) is used, and the next parse
 * starts a fresh worker. Text the pre-check (markdownGuard.ts) finds too costly never reaches the
 * worker. With no worker (dev, or one that cannot start), the plain fallback is used: remote text is
 * still shown, only not formatted.
 */
import { createHash } from 'node:crypto'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

import { validateNoteBody, type NoteDoc } from '../model/noteBody'
import { MARKDOWN_MAX } from './markdown'
import { markdownIsTame } from './markdownGuard'
import { bodyToDoc, sliceWhole } from './remoteText'

/** How long one parse may take in the worker. */
export const PARSE_TIMEOUT_MS = 250
/** How long a new worker may take to load. */
const BOOT_TIMEOUT_MS = 10_000

/** Counts, for tests and diagnostics. */
export const markdownStats = { parses: 0, timeouts: 0, fallbacks: 0, workerStarts: 0, warmStarts: 0 }

/** Who asked: a person waiting on the screen goes before the background sync (lead round-2 review). */
export type ParsePriority = 'user' | 'background'

/** Tuning, changed only by tests. */
export const markdownWorkerTuning = { bootTimeoutMs: BOOT_TIMEOUT_MS }

type Pending = { id: number; worker: Worker; resolve: (v: unknown) => void; reject: (e: unknown) => void }
type Job = { markdown: string; timeoutMs: number; resolve: (v: unknown) => void; reject: (e: unknown) => void }

/**
 * One worker, one parse at a time, in two lanes: user parses first, then background ones. A parse
 * past its limit terminates the worker, and so does a start-up past BOOT_TIMEOUT_MS.
 */
class MarkdownWorker {
  private worker?: Worker
  private ready?: Promise<void>
  private pending?: Pending
  private nextId = 0
  private readonly lanes: Record<ParsePriority, Job[]> = { user: [], background: [] }
  private running = false

  constructor(private readonly script: string) {}

  /** Queues one parse. Rejects on a timeout or any worker failure. */
  parse(markdown: string, timeoutMs: number, priority: ParsePriority): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.lanes[priority].push({ markdown, timeoutMs, resolve, reject })
      void this.drain()
    })
  }

  async close(): Promise<void> {
    const w = this.worker
    this.reset()
    await w?.terminate().catch(() => undefined)
  }

  private async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (let job = this.next(); job; job = this.next()) {
        try {
          job.resolve(await this.runOne(job.markdown, job.timeoutMs))
        } catch (e) {
          job.reject(e)
        }
      }
    } finally {
      this.running = false
    }
  }

  private next(): Job | undefined {
    return this.lanes.user.shift() ?? this.lanes.background.shift()
  }

  private start(): Promise<void> {
    if (this.ready && this.worker) return this.ready
    markdownStats.workerStarts++
    const worker = new Worker(this.script, { resourceLimits: { maxOldGenerationSizeMb: 256 } })
    this.worker = worker
    this.ready = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        // A worker that never says it is ready is stopped and forgotten: the next parse starts a new one.
        if (this.worker === worker) this.reset()
        void worker.terminate().catch(() => undefined)
        reject(new Error('markdown worker did not start'))
      }, markdownWorkerTuning.bootTimeoutMs)
      worker.on('message', (m: { ready?: boolean; warmed?: boolean; id?: number; ok?: boolean; result?: unknown; error?: { message?: string } }) => {
        if (m.ready) {
          // The worker parses a sample before saying it is ready (markdown.worker.ts), so the first
          // real parse, which the clock below times, does not pay for cold code.
          if (m.warmed) markdownStats.warmStarts++
          clearTimeout(t)
          resolve()
          return
        }
        const p = this.pending
        if (!p || p.worker !== worker || p.id !== m.id) return
        this.pending = undefined
        if (m.ok) p.resolve(m.result)
        else p.reject(new Error(m.error?.message ?? 'parse failed'))
      })
      const die = (e: unknown) => {
        clearTimeout(t)
        reject(e)
        if (this.worker === worker) this.reset()
        // Only this worker's own parse fails: a late exit of an old worker leaves the new one alone.
        const p = this.pending
        if (p?.worker === worker) {
          this.pending = undefined
          p.reject(e instanceof Error ? e : new Error('markdown worker stopped'))
        }
      }
      worker.on('error', die)
      worker.on('exit', () => die(new Error('markdown worker exited')))
    })
    this.ready.catch(() => undefined)
    return this.ready
  }

  private async runOne(markdown: string, timeoutMs: number): Promise<unknown> {
    await this.start()
    const worker = this.worker
    if (!worker) throw new Error('markdown worker stopped')
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      // The clock starts when the parse is handed over to a ready worker: its start-up, its warm-up
      // and the queue do not count.
      const timer = setTimeout(() => {
        if (this.pending?.id !== id) return
        this.pending = undefined
        markdownStats.timeouts++
        this.reset()
        void worker.terminate().catch(() => undefined)
        reject(new TimedOut())
        // A fresh worker starts and warms up now, so the next parse neither waits for it to load nor
        // runs on its cold code.
        void this.start().catch(() => undefined)
      }, timeoutMs)
      this.pending = {
        id,
        worker,
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      }
      worker.postMessage({ id, payload: { markdown } })
    })
  }

  private reset() {
    this.worker = undefined
    this.ready = undefined
  }
}

class TimedOut extends Error {
  constructor() {
    super('markdown parse timed out')
  }
}

/**
 * Bodies whose parse ran out of time, by checksum: they go straight to the plain text until they
 * change, so one hostile issue costs the worker its time once, not on every sync (lead round-2
 * review). Bounded: the oldest are forgotten first.
 */
const TIMED_OUT_MAX = 2000
const timedOut = new Set<string>()
const checksum = (md: string) => createHash('sha256').update(md).digest('base64')
function rememberTimedOut(key: string) {
  timedOut.add(key)
  if (timedOut.size > TIMED_OUT_MAX) timedOut.delete(timedOut.values().next().value as string)
}
/** For tests. */
export const forgetTimedOutBodies = () => timedOut.clear()

const G = globalThis as unknown as { __ggMarkdownWorker?: { dir: string; w: MarkdownWorker } }

function worker(): MarkdownWorker | undefined {
  const dir = process.env.GG_WORKER_DIR
  if (!dir) return undefined
  if (G.__ggMarkdownWorker?.dir !== dir) {
    void G.__ggMarkdownWorker?.w.close()
    G.__ggMarkdownWorker = { dir, w: new MarkdownWorker(path.join(dir, 'markdown.worker.cjs')) }
  }
  return G.__ggMarkdownWorker.w
}

/** Stops the worker (tests, shutdown). The next parse starts a new one. */
export async function closeMarkdownWorker(): Promise<void> {
  const w = G.__ggMarkdownWorker
  G.__ggMarkdownWorker = undefined
  await w?.w.close()
}

const plain = (md: string) => {
  markdownStats.fallbacks++
  return bodyToDoc(md)
}

/**
 * A remote issue body as a safe note document, or null for an empty body. Never throws, and never
 * parses on the calling thread: costly text, a parse past PARSE_TIMEOUT_MS, a worker failure or no
 * worker at all give the plain fallback.
 */
export async function bodyToDocSafe(markdown: string, opts: number | { timeoutMs?: number; priority?: ParsePriority } = {}): Promise<NoteDoc | null> {
  const { timeoutMs = PARSE_TIMEOUT_MS, priority = 'background' } = typeof opts === 'number' ? { timeoutMs: opts } : opts
  const md = sliceWhole(String(markdown ?? ''), MARKDOWN_MAX)
  if (!md.trim()) return null
  if (!markdownIsTame(md)) return plain(md)
  const w = worker()
  if (!w) return plain(md)
  const key = checksum(md)
  if (timedOut.has(key)) return plain(md)
  try {
    markdownStats.parses++
    const doc = await w.parse(md, timeoutMs, priority)
    return doc ? validateNoteBody(doc) : null
  } catch (e) {
    if (e instanceof TimedOut) rememberTimedOut(key)
    return plain(md)
  }
}

/**
 * A mirror row's body as a note document: the one stored when the row was written (bodyDoc), checked
 * again cheaply. A row with none (written before bodyDoc existed) gets the plain text until the next
 * sync writes it again: nothing parses here. Never throws.
 */
export function mirrorBodyDoc(item: object): NoteDoc | null {
  const row = item as { bodyDoc?: unknown; bodyMarkdown?: unknown }
  if (row.bodyDoc && typeof row.bodyDoc === 'object') {
    try {
      return validateNoteBody(row.bodyDoc)
    } catch {
      // Not a valid document (an older or damaged row): the plain text below.
    }
  }
  const md = String(row.bodyMarkdown ?? '')
  return md.trim() ? bodyToDoc(md) : null
}
