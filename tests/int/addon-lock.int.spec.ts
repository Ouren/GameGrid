/** The lock the test processes take while they load the native addons (tests/helpers/addonLock.ts). */
import fs from 'fs'
import os from 'os'
import path from 'path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { withAddonLock } from '../helpers/addonLock'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-addonlock-'))
  file = path.join(dir, 'a.lock')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('the addon lock', () => {
  it('lets one holder work at a time and gives the lock back', async () => {
    let inside = 0
    let most = 0
    const job = () =>
      withAddonLock(
        async () => {
          most = Math.max(most, ++inside)
          await wait(20)
          inside--
        },
        { file, pollMs: 2 },
      )
    await Promise.all([job(), job(), job(), job()])
    expect(most).toBe(1)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('gives the lock back when the work throws', async () => {
    await expect(withAddonLock(async () => Promise.reject(new Error('boom')), { file })).rejects.toThrow('boom')
    expect(fs.existsSync(file)).toBe(false)
  })

  it('takes over a lock whose holder is gone, so a crashed fork cannot hang the others', async () => {
    fs.writeFileSync(file, '2147483646') // no such process
    const started = Date.now()
    await expect(withAddonLock(async () => 'done', { file })).resolves.toBe('done')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('takes over a lock that is older than the limit, even if its holder is alive', async () => {
    fs.writeFileSync(file, String(process.pid))
    fs.utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    await expect(withAddonLock(async () => 'done', { file, staleMs: 1000 })).resolves.toBe('done')
  })

  it('stops with an error that names the holder after the wait limit, not a hang', async () => {
    fs.writeFileSync(file, String(process.pid)) // alive and fresh
    await expect(withAddonLock(async () => 'never', { file, giveUpMs: 100, pollMs: 5 })).rejects.toThrow(new RegExp(`process ${process.pid} has held`))
    // The other holder's lock is not removed.
    expect(fs.existsSync(file)).toBe(true)
  })

  it('retries transient Windows EPERM on lock file creation and still releases the lock', async () => {
    const realWrite = fs.writeFileSync.bind(fs)
    let attempts = 0
    vi.spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
      if (args[0] === file && ++attempts <= 2) {
        throw Object.assign(new Error('EPERM: DELETE_PENDING'), { code: 'EPERM' })
      }
      return realWrite(...args)
    })
    await expect(withAddonLock(async () => 'ok', { file, pollMs: 5 })).resolves.toBe('ok')
    expect(attempts).toBe(3)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('rethrows persistent EPERM once the wait limit expires', async () => {
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw Object.assign(new Error('EPERM: denied'), { code: 'EPERM' })
    })
    await expect(withAddonLock(async () => 'never', { file, giveUpMs: 25, pollMs: 5 })).rejects.toMatchObject({ code: 'EPERM' })
  })
})
