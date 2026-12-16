// Bundles electron/main.ts into dist-electron/main.cjs. Electron itself stays external.
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'

import { bundlesDir } from './third-party-notices.mjs'

const { metafile } = await build({
  metafile: true,
  // github-content.worker: main's content check on a GitHub write, run off its event loop.
  entryPoints: {
    main: 'electron/main.ts',
    'github-bridge': 'electron/githubBridge.ts',
    preload: 'electron/preload.ts',
    'github-content.worker': 'src/jobs/workers/githubContent.worker.ts',
    'confirm-preload': 'electron/confirm-preload.ts',
  },
  outdir: 'dist-electron',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
})
// The GitHub confirmation window's page: static files, loaded from beside main.cjs.
fs.cpSync('electron/confirm', 'dist-electron/confirm', { recursive: true })
fs.copyFileSync('src/prefs/skin-tokens.css', 'dist-electron/confirm/skin-tokens.css')
// The startup splash window's static files and brand wordmarks, loaded from beside main.cjs.
fs.cpSync('electron/splash', 'dist-electron/splash', { recursive: true })
fs.copyFileSync('src/prefs/skin-tokens.css', 'dist-electron/splash/skin-tokens.css')
fs.mkdirSync('dist-electron/splash/brand', { recursive: true })
for (const file of ['gamegrid-wordmark-light.svg', 'gamegrid-wordmark-dark.svg']) {
  fs.copyFileSync(path.join('assets', 'brand', file), path.join('dist-electron', 'splash', 'brand', file))
}
// Which packages went in, for the third-party notices.
fs.mkdirSync(bundlesDir(process.cwd()), { recursive: true })
fs.writeFileSync(path.join(bundlesDir(process.cwd()), 'electron.json'), JSON.stringify(metafile))
