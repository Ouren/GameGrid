// Packages the app unpacked (electron-builder --dir) into a fresh release/<timestamp> folder.
// A fresh folder each run avoids Windows EBUSY errors when a scanner still holds the last
// build's app.asar open. The path is written to release/latest.txt for smoke-packaged.mjs.
// Only the two newest timestamped builds are kept: old packaged apps pile up fast (about
// 300 MB each) and slow down every later build. Removal failures (a locked file) are skipped.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const KEEP = 2
const release = path.resolve('release')

function prune() {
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

prune() // keeps KEEP-1 old builds, so with the new one there are KEEP
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const out = path.join('release', stamp)
const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const r = spawnSync(bin, ['electron-builder', '--dir', '--publish', 'never', `-c.directories.output=${out}`], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
if (r.status !== 0) process.exit(r.status ?? 1)
fs.writeFileSync(path.join('release', 'latest.txt'), path.resolve(out))
console.log(`package-dir: ${path.resolve(out)}`)
