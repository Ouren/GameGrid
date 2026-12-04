// One gate at a time on this machine: several running together slow each other until timing tests fail.
// The lock is one file in the temp folder that names its holder. Waiting jobs queue first come, first served: each
// has a ticket in a folder beside the lock, and only the oldest live ticket may take a free lock.
// Used by scripts/gate.mjs, and for any other heavy job:   node scripts/gate-lock.mjs run [--no-lock] -- <command> [args]
// The command runs in the system shell, which on Windows is cmd, not bash: a "bash -c ..." command fails there.
// Give a program and its arguments (node ..., npm ..., npx ...), or one command line in cmd's syntax.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const LOCK_FILE = path.join(os.tmpdir(), 'gg-gate.lock')
// Set for the commands run under a lock, so that a gate started by one of them does not wait for itself.
const HELD = 'GG_GATE_LOCK_HELD'
// Windows answers these for a moment while another process is removing the file.
const BRIEF = new Set(['EPERM', 'EACCES', 'EBUSY'])
const MAX_BRIEF = 30
const OLD_GUARD_MS = 60_000
// A waiter marks its ticket at every poll. One left this long unmarked is dropped, even if its process id is in use
// again by something else. A waiter that was only held up (the PC slept) puts it back, in its old place.
export const TICKET_EXPIRES_MS = 120_000

export const queueFolder = (file) => `${file}.queue`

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

/** The name sorts by arrival. The token makes it unique, so removing a name can never remove another's ticket. */
const ticketName = (ticket) => `${String(ticket.queuedAt).padStart(15, '0')}-${ticket.token}.json`

/** Marks the ticket as still waiting, writing it first if it is not there (whole, never half a file). */
function keepTicket(folder, ticket, at) {
  const mine = path.join(folder, ticketName(ticket))
  const mark = new Date(at)
  try {
    fs.utimesSync(mine, mark, mark)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    fs.mkdirSync(folder, { recursive: true })
    const draft = `${mine}.draft`
    fs.writeFileSync(draft, JSON.stringify(ticket))
    fs.utimesSync(draft, mark, mark)
    fs.renameSync(draft, mine)
  }
}

/**
 * The waiting tickets, oldest first. Removes those whose process is gone or that are no longer marked.
 * @param {string} folder
 * @param {{ alive?: (pid: number) => boolean, at?: number, log?: (line: string) => void }} [options]
 */
export function readQueue(folder, { alive = pidAlive, at = Date.now(), log = () => {} } = {}) {
  let names
  try {
    names = fs.readdirSync(folder)
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
  const live = []
  for (const name of names.sort()) {
    const entry = path.join(folder, name)
    let ticket = null
    let marked
    try {
      marked = fs.statSync(entry).mtimeMs
      if (name.endsWith('.json')) ticket = JSON.parse(fs.readFileSync(entry, 'utf8'))
    } catch (e) {
      if (e.code === 'ENOENT') continue // left just now
      if (!(e instanceof SyntaxError)) throw e
    }
    const valid = Number.isInteger(ticket?.pid) && ticket.pid > 0 && typeof ticket.token === 'string'
    const old = at - marked > TICKET_EXPIRES_MS
    if (valid && alive(ticket.pid) && !old) {
      live.push({ ...ticket, name })
      continue
    }
    // Anything else that is not a ticket (a draft being written) is left until it is old.
    if (!valid && !old) continue
    fs.rmSync(entry, { force: true })
    if (valid) log(`dropped a stale place in the gate queue: ${who(ticket)}, ${alive(ticket.pid) ? 'no longer waiting' : `process ${ticket.pid} is gone`}`)
  }
  return live
}

const who = (h) => (h.pid === null ? 'an unreadable file' : `${h.worktree} (${h.branch})`)

/**
 * Waits for its turn, takes the lock, and returns the function that releases it. Jobs get the lock in the order
 * they began to wait.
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
  const folder = queueFolder(file)
  const ticket = { ...info, queuedAt: now(), token }
  let reported = null
  let place = ''
  let warned = false
  let brief = 0
  try {
    for (;;) {
      if (stop()) throw new Error('interrupted while waiting for the gate lock')
      try {
        keepTicket(folder, ticket, now())
        // This process knows it is running.
        const queue = readQueue(folder, { alive: (pid) => pid === info.pid || alive(pid), at: now(), log })
        const ahead = queue.findIndex((t) => t.token === token)
        let holder = readHolder(file)
        if (holder && (holder.pid === null || !alive(holder.pid))) {
          const gone = removeStale(file, alive)
          if (gone) {
            const why = gone.pid === null ? 'it names no process' : `process ${gone.pid} is gone`
            log(`taking over a stale gate lock from ${who(gone)}: ${why}`)
            continue
          }
        }
        if (!holder && ahead === 0) {
          if (tryCreate(file, { ...info, startedAt: new Date(now()).toISOString(), token })) break
          holder = readHolder(file) // a job that does not queue took it first
        }
        brief = 0
        if (!warned && queue.some((t) => t.token !== token && t.worktree === info.worktree)) {
          warned = true
          log(`warning: ${info.worktree} already has a job waiting. The rule is one running and one waiting per session.`)
        }
        const here = `position ${ahead + 1} of ${queue.length}`
        // Something to say: someone is in the way. At once, when the place changes, and then every reportMs.
        if (ahead >= 0 && (holder || ahead > 0) && (reported === null || here !== place || now() - reported >= reportMs)) {
          reported = now()
          place = here
          // The process and file are named for the rare case of a reused process id: delete the file by hand.
          const behind = !holder
            ? `its turn: next is ${who(queue[0])} [process ${queue[0].pid}]`
            : holder.pid === null
              ? `the gate lock held by ${who(holder)}`
              : `the gate lock held by ${who(holder)} since ${new Date(holder.startedAt).toLocaleString()} [process ${holder.pid}, ${file}]`
          log(`waiting for ${behind}; ${here} in the queue`)
        }
      } catch (e) {
        if (!BRIEF.has(e.code) || ++brief > MAX_BRIEF) throw e
      }
      await sleep(pollMs)
    }
  } finally {
    // With the lock taken or the wait given up, the place is free. A killed process's ticket is dropped by the others.
    try {
      fs.rmSync(path.join(folder, ticketName(ticket)), { force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`gate lock: could not remove a queue ticket: ${e.message}`)
    }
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

// A step runs without blocking Node, so that Ctrl+C is seen while it runs and the lock gets released.
// The gate may run several steps at once: every live child is kept, not one flag.
const liveChildren = new Set()
let interrupted = false
export const wasInterrupted = () => interrupted

/** Stops a child and everything it started: a packaged app and its server would otherwise keep running and hold the run's folders. */
export function killTree(child) {
  if (!child.pid || child.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGKILL')
}
export const killLiveChildren = () => liveChildren.forEach(killTree)
export const liveChildCount = () => liveChildren.size

/** Runs one command, showing its output. Resolves with its exit code, or null if it did not start or was killed. */
export async function runStep(cmd, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'inherit', ...options })
    liveChildren.add(child)
    child.on('error', () => (liveChildren.delete(child), resolve(null)))
    child.on('close', (code) => (liveChildren.delete(child), resolve(code)))
  })
}

const gitText = (args) => {
  const r = spawnSync('git', args, { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

/** Whether this process runs inside a command whose lock is still held. */
export const insideLock = (env, file) => Boolean(env[HELD]) && String(readHolder(file)?.pid) === env[HELD]

/** Runs fn as the only heavy job on this machine, and releases the lock however it ends. */
export async function withGateLock(noLock, fn) {
  // GG_GATE_LOCK_FILE is for tests, which must never touch the real lock.
  const file = process.env.GG_GATE_LOCK_FILE || LOCK_FILE
  if (skipsLock(process.env, noLock) || insideLock(process.env, file)) {
    if (noLock) console.log('\ngate lock: skipped (--no-lock)')
    return fn()
  }
  let release = () => undefined
  const onSignal = () => {
    // Let the running steps shut down first (the console's Ctrl+C reaches them too). With none, or on a second Ctrl+C,
    // end every one of them with what they started, and leave at once.
    if (interrupted || liveChildren.size === 0) {
      killLiveChildren()
      release()
      process.exit(130)
    }
    interrupted = true
    // A step that does not stop by itself is ended after a while.
    setTimeout(killLiveChildren, 15_000).unref()
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']
  for (const s of signals) process.on(s, onSignal)
  const before = process.env[HELD]
  try {
    release = await acquireLock({
      file,
      info: {
        pid: process.pid,
        worktree: path.resolve(gitText(['rev-parse', '--show-toplevel']) || process.cwd()),
        branch: gitText(['branch', '--show-current']) || 'detached HEAD',
      },
    })
    process.on('exit', release)
    process.env[HELD] = String(process.pid)
    return await fn()
  } finally {
    release()
    process.off('exit', release)
    for (const s of signals) process.off(s, onSignal)
    if (before === undefined) delete process.env[HELD]
    else process.env[HELD] = before
  }
}

/** One argument is a shell command line. Several are one program and its arguments, quoted as needed. */
export const commandLine = (args) =>
  args.length === 1 ? args[0] : args.map((a) => (/^[\w@+=:,.\/\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`)).join(' ')

/**
 * A one-line warning when the command is a package build or a Playwright run, which belong to the lead's batch gate,
 * not to a session's own check; null for anything else. Only a warning: the run goes ahead.
 */
export function outsideGateWarning(command) {
  const heavy = /\b(package:dir|package:installer|installer:smoke|test:e2e|electron-builder)\b|\bplaywright\b/i.test(command)
  return heavy
    ? "gate-lock: warning: a package build or an e2e run belongs to the lead's batch gate (docs/testing.md); a session checks with unit tests, typecheck and lint. Going ahead."
    : null
}

async function cli(argv) {
  const split = argv.indexOf('--')
  const own = argv.slice(0, split)
  const command = argv.slice(split + 1)
  if (split < 1 || own[0] !== 'run' || own.slice(1).some((a) => a !== '--no-lock') || !command.length) {
    console.error('usage: node scripts/gate-lock.mjs run [--no-lock] -- <command> [args]')
    return 2
  }
  const text = commandLine(command)
  // Not inside the gate itself, whose own steps are expected to be heavy.
  const warning = insideLock(process.env, process.env.GG_GATE_LOCK_FILE || LOCK_FILE) ? null : outsideGateWarning(text)
  if (warning) console.warn(warning)
  const status = await withGateLock(own.includes('--no-lock'), () => runStep(text, [], { shell: true }))
  return interrupted ? 130 : (status ?? 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`gate-lock: ${e.stack ?? e}`)
      process.exit(interrupted ? 130 : 1)
    },
  )
}
