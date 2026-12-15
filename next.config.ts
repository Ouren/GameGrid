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
  experimental: {
    // Loading all 94 routes/chunks eagerly at server boot stalls first launch (/health and /).
    preloadEntriesOnStart: false,
    // Inline critical CSS into <head> so Chromium paints FCP immediately on HTML arrival without
    // queuing stylesheet fetches behind SVG preloads on HTTP/1.1.
    inlineCss: true,
    // Avoid loading unused Mantine barrel exports in SSR and client chunks.
    optimizePackageImports: ['@mantine/core', '@mantine/hooks'],
  },
  // Payload needs a real Node server; Electron runs the standalone server.js in a utilityProcess.
  output: 'standalone',
  outputFileTracingRoot: path.resolve(dirname),
  // exifr asks for fs and zlib with require(name). Bundled, that always fails, and it printed "Couldn't load fs" and
  // "Couldn't load zlib" into the app log; loaded from node_modules it gets both.
  serverExternalPackages: ['@libsql/client/sqlite3', 'libsql', 'exifr'],
  // Packages' own test files must not ship. pino's thread-stream publishes tests that require
  // why-is-node-running -> stackback (a dev-only tool with no license file), which the tracer follows.
  // The tracer keeps sharp's .node file but drops the libvips DLL/dylib/so next to it, so
  // sharp fails to load in the packaged app. Include the whole platform package.
  outputFileTracingIncludes: {
    '*': ['node_modules/@img/sharp-*/**/*'],
  },
  // Build and test output must never be traced either: the cache store resolves a runtime folder,
  // which makes the tracer pull in the project root, and release/ holds whole packaged apps.
  // Merged with withPayload's drizzle-kit exclusions.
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
    '**/*': [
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
    webpackConfig.resolve.alias = {
      ...(webpackConfig.resolve.alias ?? {}),
      'pino': path.resolve(dirname, 'src/lib/noopPino.ts'),
      'pino-pretty': path.resolve(dirname, 'src/lib/noopPinoPretty.ts'),
      '@libsql/client': '@libsql/client/sqlite3',
    }

    return webpackConfig
  },
  turbopack: {
    root: path.resolve(dirname),
    resolveAlias: {
      'pino': './src/lib/noopPino.ts',
      'pino-pretty': './src/lib/noopPinoPretty.ts',
      '@libsql/client': '@libsql/client/sqlite3',
    },
  },
}

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

const payloadConfig = withPayload(nextConfig, { devBundleServerPackages: false })
if (Array.isArray(payloadConfig.serverExternalPackages)) {
  payloadConfig.serverExternalPackages = payloadConfig.serverExternalPackages.filter((pkg) => pkg !== 'pino')
}
const origHeaders = payloadConfig.headers
payloadConfig.headers = async () => {
  const rules = origHeaders ? await origHeaders() : []
  // withPayload adds Critical-CH on /:path*; scope it to /admin/:path* so Chromium never restarts
  // the initial GET / navigation against GameGrid's per-launch random localhost port.
  const scoped = rules.map((r) =>
    r.source === '/:path*' && Array.isArray(r.headers) && r.headers.some((h) => h.key === 'Critical-CH')
      ? { ...r, source: '/admin/:path*' }
      : r,
  )
  return [
    ...scoped,
    {
      // Apply app CSP everywhere except /_next/static assets and /files/:id/(raw|thumbnail|image),
      // which apply stricter sandbox headers in server.js / fileResponse.ts.
      source: '/((?!_next/static|files/[^/]+/(?:raw|thumbnail|image)).*)',
      headers: [
        { key: 'Content-Security-Policy', value: APP_CSP },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
      ],
    },
  ]
}

export default payloadConfig
