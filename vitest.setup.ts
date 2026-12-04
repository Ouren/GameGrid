// Any setup scripts you might need go here

// Load .env files
import 'dotenv/config'

// The native addons are loaded one process at a time: with many workers, loading them together sometimes crashed a worker
// (0xC0000005) while it started. See tests/helpers/addonLock.ts and the comment in vitest.config.mts.
import { withAddonLock } from './tests/helpers/addonLock'

await withAddonLock(async () => {
  await import('libsql')
  await import('sharp')
})
