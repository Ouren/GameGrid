// Packages the app unpacked (electron-builder --dir) into a fresh release/<timestamp> folder.
// A fresh folder each run avoids Windows EBUSY errors when a scanner still holds the last
// build's app.asar open. The path is written to release/latest.txt for smoke-packaged.mjs.
// Only the two newest timestamped builds are kept: old packaged apps pile up fast (about
// 300 MB each) and slow down every later build. Removal failures (a locked file) are skipped.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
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

// "--no": only the installed electron-builder. Without it, npx downloads one when none is installed.
function runBuilder(out) {
  const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx'
  const r = spawnSync(bin, ['--no', 'electron-builder', '--dir', '--publish', 'never', `-c.directories.output=${out}`], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  return r.status ?? 1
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
