// Bundles the standalone headless/live CLI and stdio MCP server into dist-cli/*.cjs.
// Pure-JS only: asserts no native addons or server frameworks (sharp, libsql, payload, next, electron) leak in.
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'

import { bundlesDir } from './third-party-notices.mjs'

const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
const version = typeof pkg.version === 'string' ? pkg.version : '0.0.0'

const { metafile } = await build({
  metafile: true,
  entryPoints: {
    'gamegrid-cli': 'src/cli/cliMain.ts',
    'gamegrid-mcp': 'src/agent/mcpServer.ts',
  },
  outdir: 'dist-cli',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  banner: { js: '#!/usr/bin/env node' },
  define: {
    __GG_CLI_VERSION__: JSON.stringify(version),
    __GG_CLI_MAIN__: 'true',
  },
  logLevel: 'info',
})

const FORBIDDEN_INPUT = /(?:^|[\\/])node_modules[\\/](?:sharp|libsql|@libsql|payload|@payloadcms|next|electron)(?:[\\/]|$)/
const leaked = Object.keys(metafile.inputs).filter((p) => FORBIDDEN_INPUT.test(p))
if (leaked.length > 0) {
  console.error(`build-cli: FAIL — forbidden native/server modules bundled:\n  ${leaked.slice(0, 10).join('\n  ')}`)
  process.exit(1)
}

// Make outputs executable on POSIX.
for (const file of ['gamegrid-cli.cjs', 'gamegrid-mcp.cjs']) {
  const full = path.join(process.cwd(), 'dist-cli', file)
  if (fs.existsSync(full)) {
    try {
      fs.chmodSync(full, 0o755)
    } catch {
      // ignore chmod errors on Windows
    }
  }
}

// Which packages went in, for the third-party notices.
fs.mkdirSync(bundlesDir(process.cwd()), { recursive: true })
fs.writeFileSync(path.join(bundlesDir(process.cwd()), 'cli.json'), JSON.stringify(metafile))
