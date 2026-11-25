import { defineConfig } from '@playwright/test'

/**
 * Step-7 gate: Electron end-to-end tests against the PACKAGED app (release/latest.txt).
 * `npm test` stays e2e-free (vitest only reads tests/int); run these with `npm run test:e2e`.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.spec.ts',
  outputDir: 'test-results',
  // One packaged app at a time: it owns a userData folder, a server port and the GPU.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // Cold start of the packaged app, indexing, analysis and WebGL init are slow on CI disks.
  timeout: 300_000,
  expect: { timeout: 30_000 },
  // One temp folder per run, removed afterwards (kept after a failure with GG_KEEP_TMP=1).
  globalSetup: './tests/helpers/tmp.ts',
  reporter: [['list'], ['./tests/helpers/tmpReporter.ts']],
})
