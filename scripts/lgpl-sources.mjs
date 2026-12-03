// Downloads the source archives of the copyleft libraries (LGPL, and cairo under the MPL) in the shipped libvips, and the source of Electron's FFmpeg
// (LGPL) with Electron's patches and build settings, for the release job to attach to
// the GitHub Release (.github/lgpl-sources.json, docs/third-party-notices.md). It runs only in GitHub Actions.
//   node scripts/lgpl-sources.mjs [--out release/lgpl-sources]
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { copyleftComponents, electronSources, electronVersion, SOURCES_FILE } from './third-party-notices.mjs'

const SHARP = path.join('node_modules', '@img', 'sharp-win32-x64')

/** The source list, checked against the installed sharp binary: its version and every copyleft library's. */
export function checkedSources(root) {
  const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
  const sources = JSON.parse(read(SOURCES_FILE))
  const pkg = JSON.parse(read(SHARP, 'package.json'))
  if (sources.package !== `${pkg.name}@${pkg.version}`) {
    throw new Error(`${SOURCES_FILE} is for ${sources.package}, but ${pkg.name}@${pkg.version} is installed`)
  }
  copyleftComponents(read(SHARP, 'README.md'), JSON.parse(read(SHARP, 'versions.json')), sources)
  electronSources(sources, electronVersion(root))
  return sources
}

/**
 * Writes every archive and a SHA256SUMS.txt, and fails unless each one has a stated checksum and matches it.
 * An archive that fails is not written; every one is tried, so that one run names every failure. With
 * "record" (the verify workflow), a recipe without a checksum is accepted and its checksum reported.
 */
export async function downloadSources(sources, outDir, get = fetch, { record = false } = {}) {
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  const sums = []
  const unrecorded = []
  const failures = []
  const recordable = [...sources.recipes, ...(sources.electron?.items ?? []).filter((i) => i.key === 'ffmpeg')]
  for (const item of [...sources.components, ...sources.recipes, ...(sources.electron?.items ?? [])]) {
    try {
      const stated = /^[0-9a-f]{64}$/.test(item.sha256 ?? '')
      if (!stated && !(record && !item.sha256 && recordable.includes(item))) throw new Error('the source list has no checksum for it')
      const res = await get(item.url, { redirect: 'follow', signal: AbortSignal.timeout(600_000) })
      if (!res.ok) throw new Error(`${res.status} from ${item.url}`)
      const bytes = Buffer.from(await res.arrayBuffer())
      const got = createHash('sha256').update(bytes).digest('hex')
      if (stated && got !== item.sha256) throw new Error(`checksum ${got}, expected ${item.sha256}`)
      fs.writeFileSync(path.join(outDir, item.file), bytes)
      sums.push(`${got}  ${item.file}`)
      if (!stated) unrecorded.push(`${got}  ${item.file}`)
      console.log(`lgpl-sources: ${item.file} (${bytes.length} bytes, ${stated ? 'checksum verified' : `checksum to record: ${got}`})`)
    } catch (e) {
      failures.push(`${item.file}: ${e.message}`)
    }
  }
  if (failures.length) throw new Error(failures.join('\n  '))
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), sums.join('\n') + '\n')
  return { sums, unrecorded }
}

function summarize(file, sums, unrecorded) {
  const block = (lines) => ['```', ...lines, '```']
  const todo = unrecorded.length ? ['', `**Record these in ${SOURCES_FILE} before tagging:**`, '', ...block(unrecorded)] : []
  fs.appendFileSync(file, ['## LGPL sources', '', ...block(sums), ...todo, ''].join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = async () => {
    if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('this downloads source archives and runs only in GitHub Actions')
    const args = process.argv.slice(2)
    const record = args.includes('--record')
    const rest = args.filter((a) => a !== '--record')
    const [flag, out = path.join('release', 'lgpl-sources')] = rest
    if (rest.length && (flag !== '--out' || rest.length !== 2)) throw new Error('usage: node scripts/lgpl-sources.mjs [--out <folder>] [--record]')
    const { sums, unrecorded } = await downloadSources(checkedSources(process.cwd()), out, fetch, { record })
    if (process.env.GITHUB_STEP_SUMMARY) summarize(process.env.GITHUB_STEP_SUMMARY, sums, unrecorded)
  }
  run().catch((e) => {
    console.error(`lgpl-sources: ${e.message ?? e}`)
    process.exit(1)
  })
}
