/**
 * Runs the isomorphic-git reads in a child process that can be stopped. With GG_WORKER_DIR set (the
 * packaged app) and a handle made from a folder source, every ref and history read goes to a fresh
 * git.worker.cjs process, with a hard time limit, a heap limit, caps on object sizes (gitGuard.ts)
 * and a cap on the process's memory. Whatever happens to it, the server carries on. A worker thread
 * is not enough: a heap that runs out there can end the whole process. Without GG_WORKER_DIR (dev,
 * most tests) the same reads run in-thread with the soft limits only. A folder that is set but
 * broken is an error, with no fallback.
 */
import { fork } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'

import type { PromiseFsClient } from 'isomorphic-git'

import { listRefs } from './refs'
import { readHead } from './repo'
import { GitReadError, readRefs, readRepo } from './scan'
import type { RepoRefs } from './scan'
import { GitLinkChanged, MEMORY_MARKER } from './task'
import type { GitReply, GitTask } from './task'
import type { GitFsHandle, GitLimits, RepoLocation, RepoSnapshot } from './types'

export interface GitWorkerLimits {
  /** Hard limit of a refs read. */
  refsTimeoutMs: number
  /** A history read's hard limit is the job's whole time plus this: it should have returned by itself well before. */
  graceMs: number
  /** V8 old-space cap of the reader process. */
  heapMb: number
  /** The most memory the reader process may hold. Pack files are held whole, so this is high. */
  maxRssBytes: number
}

export const GIT_WORKER_LIMITS: GitWorkerLimits = { refsTimeoutMs: 30_000, graceMs: 30_000, heapMb: 1024, maxRssBytes: 3 * 1024 ** 3 }

/** Raise when the reader or its limits change: repos given up on are then tried once more. */
const READER_VERSION = 1

/** Why a read was stopped from outside. */
export type GitStopReason = 'time' | 'memory' | 'crashed'

export class GitWorkerStopped extends Error {
  constructor(readonly reason: GitStopReason) {
    super(`git reader stopped: ${reason}`)
    this.name = 'GitWorkerStopped'
  }
}

const G = globalThis as unknown as { __ggGitReaders?: Set<ChildProcess> }
const readers = (): Set<ChildProcess> => (G.__ggGitReaders ??= new Set())

/** Stops any read still running. */
export async function closeGitWorker(): Promise<void> {
  for (const child of readers()) child.kill('SIGKILL')
  readers().clear()
}

export const usesGitWorker = (h: GitFsHandle): boolean => Boolean(process.env.GG_WORKER_DIR && h.source)

/** What the reader needs to start. The server's secrets and settings stay behind. */
export function readerEnv(): NodeJS.ProcessEnv {
  // The packaged app's own program runs as plain Node.
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' }
  for (const name of ['SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'TMPDIR']) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return env as NodeJS.ProcessEnv
}

const broken = () => new Error('git worker failed')

/** One task in one new process, which is ended afterwards whatever happened. */
function inReader<T>(task: GitTask, timeoutMs: number, limits: GitWorkerLimits): Promise<T> {
  const script = path.join(process.env.GG_WORKER_DIR as string, 'git.worker.cjs')
  return new Promise<T>((resolve, reject) => {
    let child: ChildProcess
    try {
      child = fork(/* turbopackIgnore: true */ script, [JSON.stringify({ maxRssBytes: limits.maxRssBytes, lifetimeMs: timeoutMs + 30_000 })], {
        execArgv: [`--max-old-space-size=${limits.heapMb}`],
        env: readerEnv(),
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      })
    } catch {
      reject(broken())
      return
    }
    readers().add(child)
    // Only the end of stderr is kept, to tell why the process died. It is never logged: it may name folders.
    let tail = ''
    child.stderr?.on('data', (d: Buffer) => (tail = (tail + d.toString('latin1')).slice(-16_384)))
    let ready = false
    let done = false
    const finish = (settle: () => void) => {
      if (done) return
      done = true
      clearTimeout(timer)
      readers().delete(child)
      child.kill('SIGKILL')
      settle()
    }
    // After a stall of the server, due timers run before waiting messages are read: one more turn
    // lets an answer that is already here win.
    const timer = setTimeout(() => setImmediate(() => finish(() => reject(ready ? new GitWorkerStopped('time') : broken()))), timeoutMs)
    child.on('message', (m: GitReply) => {
      if ('ready' in m) {
        ready = true
        child.send(task, (e) => {
          // A send that fails because the process just died is reported by 'close', with the reason.
          if (e && child.exitCode === null && child.signalCode === null) finish(() => reject(broken()))
        })
      } else if (m.ok) finish(() => resolve(m.result as T))
      else if (m.name === 'GitLinkChanged') finish(() => reject(new GitLinkChanged()))
      else finish(() => reject(m.name === 'GitReadError' ? new GitReadError('corrupt', 'unreadable repository') : new GitWorkerStopped('crashed')))
    })
    child.on('error', () => finish(() => reject(broken())))
    // 'close', not 'exit': stderr has been read to its end by then.
    child.on('close', () =>
      finish(() => {
        // A process that never started (a missing or broken script) says nothing about the repository.
        if (!ready) reject(broken())
        else reject(new GitWorkerStopped(tail.includes(MEMORY_MARKER) || /out of memory/i.test(tail) ? 'memory' : 'crashed'))
      }),
    )
  })
}

export function readRefsOffThread(h: GitFsHandle, loc: RepoLocation, limits: GitWorkerLimits): Promise<RepoRefs> {
  if (!usesGitWorker(h)) return readRefs(h, loc)
  return inReader<RepoRefs>({ kind: 'refs', source: h.source!, loc }, limits.refsTimeoutMs, limits)
}

export function readRepoOffThread(
  h: GitFsHandle,
  loc: RepoLocation,
  opts: { refs: RepoRefs; known: Set<string>; limits?: Partial<GitLimits>; outOfTime?: () => boolean; softTimeMs: number; jobTimeMs: number },
  limits: GitWorkerLimits,
): Promise<RepoSnapshot> {
  if (!usesGitWorker(h)) return readRepo(h, loc, { known: opts.known, limits: opts.limits, refs: opts.refs, outOfTime: opts.outOfTime })
  const softTimeMs = Math.max(0, opts.softTimeMs)
  // Every history read gets the same hard limit, so a repo that came late in a job is never given up
  // on for having had less time than another.
  return inReader<RepoSnapshot>(
    { kind: 'history', source: h.source!, loc, refs: opts.refs, known: opts.known, limits: opts.limits, softTimeMs },
    opts.jobTimeMs + limits.graceMs,
    limits,
  )
}

/**
 * What a read would be made from, by names alone (no object or index is parsed, so this is safe on
 * the server thread): the refs, the pack files present, and the reader's version. A failed read is
 * not repeated until one of them changes, so a repaired or repacked repo is read again.
 */
export async function refsFingerprint(h: GitFsHandle, loc: RepoLocation): Promise<string> {
  const client = h.fs as PromiseFsClient
  const head = await readHead(h, loc)
  const listed = await listRefs(client, loc.commondir, head.branch)
  let packs: string[] = []
  try {
    packs = ((await client.promises.readdir(`${loc.commondir}/objects/pack`)) as string[]).sort()
  } catch {
    /* no packs */
  }
  const state = [
    READER_VERSION,
    head,
    listed.branches.map((b) => [b.name, b.oid]),
    listed.tags.map((t) => [t.name, t.oid]),
    listed.packedHash,
    listed.total,
    packs,
  ]
  return createHash('sha1').update(JSON.stringify(state)).digest('hex')
}
