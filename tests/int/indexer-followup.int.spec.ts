/**
 * Watcher events are only hints, and the OS can drop them. A scan that wrote something is therefore
 * always followed by another one, until a scan finds nothing new: a file that appeared behind a
 * running scan, with no event for it, is still indexed. (The same follow-up repairs a batch whose
 * COMMIT failed: Payload swallows that error, so the scan believes it succeeded.)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { createIndexer } from '@/indexer'
import { localAdapter, type StorageAdapter } from '@/storage'

import { bootPayload, bytes, fetchEvents, findRec, makeEnv, mv, rm, seedTree, waitFor, write } from '../helpers/indexMatchesDisk'

let payload: Payload
let close: () => Promise<void>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
})
afterAll(async () => {
  await close?.()
})

/** The real adapter, with a watcher that never reports anything. */
const deafAdapter: StorageAdapter = {
  ...localAdapter,
  async mount(source) {
    const root = await localAdapter.mount(source)
    root.watch = async (_onEvent, opts) => ({ mode: opts.mode, close: async () => undefined })
    return root
  },
}

describe('the follow-up scan', () => {
  it('notices a file deleted before the watcher ever reported it (inside its write-finish window)', async () => {
    const env = makeEnv('young')
    seedTree(env.root)
    // The real watcher, with its real 2 s write-finish: a file that lives less than that is never reported.
    const indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, healthIntervalMs: 60_000 })
    const removed: string[] = []
    indexer.on('changes', ({ changes }) => {
      for (const ch of changes) if (ch.type === 'removed') removed.push(ch.relPath)
    })
    const status = async () => (await findRec(payload, env.sourceId, 'young.txt'))?.status
    try {
      await indexer.start()
      await new Promise((r) => setTimeout(r, 3500)) // the start-up settle scan is done
      write(env.root, 'young.txt', bytes(5, 8))
      await indexer.reconcile() // any scan may see it first: another file's event, or Rescan
      await new Promise((r) => setTimeout(r, 1200)) // the watcher is still holding the 'add'
      rm(env.root, 'young.txt')
      await waitFor(async () => (await status()) === 'missing', { timeoutMs: 20_000, description: 'young.txt to become missing' })
      await new Promise((r) => setTimeout(r, 4000))
      expect(removed, 'one removal, reported once').toEqual(['young.txt'])
    } finally {
      await indexer.stop()
      env.cleanup()
    }
  }, 60_000)

  it('indexes a file the running scan missed although no watcher event ever arrives, then stops', async () => {
    const env = makeEnv('followup')
    seedTree(env.root)
    const indexer = createIndexer({ payload, adapter: deafAdapter, source: env.source, debounceMs: 30, writeFinishMs: 100, healthIntervalMs: 60_000 })
    let late = false
    let listed = 0
    let reconciled = 0
    indexer.on('progress', (p) => {
      listed = p.filesSeen
    })
    indexer.on('changes', () => {
      // The listing is over and the first batch is written: this file is behind the scan.
      if (!late) {
        late = true
        write(env.root, 'late/missed.png', bytes(9, 32))
      }
    })
    indexer.on('reconciled', () => void reconciled++)
    try {
      await indexer.start()
      expect(late).toBe(true)
      expect(await findRec(payload, env.sourceId, 'late/missed.png')).toBeUndefined()
      await waitFor(async () => (await findRec(payload, env.sourceId, 'late/missed.png'))?.status === 'present', {
        timeoutMs: 20_000,
        description: 'the follow-up scan to index the missed file',
      })
      // It settles: after the scan that finds nothing there are no more.
      await new Promise((r) => setTimeout(r, 1500))
      const count = reconciled
      const seen = listed
      await new Promise((r) => setTimeout(r, 1500))
      expect(reconciled).toBe(count)
      expect(listed).toBe(seen)
      expect(count).toBe(2) // the first scan and the one that found the file; the empty one is silent
    } finally {
      await indexer.stop()
      env.cleanup()
    }
  }, 60_000)
})

describe('a rename while the folder is being listed', () => {
  it('is recorded as a move: one pass can miss both names, so a missing file is listed for again', async () => {
    const env = makeEnv('midlist')
    seedTree(env.root)
    let race = false
    // What the race looks like from outside: one listing that shows neither the old nor the new name.
    const racing: StorageAdapter = {
      ...localAdapter,
      async mount(source) {
        const root = await localAdapter.mount(source)
        const list = root.list.bind(root)
        root.list = async function* (opts) {
          const hide = race
          race = false
          for await (const st of list(opts)) if (!hide || st.rel !== 'chars/boss.fbx') yield st
        }
        return root
      },
    }
    const indexer = createIndexer({ payload, adapter: racing, source: env.source, watchMode: 'off' })
    try {
      await indexer.reconcile()
      const before = (await findRec(payload, env.sourceId, 'chars/villain.fbx'))!
      mv(env.root, 'chars/villain.fbx', 'chars/boss.fbx')
      race = true
      const report = await indexer.reconcile()
      expect(report).toMatchObject({ moved: 1, removed: 0, restored: 0, added: 0 })
      expect((await findRec(payload, env.sourceId, 'chars/boss.fbx'))?.id).toBe(before.id)
      expect((await fetchEvents(payload, before.id)).map((e) => e.type)).toEqual(['added', 'moved'])
      // A real deletion is still a deletion.
      rm(env.root, 'chars/boss.fbx')
      expect(await indexer.reconcile()).toMatchObject({ removed: 1 })
    } finally {
      await indexer.stop()
      env.cleanup()
    }
  }, 60_000)
})
