/**
 * Runs the isomorphic-git reads in a worker thread that can be stopped. With GG_WORKER_DIR set (the
 * packaged app) and a handle made from a folder source, every ref and history read goes to
 * git.worker.cjs, with a hard time limit, a heap limit, caps on object sizes (gitGuard.ts) and a
 * watch on the process's memory. Without it (dev, most tests) the same reads run in-thread with the
 * soft limits only. A folder that is set but broken is an error, with no fallback.
 */
import { createHash } from 'node:crypto'
import path from 'node:path'

import type { PromiseFsClient } from 'isomorphic-git'

import { JobCancelledError } from '../jobs/queue'
import { WorkerPool, WorkerTimeoutError } from '../jobs/workerPool'
import { listRefs } from './refs'
import { readHead } from './repo'
import { GitReadError, readRefs, readRepo } from './scan'
import type { RepoRefs } from './scan'
import type { GitTask } from './task'
import type { GitFsHandle, GitLimits, RepoLocation, RepoSnapshot } from './types'

export interface GitWorkerLimits {
  /** Hard limit of a refs read. */
  refsTimeoutMs: number
  /** Added to a history read's soft limit: the read should have returned by itself well before. */
  graceMs: number
  /** Used when the pool is created, so it takes effect after closeGitWorker(). */
  heapMb: number
  /** How far the process's memory may grow during one read. Pack files are held whole, so this is high. */
  memoryGrowthBytes: number
}

export const GIT_WORKER_LIMITS: GitWorkerLimits = { refsTimeoutMs: 30_000, graceMs: 30_000, heapMb: 768, memoryGrowthBytes: 3 * 1024 ** 3 }

const MEMORY_CHECK_MS = 100

/** Why a read was stopped from outside. */
export type GitStopReason = 'time' | 'memory' | 'crashed'

export class GitWorkerStopped extends Error {
  constructor(readonly reason: GitStopReason) {
    super(`git worker stopped: ${reason}`)
    this.name = 'GitWorkerStopped'
  }
}

const G = globalThis as unknown as { __ggGitPool?: { dir: string; pool: WorkerPool } }

function poolFor(dir: string, heapMb: number): WorkerPool {
  if (G.__ggGitPool?.dir !== dir) {
    void G.__ggGitPool?.pool.close()
    G.__ggGitPool = { dir, pool: new WorkerPool({ script: path.join(dir, 'git.worker.cjs'), size: 1, maxOldGenerationSizeMb: heapMb }) }
  }
  return G.__ggGitPool.pool
}

export async function closeGitWorker(): Promise<void> {
  const held = G.__ggGitPool
  G.__ggGitPool = undefined
  await held?.pool.close()
}

export const usesGitWorker = (h: GitFsHandle): boolean => Boolean(process.env.GG_WORKER_DIR && h.source)

async function inWorker<T>(task: GitTask, timeoutMs: number, limits: GitWorkerLimits): Promise<T> {
  const pool = poolFor(process.env.GG_WORKER_DIR as string, limits.heapMb)
  const memory = new AbortController()
  const start = process.memoryUsage.rss()
  const watch = setInterval(() => {
    if (process.memoryUsage.rss() - start > limits.memoryGrowthBytes) memory.abort()
  }, MEMORY_CHECK_MS)
  try {
    return await pool.run<T>(task, { timeoutMs, signal: memory.signal })
  } catch (e) {
    if (memory.signal.aborted) throw new GitWorkerStopped('memory')
    if (e instanceof WorkerTimeoutError) throw new GitWorkerStopped('time')
    if ((e as NodeJS.ErrnoException | undefined)?.code === 'ERR_WORKER_OUT_OF_MEMORY') throw new GitWorkerStopped('memory')
    if (e instanceof JobCancelledError) throw e
    if (e instanceof Error && e.name === 'GitReadError') throw new GitReadError('corrupt', e.message)
    if (e instanceof Error && e.message === 'worker exited') throw new GitWorkerStopped('crashed')
    // A missing or broken worker script says nothing about the repository; the message may name folders.
    throw new Error('git worker failed')
  } finally {
    clearInterval(watch)
  }
}

export function readRefsOffThread(h: GitFsHandle, loc: RepoLocation, limits: GitWorkerLimits): Promise<RepoRefs> {
  if (!usesGitWorker(h)) return readRefs(h, loc)
  return inWorker<RepoRefs>({ kind: 'refs', source: h.source!, loc }, limits.refsTimeoutMs, limits)
}

export function readRepoOffThread(
  h: GitFsHandle,
  loc: RepoLocation,
  opts: { refs: RepoRefs; known: Set<string>; limits?: Partial<GitLimits>; outOfTime?: () => boolean; softTimeMs: number },
  limits: GitWorkerLimits,
): Promise<RepoSnapshot> {
  if (!usesGitWorker(h)) return readRepo(h, loc, { known: opts.known, limits: opts.limits, refs: opts.refs, outOfTime: opts.outOfTime })
  const softTimeMs = Math.max(0, opts.softTimeMs)
  return inWorker<RepoSnapshot>(
    { kind: 'history', source: h.source!, loc, refs: opts.refs, known: opts.known, limits: opts.limits, softTimeMs },
    softTimeMs + limits.graceMs,
    limits,
  )
}

/**
 * What the repository's refs look like, from the files alone (no object is read, so this is safe on
 * the server thread). It names the state a failed read was made from, so that one is not repeated
 * until a ref moves.
 */
export async function refsFingerprint(h: GitFsHandle, loc: RepoLocation): Promise<string> {
  const head = await readHead(h, loc)
  const listed = await listRefs(h.fs as PromiseFsClient, loc.commondir, head.branch)
  return createHash('sha1')
    .update(JSON.stringify([head, listed.branches.map((b) => [b.name, b.oid]), listed.tags.map((t) => [t.name, t.oid]), listed.packedHash, listed.total]))
    .digest('hex')
}
