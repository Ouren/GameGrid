/**
 * reportFailedCommits (src/lib/singleWriter.ts) leans on how Payload and drizzle are written today.
 * An upgrade that changes that could turn it into something that quietly does nothing, so this pins
 * it. WHEN A TEST HERE FAILS: read the new code, run the commit-failure specs, then either update
 * the pins or, if upstream now reports failed commits itself, remove the wrapper.
 * Upstream report: docs/upstream/payload-commit-failure.md.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { beginTransaction, commitTransaction, migrate, rollbackTransaction } from '@payloadcms/drizzle'
import { describe, expect, it } from 'vitest'

import { reportFailedCommits } from '@/lib/singleWriter'

const modules = path.resolve(__dirname, '../../node_modules')
const versionOf = (name: string) => (JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')) as { version: string }).version

/** Line endings and the source-map comment aside. */
const hashOf = (file: string) =>
  createHash('sha256')
    .update(fs.readFileSync(path.join(modules, file), 'utf8').replace(/\r/g, '').replace(/\n\/\/# sourceMappingURL=.*/, '').trim())
    .digest('hex')

/** The libraries' own adapter methods on a stand-in database whose COMMIT does what it is told. */
function adapter(commitError: Error | null) {
  return {
    payload: { logger: { info: () => undefined, error: () => undefined } },
    sessions: {} as Record<string, unknown>,
    transactionOptions: {},
    drizzle: {
      async transaction(work: (tx: unknown) => Promise<unknown>) {
        await Promise.resolve() // BEGIN: the real one is not synchronous either
        await work({}) // like drizzle's libsql session: the work, then COMMIT
        if (commitError) throw commitError
      },
    },
    beginTransaction: beginTransaction as unknown as () => Promise<string>,
    commitTransaction: commitTransaction as unknown as (id: unknown) => Promise<void>,
    rollbackTransaction: rollbackTransaction as unknown as (id: unknown) => Promise<void>,
    migrate: migrate as unknown as () => Promise<void>,
  }
}

const PINS = {
  begin: '1a903f8da2397a72f2ae0fc5d18d4c2a31bec2393eab3022e090c2a16ade4908',
  commit: '531bcd7fae08ff2109c2a9228724f86d92efcd74ef9c02df78db9a48517ce7bf',
  rollback: '092948c7ee0e1b4e67041dab5e8f2c060ef59ce744727daf6ed7a229a4eb98a7',
  migrate: 'ae8c781eeb28bec6fa92fd5c2c67210e7472420c9a3513d51fa52bf671127dd3',
  drizzleSession: '373cd0b13bc351392620a9507f3a78d7144a36c25e43a679ab45a61b707e0939',
}

describe('the versions this was written against', () => {
  it.each([
    ['payload', '3.94.1'],
    ['@payloadcms/drizzle', '3.94.1'],
    ['@payloadcms/db-sqlite', '3.94.1'],
    ['drizzle-orm', '0.45.2'],
    ['@libsql/client', '0.14.0'],
    ['libsql', '0.4.7'],
  ])('%s is %s', (name, version) => {
    expect(versionOf(name)).toBe(version)
  })

  it.each([
    ['@payloadcms/drizzle/dist/transactions/beginTransaction.js', 'begin'],
    ['@payloadcms/drizzle/dist/transactions/commitTransaction.js', 'commit'],
    ['@payloadcms/drizzle/dist/transactions/rollbackTransaction.js', 'rollback'],
    ['@payloadcms/drizzle/dist/migrate.js', 'migrate'],
    ['drizzle-orm/libsql/session.js', 'drizzleSession'],
  ] as const)('%s is unchanged', (file, key) => {
    expect(hashOf(file)).toBe(PINS[key])
  })
})

describe('what the wrapper relies on', () => {
  it('without it, Payload still reports a failed COMMIT as a success (if this fails, upstream may be fixed)', async () => {
    const db = adapter(new Error('disk I/O error'))
    const id = await db.beginTransaction()
    await expect(db.commitTransaction(id)).resolves.toBeUndefined()
  })

  it('with it, the same commit rejects with the original error; a good commit and a rollback stay quiet', async () => {
    const error = new Error('disk I/O error')
    const failing = adapter(error)
    reportFailedCommits(failing)
    reportFailedCommits(failing) // installing twice is harmless
    await expect(failing.commitTransaction(await failing.beginTransaction())).rejects.toBe(error)
    await expect(failing.rollbackTransaction(await failing.beginTransaction())).resolves.toBeUndefined()
    const good = adapter(null)
    reportFailedCommits(good)
    await expect(good.commitTransaction(await good.beginTransaction())).resolves.toBeUndefined()
  })

  it.each(['beginTransaction', 'commitTransaction', 'rollbackTransaction', 'migrate', 'drizzle'])('stops start-up when the adapter has no %s', (part) => {
    const db: Record<string, unknown> = adapter(null)
    delete db[part]
    expect(() => reportFailedCommits(db)).toThrow('reportFailedCommits')
  })

  it('is installed before the migrations run', () => {
    const config = fs.readFileSync(path.resolve(__dirname, '../../src/payload.config.ts'), 'utf8')
    const fastMigrate = fs.readFileSync(path.resolve(__dirname, '../../src/lib/fastMigrate.ts'), 'utf8')
    const installed = config.indexOf('reportFailedCommits(payload.db)')
    const migrated = config.indexOf('ensureMigrated(payload)')
    expect(installed).toBeGreaterThan(0)
    expect(migrated).toBeGreaterThan(installed)
    expect(fastMigrate).toContain('payload.db.migrate(')
  })
})
