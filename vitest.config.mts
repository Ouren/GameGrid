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
    include: ['tests/int/**/*.int.spec.ts'],
    // Separate processes, capped. On Windows, many workers loading native addons (libsql, sharp)
    // at the same moment occasionally died with 0xC0000005 during file startup; fewer parallel
    // starts make that race much rarer. Raise the cap only after re-checking full-suite runs.
    pool: 'forks',
    maxWorkers: 4,
  },
})
