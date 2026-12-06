import type { Migration, Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { ensureMigrated } from '@/lib/fastMigrate'

function fakePayload(rowsOrError: { name: string; batch: number }[] | Error): { payload: Payload; migrate: ReturnType<typeof vi.fn> } {
  const migrate = vi.fn(async () => undefined)
  const execute = vi.fn(async () => {
    if (rowsOrError instanceof Error) throw rowsOrError
    return { rows: rowsOrError }
  })
  return {
    payload: { db: { client: { execute }, migrate } } as unknown as Payload,
    migrate,
  }
}

describe('ensureMigrated warm fast-path', () => {
  it('skips loading migration modules when every expected migration has batch > 0', async () => {
    const { payload, migrate } = fakePayload([
      { name: 'm1', batch: 1 },
      { name: 'm2', batch: 2 },
    ])
    const loadMigrations = vi.fn(async () => [] as Migration[])
    const res = await ensureMigrated(payload, { expected: ['m1', 'm2'], loadMigrations })
    expect(res).toEqual({ skipped: true })
    expect(loadMigrations).not.toHaveBeenCalled()
    expect(migrate).not.toHaveBeenCalled()
  })

  it('loads and runs migrations when payload_migrations does not exist yet (fresh DB)', async () => {
    const { payload, migrate } = fakePayload(new Error('no such table: payload_migrations'))
    const sentinel = [{ name: 'm1', up: async () => undefined, down: async () => undefined }] as Migration[]
    const loadMigrations = vi.fn(async () => sentinel)
    const res = await ensureMigrated(payload, { expected: ['m1'], loadMigrations })
    expect(res).toEqual({ skipped: false })
    expect(loadMigrations).toHaveBeenCalledOnce()
    expect(migrate).toHaveBeenCalledWith({ migrations: sentinel })
  })

  it('falls through to migrate when a dev push row (batch = -1) is present', async () => {
    const { payload, migrate } = fakePayload([
      { name: 'm1', batch: 1 },
      { name: 'dev', batch: -1 },
    ])
    const loadMigrations = vi.fn(async () => [] as Migration[])
    const res = await ensureMigrated(payload, { expected: ['m1'], loadMigrations })
    expect(res).toEqual({ skipped: false })
    expect(loadMigrations).toHaveBeenCalledOnce()
    expect(migrate).toHaveBeenCalledOnce()
  })

  it('falls through to migrate when any expected migration is missing or uncommitted', async () => {
    const { payload, migrate } = fakePayload([
      { name: 'm1', batch: 1 },
      { name: 'm2', batch: 0 },
    ])
    const loadMigrations = vi.fn(async () => [] as Migration[])
    const res = await ensureMigrated(payload, { expected: ['m1', 'm2'], loadMigrations })
    expect(res).toEqual({ skipped: false })
    expect(loadMigrations).toHaveBeenCalledOnce()
    expect(migrate).toHaveBeenCalledOnce()
  })
})
