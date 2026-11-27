import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-int-'))
process.env.DATABASE_URL = `file:${path.join(dir, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'

let payload: Payload

describe('Payload on SQLite', () => {
  beforeAll(async () => {
    const { default: config } = await import('@/payload.config')
    payload = await getPayload({ config: await config })
  })

  afterAll(async () => {
    await payload?.destroy?.()
  })

  it('writes and reads a project', async () => {
    const created = await payload.create({ collection: 'projects', data: { name: 'Round trip' } })
    const found = await payload.findByID({ collection: 'projects', id: created.id })
    expect(found.name).toBe('Round trip')
  })

  it('runs with WAL and a busy timeout', async () => {
    const { readDbPragmas } = await import('@/lib/dbPragmas')
    const { SQLITE_BUSY_TIMEOUT_MS } = await import('@/payload.config')
    const p = await readDbPragmas(payload)
    expect(p.journalMode.toLowerCase()).toBe('wal')
    expect(p.busyTimeout).toBe(SQLITE_BUSY_TIMEOUT_MS)
  })

  // Regression: libSQL opens a new connection after each transaction, which dropped busy_timeout
  // to 0, so a write during another process's lock failed at once with SQLITE_BUSY.
  it('waits for a lock held by another connection instead of failing', async () => {
    await payload.create({ collection: 'projects', data: { name: 'first write' } }) // forces a reconnect
    // The lock must come from another process: libSQL's wait blocks this thread.
    const { spawn } = await import('child_process')
    const locker = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { createClient } from '@libsql/client'
         const c = createClient({ url: process.env.DATABASE_URL })
         const tx = await c.transaction('write')
         await tx.execute("INSERT INTO projects (name, updated_at, created_at) VALUES ('locker', '', '')")
         console.log('locked')
         setTimeout(async () => { await tx.commit(); c.close() }, 1000)`,
      ],
      { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] },
    )
    // Listened for from the start: the writer thread leaves this thread free while create() waits, so
    // the locker can exit before create() resolves.
    const exited = new Promise((r) => locker.on('exit', r))
    await new Promise<void>((resolve, reject) => {
      locker.stdout!.on('data', (d) => String(d).includes('locked') && resolve())
      locker.on('exit', (code) => reject(new Error(`locker exited early: ${code}`)))
    })
    const doc = await payload.create({ collection: 'projects', data: { name: 'while locked' } })
    expect(doc.name).toBe('while locked')
    await exited
  })
})
