import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

const nextConfig: NextConfig = {
  // Payload needs a real Node server; Electron runs the standalone server.js in a utilityProcess.
  output: 'standalone',
  outputFileTracingRoot: path.resolve(dirname),
  serverExternalPackages: ['@libsql/client', 'libsql'],
  // Packages' own test files must not ship. pino's thread-stream publishes tests that require
  // why-is-node-running -> stackback (a dev-only tool with no license file), which the tracer follows.
  outputFileTracingExcludes: {
    '*': ['node_modules/**/test/**', 'node_modules/**/tests/**', 'node_modules/why-is-node-running/**', 'node_modules/stackback/**'],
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
