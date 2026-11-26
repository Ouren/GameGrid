import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { acquireLock, skipsLock } from '../../scripts/gate-lock.mjs'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-lock-'))
  file = path.join(dir, 'gate.lock')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const info = (pid: number) => ({ pid, worktree: `wt-${pid}`, branch: `branch-${pid}` })
const holder = () => JSON.parse(fs.readFileSync(file, 'utf8'))

/** A clock that only moves when the lock sleeps. onSleep sees the time passed since the start. */
function fake(alive: number[] = [], onSleep: (elapsed: number) => void = () => undefined) {
  const start = Date.UTC(2026, 10, 25, 12, 0, 0)
  let time = start
  const lines: string[] = []
  const stamps: number[] = []
  return {
    lines,
    stamps,
    options: {
      file,
      now: () => time,
      sleep: async (ms: number) => {
        time += ms
        if (time - start > 600_000) throw new Error('the lock never came free')
        onSleep(time - start)
      },
      alive: (pid: number) => alive.includes(pid),
      log: (line: string) => {
        lines.push(line)
        stamps.push(time - start)
      },
    },
  }
}

describe('the gate lock', () => {
  it('takes a free lock, records who holds it, and leaves nothing behind on release', async () => {
    const f = fake([1])
    const release = await acquireLock({ ...f.options, info: info(1) })
    expect(holder()).toMatchObject({ pid: 1, worktree: 'wt-1', branch: 'branch-1', startedAt: '2026-11-25T12:00:00.000Z' })
    expect(f.lines).toEqual([])
    release()
    expect(fs.readdirSync(dir)).toEqual([])
    release() // a second call, from an exit handler, does nothing
  })

  it('waits for a live holder, saying so at once and then every 30 s', async () => {
    const first = await acquireLock({ ...fake([1]).options, info: info(1) })
    const f = fake([1, 2], (elapsed) => void (elapsed === 70_000 && first()))
    const release = await acquireLock({ ...f.options, info: info(2) })
    expect(f.stamps).toEqual([0, 30_000, 60_000])
    expect(f.lines[0]).toMatch(/^waiting for the gate lock held by wt-1 \(branch-1\) since .+/)
    // Its own start is when it got the lock, not when it began to wait.
    expect(holder()).toMatchObject({ pid: 2, startedAt: '2026-11-25T12:01:10.000Z' })
    release()
  })

  it('takes over a lock whose process is gone, and says so', async () => {
    await acquireLock({ ...fake([1]).options, info: info(1) })
    const f = fake([2])
    const release = await acquireLock({ ...f.options, info: info(2) })
    expect(holder().pid).toBe(2)
    expect(f.lines.join('\n')).toMatch(/stale gate lock.*wt-1 \(branch-1\).*process 1 is gone/)
    expect(f.stamps).toEqual([0])
    release()
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('takes over a lock file that cannot be read as one', async () => {
    fs.writeFileSync(file, 'not json')
    const f = fake([2])
    ;(await acquireLock({ ...f.options, info: info(2) }))()
    expect(f.lines.join()).toMatch(/stale gate lock/)
  })

  it('never removes a lock that is no longer its own', async () => {
    const old = await acquireLock({ ...fake([1]).options, info: info(1) })
    await acquireLock({ ...fake([2]).options, info: info(2) }) // took over: 1 looked gone
    old()
    expect(holder().pid).toBe(2)
  })

  it('gives a stale lock to one waiter at a time', async () => {
    await acquireLock({ ...fake([]).options, info: info(1) })
    const held: number[] = []
    const order: number[] = []
    const run = async (pid: number) => {
      const release = await acquireLock({ ...fake([2, 3], () => undefined).options, info: info(pid), sleep: () => new Promise<void>((r) => setImmediate(r)) })
      held.push(pid)
      order.push(pid)
      expect(held).toHaveLength(1)
      await new Promise<void>((r) => setImmediate(r))
      expect(holder().pid).toBe(pid)
      held.pop()
      release()
    }
    await Promise.all([run(2), run(3)])
    expect(order.sort()).toEqual([2, 3])
  })

  it('stops waiting when told to, without touching the holder', async () => {
    await acquireLock({ ...fake([1]).options, info: info(1) })
    let stop = false
    const f = fake([1, 2], () => void (stop = true))
    await expect(acquireLock({ ...f.options, info: info(2), stop: () => stop })).rejects.toThrow(/interrupted/)
    expect(holder().pid).toBe(1)
  })

  it('is skipped on CI and with --no-lock only', () => {
    expect(skipsLock({}, false)).toBe(false)
    expect(skipsLock({}, true)).toBe(true)
    expect(skipsLock({ CI: 'true' }, false)).toBe(true)
    expect(skipsLock({ GG_E2E_CI: '1' }, false)).toBe(true)
  })

  it('is taken by the gate after the secret scan and before the typecheck', () => {
    const gate = fs.readFileSync('scripts/gate.mjs', 'utf8')
    const body = gate.slice(gate.indexOf('async function localGate'))
    const at = (text: string) => body.indexOf(text)
    expect(at("npm('check:secrets')")).toBeGreaterThan(0)
    expect(at('withGateLock(')).toBeGreaterThan(at("npm('check:secrets')"))
    expect(at("npm('typecheck')")).toBeGreaterThan(at('withGateLock('))
    expect(at('dry run: nothing was run')).toBeLessThan(at('withGateLock('))
  })
})
