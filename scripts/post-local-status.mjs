// Runs the local Windows gate (npm run ci:local) and, only if all of it passes, posts a success
// commit status "local gate (windows)" to GitHub through the gh CLI. It never posts a failure.
// The status is self-reported by this machine. See docs/ci.md.
// Only counts and the check name leave the machine: no paths, names or host details.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const CONTEXT = 'local gate (windows)'
// What goes into the packaged app. A change here after the build means the app that was tested is stale.
const SOURCES = ['src', 'electron', 'vendor', 'scripts', 'package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json']

const ANSI = /\x1b\[[0-9;]*m/g

/** Reads the vitest and Playwright totals. Returns null if either cannot be read: never post a guess. */
export function parseCounts(output) {
  const text = output.replace(ANSI, '')
  const unit = [...text.matchAll(/^\s*Tests\s+(\d+) passed\b/gm)].at(-1)
  // Playwright's closing summary is a line such as "  164 passed (12.3m)".
  const e2e = [...text.matchAll(/^\s*(\d+) passed \([\d.]+(?:ms|s|m|h)\)\s*$/gm)].at(-1)
  return unit && e2e ? { unit: Number(unit[1]), e2e: Number(e2e[1]) } : null
}

export const describeCounts = ({ unit, e2e }) => `${unit} unit, ${e2e} e2e passed, packaged`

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

function checkBuildIsCurrent() {
  const latest = path.join('release', 'latest.txt')
  if (!fs.existsSync(latest)) refuse('no packaged build found')
  const release = fs.readFileSync(latest, 'utf8').trim()
  const buildId = path.join(release, 'win-unpacked', 'resources', 'server', '.next', 'BUILD_ID')
  if (!fs.existsSync(buildId)) refuse('the packaged app has no BUILD_ID')
  const built = fs.statSync(buildId).mtimeMs
  const newer = run('git', ['ls-files', '--', ...SOURCES])
    .split('\n')
    .filter((f) => f && fs.statSync(f).mtimeMs > built)
  if (newer.length) refuse(`${newer.length} source file(s) are newer than the packaged build, for example ${newer[0]}`)
}

/** Runs the gate, showing its output as it goes, and returns that output. */
function runGate() {
  return new Promise((resolve, reject) => {
    const child = spawn('npm run ci:local', { shell: true, stdio: ['inherit', 'pipe', 'pipe'] })
    const chunks = []
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      from.on('data', (d) => {
        chunks.push(d)
        to.write(d)
      })
    }
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Refusal(`a step of ci:local failed (exit ${code})`)),
    )
  })
}

async function main() {
  if (process.platform !== 'win32') refuse(`"${CONTEXT}" can only be reported from Windows`)
  const sha = checkTree()
  const output = await runGate()
  // The run takes a long time: make sure nothing moved while it ran.
  if (checkTree() !== sha) refuse('HEAD changed while the gate was running')
  checkBuildIsCurrent()
  const counts = parseCounts(output)
  if (!counts) refuse('could not read the test counts from the output')
  const description = describeCounts(counts)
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
