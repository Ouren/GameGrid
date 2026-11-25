/**
 * The watcher is only a hint, so two gaps must close with NO further events (docs/areas/file-io.md §4):
 *  (a) a file that appears after a scan listed the folder but before the watcher is ready (at
 *      startup, and again when a lost root returns) never gets an event;
 *  (b) files written behind a watcher-triggered scan, whose events were then dropped.
 * Proof is deterministic: the watcher is a fake that fires only when told to, and the indexer's
 * timers run on a fake clock (the database and disk are real and run in real time).
 * Also here: file ids must be exact, or two files can share one (the duplicate-rename flake).
 */
import fs from 'fs'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { createIndexer, type Indexer } from '@/indexer'
import { localAdapter } from '@/storage'
import type { FileStat, MountedRoot, StorageAdapter, WatchEvent } from '@/storage'

import {
  abs, bootPayload, bytes, fetchEvents, fetchFiles, findRec, makeEnv, mv, seedTree, write, type Env,
} from '../helpers/indexMatchesDisk'

let payload: Payload
let closePayload: () => Promise<void>
const envs: Env[] = []
const indexers: Indexer[] = []
/** The real timer, kept from before the clock is faked, so the database gets real time. */
const realSetTimeout = globalThis.setTimeout
const realNow = performance.now.bind(performance)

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
  vi.useRealTimers()
  for (const e of envs.splice(0)) e.cleanup()
})

const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
const pause = (ms: number) => new Promise<void>((resolve) => void realSetTimeout(resolve, ms))

/** The real local adapter with a watcher that is silent unless fire() is called. */
function fakeWatch() {
  const state = {
    watches: 0,
    listsStarted: 0,
    listsEnded: 0,
    /** Runs inside watch(), before it resolves: the window before the watcher is ready. */
    beforeReady: null as (() => void) | null,
    /** When set, the next listing is read in full and then held until this resolves. */
    gate: null as Promise<void> | null,
    held: false,
    down: false,
    fire: () => {},
  }
  const adapter: StorageAdapter = {
    ...localAdapter,
    async mount(source) {
      if (state.down) throw new Error('unplugged')
      const root = await localAdapter.mount(source)
      return new Proxy(root, {
        get(target, prop) {
          if (prop === 'rootIdentity') return async () => (state.down ? null : target.rootIdentity())
          if (prop === 'watch') {
            return async (onEvent: (e: WatchEvent) => void) => {
              state.watches++
              state.beforeReady?.()
              state.beforeReady = null
              state.fire = () => onEvent({ type: 'add', rel: 'x' as never })
              return { mode: 'native' as const, close: async () => undefined }
            }
          }
          if (prop === 'list') {
            return async function* (...args: Parameters<MountedRoot['list']>) {
              state.listsStarted++
              const all: FileStat[] = []
              for await (const st of target.list(...args)) all.push(st)
              const gate = state.gate
              state.gate = null
              if (gate) {
                state.held = true
                await gate
              }
              yield* all
              state.listsEnded++
            }
          }
          const value = Reflect.get(target, prop, target) as unknown
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        },
      })
    },
  }
  return { state, adapter }
}

function indexerFor(env: Env, adapter: StorageAdapter, healthIntervalMs = 1_000_000_000): Indexer {
  const indexer = createIndexer({ payload, adapter, source: env.source, watchMode: 'native', debounceMs: 50, writeFinishMs: 50, healthIntervalMs })
  indexers.push(indexer)
  return indexer
}

function newEnv(label: string): Env {
  const env = makeEnv(label)
  envs.push(env)
  seedTree(env.root)
  return env
}

/** Indexes what is on disk now, so that the next scan has nothing to report. */
async function preIndex(env: Env) {
  await createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' }).reconcile()
}

const present = async (env: Env) => (await fetchFiles(payload, env.sourceId)).filter((r) => r.status === 'present')

/** Moves the fake clock forward in small steps, giving the database real time, until `done`. */
async function advanceUntil(done: () => boolean | Promise<boolean>, what: string, realMs = 20_000) {
  const end = realNow() + realMs
  while (!(await done())) {
    if (realNow() > end) throw new Error(`never happened with no further watcher events: ${what}`)
    await vi.advanceTimersByTimeAsync(100)
    await pause(20)
  }
}

/** A long stretch of fake time with no events: the follow-up scans must come to an end. */
async function expectNoMoreScans(state: ReturnType<typeof fakeWatch>['state']) {
  const idle = async () => {
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(1000)
      await pause(25)
    }
  }
  await idle()
  const scans = state.listsStarted
  await idle()
  expect(state.listsStarted, 'follow-up scans must stop once nothing changes').toBe(scans)
  expect(state.listsEnded).toBe(scans)
}

describe('(a) a file that appears before the watcher is ready', () => {
  it('at startup: indexed with no events, after a first scan that found nothing', async () => {
    const env = newEnv('gap-start')
    await preIndex(env)
    const { state, adapter } = fakeWatch()
    state.beforeReady = () => write(env.root, 'gap/new.png', bytes(7, 16))
    const indexer = indexerFor(env, adapter)
    fakeClock()
    await indexer.start()
    expect(state.watches).toBe(1)
    await advanceUntil(async () => (await present(env)).some((r) => r.relPath === 'gap/new.png'), 'gap/new.png indexed')
    await expectNoMoreScans(state)
  }, 60_000)

  it('when a lost root returns: indexed with no events', async () => {
    const env = newEnv('gap-restore')
    const { state, adapter } = fakeWatch()
    const indexer = indexerFor(env, adapter, 200)
    const seen = { lost: 0, restored: 0 }
    indexer.on('rootLost', () => seen.lost++)
    indexer.on('rootRestored', () => seen.restored++)
    fakeClock()
    await indexer.start()
    const total = (await present(env)).length
    await expectNoMoreScans(state) // the start-up scans are over
    state.down = true
    await advanceUntil(() => seen.lost === 1, 'root lost')
    state.beforeReady = () => write(env.root, 'gap/back.png', bytes(8, 16))
    state.down = false
    await advanceUntil(() => seen.restored === 1 && state.watches === 2, 'root restored and watched again')
    await advanceUntil(async () => (await present(env)).length === total + 1, 'gap/back.png indexed')
    await expectNoMoreScans(state)
  }, 60_000)
})

describe('(b) files written behind a watcher-triggered scan whose events are dropped', () => {
  it('are indexed by the follow-up even though that scan found nothing', async () => {
    const env = newEnv('gap-stale')
    await preIndex(env)
    const { state, adapter } = fakeWatch()
    const indexer = indexerFor(env, adapter)
    fakeClock()
    await indexer.start()
    await expectNoMoreScans(state) // the start-up scans are over before the part under test
    const total = (await present(env)).length
    const reports: number[] = []
    indexer.on('reconciled', (r) => reports.push(r.added))

    let release!: () => void
    state.gate = new Promise<void>((resolve) => (release = resolve))
    state.fire() // the only event there will ever be
    await advanceUntil(() => state.held, 'the event-triggered scan listed the folder')
    for (let i = 0; i < 60; i++) write(env.root, `bulk/d${i % 3}/f${i}.png`, bytes(i % 250, 20 + (i % 7)))
    release()
    await advanceUntil(async () => (await present(env)).length === total + 60, 'all 60 files indexed')
    expect(reports[0], 'the scan the event started saw none of them').toBe(0)
    await expectNoMoreScans(state)
  }, 60_000)

  it('one event that changes nothing causes two scans, not a loop', async () => {
    const env = newEnv('gap-quiet')
    await preIndex(env)
    const { state, adapter } = fakeWatch()
    const indexer = indexerFor(env, adapter)
    fakeClock()
    await indexer.start()
    await expectNoMoreScans(state)
    const before = state.listsStarted
    state.fire()
    await advanceUntil(() => state.listsEnded >= before + 2, 'the event scan and its follow-up')
    await expectNoMoreScans(state)
    expect(state.listsStarted - before).toBe(2)
  }, 60_000)
})

describe('file identity is exact', () => {
  it('stat and list give the filesystem id with every digit (NTFS ids pass 2^53)', async () => {
    const env = newEnv('ids')
    for (let i = 0; i < 40; i++) write(env.root, `ids/f${i}.png`, bytes(i, 80))
    const root = await localAdapter.mount(env.source)
    const exact = (rel: string) => {
      const s = fs.lstatSync(abs(env.root, rel), { bigint: true })
      return `${s.dev}:${s.ino}`
    }
    const listed: FileStat[] = []
    for await (const st of root.list()) if (st.kind === 'file') listed.push(st)
    expect(listed.length).toBeGreaterThan(40)
    for (const st of listed) {
      expect(st.fileId, st.rel).toBe(exact(st.rel))
      expect((await root.stat(st.rel))!.fileId, st.rel).toBe(exact(st.rel))
      // The modified time must stay exactly what it was, or every file would look changed.
      expect(st.mtimeMs, st.rel).toBe(fs.lstatSync(abs(env.root, st.rel)).mtimeMs)
    }
    await root.unmount()
  })

  it('an index holding the old rounded ids is updated quietly: nothing counts as changed', async () => {
    const env = newEnv('ids-old')
    const exactId = '66306:9007199257495153'
    const roundedId = `66306:${Number('9007199257495153')}`
    expect(roundedId).not.toBe(exactId)
    const adapter: StorageAdapter = {
      ...localAdapter,
      async mount(source) {
        const root = await localAdapter.mount(source)
        return new Proxy(root, {
          get(target, prop) {
            if (prop === 'list') {
              return async function* (...args: Parameters<MountedRoot['list']>) {
                for await (const st of target.list(...args)) yield st.rel === 'props/Barrel.png' ? { ...st, fileId: exactId } : st
              }
            }
            const value = Reflect.get(target, prop, target) as unknown
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
          },
        })
      },
    }
    const indexer = createIndexer({ payload, adapter, source: env.source, watchMode: 'off' })
    await indexer.reconcile()
    const record = (await findRec(payload, env.sourceId, 'props/Barrel.png'))!
    await payload.update({ collection: 'files', id: record.id as number, data: { fileId: roundedId }, depth: 0 })
    const events = (await fetchEvents(payload, record.id)).length
    const report = await indexer.reconcile()
    expect(report).toMatchObject({ added: 0, changed: 0, removed: 0, moved: 0, restored: 0, errors: 0 })
    expect((await findRec(payload, env.sourceId, 'props/Barrel.png'))!.fileId).toBe(exactId)
    expect(await fetchEvents(payload, record.id)).toHaveLength(events)
  })
})

describe('upgrading a database that holds rounded ids', () => {
  const asStored = (fileId: string) => fileId.split(':').map((part) => String(Number(part))).join(':')
  /** Two files with the same content whose exact ids are both over 2^53. */
  const BIG: Record<string, string> = { 'a/dup.png': '1:9007199257495153', 'b/dup.png': '1:9007199257499249' }

  /** An indexed folder whose database is then put back to what the old code stored. */
  async function oldDatabase(label: string) {
    const env = newEnv(label)
    write(env.root, 'a/dup.png', bytes(5, 80))
    write(env.root, 'b/dup.png', bytes(5, 80))
    // The made-up id belongs to the file, not the path: it is looked up by the real id, so it moves with it.
    const fakes = new Map<string, string>()
    for (const [rel, fake] of Object.entries(BIG)) {
      const s = fs.lstatSync(abs(env.root, rel), { bigint: true })
      fakes.set(`${s.dev}:${s.ino}`, fake)
    }
    const adapter: StorageAdapter = {
      ...localAdapter,
      async mount(source) {
        const root = await localAdapter.mount(source)
        return new Proxy(root, {
          get(target, prop) {
            if (prop === 'list') {
              return async function* (...args: Parameters<MountedRoot['list']>) {
                for await (const st of target.list(...args)) yield { ...st, fileId: fakes.get(st.fileId ?? '') ?? st.fileId }
              }
            }
            const value = Reflect.get(target, prop, target) as unknown
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
          },
        })
      },
    }
    const indexer = createIndexer({ payload, adapter, source: env.source, watchMode: 'off' })
    await indexer.reconcile()
    const before = await fetchFiles(payload, env.sourceId)
    for (const r of before) {
      await payload.update({ collection: 'files', id: r.id as number, data: { fileId: asStored(r.fileId!) }, depth: 0 })
    }
    for (const fake of Object.values(BIG)) expect(asStored(fake)).not.toBe(fake)
    const eventCount = async () => {
      let n = 0
      for (const r of before) n += (await fetchEvents(payload, r.id)).length
      return n
    }
    return { env, indexer, before, eventCount, events: await eventCount() }
  }

  it('the first scan stores the exact ids and reports nothing; so does the next', async () => {
    const { env, indexer, before, eventCount, events } = await oldDatabase('upgrade-still')
    for (const run of ['first', 'second']) {
      expect(await indexer.reconcile(), run).toMatchObject({ added: 0, changed: 0, removed: 0, moved: 0, restored: 0, errors: 0 })
    }
    const after = await fetchFiles(payload, env.sourceId)
    expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort())
    for (const [rel, fake] of Object.entries(BIG)) expect(after.find((r) => r.relPath === rel)!.fileId).toBe(fake)
    expect(await eventCount()).toBe(events)
  })

  it('identical files moved before the first scan keep their own records', async () => {
    const { env, indexer, before } = await oldDatabase('upgrade-moved')
    const idOf = (rel: string) => before.find((r) => r.relPath === rel)!.id
    mv(env.root, 'a/dup.png', 'x/first.png')
    mv(env.root, 'b/dup.png', 'y/second.png')
    expect(await indexer.reconcile()).toMatchObject({ added: 0, removed: 0, moved: 2 })
    const after = await fetchFiles(payload, env.sourceId)
    expect(after).toHaveLength(before.length)
    expect(after.find((r) => r.relPath === 'x/first.png')).toMatchObject({ id: idOf('a/dup.png'), fileId: BIG['a/dup.png'], status: 'present' })
    expect(after.find((r) => r.relPath === 'y/second.png')).toMatchObject({ id: idOf('b/dup.png'), fileId: BIG['b/dup.png'], status: 'present' })
  })
})
