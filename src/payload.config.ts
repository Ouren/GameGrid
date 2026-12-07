import type { Client as LibsqlClient } from '@libsql/client'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import path from 'path'
import { buildConfig, type CollectionConfig } from 'payload'
import { fileURLToPath } from 'url'

import { FileEvents } from './collections/FileEvents'
import { ClipLinks } from './collections/ClipLinks'
import { FileKeys, FileReferences } from './collections/References'
import { FileMetadata } from './collections/FileMetadata'
import { Files } from './collections/Files'
import { GitCommits, GitRepos } from './collections/Git'
import { modelCollections } from './collections/Model'
import { cancelDeferredAutoStart, scheduleDeferredAutoStart } from './desktop/bootSignals'
import { createIpcBroker, hasDesktopParent, parentPort } from './desktop/ipcBroker'
import { listenForShutdown } from './desktop/shutdown'
import { folderSourceHooks } from './runtime/folderSourceHooks'
import { Profiles } from './collections/Profiles'
import { Projects } from './collections/Projects'
import { reviewCollections } from './collections/Review'
import { ensureMigrated } from './lib/fastMigrate'
import { recoverFailedStatements } from './lib/recoveringClient'
import { reportFailedCommits, singleWriter, writerReady } from './lib/singleWriter'
import { SQLITE_BUSY_TIMEOUT_MS } from './lib/sqliteConstants'
import { singleWriterEnabled, startWriter } from './lib/writerMode'
import { keepBusyTimeout } from './lib/sqliteBusyTimeout'
import { auditCollections } from './audits/collections'
import { taskCollections } from './collections/TaskCollections'
import { taskSyncCascades } from './collections/TaskSync'
import { Users } from './collections/Users'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export { SQLITE_BUSY_TIMEOUT_MS }

/** Adding, editing or removing a folder source updates the running indexers without a restart. */
function withRuntimeHooks(c: CollectionConfig): CollectionConfig {
  if (c.slug !== 'folder-sources') return c
  return {
    ...c,
    hooks: {
      ...c.hooks,
      afterChange: [...(c.hooks?.afterChange ?? []), folderSourceHooks.afterChange],
      afterDelete: [...(c.hooks?.afterDelete ?? []), folderSourceHooks.afterDelete],
    },
  }
}

const DATABASE_URL = process.env.DATABASE_URL || 'file:./gamegrid.db'

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: { baseDir: path.resolve(dirname) },
    // Payload's GET /api/og draws with next/og, whose generator (MPL) the build deletes. 'off' makes that
    // route answer 400 before it gets there, and admin pages stop linking to it. The build checks this line.
    meta: { defaultOGImageType: 'off' },
  },
  // Payload's REST_GET pushes /og onto its route-local config copy on first request; declare the
  // disabled stub here so /api/og consistently returns 400 regardless of which route initialized
  // Payload first, without ever loading next/og.
  endpoints: [
    {
      path: '/og',
      method: 'get',
      handler: () => Response.json({ error: 'Open Graph images are disabled' }, { status: 400 }),
    },
  ],
  collections: [Users, Projects, Files, FileEvents, FileMetadata, ClipLinks, FileReferences, FileKeys, Profiles, GitRepos, GitCommits, ...reviewCollections, ...auditCollections, ...taskCollections, ...modelCollections.map(withRuntimeHooks)],
  // Nothing in the app uses GraphQL, and it would be a second, open way to every collection.
  graphQL: { disable: true },
  telemetry: false,
  hooks: {
    afterError: [
      ({ error, result }) => {
        const err = error as { name?: unknown; data?: unknown; message?: unknown; isPublic?: unknown; status?: unknown } | null
        const first = Array.isArray(result?.errors) ? (result.errors[0] as Record<string, unknown> | undefined) : undefined
        if (
          err &&
          (err.name === 'ValidationError' || err.name === 'APIError') &&
          err.data &&
          typeof err.data === 'object' &&
          !Array.isArray(err.data) &&
          (err.isPublic === true || (typeof err.status === 'number' && err.status !== 500)) &&
          first &&
          !('data' in first)
        ) {
          return {
            response: {
              errors: [{ name: String(err.name), data: err.data as Record<string, unknown>, message: String(err.message ?? '') }],
            },
          }
        }
      },
    ],
  },
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
  db: sqliteAdapter({
    client: { url: DATABASE_URL },
    // The adapter defaults are busyTimeout 0 and WAL off; set both deliberately.
    busyTimeout: SQLITE_BUSY_TIMEOUT_MS,
    wal: true,
    // Transactions are off by default in the adapter; turn them on deliberately.
    transactionOptions: {},
    // No dev-only schema push: dev, tests and the packaged app all build the schema from the
    // same committed migrations. (Push is skipped in production, which left a fresh packaged
    // DB with no tables.) After changing collections run: npm run payload -- migrate:create <name>
    push: false,
    // Cascading foreign keys that Payload's relationship fields cannot express.
    beforeSchemaInit: [taskSyncCascades],
  }),
  onInit: async (payload) => {
    const client = (payload.db as unknown as { client: Parameters<typeof keepBusyTimeout>[0] & Parameters<typeof singleWriter>[0] }).client
    // Before the other two wrappers: a connection that a failed statement may have poisoned is
    // replaced before anything else uses it (a refused write otherwise loses every later one).
    const synchronous = Number(Object.values((await (client as unknown as LibsqlClient).execute('PRAGMA synchronous')).rows[0]!)[0])
    recoverFailedStatements(client, { url: DATABASE_URL, pragmas: [`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`, `PRAGMA synchronous = ${synchronous}`] })
    keepBusyTimeout(client, SQLITE_BUSY_TIMEOUT_MS)
    // All write transactions on one reused connection: the client opens a new native connection per
    // transaction and the native module leaks ~160 KB each, which crashed big indexes (0xC0000005).
    const single = singleWriterEnabled(process.env) // outside startWriter: a refused switch is not a broken writer
    // A writer that cannot start must stop start-up here: a launch with nothing to migrate writes nothing.
    await startWriter(async () => {
      if (single) singleWriter(client, { url: DATABASE_URL, busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS })
      await writerReady(client)
    })
    // Before any transaction, migrations included: Payload otherwise reports a failed COMMIT as success.
    reportFailedCommits(payload.db)
    // From here, so that a quit during a migration lets the step being committed finish.
    if (hasDesktopParent()) {
      listenForShutdown(parentPort()!, client, {
        cleanup: async () => {
          cancelDeferredAutoStart()
          const [{ stopRuntime }, { closeWorkers }, { closeMarkdownWorker }] = await Promise.all([
            import('./runtime'),
            import('./jobs/offload'),
            import('./tasks/markdownBody'),
          ])
          await stopRuntime().catch(() => undefined)
          await Promise.all([closeWorkers().catch(() => undefined), closeMarkdownWorker().catch(() => undefined)])
        },
      })
    }
    await ensureMigrated(payload)
    // Indexing and analysis run only in the desktop app (Electron sets GG_AUTOSTART=1), never in tests.
    // Defer starting them until right after the first page renders (or <=250 ms fallback) so startup UI paints immediately.
    if (process.env.GG_AUTOSTART === '1') {
      scheduleDeferredAutoStart(async () => {
        const { startRuntime } = await import('./runtime')
        await startRuntime(payload)
        // GitHub polling (step 8): the Electron main process holds the tokens and makes the calls.
        if (hasDesktopParent()) {
          const [{ startGithubPolling }, { startTaskSync }] = await Promise.all([
            import('./github'),
            import('./tasks/sync/start'),
          ])
          startGithubPolling(payload, { broker: createIpcBroker() })
          // Issue sync (T2) reads through the same broker and shares its rate budget.
          startTaskSync(payload)
        }
      })
    }
  },
})
