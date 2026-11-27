// Packages the app unpacked (electron-builder --dir) into a fresh release/<timestamp> folder.
// A fresh folder each run avoids Windows EBUSY errors when a scanner still holds the last
// build's app.asar open. The path is written to release/latest.txt for smoke-packaged.mjs.
// Only the two newest timestamped builds are kept: old packaged apps pile up fast (about
// 300 MB each) and slow down every later build. Removal failures (a locked file) are skipped.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const KEEP = 2

function prune(release) {
  if (!fs.existsSync(release)) return
  const builds = fs
    .readdirSync(release, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{14}$/.test(e.name))
    .map((e) => e.name)
    .sort()
  for (const old of builds.slice(0, Math.max(0, builds.length - (KEEP - 1)))) {
    try {
      fs.rmSync(path.join(release, old), { recursive: true, force: true, maxRetries: 2 })
    } catch {
      console.warn(`package-dir: could not remove release/${old} (in use?); leaving it`)
    }
  }
  // Stray folders from an interrupted electron-builder run.
  for (const stray of ['win-unpacked', 'win-unpacked.tmp', 'mac', 'linux-unpacked']) {
    try {
      fs.rmSync(path.join(release, stray), { recursive: true, force: true, maxRetries: 2 })
    } catch {
      // locked: leave it
    }
  }
}

/**
 * The command that packages into `out`: node running the installed electron-builder. No npx and no shell, so
 * every argument arrives as written (through "npx --no" on Windows, "--publish" was lost), and a missing builder
 * is an error, never a download.
 */
export function builderCommand(out) {
  const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('electron-builder/package.json')), 'cli.js')
  return { file: process.execPath, args: [cli, '--dir', '--publish', 'never', `-c.directories.output=${out}`] }
}

export function runBuilder(out, spawn = spawnSync) {
  const { file, args } = builderCommand(out)
  return spawn(file, args, { stdio: 'inherit' }).status ?? 1
}

/** Packages into root/release and returns the exit status. `run` builds into the folder it is given. */
export function packageDir({ root = '.', run = runBuilder } = {}) {
  const release = path.resolve(root, 'release')
  // The gate's note of what the last package was built from (scripts/gate.mjs). This run makes a new package, so
  // the note no longer describes it: only the gate writes it again.
  fs.rmSync(path.join(release, 'latest.inputs'), { force: true })
  prune(release) // keeps KEEP-1 old builds, so with the new one there are KEEP
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const out = path.join('release', stamp)
  const status = run(out)
  if (status !== 0) return status
  fs.writeFileSync(path.join(release, 'latest.txt'), path.resolve(root, out))
  console.log(`package-dir: ${path.resolve(root, out)}`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(packageDir())
