// Packages the app unpacked (electron-builder --dir) into a fresh release/<timestamp> folder.
// A fresh folder each run avoids Windows EBUSY errors when a scanner still holds the last
// build's app.asar open. The path is written to release/latest.txt for smoke-packaged.mjs.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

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
