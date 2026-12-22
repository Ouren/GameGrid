// Bundles the standalone headless/live CLI and stdio MCP server into dist-cli/*.cjs.
// Pure-JS only: asserts no native addons or server frameworks (sharp, libsql, payload, next, electron) leak in.
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { bundlesDir } from './third-party-notices.mjs'

const FORBIDDEN_INPUT = /(?:^|[\\/])node_modules[\\/](?:sharp|libsql|@libsql|payload|@payloadcms|next|electron)(?:[\\/]|$)/

/**
 * @param {{ outdir?: string, writeMetafile?: boolean, logLevel?: import('esbuild').LogLevel, cwd?: string }} [options]
 */
export async function buildCliBundles({
  outdir = 'dist-cli',
  writeMetafile = true,
  logLevel = 'info',
  cwd = process.cwd(),
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))
  const version = typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  const resolvedOutdir = path.resolve(cwd, outdir)

  const { metafile } = await build({
    metafile: true,
    absWorkingDir: cwd,
    entryPoints: {
      'gamegrid-cli': 'src/cli/cliMain.ts',
      'gamegrid-mcp': 'src/agent/mcpServer.ts',
    },
    outdir: resolvedOutdir,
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
    logLevel,
  })

  const leaked = Object.keys(metafile.inputs).filter((p) => FORBIDDEN_INPUT.test(p))
  if (leaked.length > 0) {
    throw new Error(`build-cli: FAIL — forbidden native/server modules bundled:\n  ${leaked.slice(0, 10).join('\n  ')}`)
  }

  // Make outputs executable on POSIX.
  for (const file of ['gamegrid-cli.cjs', 'gamegrid-mcp.cjs']) {
    const full = path.join(resolvedOutdir, file)
    if (fs.existsSync(full)) {
      try {
        fs.chmodSync(full, 0o755)
      } catch {
        // ignore chmod errors on Windows
      }
    }
  }

  if (writeMetafile) {
    // Which packages went in, for the third-party notices.
    fs.mkdirSync(bundlesDir(cwd), { recursive: true })
    fs.writeFileSync(path.join(bundlesDir(cwd), 'cli.json'), JSON.stringify(metafile))
  }

  return {
    cliPath: path.join(resolvedOutdir, 'gamegrid-cli.cjs'),
    mcpPath: path.join(resolvedOutdir, 'gamegrid-mcp.cjs'),
    metafile,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildCliBundles().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
