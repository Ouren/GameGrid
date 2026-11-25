/**
 * Step-3 gate: the watcher side of the indexer (docs/areas/file-io.md §4, §12).
 * Real filesystem events in native mode and in forced-poll mode, root lost and restored, and
 * overflow. Every wait is a wait-for-condition; debounce, health and poll intervals are short
 * options, and timeouts are generous because CI disks and watchers are slow.
 */
import fs from 'fs'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import { localAdapter } from '@/storage'

import {
  bootPayload,
  bytes,
  fetchEvents,
  fetchFiles,
  findRec,
  indexMatchesDisk,
  listDisk,
  makeEnv,
  mv,
  probeWatcher,
  rewriteSameSize,
  rm,
  seedTree,
  sha256,
  waitFor,
  waitForIndexMatchesDisk,
  write,
  type Env,
} from '../helpers/indexMatchesDisk'

const WATCH_TIMEOUT = 180_000

/**
 * Bursts, in folders of 100 files. Every run does 1,000 files. The 10,000-file burst runs only with GG_PERF=1: alone it
 * takes about 35 s, but on a loaded machine or a 2-core CI runner it takes many minutes and failed there.
 */
const BURSTS = [
  { label: '1k', dirs: 10, run: true },
  { label: '10k', dirs: 100, run: process.env.GG_PERF === '1' },
]
/** The longest silence of a healthy scan: no progress is sent while a listing of new folders starts, or between write batches. */
const BURST_STALL_MS = 180_000
/** The longest the index may take to equal the disk while still making progress. CI runners are far slower. */
const BURST_CAP_MS = process.env.CI ? 1_200_000 : 600_000

let payload: Payload
let closePayload: () => Promise<void>
const envs: Env[] = []
const indexers: { stop(): Promise<void> | void }[] = []

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  closePayload = booted.close
})

afterAll(async () => {
  await closePayload?.()
})

afterEach(async () => {
  for (const i of indexers.splice(0)) await i.stop()
  for (const e of envs.splice(0)) e.cleanup()
})

function setup(label: string, watchMode: 'native' | 'poll') {
  const env = makeEnv(label)
  envs.push(env)
  const files = seedTree(env.root)
  const indexer = createIndexer({
    payload,
    adapter: localAdapter,
    source: env.source,
    watchMode,
    pollIntervalMs: 100,
    debounceMs: 50,
    healthIntervalMs: 200,
    writeFinishMs: 50,
  })
  indexers.push(indexer)
  const seen: Record<'reconciled' | 'rootLost' | 'rootRestored' | 'overflow', number> = {
    reconciled: 0,
    rootLost: 0,
    rootRestored: 0,
    overflow: 0,
  }
  for (const ev of Object.keys(seen) as (keyof typeof seen)[]) indexer.on(ev, () => void seen[ev]++)
  return { env, files, indexer, seen }
}

/** On Windows a watched folder can be briefly un-renameable; retry for a few seconds. */
async function renameRoot(from: string, to: string) {
  await waitFor(
    () => {
      fs.renameSync(from, to)
      return true
    },
    { timeoutMs: 15_000, intervalMs: 100, description: `to rename ${from}` },
  )
}

describe.each(['native', 'poll'] as const)('watcher in %s mode', (mode) => {
  it(
    'indexes add, change, delete, rename, move and folder move as they happen',
    async () => {
      const { env, files, indexer } = setup(`watch-${mode}`, mode)
      await indexer.reconcile()
      await indexer.start()
      await probeWatcher(payload, env)

      // add
      write(env.root, 'chars/new_hero.png', bytes(70, 66))
      await waitFor(async () => (await findRec(payload, env.sourceId, 'chars/new_hero.png'))?.status === 'present', {
        timeoutMs: 60_000,
        description: 'the added file to be indexed',
      })

      // change, same size
      const before = (await findRec(payload, env.sourceId, 'chars/hero/hero.png'))!
      rewriteSameSize(env.root, 'chars/hero/hero.png', bytes(88, 120))
      await waitFor(async () => (await findRec(payload, env.sourceId, 'chars/hero/hero.png'))?.checksum === sha256(bytes(88, 120)), {
        timeoutMs: 60_000,
        description: 'the changed checksum',
      })

      // delete
      rm(env.root, 'props/crate.obj')
      await waitFor(async () => (await findRec(payload, env.sourceId, 'props/crate.obj'))?.status === 'missing', {
        timeoutMs: 60_000,
        description: 'the deleted file to be marked missing',
      })

      // rename, keeping the id
      const villain = (await findRec(payload, env.sourceId, 'chars/villain.fbx'))!
      mv(env.root, 'chars/villain.fbx', 'chars/boss.fbx')
      await waitFor(async () => (await fetchFiles(payload, env.sourceId)).find((r) => r.id === villain.id)?.relPath === 'chars/boss.fbx', {
        timeoutMs: 60_000,
        description: 'the rename to keep the record id',
      })

      // folder move, keeping every child id
      const kids = ['chars/hero/hero.glb', 'chars/hero/hero.png', 'chars/hero/hero.tscn']
      const ids = new Map<string, string | number>()
      for (const k of kids) ids.set(k.split('/').pop()!, (await findRec(payload, env.sourceId, k))!.id)
      mv(env.root, 'chars/hero', 'characters/hero_v2')
      await waitFor(
        async () => {
          const all = await fetchFiles(payload, env.sourceId)
          return [...ids].every(([name, id]) => all.find((r) => r.id === id)?.relPath === `characters/hero_v2/${name}`)
        },
        { timeoutMs: 60_000, description: 'the folder move to keep child ids' },
      )

      await waitForIndexMatchesDisk(payload, env.sourceId, env.root)
      expect((await fetchFiles(payload, env.sourceId)).find((r) => r.id === before.id)!.status).toBe('present')
      expect(files['props/crate.obj']).toBeDefined()
      expect((await fetchEvents(payload, villain.id)).map((e) => e.type)).toContain('moved')
    },
    WATCH_TIMEOUT,
  )

  it(
    'a half-written file is hashed after it settles',
    async () => {
      const { env, indexer } = setup(`halfwrite-${mode}`, mode)
      await indexer.reconcile()
      await indexer.start()
      await probeWatcher(payload, env)
      const target = `${env.root}/exports/big.png`
      fs.mkdirSync(`${env.root}/exports`, { recursive: true })
      const parts = [bytes(1, 4096), bytes(2, 4096), bytes(3, 4096)]
      const fd = fs.openSync(target, 'w')
      for (const p of parts) {
        fs.writeSync(fd, p)
        await new Promise((r) => setTimeout(r, 120)) // slower than debounce, like a big export
      }
      fs.closeSync(fd)
      const final = Buffer.concat(parts)
      await waitFor(async () => (await findRec(payload, env.sourceId, 'exports/big.png'))?.checksum === sha256(final), {
        timeoutMs: 60_000,
        description: 'the checksum of the finished file',
      })
      await waitForIndexMatchesDisk(payload, env.sourceId, env.root)
    },
    WATCH_TIMEOUT,
  )

  it(
    'root lost: records go offline, nothing is deleted; root restored: reconcile with no spurious deletes',
    async () => {
      const { env, indexer, seen } = setup(`rootlost-${mode}`, mode)
      await indexer.reconcile()
      await indexer.start()
      await probeWatcher(payload, env)
      const before = await fetchFiles(payload, env.sourceId)
      expect(before.length).toBeGreaterThanOrEqual(10)
      const moved = `${env.base}/Root-moved`

      await renameRoot(env.root, moved)
      await waitFor(() => seen.rootLost > 0, { timeoutMs: 60_000, description: 'the rootLost event' })
      await waitFor(
        async () => (await fetchFiles(payload, env.sourceId)).every((r) => r.status === 'offline'),
        { timeoutMs: 60_000, description: 'every record to be offline' },
      )
      const offline = await fetchFiles(payload, env.sourceId)
      expect(offline).toHaveLength(before.length) // nothing deleted
      expect(offline.some((r) => r.status === 'missing')).toBe(false)

      const reconciledBefore = seen.reconciled
      await renameRoot(moved, env.root)
      await waitFor(() => seen.rootRestored > 0, { timeoutMs: 60_000, description: 'the rootRestored event' })
      await waitFor(() => seen.reconciled > reconciledBefore, { timeoutMs: 60_000, description: 'a reconcile after restore' })
      await waitForIndexMatchesDisk(payload, env.sourceId, env.root)

      const after = await fetchFiles(payload, env.sourceId)
      expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort()) // same records, none re-created
      expect(after.every((r) => r.status === 'present')).toBe(true)
      for (const r of after) {
        expect((await fetchEvents(payload, r.id)).map((e) => e.type)).not.toContain('removed')
      }
    },
    WATCH_TIMEOUT,
  )
})

describe('overflow', () => {
  it(
    'more watcher events at once than the threshold: overflow fires and a scan follows',
    async () => {
      const env = makeEnv('overflow-det')
      envs.push(env)
      seedTree(env.root)
      // The real adapter, except that the test holds the watcher's callback and fires it itself.
      let fire: (() => void) | undefined
      const adapter = {
        ...localAdapter,
        mount: async (source: Parameters<typeof localAdapter.mount>[0]) => {
          const root = await localAdapter.mount(source)
          return new Proxy(root, {
            get(target, prop) {
              if (prop === 'watch') {
                return async (onEvent: (e: { type: 'add'; rel: string }) => void) => {
                  fire = () => onEvent({ type: 'add' as const, rel: 'late.png' })
                  return { mode: 'native' as const, close: async () => undefined }
                }
              }
              const v = Reflect.get(target, prop, target) as unknown
              return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
            },
          })
        },
      } as typeof localAdapter
      const indexer = createIndexer({ payload, adapter, source: env.source, watchMode: 'native', debounceMs: 50, healthIntervalMs: 60_000, overflowThreshold: 100 })
      indexers.push(indexer)
      let overflow = 0
      let reconciled = 0
      indexer.on('overflow', () => void overflow++)
      indexer.on('reconciled', () => void reconciled++)
      await indexer.start()
      expect(fire, 'the indexer subscribed to the watcher').toBeTruthy()

      const before = reconciled
      write(env.root, 'late.png', bytes(2))
      for (let i = 0; i < 100; i++) fire!()
      expect(overflow, 'at the threshold, not over it').toBe(0)
      fire!()
      expect(overflow).toBe(1)
      await waitFor(() => reconciled > before, { timeoutMs: 60_000, description: 'the scan after the overflow' })
      await waitForIndexMatchesDisk(payload, env.sourceId, env.root, { timeoutMs: 60_000 })
    },
    WATCH_TIMEOUT,
  )

  async function burst(dirs: number) {
    const { env, indexer, seen } = setup('overflow', 'native')
    await indexer.reconcile()
    await indexer.start()
    await probeWatcher(payload, env)

    let progress = 0
    let lastProgress = 'none'
    indexer.on('progress', (p) => {
      progress++
      lastProgress = `${p.filesSeen} seen`
    })
    const reconciledBefore = seen.reconciled
    for (let d = 0; d < dirs; d++) {
      fs.mkdirSync(`${env.root}/bulk/d${d}`, { recursive: true })
      for (let f = 0; f < 100; f++) fs.writeFileSync(`${env.root}/bulk/d${d}/f${f}.png`, `${d}:${f}`)
    }
    // Whether the OS watcher floods (overflow), trickles or drops events depends on the machine. What must always hold
    // is that the index ends up equal to the disk with nothing but what the watcher itself does; the guarantee is
    // proved with a fake watcher in indexer-gap.int.spec.ts, and the overflow path below with events we control. One
    // finished scan is not enough: it may have listed the folder before the last files. A slow machine takes many
    // minutes (measured on 2 loaded cores: events for 62 s, listing to 200 s, then silent database writes to 417 s),
    // so this waits while the scans show signs of life, and fails on silence, on the cap, or on files never indexed.
    const onDisk = listDisk(env.root).size
    const started = Date.now()
    let signs = ''
    let lastSign = started
    for (;;) {
      const indexed = (await payload.count({ collection: 'files', where: { and: [{ sourceId: { equals: env.sourceId } }, { status: { equals: 'present' } }] } })).totalDocs
      // The full comparison reads every record, so only once the count says it could succeed.
      if (indexed === onDisk && (await indexMatchesDisk(payload, env.sourceId, env.root)).length === 0) break
      const now = `${progress}/${seen.reconciled}/${indexed}`
      if (now !== signs) {
        signs = now
        lastSign = Date.now()
      }
      const stalled = Date.now() - lastSign > BURST_STALL_MS
      if (stalled || Date.now() - started > BURST_CAP_MS) {
        const problems = await indexMatchesDisk(payload, env.sourceId, env.root)
        throw new Error(
          `index != disk after the burst: ${stalled ? `STALLED, no sign of life for ${BURST_STALL_MS / 1000} s` : `CAP, still working after ${BURST_CAP_MS / 1000} s`}; ` +
            `${indexed} records present of ${onDisk} files on disk, ${problems.length} differences (first: ${problems.slice(0, 3).join('; ')}); ` +
            `scans finished since the burst: ${seen.reconciled - reconciledBefore}, overflow events: ${seen.overflow}, progress events: ${progress} (last: ${lastProgress})`,
        )
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    expect(onDisk).toBeGreaterThanOrEqual(dirs * 100)
  }

  for (const { label, dirs, run } of BURSTS) {
    it.runIf(run)(
      `about ${label} files created fast: a new scan follows (with or without an overflow) and index == disk`,
      () => burst(dirs),
      BURST_CAP_MS + 240_000, // must outlast the wait inside, so its error is the one shown
    )
  }
})
