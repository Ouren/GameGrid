// One gate at a time on this machine: several running together slow each other until timing tests fail.
// The lock is one file in the temp folder that names its holder. Used by scripts/gate.mjs.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LOCK_FILE = path.join(os.tmpdir(), 'gg-gate.lock')
// Windows answers these for a moment while another process is removing the file.
const BRIEF = new Set(['EPERM', 'EACCES', 'EBUSY'])
const MAX_BRIEF = 30
const OLD_GUARD_MS = 60_000

/** CI runs one job per machine (the same test as E2E_CI in tests/helpers/e2eCi.ts). --no-lock skips on purpose. */
export const skipsLock = (env, noLock) => Boolean(noLock || env.CI || env.GG_E2E_CI === '1')

export function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: it exists, but is not ours to signal.
    return e.code === 'EPERM'
  }
}

/** The holder, null if there is no lock, or { pid: null } for a file that is not a lock. */
function readHolder(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
  try {
    const holder = JSON.parse(text)
    if (Number.isInteger(holder?.pid) && holder.pid > 0) return holder
  } catch {
    // not JSON
  }
  return { pid: null }
}

/** Creates the lock with its content already in it, so that no reader ever sees half a file. */
function tryCreate(file, record) {
  const draft = `${file}.${record.token}`
  fs.writeFileSync(draft, JSON.stringify(record))
  try {
    fs.linkSync(draft, file)
    return true
  } catch (e) {
    if (e.code === 'EEXIST') return false
    throw e
  } finally {
    fs.rmSync(draft, { force: true })
  }
}

/**
 * Removes a stale lock and returns its holder, or null. Only one process at a time may remove another's lock,
 * and it reads the file again first: otherwise a second waiter could delete the first one's new lock.
 */
function removeStale(file, alive) {
  const guard = `${file}.takeover`
  try {
    fs.mkdirSync(guard)
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    // A process that died between these few lines leaves the guard behind.
    try {
      if (Date.now() - fs.statSync(guard).mtimeMs > OLD_GUARD_MS) fs.rmdirSync(guard)
    } catch {
      // someone else removed it
    }
    return null
  }
  try {
    const holder = readHolder(file)
    if (!holder || (holder.pid !== null && alive(holder.pid))) return null
    fs.rmSync(file, { force: true })
    return holder
  } finally {
    fs.rmdirSync(guard)
  }
}

const who = (h) => (h.pid === null ? 'an unreadable file' : `${h.worktree} (${h.branch})`)

/**
 * Waits for the lock, takes it, and returns the function that releases it.
 * @param {{ info: { pid: number, worktree: string, branch: string }, file?: string, now?: () => number,
 *   sleep?: (ms: number) => Promise<unknown>, alive?: (pid: number) => boolean, log?: (line: string) => void,
 *   stop?: () => boolean, pollMs?: number, reportMs?: number }} options
 */
export async function acquireLock({
  info,
  file = LOCK_FILE,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  alive = pidAlive,
  log = console.log,
  stop = () => false,
  pollMs = 2000,
  reportMs = 30_000,
}) {
  const token = randomUUID()
  let reported = null
  let brief = 0
  for (;;) {
    if (stop()) throw new Error('interrupted while waiting for the gate lock')
    try {
      if (tryCreate(file, { ...info, startedAt: new Date(now()).toISOString(), token })) break
      const holder = readHolder(file)
      brief = 0
      if (!holder) continue // released just now
      if (holder.pid === null || !alive(holder.pid)) {
        const gone = removeStale(file, alive)
        if (gone) {
          const why = gone.pid === null ? 'it names no process' : `process ${gone.pid} is gone`
          log(`taking over a stale gate lock from ${who(gone)}: ${why}`)
          continue
        }
      } else if (reported === null || now() - reported >= reportMs) {
        reported = now()
        // The process and file are named for the rare case of a reused process id: delete the file by hand.
        log(`waiting for the gate lock held by ${who(holder)} since ${new Date(holder.startedAt).toLocaleString()} [process ${holder.pid}, ${file}]`)
      }
    } catch (e) {
      if (!BRIEF.has(e.code) || ++brief > MAX_BRIEF) throw e
    }
    await sleep(pollMs)
  }

  return function release() {
    try {
      if (readHolder(file)?.token === token) fs.rmSync(file, { force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      // The next run finds this process gone and takes the lock over.
      console.warn(`gate lock: could not remove ${file}: ${e.message}`)
    }
  }
}
