import os from 'os'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    environment: 'node',
    testTimeout: 60000,
    hookTimeout: 120000,
    setupFiles: ['./vitest.setup.ts'],
    // One temp folder per run, removed afterwards (kept after a failure with GG_KEEP_TMP=1).
    globalSetup: ['./tests/helpers/tmp.ts'],
    // Naming reporters replaces vitest's own list, so the GitHub one is named again.
    reporters: ['default', ...(process.env.GITHUB_ACTIONS ? ['github-actions'] : []), './tests/helpers/tmpReporter.ts'],
    include: ['tests/int/**/*.int.spec.ts'],
    // Separate processes, capped. On Windows, many workers loading native addons (libsql, sharp)
    // at the same moment occasionally died with 0xC0000005 during file startup, so the cap was 4. Now each
    // process loads the addons while holding a lock (vitest.setup.ts, tests/helpers/addonLock.ts), and the cap is 8.
    // Measured 2026-12-03 on the development PC (16 threads), full suite: 4 workers 311 to 338 s; 8 workers with the
    // lock 225 s and 229 s (two runs), no crash and no timing failure. Raise the cap again only after re-checking
    // full-suite runs. Never more workers than cores: GitHub's 4-core Windows runner with 8 forks ran past the unit
    // job's limit with tests timing out (release run of v1.1.2, 2026-12-04), so CI keeps the 4 it passed with.
    // pool 'threads' is not an option: tests set environment variables at import, rely on module
    // singletons, kill child processes and measure memory.
    pool: 'forks',
    maxWorkers: Math.min(8, os.availableParallelism()),
  },
})
