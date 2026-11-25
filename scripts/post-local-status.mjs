// Runs the local Windows gate (changed-only, or everything with --full) and, only if it passes, posts a
// success commit status "local gate (windows)" to GitHub through the gh CLI. It never posts a failure.
// The status is self-reported by this machine. See docs/ci.md.
// Only counts and the check name leave the machine: no paths, names or host details.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

import { RESULT_FILE, SOURCES, gitFile, staleBuildReason } from './gate.mjs'

const CONTEXT = 'local gate (windows)'
const ANSI = /\x1b\[[0-9;]*m/g

/**
 * Reads the vitest and Playwright totals for the parts that ran. A part that was not needed is null.
 * Returns null if a part that ran has no readable total: never post a guess.
 */
export function parseCounts(output, ran = { unit: true, e2e: true }) {
  const text = output.replace(ANSI, '')
  const last = (re) => [...text.matchAll(re)].at(-1)?.[1]
  let unit = null
  let e2e = null
  if (ran.unit) {
    // "vitest related" with nothing to run says so instead of printing a total. Checked first: the secret
    // scan's own total comes earlier in the output.
    unit = /No test files found/.test(text) ? '0' : last(/^\s*Tests\s+(\d+) passed\b/gm)
    if (unit === undefined) return null
    unit = Number(unit)
  }
  if (ran.e2e) {
    // Playwright's closing summary is a line such as "  164 passed (12.3m)".
    e2e = last(/^\s*(\d+) passed \([\d.]+(?:ms|s|m|h)\)\s*$/gm)
    // Only skipped specs were selected (samples without real models): Playwright prints no "passed" line.
    if (e2e === undefined && /^\s*\d+ skipped\s*$/m.test(text) && !/^\s*\d+ failed\s*$/m.test(text)) e2e = '0'
    if (e2e === undefined) return null
    e2e = Number(e2e)
  }
  return { unit, e2e }
}

/** For example "changed-only since abc1234: 210 unit passed, e2e not needed". At most 140 characters. */
export function describeStatus({ mode, base, ran }, { unit, e2e }) {
  const head = mode === 'full' ? 'full' : `changed-only since ${base.slice(0, 7)}`
  const parts = [
    ran.unit ? `${unit} unit passed` : 'unit not needed',
    ran.e2e ? `${e2e} e2e passed` : 'e2e not needed',
    ...(ran.package ? ['packaged'] : []),
  ]
  return `${head}: ${parts.join(', ')}`
}

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) refuse(`"${cmd} ${args[0]}" failed: ${(r.stderr || r.error?.message || '').trim()}`)
  return r.stdout.trim()
}

/** The commit under test must be the whole story: nothing uncommitted, and already on origin. */
function checkTree() {
  if (run('git', ['status', '--porcelain', '--untracked-files=no'])) refuse('the working tree has uncommitted changes to tracked files')
  // An untracked source file would be built into the app without being part of the commit.
  if (run('git', ['ls-files', '--others', '--exclude-standard', '--', ...SOURCES])) refuse('there are untracked files in the source folders')
  const sha = run('git', ['rev-parse', 'HEAD'])
  run('git', ['fetch', '--quiet', 'origin'])
  const onOrigin = run('git', ['branch', '--remotes', '--contains', sha])
    .split('\n')
    .some((b) => b.trim().startsWith('origin/'))
  if (!onOrigin) refuse('HEAD is not on origin yet: push first')
  return sha
}

/** Runs the gate, showing its output as it goes, and returns that output. */
function runGate(full) {
  return new Promise((resolve, reject) => {
    const child = spawn(`npm run ${full ? 'ci:local:full' : 'ci:local'}`, { shell: true, stdio: ['inherit', 'pipe', 'pipe'] })
    const chunks = []
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      from.on('data', (d) => {
        chunks.push(d)
        to.write(d)
      })
    }
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Refusal(`a step of the gate failed (exit ${code})`)),
    )
  })
}

async function main() {
  if (process.platform !== 'win32') refuse(`"${CONTEXT}" can only be reported from Windows`)
  const args = process.argv.slice(2)
  const unknown = args.find((a) => a !== '--full')
  if (unknown) refuse(`unknown argument ${unknown}`)
  const sha = checkTree()
  const output = await runGate(args.includes('--full'))
  // The run can take a long time: make sure nothing moved while it ran.
  if (checkTree() !== sha) refuse('HEAD changed while the gate was running')
  const resultFile = gitFile(RESULT_FILE)
  if (!fs.existsSync(resultFile)) refuse('the gate left no result')
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'))
  if (result.sha !== sha) refuse('the gate result is for another commit')
  if (result.mode !== 'full' && !result.base) refuse('the run was not full and its baseline is unknown')
  if (result.ran.package || result.ran.e2e) {
    const stale = staleBuildReason()
    if (stale) refuse(stale)
  }
  const counts = parseCounts(output, result.ran)
  if (!counts) refuse('could not read the test counts from the output')
  const description = describeStatus(result, counts)
  // gh fills in {owner}/{repo} from this checkout.
  run('gh', [
    'api', '--method', 'POST', `repos/{owner}/{repo}/statuses/${sha}`,
    '-f', 'state=success', '-f', `context=${CONTEXT}`, '-f', `description=${description}`,
  ])
  console.log(`\nPosted "${CONTEXT}": ${description} (${sha.slice(0, 7)})`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`\nci:local:report: nothing posted. ${e instanceof Refusal ? e.message : e.stack}`)
    process.exit(1)
  })
}
