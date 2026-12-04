// The test gate.
//   npm run ci:local              tests what changed since the last commit that passed here
//   npm run ci:local:full         runs everything (always do this before a release build)
//   npm run ci:local -- --suite=tasks,viewer   the usual checks, with these e2e suites in place of the selected
//                                 specs; never recorded as a pass
//   npm run ci:local -- --dry-run lists what would run and why, and runs nothing
//   node scripts/gate.mjs step lint|unit   one selected step, for CI (reads GG_*)
// One gate runs at a time on a machine (scripts/gate-lock.mjs). Others wait, then choose their tests.
// --no-lock skips that; CI ignores it.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { parse as parseEnv } from 'dotenv'

import { runStep, wasInterrupted, withGateLock } from './gate-lock.mjs'
import { changesSince, checkMap, describe, git, listSpecs, loadMap, mapAt, newFileProblems, select, specName, specPath, suiteSpecs } from './test-select.mjs'

// What goes into the packaged app. A change here after the build means that build is stale.
export const SOURCES = ['src', 'electron', 'vendor', 'assets', 'scripts', 'package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json', '.github/lgpl-sources.json', 'LICENSE']
const LINTED = /^(src|electron|scripts|tests)\//

/** A file in the git folder, so it is never committed. */
export const gitFile = (name) => path.resolve(git(['rev-parse', '--git-path', name]).trim())
/** The last commit that passed the gate here. */
export const BASELINE_FILE = 'gg-last-pass'
export const RESULT_FILE = 'gg-gate-result.json'
/** Passing commits of every worktree, in the git folder they share. */
export const SHARED_PASSES = 'gg-passes'
const KEEP_PASSES = 100
/** Written beside a package the gate built: the hash of what went into it, and that build's id. */
const INPUTS_FILE = path.join('release', 'latest.inputs')

/** A hash of everything a package is built from, uncommitted and untracked files included, and what is installed. */
export function inputsHash(gitRun = git, read = (f) => (fs.existsSync(f) ? fs.readFileSync(f) : null)) {
  const listed = gitRun(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...SOURCES])
  if (listed === null) return null
  const hash = createHash('sha256')
  for (const file of [...new Set(listed.split('\0').filter(Boolean))].sort().concat('node_modules/.package-lock.json')) {
    const bytes = read(file)
    hash.update(`${file}\0${bytes === null ? 'missing' : bytes.length}\0`)
    if (bytes !== null) hash.update(bytes)
  }
  return hash.digest('hex')
}

const readIfThere = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null)

/** The build ids of the last package and of .next. Next makes a new one for every build. */
function buildIds() {
  const release = readIfThere(path.join('release', 'latest.txt'))
  return {
    release,
    packaged: release && readIfThere(path.join(release, 'win-unpacked', 'resources', 'server', '.next', 'BUILD_ID')),
    standalone: readIfThere(path.join('.next', 'standalone', '.next', 'BUILD_ID')),
  }
}

/** What the gate noted about the package it built, or null. */
function readRecord() {
  try {
    return JSON.parse(readIfThere(INPUTS_FILE) ?? 'null')
  } catch {
    return null
  }
}

/** Whether the note is about exactly this package, built from exactly these inputs. */
export const describesPackage = (record, inputs, packaged) =>
  Boolean(record && inputs && packaged && record.inputs === inputs && record.buildId === packaged)

/**
 * Why the last package cannot stand for the current sources, or null if it can: the gate's note must name these
 * inputs AND that very build, and .next, which the license check reads, must still be the build that was packaged.
 */
export function reuseVerdict({ record, inputs, ids }) {
  if (!ids.release) return 'no packaged build found'
  if (!ids.packaged) return 'the packaged app is gone'
  if (!record) return 'the last package was not built by the gate'
  if (!inputs || record.inputs !== inputs) return 'what goes into the app changed since the last package'
  if (!describesPackage(record, inputs, ids.packaged)) return 'the last package is not the one the gate built'
  return ids.standalone === ids.packaged ? null : '.next was rebuilt since the last package'
}

export const reuseBlocker = () => reuseVerdict({ record: readRecord(), inputs: inputsHash(), ids: buildIds() })

/** Why the packaged app cannot be trusted as a build of the current sources, or null if it can. */
export function staleBuildReason() {
  const latest = path.join('release', 'latest.txt')
  if (!fs.existsSync(latest)) return 'no packaged build found'
  const release = fs.readFileSync(latest, 'utf8').trim()
  const buildId = path.join(release, 'win-unpacked', 'resources', 'server', '.next', 'BUILD_ID')
  if (!fs.existsSync(buildId)) return 'the packaged app has no BUILD_ID'
  // The same content counts even if a checkout touched the files.
  if (describesPackage(readRecord(), inputsHash(), readIfThere(buildId))) return null
  const built = fs.statSync(buildId).mtimeMs
  const newer = (git(['ls-files', '--', ...SOURCES]) ?? '')
    .split('\n')
    .filter((f) => f && fs.existsSync(f) && fs.statSync(f).mtimeMs > built)
  return newer.length ? `${newer.length} source file(s) are newer than the packaged build, for example ${newer[0]}` : null
}

/**
 * Whether the build may skip Next's own type check (next.config.ts, GG_GATE_TYPECHECKED): only when the gate's tsc passed on
 * the very files the build now reads. `typedInputs` is inputsHash() taken right after that tsc, `inputsNow` the one taken
 * just before the build. A null hash (git could not list the files) never skips.
 */
export const buildMaySkipTypecheck = (typedInputs, inputsNow) => typedInputs !== null && typedInputs === inputsNow

class StepFailed extends Error {}

const timings = []
export const timingReport = (steps) =>
  [...steps, { label: 'all steps', ms: steps.reduce((a, s) => a + s.ms, 0) }].map((s) => `  ${(s.ms / 1000).toFixed(1).padStart(7)} s  ${s.label}`).join('\n')

async function exec(label, cmd, args, options = {}) {
  if (wasInterrupted()) throw new StepFailed('interrupted')
  console.log(`\n> ${label}`)
  const started = Date.now()
  const status = await runStep(cmd, args, options)
  timings.push({ label: label.length > 90 ? `${label.slice(0, 87)}...` : label, ms: Date.now() - started })
  if (wasInterrupted()) throw new StepFailed('interrupted')
  if (status !== 0) throw new StepFailed(`${label} failed`)
}

// `env` is added for this one command only: it is never put into the gate's own environment, so no other step inherits it.
const npm = (script, env) => exec(`npm run ${script}`, `npm run ${script}`, [], { shell: true, ...(env ? { env: { ...process.env, ...env } } : {}) })
// Tools are started with node and no shell: file names come from git and may hold brackets or spaces.
const tool = (label, entry, args) =>
  exec(label, process.execPath, [path.join('node_modules', entry), ...args], {
    env: { ...process.env, NODE_OPTIONS: '--no-deprecation' },
  })

export async function lintStep({ mode, files }) {
  if (mode === 'all') return npm('lint')
  const mine = files.filter((f) => LINTED.test(f) && fs.existsSync(f))
  if (!mine.length) return console.log('\nlint: skipped (no changed code)')
  await tool(`lint (${mine.length} changed file(s))`, 'eslint/bin/eslint.js', mine)
}

export async function unitStep({ mode, files }) {
  if (mode === 'all') return npm('test')
  if (mode === 'none') return console.log('\nunit: skipped (no code changed)')
  await tool(`unit tests related to ${files.length} file(s)`, 'vitest/vitest.mjs', [
    'related', ...files, '--run', '--passWithNoTests', '--config', './vitest.config.mts',
  ])
}

/** How many specs of the parallel group run at once, unless GG_E2E_WORKERS says otherwise. */
export const DEFAULT_E2E_WORKERS = 4
export const MAX_E2E_WORKERS = 8

/** GG_E2E_WORKERS: a whole number from 1 (everything one at a time) to 8. Anything else stops the gate: it is never turned into a default. */
/** @param {Record<string, string | undefined>} [env] */
export function e2eWorkersFrom(env = process.env) {
  const raw = env.GG_E2E_WORKERS
  if (raw === undefined || raw === '') return DEFAULT_E2E_WORKERS
  const n = /^\d+$/.test(raw.trim()) ? Number(raw) : NaN
  if (!(n >= 1 && n <= MAX_E2E_WORKERS)) throw new StepFailed(`GG_E2E_WORKERS must be a whole number from 1 to ${MAX_E2E_WORKERS}, not "${raw}"`)
  return n
}

/**
 * The selected specs as the runs the gate makes: those the map allows several at a time (when there are at least two),
 * then all the others one at a time. Every selected spec is in exactly one run.
 */
export function e2eRuns(selected, twoWorkers, workers = DEFAULT_E2E_WORKERS) {
  const safe = selected.filter((s) => twoWorkers.includes(s))
  if (workers < 2 || safe.length < 2) return [{ workers: 1, specs: selected }]
  const alone = selected.filter((s) => !safe.includes(s))
  return [{ workers, specs: safe }, ...(alone.length ? [{ workers: 1, specs: alone }] : [])]
}

export async function e2eStep({ mode, specs }, { twoWorkers = loadMap().twoWorkers ?? [], workers = e2eWorkersFrom() } = {}) {
  if (mode === 'none') return console.log('\ne2e: skipped (no mapped app path or spec changed)')
  const selected = mode === 'all' ? listSpecs().map(specName).sort() : specs
  // An empty list must never turn into "every spec" or pass without testing.
  if (!selected.length) throw new StepFailed('e2e was selected, but no spec was named')
  const failed = []
  for (const run of e2eRuns(selected, twoWorkers, workers)) {
    try {
      await tool(`e2e, ${run.workers} at a time: ${run.specs.join(', ')}`, '@playwright/test/cli.js', [
        'test', '--config=playwright.config.ts', `--workers=${run.workers}`, ...run.specs.map(specPath),
      ])
    } catch (e) {
      // The other run still happens, so one gate names every failure.
      if (!(e instanceof StepFailed) || wasInterrupted()) throw e
      failed.push(e.message)
    }
  }
  if (failed.length) throw new StepFailed(failed.join('; '))
}

/** CI: run one step with the selection the plan job made. */
async function ciStep(name) {
  const picked = JSON.parse(process.env.GG_SELECTION || '{"unit":[],"lint":[]}')
  // A missing plan must never read as "skip".
  const mode = (v) => {
    if (!process.env[v]) throw new StepFailed(`${v} is not set`)
    return process.env[v]
  }
  if (name === 'lint') await lintStep({ mode: mode('GG_LINT'), files: picked.lint })
  else if (name === 'unit') await unitStep({ mode: mode('GG_UNIT'), files: picked.unit })
  else throw new StepFailed(`unknown step "${name}"`)
}

/**
 * Why the files on disk may not be the commit, or null. Any untracked file counts, not only sources: the gate
 * also reads tests, docs and config. Only the agents' own notes folder (.claude) is left out, tracked or not: no test reads it.
 */
export function dirtyReason(gitRun = git) {
  if (gitRun(['status', '--porcelain', '--untracked-files=no', '--', '.', ':(exclude).claude']) !== '') return 'the working tree has uncommitted changes to tracked files'
  const untracked = gitRun(['ls-files', '--others', '--exclude-standard', '--', '.', ':(exclude).claude'])
  if (untracked === '') return null
  const names = (untracked ?? '').split('\n').filter(Boolean).slice(0, 5)
  return `there are untracked files, which the gate would test but the commit does not hold${names.length ? ` (${names.join(', ')})` : ''}`
}

/** A pass vouches for a commit only if exactly that commit was on disk for the whole run. */
export function mayRecord({ headAtStart, headAtEnd, dirtyAtStart, dirtyAtEnd }) {
  return headAtStart === headAtEnd && !dirtyAtStart && !dirtyAtEnd
}

/**
 * The recorded pass to compare with: of those in this history, the one with the fewest commits since. A pass in
 * another worktree counts: it is the same commit, and a change of packages or config since then runs everything.
 * @param {string[]} candidates commit ids
 * @param {(sha: string) => number | null} since null when the commit is not in this history
 */
export function nearestPass(candidates, since) {
  let best = null
  for (const sha of new Set(candidates.filter(Boolean))) {
    const distance = since(sha)
    if (distance !== null && (best === null || distance < best.distance)) best = { sha, distance }
  }
  return best?.sha ?? null
}

const sharedPassesFile = () => path.resolve(git(['rev-parse', '--git-common-dir']).trim(), SHARED_PASSES)
const readPasses = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean) : [])
function commitsSince(sha) {
  if (git(['merge-base', '--is-ancestor', sha, 'HEAD']) === null) return null
  const count = git(['rev-list', '--count', `${sha}..HEAD`])
  return count === null ? null : Number(count.trim())
}

/** The opt-in variables that point tests at folders git does not hold (the real-asset tests). */
const INPUT_VARS = /^GG_(SAMPLES_DIR|REAL_)/

/**
 * Each file under a folder with its size and time, links and junctions followed and noted; nothing for a value
 * that is not a folder. Throws if anything in it cannot be read (a locked or vanishing file, a broken link).
 */
function listing(target, fsys) {
  try {
    if (!fsys.statSync(target).isDirectory()) return []
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
  const out = []
  const walk = (dir, rel, above) => {
    // A link back to a folder we are inside would never end.
    const real = fsys.realpathSync(dir)
    if (above.has(real)) return
    const inside = new Set(above).add(real)
    for (const e of fsys.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      const name = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) out.push(`${name}|link|${fsys.realpathSync(p)}`)
      const st = fsys.statSync(p)
      if (st.isDirectory()) walk(p, name, inside)
      else out.push(`${name}|${st.size}|${Math.round(st.mtimeMs)}`)
    }
  }
  walk(target, '', new Set())
  return out.sort()
}

/**
 * A hash of what a test run depends on besides the commit: the installed packages, the Node version, .env (the
 * test setup loads it), and the variables that point tests at real assets, set outside or in .env, with what those
 * folders hold. Null when any of it cannot be read, which shares nothing and counts as changed.
 * @param {string} [root]
 * @param {Record<string, string | undefined>} [env]
 * @param {typeof fs} [fsys]
 */
export function environmentHash(root = '.', env = process.env, fsys = fs) {
  try {
    const read = (name) => (fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), 'utf8') : null)
    const installed = read('node_modules/.package-lock.json')
    if (installed === null) return null
    const dotenv = read('.env')
    const picked = [...Object.entries(env), ...Object.entries(parseEnv(dotenv ?? ''))]
      .filter(([name, value]) => INPUT_VARS.test(name) && value)
      .sort((a, b) => (`${a[0]}=${a[1]}` < `${b[0]}=${b[1]}` ? -1 : 1))
      .map(([name, value]) => [name, value, listing(path.resolve(root, value), fsys)])
    return createHash('sha256').update(JSON.stringify([installed, process.version, dotenv, picked])).digest('hex')
  } catch (e) {
    console.warn(`gate: could not read the test environment (${e.code ?? e.name}); no pass is shared`)
    return null
  }
}

/** Shared passes are lines of "commit environment". Only those of this environment count. */
export const passesFor = (lines, environment) =>
  environment === null ? [] : lines.map((l) => l.split(' ')).filter(([, e]) => e === environment).map(([sha]) => sha)

/** Adds a pass, dropping an older line for the same commit and environment. */
export const withPass = (lines, sha, environment) =>
  environment === null ? lines : [...lines.filter((l) => l !== `${sha} ${environment}`), `${sha} ${environment}`].slice(-KEEP_PASSES)

/**
 * A suite run: the selection's checks and unit tests, with the e2e of the named suites in place of the selected
 * specs. It may leave out what the changes need, so it can never count as a pass.
 * @param {any} sel what select() chose
 */
export function withSuites(sel, map, names) {
  return { ...sel, suites: names, e2e: { mode: 'selected', specs: suiteSpecs(map, names) }, package: true }
}

/** Only a run of the whole selection may stand as a pass, here or on GitHub. */
export const countsAsPass = (sel) => !sel.suites

const suiteNote = (names) => `suite run (${names.join(', ')}): not the whole selection, so no pass is recorded and no result is kept for GitHub`

/**
 * Why a full run may not start, or null. It is for the commit that will be tagged, and says so by GG_RELEASE=1.
 * A dry run only lists, so it is always allowed.
 */
export function refusesFull({ full, dryRun }, env) {
  if (!full || dryRun || env.GG_RELEASE === '1') return null
  return 'a full run is for the commit that will be tagged: set GG_RELEASE=1 for that run (PowerShell: $env:GG_RELEASE = "1"; npm run ci:local:full). For anything else run the changed-only gate, or one part with --suite=<name> (docs/testing.md says which)'
}

/** The arguments of "gate.mjs", --no-lock aside. Throws for anything it does not know or that does not go together. */
export function parseArgs(args, map = loadMap) {
  const value = (name) => args.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3))
  const unknown = args.find((a) => !['--full', '--dry-run'].includes(a) && !a.startsWith('--since=') && !a.startsWith('--suite='))
  if (unknown) throw new StepFailed(`unknown argument ${unknown}`)
  const [since] = value('since')
  const given = value('suite')
  const full = args.includes('--full')
  const dryRun = args.includes('--dry-run')
  // --since previews a selection: a real run starts only from a recorded pass.
  if (since && !dryRun) throw new StepFailed('--since works only with --dry-run')
  if (given.length > 1) throw new StepFailed('give --suite once, with commas between names')
  if (given.length && full) throw new StepFailed('--suite does not go with --full, which runs every suite')
  const suites = given.length ? given[0].split(',').filter(Boolean) : undefined
  // A name the map does not have fails here, before any wait for the lock.
  try {
    if (suites) suiteSpecs(map(), suites)
  } catch (e) {
    throw new StepFailed(e.message)
  }
  return { full, dryRun, since, suites }
}

/** What to run, decided from the files as they are now. */
function plan({ full, since, suites }) {
  const map = loadMap()
  const specs = listSpecs()
  const problems = checkMap(map, specs)
  if (problems.length) throw new StepFailed(`tests/e2e/areas.json: ${problems.join('; ')}`)

  const file = gitFile(BASELINE_FILE)
  // This checkout's own pass, and those of any worktree that tested with the same packages and ignored inputs.
  const base = since ?? nearestPass([...readPasses(file), ...passesFor(readPasses(sharedPassesFile()), environmentHash())], commitsSince)
  const changes = full ? [] : changesSince(base, { workingTree: true })
  // Before anything is chosen: a new file nobody mapped would quietly select every spec from now on.
  const added = newFileProblems(changes, map)
  if (added.length) throw new StepFailed(`tests/e2e/areas.json:\n${added.join('\n')}`)
  const chosen = select({ changes, map, oldMap: full ? null : mapAt(base), full, noBaselineReason: 'no passing run is recorded in this history' })
  const usedBase = chosen.mode === 'changed-only' ? base : null
  const sel = suites ? withSuites(chosen, map, suites) : chosen
  console.log(describe(sel, usedBase, specs))
  if (suites) console.log(`\n${suiteNote(suites)}`)
  return { file, sel, usedBase }
}

async function localGate({ full, dryRun, since, suites, noLock }) {
  if (dryRun) {
    plan({ full, since, suites })
    return console.log('\ndry run: nothing was run')
  }
  // The lock comes first: after a wait, the selection and the checks must describe the files as they are then.
  await withGateLock(noLock, () => runGate({ full, suites }))
}

async function runGate({ full, suites }) {
  // A bad GG_E2E_WORKERS stops the gate now, not after the unit tests and the build.
  e2eWorkersFrom()
  const environmentAtStart = environmentHash()
  const { file, sel, usedBase } = plan({ full, suites })
  const head = git(['rev-parse', 'HEAD']).trim()
  const dirtyAtStart = dirtyReason()
  const result = gitFile(RESULT_FILE)
  fs.rmSync(result, { force: true })
  timings.length = 0
  // Printed after a failed run too.
  try {
    await gateSteps({ file, sel, usedBase, head, dirtyAtStart, result, environmentAtStart })
  } finally {
    console.log(`\ntime per step:\n${timingReport(timings)}`)
  }
}

async function gateSteps({ file, sel, usedBase, head, dirtyAtStart, result, environmentAtStart }) {
  // First, and never skipped. Also ahead of the unit tests, so that the last test total in the output is theirs.
  await npm('check:secrets')

  await tool('next typegen', 'next/dist/bin/next', ['typegen'])
  await npm('typecheck')
  const typedInputs = inputsHash()
  await lintStep(sel.lint)
  await npm('check:no-code-parsing')
  await npm('check:fs-boundary')
  await npm('check:asset-licenses')
  await unitStep(sel.unit)

  if (sel.package) {
    // A full run always builds. Otherwise the last package serves while everything that goes into it is the same.
    const blocker = sel.mode === 'changed-only' ? reuseBlocker() : 'a full run always builds'
    if (blocker) {
      console.log(`\npackage: building (${blocker})`)
      fs.rmSync(INPUTS_FILE, { force: true })
      const inputs = inputsHash()
      // The build's own type check repeats the gate's tsc on the same files (30 s or more): skipped only if they are unchanged.
      const skipTypes = buildMaySkipTypecheck(typedInputs, inputs)
      console.log(skipTypes ? "package: the build skips Next's type check (the gate's typecheck passed on these files)" : "package: the build keeps Next's type check (files changed since the typecheck)")
      await npm('package:dir', skipTypes ? { GG_GATE_TYPECHECKED: '1' } : undefined)
      // Only if nothing changed while it was building.
      const buildId = buildIds().packaged
      if (inputs && buildId && inputs === inputsHash()) fs.writeFileSync(INPUTS_FILE, JSON.stringify({ inputs, buildId }) + '\n')
    } else console.log('\npackage: reusing the current build (nothing that goes into it changed)')
    // It reads .next/standalone, so it can only follow a build.
    await npm('check:licenses')
    await npm('smoke:packaged')
  } else console.log('\npackage, packaged smoke and license check: skipped (no app or e2e change)')
  await e2eStep(sel.e2e)

  // Before anything that records the run.
  if (!countsAsPass(sel)) return console.log(`\nthe suites passed\n${suiteNote(sel.suites)}`)

  const ran = { unit: sel.unit.mode !== 'none', e2e: sel.e2e.mode !== 'none', package: sel.package }
  fs.writeFileSync(result, JSON.stringify({ sha: head, mode: sel.mode, base: usedBase, ran }))
  console.log(`\ngate passed (${sel.mode})`)

  const end = { headAtStart: head, headAtEnd: git(['rev-parse', 'HEAD']).trim(), dirtyAtStart, dirtyAtEnd: dirtyReason() }
  if (mayRecord(end)) {
    fs.writeFileSync(file, head + '\n')
    // Shared only if the packages and ignored inputs stayed the same through the run.
    if (environmentAtStart && environmentAtStart === environmentHash()) {
      const shared = sharedPassesFile()
      fs.writeFileSync(shared, withPass(readPasses(shared), head, environmentAtStart).join('\n') + '\n')
    }
    console.log(`recorded ${head.slice(0, 7)} as the last passing commit`)
  } else console.log(`not recorded as a baseline: ${end.dirtyAtStart ?? end.dirtyAtEnd ?? 'HEAD moved during the run'}`)
}

async function main(argv) {
  const noLock = argv.includes('--no-lock')
  const args = argv.filter((a) => a !== '--no-lock')
  if (args[0] === 'step') return withGateLock(noLock, () => ciStep(args[1]))
  const parsed = parseArgs(args)
  const refused = refusesFull(parsed, process.env)
  if (refused) throw new StepFailed(refused)
  await localGate({ ...parsed, noLock })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`\ngate: ${e instanceof StepFailed ? e.message : e.stack}`)
    process.exit(wasInterrupted() ? 130 : 1)
  })
}
