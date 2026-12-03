// Downloads the source archives of the copyleft libraries (LGPL, and cairo under the MPL) in the shipped libvips, and the source of Electron's FFmpeg
// (LGPL) with Electron's patches and build settings, for the release job to attach to
// the GitHub Release (.github/lgpl-sources.json, docs/third-party-notices.md). It runs only in GitHub Actions.
//   node scripts/lgpl-sources.mjs [--out release/lgpl-sources]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

import { copyleftComponents, electronSources, electronVersion, FFMPEG_REPO, SOURCES_FILE } from './third-party-notices.mjs'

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
 * Electron's FFmpeg source, made here from Chromium's own ffmpeg repository: a fetch of the one pinned commit from
 * that address and no other, a refusal unless HEAD is that commit, then its tree as a tar, gzipped. The commit is the
 * proof (git's hash covers every file); the archive's bytes depend on the git version, so no checksum is stated for
 * them: the release lists the one it made in SHA256SUMS.txt.
 * @param {(args: string[], opts?: object) => Buffer | string} [run] runs git with an argument list (no shell); the tests replace it.
 */
export function gitSource(item, run = (args, opts) => execFileSync('git', args, { ...opts, maxBuffer: 2 ** 30 })) {
  if (item.git !== FFMPEG_REPO) throw new Error(`the FFmpeg source must come from ${FFMPEG_REPO}, not ${item.git}`)
  if (!/^[0-9a-f]{40}$/.test(item.commit ?? '')) throw new Error('the FFmpeg source names no 40-digit commit')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-ffmpeg-'))
  try {
    const git = (...args) => run(args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    git('init', '-q')
    // The address goes in the command, not into a remote: this repository has no other.
    git('fetch', '-q', '--depth', '1', '--no-tags', item.git, item.commit)
    git('checkout', '-q', '--detach', 'FETCH_HEAD')
    const head = String(git('rev-parse', 'HEAD')).trim()
    if (head !== item.commit) throw new Error(`HEAD is ${head}, not the pinned commit ${item.commit}`)
    return zlib.gzipSync(git('archive', '--format=tar', `--prefix=ffmpeg-${item.commit.slice(0, 12)}/`, head), { level: 9 })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Writes every archive and a SHA256SUMS.txt, and fails unless each one has a stated checksum and matches it.
 * An archive that fails is not written; every one is tried, so that one run names every failure. With
 * "record" (the verify workflow), a recipe without a checksum is accepted and its checksum reported. The FFmpeg
 * source is not downloaded but made from its commit (gitSource), and has no stated checksum.
 */
export async function downloadSources(sources, outDir, get = fetch, { record = false, build = gitSource } = {}) {
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  const sums = []
  const unrecorded = []
  const failures = []
  for (const item of [...sources.components, ...sources.recipes, ...(sources.electron?.items ?? [])]) {
    try {
      const made = item.key === 'ffmpeg'
      const stated = /^[0-9a-f]{64}$/.test(item.sha256 ?? '')
      if (!made && !stated && !(record && !item.sha256 && sources.recipes.includes(item))) throw new Error('the source list has no checksum for it')
      let bytes
      if (made) bytes = Buffer.from(build(item))
      else {
        const res = await get(item.url, { redirect: 'follow', signal: AbortSignal.timeout(600_000) })
        if (!res.ok) throw new Error(`${res.status} from ${item.url}`)
        bytes = Buffer.from(await res.arrayBuffer())
      }
      const got = createHash('sha256').update(bytes).digest('hex')
      if (stated && got !== item.sha256) throw new Error(`checksum ${got}, expected ${item.sha256}`)
      fs.writeFileSync(path.join(outDir, item.file), bytes)
      sums.push(`${got}  ${item.file}`)
      if (!stated && !made) unrecorded.push(`${got}  ${item.file}`)
      console.log(`lgpl-sources: ${item.file} (${bytes.length} bytes, ${made ? `made from commit ${item.commit}, sha256 ${got}` : stated ? 'checksum verified' : `checksum to record: ${got}`})`)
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
