/**
 * Loads the native addons (libsql, sharp) one test process at a time. On Windows, many forks loading them at the same
 * moment occasionally died with 0xC0000005 during file start-up (the reason for vitest's worker cap). The lock is a file
 * in the run's own temp folder (tests/helpers/tmp.ts points TEMP at it before any worker starts), so another run never
 * waits for this one. It names its holder's process id: a lock whose holder is gone, or that is older than STALE_MS, is
 * taken over, and a wait longer than GIVE_UP_MS stops with an error that says who held it, instead of hanging a worker.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

export const STALE_MS = 20_000
export const GIVE_UP_MS = 60_000

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface LockOptions {
  file?: string
  staleMs?: number
  giveUpMs?: number
  pollMs?: number
}

/** Runs `work` while holding the lock. */
export async function withAddonLock<T>(work: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  const file = options.file ?? path.join(os.tmpdir(), 'gg-addon.lock')
  const staleMs = options.staleMs ?? STALE_MS
  const giveUpMs = options.giveUpMs ?? GIVE_UP_MS
  const pollMs = options.pollMs ?? 15
  const started = Date.now()
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' })
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') {
        if (Date.now() - started > giveUpMs) throw e
        await sleep(pollMs)
        continue
      }
      if (code !== 'EEXIST') throw e
    }
    let holder = NaN
    let age = 0
    try {
      holder = Number(fs.readFileSync(file, 'utf8'))
      age = Date.now() - fs.statSync(file).mtimeMs
    } catch {
      continue // released between the two reads
    }
    if (!(holder > 0 && alive(holder)) || age > staleMs) {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        // another process took it over first
      }
      continue
    }
    if (Date.now() - started > giveUpMs) throw new Error(`addon lock: process ${holder} has held ${file} for more than ${giveUpMs / 1000} s`)
    await sleep(pollMs)
  }
  try {
    return await work()
  } finally {
    try {
      if (fs.readFileSync(file, 'utf8') === String(process.pid)) fs.rmSync(file, { force: true })
    } catch {
      // already taken over or removed
    }
  }
}
