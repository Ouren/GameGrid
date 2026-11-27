// Downloads the source archives of the LGPL libraries in the shipped libvips, for the release job to attach to
// the GitHub Release (.github/lgpl-sources.json, docs/third-party-notices.md). It runs only in GitHub Actions.
//   node scripts/lgpl-sources.mjs [--out release/lgpl-sources]
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { lgplComponents, SOURCES_FILE } from './third-party-notices.mjs'

const SHARP = path.join('node_modules', '@img', 'sharp-win32-x64')

/** The source list, checked against the installed sharp binary: its version and every LGPL library's. */
export function checkedSources(root) {
  const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
  const sources = JSON.parse(read(SOURCES_FILE))
  const pkg = JSON.parse(read(SHARP, 'package.json'))
  if (sources.package !== `${pkg.name}@${pkg.version}`) {
    throw new Error(`${SOURCES_FILE} is for ${sources.package}, but ${pkg.name}@${pkg.version} is installed`)
  }
  lgplComponents(read(SHARP, 'README.md'), JSON.parse(read(SHARP, 'versions.json')), sources)
  return sources
}

/** Writes every archive and a SHA256SUMS.txt. A component whose checksum differs stops it, and is not written. */
export async function downloadSources(sources, outDir, get = fetch) {
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  const sums = []
  for (const item of [...sources.components, ...sources.recipes]) {
    const pinned = sources.components.includes(item)
    if (pinned && !/^[0-9a-f]{64}$/.test(item.sha256 ?? '')) throw new Error(`${item.file}: the source list has no checksum`)
    const res = await get(item.url, { redirect: 'follow', signal: AbortSignal.timeout(600_000) })
    if (!res.ok) throw new Error(`${item.file}: ${res.status} from ${item.url}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    const got = createHash('sha256').update(bytes).digest('hex')
    if (pinned && got !== item.sha256) throw new Error(`${item.file}: checksum ${got}, expected ${item.sha256}`)
    fs.writeFileSync(path.join(outDir, item.file), bytes)
    sums.push(`${got}  ${item.file}`)
    console.log(`lgpl-sources: ${item.file} (${bytes.length} bytes${pinned ? ', checksum verified' : ', no published checksum'})`)
  }
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), sums.join('\n') + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = async () => {
    if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('this downloads source archives and runs only in GitHub Actions')
    const [flag, out = path.join('release', 'lgpl-sources')] = process.argv.slice(2)
    if (flag && flag !== '--out') throw new Error('usage: node scripts/lgpl-sources.mjs [--out <folder>]')
    await downloadSources(checkedSources(process.cwd()), out)
  }
  run().catch((e) => {
    console.error(`lgpl-sources: ${e.message ?? e}`)
    process.exit(1)
  })
}
