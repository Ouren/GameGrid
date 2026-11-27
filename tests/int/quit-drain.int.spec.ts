/**
 * Quitting must not lose writes: the app asks its server to finish them and close the database,
 * and kills it only if that takes too long. "Saved" is checked from a new connection after the
 * app's connections are closed (a restart).
 */
import { createClient } from '@libsql/client'
import { commitTransaction, initTransaction, type Payload } from 'payload'
import { afterAll, describe, expect, it } from 'vitest'

import { isShutdownMessage, SHUTDOWN_MESSAGE } from '@/desktop/lifecycle'
import { listenForShutdown } from '@/desktop/shutdown'

import { stopServer } from '../../electron/shutdown'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-quit-')
let payload: Payload | undefined

async function names(): Promise<string[]> {
  const fresh = createClient({ url: process.env.DATABASE_URL! })
  try {
    return (await fresh.execute('SELECT name FROM projects ORDER BY name')).rows.map((r) => String(r.name))
  } finally {
    fresh.close()
  }
}
function fakePort() {
  let listener: ((e: { data: unknown }) => void) | undefined
  return {
    postMessage: () => undefined,
    on: (_: 'message', l: (e: { data: unknown }) => void) => void (listener = l),
    send: (data: unknown) => listener?.({ data }),
  }
}

afterAll(async () => {
  await payload?.destroy?.().catch(() => undefined)
})

describe('the server, asked to shut down', () => {
  it('commits the writes already waiting, refuses new ones, closes and exits 0', async () => {
    payload = await boot()
    const client = (payload.db as unknown as { client: Parameters<typeof listenForShutdown>[1] & { closed: boolean } }).client
    const port = fakePort()
    let exited!: (code: number) => void
    const exit = new Promise<number>((resolve) => (exited = resolve))
    listenForShutdown(port, client, { exit: (code) => exited(code) })

    // One transaction open, with more writes waiting for the lock behind it.
    const req = { payload, context: {} } as never
    await initTransaction(req)
    await payload.create({ collection: 'projects', data: { name: 'open at quit' }, req })
    const queued = [
      payload.create({ collection: 'projects', data: { name: 'queued at quit' } }),
      payload.create({ collection: 'projects', data: { name: 'queued at quit, no transaction' }, disableTransaction: true }),
    ]
    queued.forEach((q) => q.catch(() => undefined))
    await new Promise((r) => setTimeout(r, 300))
    expect(await names()).toEqual([])

    port.send({ channel: 'gamegrid', op: 'shutdown' }) // not the lifecycle channel: ignored
    port.send(SHUTDOWN_MESSAGE)
    let done = false
    void exit.then(() => (done = true))
    await expect(payload.create({ collection: 'projects', data: { name: 'after quit' } })).rejects.toThrow()
    await expect(payload.create({ collection: 'projects', data: { name: 'after quit, no transaction' }, disableTransaction: true })).rejects.toThrow()
    expect(done, 'it must wait for the open transaction').toBe(false)

    await commitTransaction(req)
    expect(await exit).toBe(0)
    // A request may still fail on a read after its commit, once the database is closed: what counts
    // is what was saved.
    await Promise.allSettled(queued)
    expect(client.closed).toBe(true)
    expect(await names()).toEqual(['open at quit', 'queued at quit', 'queued at quit, no transaction'])
  }, 60_000)

  it('gives up after its limit and exits with a failure when a write never ends', async () => {
    const { singleWriter } = await import('@/lib/singleWriter')
    const url = process.env.DATABASE_URL!
    const client = createClient({ url }) as unknown as Parameters<typeof singleWriter>[0] & ReturnType<typeof createClient>
    singleWriter(client, { url, busyTimeoutMs: 200 })
    const tx = (await client.transaction('write')) as unknown as { execute: (s: string) => Promise<unknown> }
    await tx.execute("INSERT INTO projects (name, updated_at, created_at) VALUES ('never committed', 1, 1)")
    const port = fakePort()
    const code = new Promise<number>((resolve) => listenForShutdown(port, client, { capMs: 300, exit: resolve }))
    const started = Date.now()
    port.send(SHUTDOWN_MESSAGE)
    expect(await code).toBe(1)
    expect(Date.now() - started).toBeLessThan(3000)
    expect(await names()).not.toContain('never committed')
    client.close()
  }, 60_000)
})

describe('the app, quitting', () => {
  const child = (onAsk: (exit: (code: number) => void) => void) => {
    let exit!: (code: number) => void
    const exited = new Promise<number>((resolve) => (exit = resolve))
    const seen = { messages: [] as unknown[], killed: 0 }
    return {
      seen,
      exited,
      process: {
        postMessage: (m: unknown) => {
          seen.messages.push(m)
          onAsk(exit)
        },
        kill: () => (seen.killed++, true),
      },
    }
  }

  it('asks the server and waits for it to exit by itself', async () => {
    const c = child((exit) => setTimeout(() => exit(0), 100))
    expect(await stopServer(c.process, c.exited, 5000)).toEqual({ how: 'exited', code: 0 })
    expect(c.seen.messages).toEqual([SHUTDOWN_MESSAGE])
    expect(isShutdownMessage(c.seen.messages[0])).toBe(true)
    expect(c.seen.killed).toBe(0)
  })

  it('kills a server that does not exit in time', async () => {
    const c = child(() => undefined)
    expect(await stopServer(c.process, c.exited, 100)).toEqual({ how: 'killed' })
    expect(c.seen.killed).toBe(1)
  })

  it('kills at once a server that cannot be asked', async () => {
    const c = child(() => {
      throw new Error('gone')
    })
    expect(await stopServer(c.process, c.exited, 60_000)).toEqual({ how: 'killed' })
    expect(c.seen.killed).toBe(1)
  })
})
