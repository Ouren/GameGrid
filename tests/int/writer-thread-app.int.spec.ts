/**
 * The writer inside the app (writer thread, or on the server thread with GG_WRITER_THREAD=off):
 * Payload's own writes never wait for themselves, a stopped indexer lets a commit finish, the WAL
 * stays bounded while the main connection reads, and a writer that cannot start stops start-up.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createClient } from '@libsql/client'
import { getPayload, type Payload, type SanitizedConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createIndexer } from '@/indexer'
import { singleWriter, writerClosed, writerReady } from '@/lib/singleWriter'
import { WRITER_FAILED_EXIT } from '@/lib/writerMode'
import { localAdapter } from '@/storage'

import { bootPayload, fetchFiles, makeEnv, seedTree } from '../helpers/indexMatchesDisk'

const THREAD = process.env.GG_WRITER_THREAD !== 'off'

let payload: Payload
let config: SanitizedConfig
let closePayload: () => Promise<void>

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  closePayload = booted.close
  config = await (await import('@/payload.config')).default
})
afterAll(async () => {
  await closePayload?.()
})

describe('Payload writes never wait for their own turn', () => {
  // A write on the main client from inside a transaction's own flow would wait for itself: 30 s,
  // then DatabaseBusyError. So each of these must finish quickly.
  const quickly = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
    const started = performance.now()
    const result = await work()
    expect(performance.now() - started, what).toBeLessThan(10_000)
    return result
  }

  it('create, log in, fail to log in, update and delete a user and a project', async () => {
    const credentials = { email: 'writer-check@example.test', password: 'only-for-this-temp-db' }
    const user = await quickly('create user', () => payload.create({ collection: 'users', data: credentials }))
    await quickly('log in', () => payload.login({ collection: 'users', data: credentials }))
    for (let i = 0; i < 2; i++) {
      await quickly('failed login', () =>
        expect(payload.login({ collection: 'users', data: { ...credentials, password: 'wrong' } })).rejects.toThrow(/incorrect/i),
      )
    }
    await quickly('update user', () =>
      payload.update({ collection: 'users', id: user.id, data: { email: 'writer-check-2@example.test' }, overrideLock: false }),
    )
    const project = await quickly('create project', () => payload.create({ collection: 'projects', data: { name: 'waits' } }))
    await quickly('update project', () =>
      payload.update({ collection: 'projects', id: project.id, data: { name: 'waits 2' }, overrideLock: false }),
    )
    await quickly('delete project', () => payload.delete({ collection: 'projects', id: project.id, overrideLock: false }))
    await quickly('delete user', () => payload.delete({ collection: 'users', id: user.id }))
  })
})

describe('stopping the indexer during a commit', () => {
  it('stop() resolves only after the COMMIT in progress, and its batch is stored', async () => {
    const env = makeEnv('stop-commit')
    const seeded = Object.keys(seedTree(env.root))
    const indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' })
    const real = payload.db.commitTransaction.bind(payload.db)
    let committed = false
    let committedWhenStopped: boolean | undefined
    let stopping: Promise<void> | undefined
    const spy = vi.spyOn(payload.db, 'commitTransaction').mockImplementation(async (id) => {
      const sent = real(id)
      stopping ??= indexer.stop().then(() => void (committedWhenStopped = committed))
      await sent
      // Held a little longer, so a stop() that did not wait would be seen.
      await new Promise((r) => setTimeout(r, 300))
      committed = true
    })
    try {
      await indexer.reconcile().catch(() => undefined) // the scan may end as stopped
      expect(stopping, 'the scan committed a transaction').toBeDefined()
      await stopping
      expect(committedWhenStopped).toBe(true)
      const stored = (await fetchFiles(payload, env.sourceId)).map((r) => r.relPath).sort()
      expect(stored).toEqual([...seeded].sort())
    } finally {
      spy.mockRestore()
      await indexer.stop()
      env.cleanup()
    }
  })
})

describe('the write-ahead log', () => {
  it('stays bounded while the main connection keeps reading', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-wal-'))
    const file = path.join(dir, 'a.db')
    const url = `file:${file.replaceAll(path.sep, '/')}`
    const client = createClient({ url })
    await client.execute('PRAGMA journal_mode = WAL')
    await client.execute('CREATE TABLE t (b BLOB)')
    singleWriter(client as never, { url, busyTimeoutMs: 1500 })
    await writerReady(client)
    let reading = true
    let reads = 0
    const reader = (async () => {
      while (reading) {
        await client.execute('SELECT count(*) FROM t')
        reads++
        await new Promise((r) => setTimeout(r, 1))
      }
    })()
    try {
      // 400 transactions of 256 KB: 100 MB in all. Autocheckpoint is every 1,000 pages (about 4 MB).
      let largest = 0
      for (let i = 0; i < 400; i++) {
        const tx = (await client.transaction('write')) as unknown as { execute(s: unknown): Promise<unknown>; commit(): Promise<void> }
        await tx.execute({ sql: 'INSERT INTO t (b) VALUES (randomblob(?))', args: [256 * 1024] })
        await tx.commit()
        largest = Math.max(largest, fs.statSync(`${file}-wal`).size)
        if (i % 20 === 0) await new Promise((r) => setTimeout(r, 2))
      }
      expect(reads).toBeGreaterThan(5)
      expect(largest).toBeLessThan(16 * 1024 * 1024)
    } finally {
      reading = false
      await reader
      // libsql can hold a closed file until garbage collection: give the space back first.
      await client.execute('DELETE FROM t')
      await client.execute('VACUUM')
      await client.execute('PRAGMA wal_checkpoint(TRUNCATE)')
      client.close()
      await writerClosed(client)
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // libsql lets go of a closed file only at garbage collection; helpers/tmp.ts removes the run's folder.
      }
    }
  })
})

describe.runIf(THREAD)('start-up with a writer that cannot start', () => {
  it('in production, a refused database setting ends the server with the writer exit code', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('GG_SMOKE_OUT', 'unused') // the failure hook works only in smoke mode
    vi.stubEnv('GG_TEST_WRITER_FAILURE', '1')
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const written = vi.spyOn(process.stderr, 'write')
    try {
      await expect(getPayload({ config, key: 'refused-writer' })).rejects.toThrow(/unsafe database settings/)
      expect(exit).toHaveBeenCalledWith(WRITER_FAILED_EXIT)
      expect(written.mock.calls.map((c) => String(c[0])).join('')).toMatch(/database writer could not start[\s\S]*unsafe database settings/)
    } finally {
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
    }
  })

  // The database is already migrated, so start-up writes nothing. The worker file exists and only
  // later says it cannot open: nothing but start-up's wait for the writer can fail it.
  it('fails with the reason the writer thread gives', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-broken-worker-'))
    fs.writeFileSync(
      path.join(dir, 'writerWorker.mjs'),
      `import { parentPort } from 'node:worker_threads'
       setTimeout(() => parentPort.postMessage({ ready: false, error: { message: 'stub cannot open' } }), 50)
       parentPort.on('message', () => {})`,
    )
    vi.stubEnv('GG_WORKER_DIR', dir)
    try {
      await expect(getPayload({ config, key: 'broken-writer' })).rejects.toThrow(/could not open the database: stub cannot open/)
    } finally {
      vi.unstubAllEnvs()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
