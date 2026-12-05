import type { Client as LibsqlClient } from '@libsql/client'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig, type CollectionConfig, type Migration } from 'payload'
import { fileURLToPath } from 'url'

import { FileEvents } from './collections/FileEvents'
import { ClipLinks } from './collections/ClipLinks'
import { FileKeys, FileReferences } from './collections/References'
import { FileMetadata } from './collections/FileMetadata'
import { Files } from './collections/Files'
import { GitCommits, GitRepos } from './collections/Git'
import { modelCollections } from './collections/Model'
import { createIpcBroker, hasDesktopParent, parentPort } from './desktop/ipcBroker'
import { listenForShutdown } from './desktop/shutdown'
import { startGithubPolling } from './github'
import { closeWorkers } from './jobs/offload'
import { closeMarkdownWorker } from './tasks/markdownBody'
import { startTaskSync } from './tasks/sync/start'
import { folderSourceHooks, startRuntime, stopRuntime } from './runtime'
import { Profiles } from './collections/Profiles'
import { Projects } from './collections/Projects'
import { reviewCollections } from './collections/Review'
import { recoverFailedStatements } from './lib/recoveringClient'
import { reportFailedCommits, singleWriter, writerReady } from './lib/singleWriter'
import { singleWriterEnabled, startWriter } from './lib/writerMode'
import { keepBusyTimeout } from './lib/sqliteBusyTimeout'
import { auditCollections } from './audits/collections'
import { taskCollections } from './collections/TaskCollections'
import { taskSyncCascades } from './collections/TaskSync'
import { migrations } from './migrations'
import { Users } from './collections/Users'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

/** busy_timeout in ms. The adapter's default is 0, which fails at once on a locked DB. */
export const SQLITE_BUSY_TIMEOUT_MS = 5000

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
  collections: [Users, Projects, Files, FileEvents, FileMetadata, ClipLinks, FileReferences, FileKeys, Profiles, GitRepos, GitCommits, ...reviewCollections, ...auditCollections, ...taskCollections, ...modelCollections.map(withRuntimeHooks)],
  // Nothing in the app uses GraphQL, and it would be a second, open way to every collection.
  graphQL: { disable: true },
  editor: lexicalEditor(),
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
          await stopRuntime().catch(() => undefined)
          await Promise.all([closeWorkers().catch(() => undefined), closeMarkdownWorker().catch(() => undefined)])
        },
      })
    }
    // Payload types migrate() args as unknown; the generated migrations take typed args, so cast.
    await payload.db.migrate({ migrations: migrations as unknown as Migration[] })
    // Indexing and analysis run only in the desktop app (Electron sets GG_AUTOSTART=1), never in tests.
    if (process.env.GG_AUTOSTART === '1') {
      await startRuntime(payload)
      // GitHub polling (step 8): the Electron main process holds the tokens and makes the calls.
      if (hasDesktopParent()) {
        startGithubPolling(payload, { broker: createIpcBroker() })
        // Issue sync (T2) reads through the same broker and shares its rate budget.
        startTaskSync(payload)
      }
    }
  },
})
