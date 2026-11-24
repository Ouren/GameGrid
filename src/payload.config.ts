import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig, type CollectionConfig, type Migration } from 'payload'
import { fileURLToPath } from 'url'

import { FileEvents } from './collections/FileEvents'
import { FileMetadata } from './collections/FileMetadata'
import { Files } from './collections/Files'
import { GitCommits, GitRepos } from './collections/Git'
import { modelCollections } from './collections/Model'
import { createIpcTokenStore, hasDesktopParent } from './desktop/ipcTokenStore'
import { startGithubPolling } from './github'
import { folderSourceHooks, startRuntime } from './runtime'
import { Profiles } from './collections/Profiles'
import { Projects } from './collections/Projects'
import { reviewCollections } from './collections/Review'
import { keepBusyTimeout } from './lib/sqliteBusyTimeout'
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

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: { baseDir: path.resolve(dirname) },
  },
  collections: [Users, Projects, Files, FileEvents, FileMetadata, Profiles, GitRepos, GitCommits, ...reviewCollections, ...modelCollections.map(withRuntimeHooks)],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
  db: sqliteAdapter({
    client: { url: process.env.DATABASE_URL || 'file:./gamegrid.db' },
    // The adapter defaults are busyTimeout 0 and WAL off; set both deliberately.
    busyTimeout: SQLITE_BUSY_TIMEOUT_MS,
    wal: true,
    // Transactions are off by default in the adapter; turn them on deliberately.
    transactionOptions: {},
    // No dev-only schema push: dev, tests and the packaged app all build the schema from the
    // same committed migrations. (Push is skipped in production, which left a fresh packaged
    // DB with no tables.) After changing collections run: npm run payload -- migrate:create <name>
    push: false,
  }),
  onInit: async (payload) => {
    keepBusyTimeout((payload.db as unknown as { client: Parameters<typeof keepBusyTimeout>[0] }).client, SQLITE_BUSY_TIMEOUT_MS)
    // Payload types migrate() args as unknown; the generated migrations take typed args, so cast.
    await payload.db.migrate({ migrations: migrations as unknown as Migration[] })
    // Indexing and analysis run only in the desktop app (Electron sets GG_AUTOSTART=1), never in tests.
    if (process.env.GG_AUTOSTART === '1') {
      await startRuntime(payload)
      // GitHub polling (step 8): tokens come from the Electron main process over IPC.
      if (hasDesktopParent()) startGithubPolling(payload, { tokens: createIpcTokenStore() })
    }
  },
})
