import { defineConfig } from '@playwright/test'

import { E2E_CI, TIMEOUT_SCALE } from './tests/helpers/e2eCi'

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
  // On CI one retry, with a trace of that retry in the report. A serial file is retried as a whole, from its setup.
  // There is no maxFailures: every file runs whatever failed before it.
  retries: E2E_CI ? 1 : 0,
  use: { trace: E2E_CI ? 'on-first-retry' : 'off' },
  // Cold start of the packaged app, indexing, analysis and WebGL init are slow on CI disks.
  timeout: 300_000 * (E2E_CI ? 2 : 1),
  expect: { timeout: 30_000 * TIMEOUT_SCALE },
  // One temp folder per run, removed afterwards (kept after a failure with GG_KEEP_TMP=1).
  globalSetup: './tests/helpers/tmp.ts',
  reporter: [['list'], ['./tests/helpers/tmpReporter.ts']],
})
