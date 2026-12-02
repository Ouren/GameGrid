import { spawn, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { acquireLock, commandLine, insideLock, outsideGateWarning, queueFolder, readQueue, skipsLock, TICKET_EXPIRES_MS } from '../../scripts/gate-lock.mjs'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-lock-'))
  file = path.join(dir, 'gate.lock')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const info = (pid: number) => ({ pid, worktree: `wt-${pid}`, branch: `branch-${pid}` })
const holder = () => JSON.parse(fs.readFileSync(file, 'utf8'))
const tickets = () => fs.readdirSync(queueFolder(file))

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
    expect(fs.readdirSync(dir)).toEqual(['gate.lock.queue'])
    expect(tickets()).toEqual([])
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
    expect(fs.readdirSync(dir)).toEqual(['gate.lock.queue'])
    expect(tickets()).toEqual([])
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

  it('is taken by the gate before it chooses tests or checks anything, but not for a dry run', () => {
    const gate = fs.readFileSync('scripts/gate.mjs', 'utf8')
    const body = (from: string, to: string) => gate.slice(gate.indexOf(from), gate.indexOf(to))
    const outer = body('async function localGate', 'async function runGate')
    expect(outer.indexOf('dry run: nothing was run')).toBeLessThan(outer.indexOf('withGateLock('))
    expect(outer).toContain('withGateLock(noLock, () => runGate({ full, suites }))')
    // Nothing that reads the files or HEAD happens before the lock.
    expect(outer).not.toMatch(/rev-parse|dirtyReason|check:secrets|RESULT_FILE/)
    const inner = body('async function runGate', 'async function main')
    const order = ['plan({ full, suites })', "'rev-parse', 'HEAD'", 'dirtyReason()', "npm('check:secrets')", "npm('typecheck')"].map((t) => inner.indexOf(t))
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((x, y) => x - y)).toEqual(order)
  })
})

describe('the gate queue', () => {
  const START = Date.UTC(2026, 10, 25, 12, 0, 0)

  /** Jobs that share one clock. Each poll waits for step(), so the test decides who looks at the lock, and when. */
  function machine(alive = new Set<number>()) {
    let time = START
    const got: number[] = []
    const releases = new Map<number, () => void>()
    const waiting = new Map<number, () => void>()
    const lines = new Map<number, string[]>()
    const tick = () => new Promise<void>((r) => setImmediate(r))
    const join = async (pid: number, worktree = `wt-${pid}`) => {
      time += 1
      alive.add(pid)
      lines.set(pid, [])
      let stopped = false
      const done = acquireLock({
        file,
        info: { ...info(pid), worktree },
        now: () => time,
        alive: (p) => alive.has(p),
        log: (line) => void lines.get(pid)!.push(line),
        stop: () => stopped,
        sleep: () => new Promise<void>((r) => void waiting.set(pid, r)),
      }).then((release) => {
        got.push(pid)
        releases.set(pid, release)
      })
      done.catch(() => undefined)
      await tick()
      return { done, stop: () => void (stopped = true) }
    }
    /** Lets one waiting job take one more look. */
    const step = async (pid: number) => {
      time += 2000
      const wake = waiting.get(pid)
      waiting.delete(pid)
      wake?.()
      await tick()
    }
    const said = (pid: number) => lines.get(pid)!.join('\n')
    const last = (pid: number) => lines.get(pid)!.at(-1)
    return { got, releases, lines, said, last, join, step, release: (pid: number) => releases.get(pid)!(), advance: (ms: number) => void (time += ms) }
  }

  it('gives the lock in order of arrival, however often a later job looks first', async () => {
    const m = machine()
    await m.join(1)
    await m.join(2)
    await m.join(3)
    expect(m.got).toEqual([1])
    m.release(1)
    // The lock is free, and the later job looks first, twice.
    await m.step(3)
    await m.step(3)
    expect(m.got).toEqual([1])
    await m.step(2)
    expect(m.got).toEqual([1, 2])
    // A newcomer that finds the lock free for a moment still goes to the back.
    m.release(2)
    await m.join(4)
    expect(m.got).toEqual([1, 2])
    expect(m.last(4)).toMatch(/next is wt-3 .*position 2 of 2 in the queue/)
    await m.step(3)
    m.release(3)
    await m.step(4)
    expect(m.got).toEqual([1, 2, 3, 4])
    m.release(4)
    expect(tickets()).toEqual([])
  })

  it('says the position, and says it again when it changes', async () => {
    const m = machine()
    await m.join(1)
    await m.join(2)
    await m.join(3)
    expect(m.lines.get(1)).toEqual([])
    expect(m.last(2)).toMatch(/held by wt-1 .*position 1 of 1 in the queue/)
    expect(m.last(3)).toMatch(/position 2 of 2 in the queue/)
    await m.step(2)
    expect(m.last(2)).toMatch(/position 1 of 2/)
    const before = m.lines.get(3)!.length
    await m.step(3)
    expect(m.lines.get(3)).toHaveLength(before) // nothing changed, and 30 s have not passed
    m.release(1)
    await m.step(2)
    await m.step(3)
    expect(m.last(3)).toMatch(/held by wt-2 .*position 1 of 1/)
  })

  it('passes over a waiting job whose process is gone, and says so', async () => {
    const alive = new Set<number>()
    const m = machine(alive)
    await m.join(1)
    await m.join(2)
    await m.join(3)
    alive.delete(2) // killed: its ticket stays behind
    m.release(1)
    await m.step(3)
    expect(m.got).toEqual([1, 3])
    expect(m.said(3)).toMatch(/dropped a stale place in the gate queue: wt-2 .*process 2 is gone/)
    expect(tickets()).toEqual([])
  })

  it('drops a ticket no longer marked though its process id is in use, and a held-up owner takes its old place back', async () => {
    const m = machine()
    await m.join(1)
    await m.join(2) // from here 2 is held up
    await m.join(3)
    m.advance(TICKET_EXPIRES_MS + 1)
    await m.step(3)
    expect(m.said(3)).toMatch(/dropped a stale place.*wt-2.*no longer waiting/)
    expect(tickets()).toHaveLength(1)
    await m.step(2) // awake again: ahead of 3, as before
    m.release(1)
    await m.step(3)
    expect(m.got).toEqual([1])
    await m.step(2)
    expect(m.got).toEqual([1, 2])
  })

  it('leaves no ticket when a job gives up waiting, and the next one moves up', async () => {
    const m = machine()
    await m.join(1)
    const second = await m.join(2)
    await m.join(3)
    second.stop()
    await m.step(2)
    await expect(second.done).rejects.toThrow(/interrupted/)
    expect(tickets()).toHaveLength(1)
    m.release(1)
    await m.step(3)
    expect(m.got).toEqual([1, 3])
  })

  it('removes only what is stale: a fresh draft stays until it is old', () => {
    const folder = queueFolder(file)
    fs.mkdirSync(folder)
    const put = (name: string, text: string, at: number) => {
      fs.writeFileSync(path.join(folder, name), text)
      fs.utimesSync(path.join(folder, name), new Date(at), new Date(at))
    }
    const ticket = (pid: number) => JSON.stringify({ ...info(pid), queuedAt: START, token: `t${pid}` })
    put('2-live.json', ticket(2), START)
    put('1-live.json', ticket(1), START)
    put('3-dead.json', ticket(3), START)
    put('4-new.json.draft', 'half', START)
    put('5-old.json.draft', 'half', START - TICKET_EXPIRES_MS - 1)
    put('6-old-junk.json', 'not json', START - TICKET_EXPIRES_MS - 1)
    const live = readQueue(folder, { alive: (p) => p !== 3, at: START + 1000 })
    expect(live.map((t) => t.pid)).toEqual([1, 2])
    expect(tickets().sort()).toEqual(['1-live.json', '2-live.json', '4-new.json.draft'])
    expect(readQueue(path.join(dir, 'no-such-folder'))).toEqual([])
  })

  it('warns a worktree that already has a job waiting, and still queues it', async () => {
    const m = machine()
    await m.join(1)
    await m.join(2, 'wt-same')
    await m.join(3, 'wt-same')
    expect(m.said(3)).toMatch(/warning: wt-same already has a job waiting/)
    expect(m.said(2)).not.toMatch(/warning/)
    expect(tickets()).toHaveLength(2)
  })

  it('keeps arrival order between real processes', async () => {
    const release = await acquireLock({ file, info: info(process.pid) })
    const order = path.join(dir, 'order.txt')
    const script = path.join(dir, 'note.js')
    fs.writeFileSync(script, `require('fs').appendFileSync(process.argv[2], process.argv[3] + ' ')`)
    const env = { ...process.env, CI: '', GG_E2E_CI: '', GG_GATE_LOCK_HELD: '', GG_GATE_LOCK_FILE: file }
    const queued = async (count: number) => {
      for (let i = 0; i < 600; i++) {
        if (tickets().filter((n) => n.endsWith('.json')).length === count) return
        await new Promise((r) => setTimeout(r, 50))
      }
      throw new Error(`never saw ${count} waiting`)
    }
    const children: ReturnType<typeof spawn>[] = []
    const jobs: Promise<number | null>[] = []
    try {
      for (const [i, name] of ['first', 'second', 'third'].entries()) {
        const child = spawn(process.execPath, ['scripts/gate-lock.mjs', 'run', '--', 'node', script, order, name], { env, stdio: 'ignore' })
        children.push(child)
        jobs.push(new Promise((resolve) => child.on('close', resolve)))
        await queued(i + 1)
      }
      release()
      expect(await Promise.all(jobs)).toEqual([0, 0, 0])
    } finally {
      release()
      for (const c of children) if (c.exitCode === null) c.kill()
    }
    expect(fs.readFileSync(order, 'utf8').trim()).toBe('first second third')
    expect(tickets()).toEqual([])
  }, 90_000)
})

describe('gate-lock run -- <command>', () => {
  const cli = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['scripts/gate-lock.mjs', ...args], {
      encoding: 'utf8',
      env: { ...process.env, CI: '', GG_E2E_CI: '', GG_GATE_LOCK_HELD: '', GG_GATE_LOCK_FILE: file, ...env },
    })
  /** A script that reports who holds the lock while it runs, then exits with 7. */
  const probe = () => {
    const script = path.join(dir, 'probe script.js')
    fs.writeFileSync(script, `const fs=require('fs');const h=JSON.parse(fs.readFileSync(process.env.GG_GATE_LOCK_FILE));console.log(JSON.stringify({holder:h.pid,held:process.env.GG_GATE_LOCK_HELD,args:process.argv.slice(2)}));process.exit(7)`)
    return script
  }

  it('holds the lock while the command runs, passes its arguments and exit code through, then releases', () => {
    const r = cli(['run', '--', 'node', probe(), 'a b', 'x|y', '(frontend)/[id]'])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(7)
    const seen = JSON.parse(r.stdout.trim())
    expect(String(seen.holder)).toBe(seen.held)
    expect(seen.args).toEqual(['a b', 'x|y', '(frontend)/[id]'])
    expect(fs.existsSync(file)).toBe(false)
  })

  it('does not wait for the lock it is already running under', async () => {
    const release = await acquireLock({ file, info: info(process.pid) })
    expect(insideLock({ GG_GATE_LOCK_HELD: String(process.pid) }, file)).toBe(true)
    expect(insideLock({ GG_GATE_LOCK_HELD: '999999' }, file)).toBe(false)
    expect(insideLock({}, file)).toBe(false)
    expect(cli(['run', '--', 'node', probe()], { GG_GATE_LOCK_HELD: String(process.pid) }).status).toBe(7)
    expect(holder().pid).toBe(process.pid) // the outer lock stays
    release()
  })

  it.each([[[]], [['run']], [['run', 'node']], [['run', '--']], [['go', '--', 'node']], [['run', '--nolock', '--', 'node']]])('refuses %j', (args) => {
    const r = cli(args as string[])
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/usage/)
  })

  it.each([
    ['npm run package:dir'],
    ['npm run package:installer'],
    ['npm run test:e2e -- tests/e2e/git.e2e.spec.ts'],
    ['npx playwright test --config=playwright.config.ts'],
    ['node node_modules/@playwright/test/cli.js test'],
  ])('warns once, in one line, for %s, and still runs it', (command) => {
    const warning = outsideGateWarning(command)
    expect(warning).toMatch(/^gate-lock: warning: .*batch gate \(docs\/testing\.md\)/)
    expect(warning).not.toContain('\n')
  })

  it.each([['npm run typecheck'], ['node node_modules/vitest/vitest.mjs related src/a.ts'], ['node node_modules/eslint/bin/eslint.js src/a.ts'], ['npm run smoke:packaged']])(
    'says nothing for %s',
    (command) => expect(outsideGateWarning(command)).toBeNull(),
  )

  it('warns on the command line without refusing, and not inside the gate', () => {
    const script = path.join(dir, 'ok.js')
    fs.writeFileSync(script, 'process.exit(0)')
    const run = (env: Record<string, string>) =>
      spawnSync(process.execPath, ['scripts/gate-lock.mjs', 'run', '--', 'node', script, 'package:dir'], {
        encoding: 'utf8',
        env: { ...process.env, CI: '', GG_E2E_CI: '', GG_GATE_LOCK_HELD: '', GG_GATE_LOCK_FILE: file, ...env },
      })
    const outside = run({})
    expect(outside.status).toBe(0)
    expect(outside.stderr.trim().split('\n')).toHaveLength(1)
    expect(outside.stderr).toMatch(/warning/)
  })

  it('treats a single argument as a command line', () => {
    expect(commandLine(['npm run package:dir'])).toBe('npm run package:dir')
    expect(commandLine(['npx', 'playwright', 'test', 'tests/e2e/git.e2e.spec.ts', '--grep', 'a b'])).toBe('npx playwright test tests/e2e/git.e2e.spec.ts --grep "a b"')
  })
})
