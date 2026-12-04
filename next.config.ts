import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

// Only the version goes into the pages, not the rest of package.json.
const { version } = JSON.parse(fs.readFileSync(path.join(dirname, 'package.json'), 'utf8')) as { version: string }

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_GG_VERSION: version },
  // Only the gate sets this, for its own build, after its tsc passed on the same files (scripts/gate.mjs). Every other build,
  // release and installer ones included, keeps Next's type check.
  typescript: { ignoreBuildErrors: process.env.GG_GATE_TYPECHECKED === '1' },
  // Payload needs a real Node server; Electron runs the standalone server.js in a utilityProcess.
  output: 'standalone',
  outputFileTracingRoot: path.resolve(dirname),
  // exifr asks for fs and zlib with require(name). Bundled, that always fails, and it printed "Couldn't load fs" and
  // "Couldn't load zlib" into the app log; loaded from node_modules it gets both.
  serverExternalPackages: ['@libsql/client', 'libsql', 'exifr'],
  // Packages' own test files must not ship. pino's thread-stream publishes tests that require
  // why-is-node-running -> stackback (a dev-only tool with no license file), which the tracer follows.
  // The tracer keeps sharp's .node file but drops the libvips DLL/dylib/so next to it, so
  // sharp fails to load in the packaged app. Include the whole platform package.
  outputFileTracingIncludes: {
    '*': ['node_modules/@img/sharp-*/**/*'],
  },
  // Build and test output must never be traced either: the cache store resolves a runtime folder,
  // which makes the tracer pull in the project root, and release/ holds whole packaged apps.
  outputFileTracingExcludes: {
    '*': [
      'node_modules/**/test/**',
      'node_modules/**/tests/**',
      'node_modules/why-is-node-running/**',
      'node_modules/stackback/**',
      'release/**',
      'dist-electron/**',
      'test-results/**',
      'playwright-report/**',
      '.git/**',
      'docs/**',
      'tests/**',
      'electron/**',
      'scripts/**',
      'src/**',
      '*.config.{ts,mts,mjs,js}',
      'tsconfig*.json',
      'tsconfig.tsbuildinfo',
      'vitest.setup.ts',
      'package-lock.json',
      'vendor/**/test/**',
    ],
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
  turbopack: {
    root: path.resolve(dirname),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
