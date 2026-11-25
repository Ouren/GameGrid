/**
 * The debug switch has callers (docs/contracts/integrations-top5.md §1): the main runtime points
 * write debug lines while it is on and nothing while it is off. No line may hold an absolute path
 * or any file content.
 */
import { renameSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import { createIndexer } from '@/indexer'
import { getJobQueue } from '@/jobs'
import { withDebugTiming } from '@/runtime'
import { setDebugLogging } from '@/runtime/logs'
import { currentOs, localAdapter } from '@/storage'

import { bootPayload, bytes, makeEnv, mv, waitFor, write } from '../helpers/indexMatchesDisk'

let payload: Payload
let close: () => Promise<void>
const lines: string[] = []
const spy = vi.spyOn(console, 'debug').mockImplementation((...args: unknown[]) => void lines.push(args.join(' ')))

beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
})
afterAll(async () => {
  setDebugLogging(false)
  spy.mockRestore()
  await close?.()
})

const SECRET_CONTENT = 'TOP-SECRET-FILE-CONTENT'
const has = (pattern: RegExp) => expect(lines.some((l) => pattern.test(l)), `a line matching ${pattern}\n${lines.join('\n')}`).toBe(true)
function expectNoLeaks(root: string) {
  const text = lines.join('\n')
  for (const bad of [root, root.replace(/\\/g, '/'), root.replace(/\\/g, '\\\\'), SECRET_CONTENT]) expect(text).not.toContain(bad)
}

describe('debug lines', () => {
  it('writes nothing while the switch is off', async () => {
    const env = makeEnv('debug-off')
    write(env.root, 'a.txt', bytes(1, 8))
    const indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' })
    try {
      setDebugLogging(false)
      lines.length = 0
      await indexer.reconcile()
      await getJobQueue().enqueue('poster', { key: 'off' }, async () => 1).promise
      expect(lines).toEqual([])
    } finally {
      await indexer.stop()
      env.cleanup()
    }
  })

  it('covers scan start and end, decisions, root lost and restored, with root-relative paths only', async () => {
    const env = makeEnv('debug-scan')
    write(env.root, 'art/one.txt', Buffer.from(SECRET_CONTENT))
    write(env.root, 'art/two.txt', bytes(2, 9))
    write(env.root, 'keep.txt', bytes(3, 10))
    const indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' })
    const away = `${env.root}-away`
    try {
      setDebugLogging(true)
      lines.length = 0
      await indexer.reconcile()
      has(/\[indexer\] source .+: scan started/)
      has(/scan ended in \d+ ms: 3 added, 0 changed/)
      has(/\[reconcile\] .+ listed 3 files/)
      has(/added "art\/one\.txt"/)

      mv(env.root, 'art/two.txt', 'moved.txt')
      await indexer.reconcile()
      has(/listing again/)
      has(/moved "moved\.txt" from "art\/two\.txt"/)

      renameSync(env.root, away)
      await indexer.reconcile()
      has(/root lost/)
      renameSync(away, env.root)
      await indexer.reconcile()
      has(/root restored/)
      expectNoLeaks(env.root)
    } finally {
      await indexer.stop()
      env.cleanup()
    }
  }, 60_000)

  it('covers the watcher overflow and the follow-up scan', async () => {
    const env = makeEnv('debug-watch')
    write(env.root, 'keep.txt', bytes(3, 10))
    const indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, overflowThreshold: 2, writeFinishMs: 0, debounceMs: 100, healthIntervalMs: 60_000 })
    try {
      setDebugLogging(true)
      lines.length = 0
      await indexer.start()
      for (let i = 0; i < 40; i++) write(env.root, `burst/f${i}.txt`, bytes(4, i + 1))
      await waitFor(() => lines.some((l) => /watcher overflow \(\d+ events queued\)/.test(l)) && lines.some((l) => /follow-up scan started/.test(l)), {
        timeoutMs: 30_000,
        description: 'an overflow and a follow-up scan in the log',
      })
      has(/follow-up scan in \d+ ms/)
      expectNoLeaks(env.root)
    } finally {
      await indexer.stop()
      env.cleanup()
    }
  }, 60_000)

  it('covers job start, finish and failure without the error text', async () => {
    setDebugLogging(true)
    lines.length = 0
    const queue = getJobQueue()
    await queue.enqueue('poster', { key: 'good' }, async () => 1).promise
    await expect(
      queue.enqueue('poster', { key: 'bad' }, async () => {
        throw new TypeError(SECRET_CONTENT)
      }).promise,
    ).rejects.toThrow()
    has(/\[jobs\] poster good started/)
    has(/poster good finished after \d+ ms/)
    has(/poster bad failed \(TypeError\) after \d+ ms/)
    expect(lines.join('\n')).not.toContain(SECRET_CONTENT)
  })

  it('covers each analysis with analyzer, time and a safe error', async () => {
    setDebugLogging(true)
    lines.length = 0
    const make = (fail: boolean) =>
      withDebugTiming({
        id: 'fake',
        version: 1,
        accepts: () => true,
        analyze: async () => {
          if (fail) throw Object.assign(new Error(`ENOENT C:\\private\\hero.png ${SECRET_CONTENT}`), { code: 'ENOENT' })
          return { metadata: {}, tags: [] }
        },
      })
    const input = { file: { id: 7, relPath: 'art/hero.png' }, access: {} } as never
    await make(false).analyze(input)
    await expect(make(true).analyze(input)).rejects.toThrow('ENOENT')
    has(/\[analysis\] fake file 7 "art\/hero\.png": ok after \d+ ms/)
    has(/"art\/hero\.png": error Error ENOENT after \d+ ms/)
    expect(lines.join('\n')).not.toContain('private')
    expect(lines.join('\n')).not.toContain(SECRET_CONTENT)
  })

  it('the running app logs its scans', async () => {
    const runtime = await import('@/runtime')
    const env = makeEnv('debug-runtime')
    write(env.root, 'keep.txt', bytes(3, 10))
    const source = await payload.create({ collection: 'folder-sources', data: { name: 'debugged', mappings: { [currentOs()]: env.root }, caseSensitive: 'auto' } })
    try {
      setDebugLogging(true)
      lines.length = 0
      await runtime.startRuntime(payload)
      await waitFor(() => lines.some((l) => l.includes(`source ${source.id}: scan ended`)), { timeoutMs: 30_000, description: 'a scan in the log' })
      expectNoLeaks(env.root)
    } finally {
      await runtime.stopRuntime()
      env.cleanup()
    }
  }, 60_000)
})
