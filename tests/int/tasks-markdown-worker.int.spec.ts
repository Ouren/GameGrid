/**
 * The Markdown worker client (src/tasks/markdownBody.ts) under the lead's round-2 review of the
 * S2 fix: the main thread is never held for long (F1), a worker that never starts is stopped and
 * replaced (F2), an old worker's late exit never fails a new worker's parse (F3), a body that ran out
 * of time goes straight to plain text until it changes, and a person's parse goes ahead of the sync.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { boot, tempDb } from '../helpers/reviewFixtures'
import { useMarkdownWorker } from '../helpers/markdownWorker'
import { perfBudget } from '../helpers/perfBudget'

tempDb('gg-tasks-md-worker-')
let payload: Payload
let MB: typeof import('@/tasks/markdownBody')
let E: typeof import('@/tasks/sync/engine')
let stopWorker: () => Promise<void>
beforeAll(async () => {
  payload = await boot()
  MB = await import('@/tasks/markdownBody')
  E = await import('@/tasks/sync/engine')
  stopWorker = await useMarkdownWorker()
  await MB.bodyToDocSafe('warm *up*')
}, 120_000)
afterAll(async () => {
  await stopWorker?.()
  await payload?.destroy?.()
})

const types = (d: unknown) => new Set(JSON.stringify(d ?? null).match(/"type":"[a-zA-Z]+"/g) ?? [])
const list = (n: number, tag = '') => Array.from({ length: n }, (_, i) => `- item ${i} ${tag}`).join('\n')

/** The longest gap between ticks of a 5 ms heartbeat while fn runs. */
async function maxGap(fn: () => Promise<unknown>): Promise<number> {
  let last = performance.now()
  let max = 0
  const beat = setInterval(() => {
    const now = performance.now()
    max = Math.max(max, now - last)
    last = now
  }, 5)
  try {
    await fn()
  } finally {
    clearInterval(beat)
  }
  return Math.max(max, performance.now() - last)
}

describe('F1: a page of long bodies never holds the main thread', () => {
  it('100 bodies of 64 KB of short paragraphs: no gap of 100 ms or more', async () => {
    const project = (await payload.create({ collection: 'projects', data: { name: `md-f1-${Date.now()}` } } as never)) as unknown as { id: number }
    const conn = (await payload.create({ collection: 'task-connections', data: { project: project.id, provider: 'github', accountId: 'acct', repos: [] } } as never)) as unknown as { id: number }
    const body = 'a\n\n'.repeat(21600)
    const items = Array.from({ length: 100 }, (_, i) => ({
      remoteId: `I_f1_${i}`, repo: 'o/r', number: i + 1, kind: 'issue' as const, state: 'open' as const, stateReason: null,
      title: `t${i}`, bodyMarkdown: body, labels: [], assignees: [], milestone: null, url: 'https://x.example.test', remoteUpdatedAt: '2026-11-01T00:00:00Z',
    }))
    let prepared: unknown[] = []
    let total = 0
    const gap = await maxGap(async () => {
      const t0 = performance.now()
      prepared = await E.prepareBodies(payload, conn.id, items)
      total = performance.now() - t0
    })
    expect(prepared).toHaveLength(100)
    // These bodies are past the guard (1,500 lines or 20 KB), so each takes the plain fallback here, a few ms each.
    // Without the yield between bodies (engine.ts) the longest gap is the whole run: it must stay a small part of it.
    expect(gap, `longest gap ${gap.toFixed(0)} ms of ${total.toFixed(0)} ms`).toBeLessThan(Math.min(perfBudget(100), Math.max(total / 3, 50)))
  }, 60_000)
})

describe('the timed-out memory and the two lanes', () => {
  it('a body that ran out of time is plain text from then on, until it changes', async () => {
    MB.forgetTimedOutBodies()
    const text = list(400, 'remembered')
    expect(await MB.bodyToDocSafe(text, 1)).toEqual(expect.objectContaining({ type: 'doc' }))
    const before = { ...MB.markdownStats }
    const again = await MB.bodyToDocSafe(text) // a normal limit now, but it is remembered
    expect(types(again).has('"type":"bulletList"')).toBe(false)
    expect(MB.markdownStats.parses).toBe(before.parses) // the worker was not asked
    // A changed body is parsed again. A generous limit: this checks the memory, not the machine's speed.
    const changed = await MB.bodyToDocSafe(text + '\n- one more', 60_000)
    expect(types(changed).has('"type":"bulletList"')).toBe(true)
    expect(MB.markdownStats.parses).toBe(before.parses + 1)
  }, 30_000)

  it('a user parse goes ahead of queued background parses', async () => {
    MB.forgetTimedOutBodies()
    const done: string[] = []
    const background = Array.from({ length: 6 }, (_, i) => MB.bodyToDocSafe(list(300, `bg${i}`)).then(() => done.push(`bg${i}`)))
    const user = MB.bodyToDocSafe('A **link** preview', { priority: 'user' }).then(() => done.push('user'))
    await Promise.all([...background, user])
    // The first background parse was already running; the user's comes right after it.
    expect(done.indexOf('user')).toBeLessThanOrEqual(1)
    expect(done).toHaveLength(7)
  }, 30_000)
})

describe('F3: an old worker never fails the new one', () => {
  it('ten timeouts, each followed at once by a normal parse: every normal parse formats', async () => {
    MB.forgetTimedOutBodies()
    for (let i = 0; i < 10; i++) {
      await MB.bodyToDocSafe(list(400, `slow${i}`), 1) // terminates the worker; its exit comes later
      // A generous limit: what is checked is that the old worker's exit never fails this parse.
      const doc = await MB.bodyToDocSafe(`Some **bold** ${i}`, 60_000)
      expect(JSON.stringify(doc), `round ${i}`).toContain('"bold"')
    }
  }, 60_000)
})

describe('F2: a worker that never starts is stopped and replaced', () => {
  it('plain text while it hangs, then a working worker on the next parse', async () => {
    const realDir = process.env.GG_WORKER_DIR!
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-md-slow-'))
    const script = path.join(dir, 'markdown.worker.cjs')
    fs.writeFileSync(script, 'setInterval(() => {}, 1000) // never says it is ready\n')
    const boot0 = MB.markdownWorkerTuning.bootTimeoutMs
    MB.markdownWorkerTuning.bootTimeoutMs = 300
    process.env.GG_WORKER_DIR = dir
    try {
      const starts = MB.markdownStats.workerStarts
      const s = 'Some **bold** text'
      const first = await MB.bodyToDocSafe(s)
      expect(JSON.stringify(first)).not.toContain('"bold"') // plain: the worker never started
      // The hung worker was stopped and forgotten: the next parse starts a new one, which works.
      // The usual start-up limit again: the short one was only for the hang, and a real worker's
      // start and warm-up can take longer than that on a busy machine.
      fs.copyFileSync(path.join(realDir, 'markdown.worker.cjs'), script)
      MB.markdownWorkerTuning.bootTimeoutMs = boot0
      const second = await MB.bodyToDocSafe(s, 60_000)
      expect(JSON.stringify(second)).toContain('"bold"')
      expect(MB.markdownStats.workerStarts).toBe(starts + 2)
    } finally {
      MB.markdownWorkerTuning.bootTimeoutMs = boot0
      await MB.closeMarkdownWorker()
      process.env.GG_WORKER_DIR = realDir
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
