// The test gate.
//   npm run ci:local              tests what changed since the last commit that passed here
//   npm run ci:local:full         runs everything (always do this before a release build)
//   npm run ci:local -- --dry-run lists what would run and why, and runs nothing
//   node scripts/gate.mjs step lint|unit   one selected step, for CI (reads GG_*)
// One gate runs at a time on a machine (scripts/gate-lock.mjs). Others wait. --no-lock skips that; CI ignores it.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { acquireLock, skipsLock } from './gate-lock.mjs'
import { changesSince, checkMap, describe, git, listSpecs, loadMap, select, specPath } from './test-select.mjs'

// What goes into the packaged app. A change here after the build means that build is stale.
export const SOURCES = ['src', 'electron', 'vendor', 'scripts', 'package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json']
const LINTED = /^(src|electron|scripts|tests)\//

/** A file in the git folder, so it is never committed. */
export const gitFile = (name) => path.resolve(git(['rev-parse', '--git-path', name]).trim())
/** The last commit that passed the gate here. */
export const BASELINE_FILE = 'gg-last-pass'
export const RESULT_FILE = 'gg-gate-result.json'

/** Why the packaged app cannot be trusted as a build of the current sources, or null if it can. */
export function staleBuildReason() {
  const latest = path.join('release', 'latest.txt')
  if (!fs.existsSync(latest)) return 'no packaged build found'
  const release = fs.readFileSync(latest, 'utf8').trim()
  const buildId = path.join(release, 'win-unpacked', 'resources', 'server', '.next', 'BUILD_ID')
  if (!fs.existsSync(buildId)) return 'the packaged app has no BUILD_ID'
  const built = fs.statSync(buildId).mtimeMs
  const newer = (git(['ls-files', '--', ...SOURCES]) ?? '')
    .split('\n')
    .filter((f) => f && fs.existsSync(f) && fs.statSync(f).mtimeMs > built)
  return newer.length ? `${newer.length} source file(s) are newer than the packaged build, for example ${newer[0]}` : null
}

class StepFailed extends Error {}

// A step runs without blocking Node, so that Ctrl+C is seen while it runs and the lock gets released.
let stepRunning = false
let interrupted = false

async function exec(label, cmd, args, options = {}) {
  if (interrupted) throw new StepFailed('interrupted')
  console.log(`\n> ${label}`)
  stepRunning = true
  const status = await new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'inherit', ...options })
    child.on('error', () => resolve(null))
    child.on('close', resolve)
  })
  stepRunning = false
  if (interrupted) throw new StepFailed('interrupted')
  if (status !== 0) throw new StepFailed(`${label} failed`)
}

/** Runs fn as the only gate on this machine. */
async function withGateLock(noLock, fn) {
  if (skipsLock(process.env, noLock)) {
    if (noLock) console.log('\ngate lock: skipped (--no-lock)')
    return fn()
  }
  let release = () => undefined
  const onSignal = () => {
    // Let a running step shut down first. With none, or on a second Ctrl+C, leave at once.
    if (interrupted || !stepRunning) {
      release()
      process.exit(130)
    }
    interrupted = true
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']
  for (const s of signals) process.on(s, onSignal)
  try {
    release = await acquireLock({
      info: {
        pid: process.pid,
        worktree: path.resolve(git(['rev-parse', '--show-toplevel']).trim()),
        branch: git(['branch', '--show-current'])?.trim() || 'detached HEAD',
      },
    })
    process.on('exit', release)
    return await fn()
  } finally {
    release()
    process.off('exit', release)
    for (const s of signals) process.off(s, onSignal)
  }
}

const npm = (script) => exec(`npm run ${script}`, `npm run ${script}`, [], { shell: true })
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

export async function e2eStep({ mode, specs }) {
  if (mode === 'none') return console.log('\ne2e: skipped (no mapped app path or spec changed)')
  const filters = mode === 'all' ? [] : specs.map(specPath)
  // An empty list must never turn into "every spec" or pass without testing.
  if (mode !== 'all' && !filters.length) throw new StepFailed('e2e was selected, but no spec was named')
  await tool(`e2e ${mode === 'all' ? 'all specs' : specs.join(', ')}`, '@playwright/test/cli.js', [
    'test', '--config=playwright.config.ts', ...filters,
  ])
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
  return untracked === '' ? null : 'there are untracked files, which the gate would test but the commit does not hold'
}

/** A pass vouches for a commit only if exactly that commit was on disk for the whole run. */
export function mayRecord({ headAtStart, headAtEnd, dirtyAtStart, dirtyAtEnd }) {
  return headAtStart === headAtEnd && !dirtyAtStart && !dirtyAtEnd
}

async function localGate({ full, dryRun, since, noLock }) {
  const map = loadMap()
  const specs = listSpecs()
  const problems = checkMap(map, specs)
  if (problems.length) throw new StepFailed(`tests/e2e/areas.json: ${problems.join('; ')}`)

  const file = gitFile(BASELINE_FILE)
  const base = since ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null)
  const changes = full ? [] : changesSince(base, { workingTree: true })
  const sel = select({ changes, map, full, noBaselineReason: 'no passing run is recorded in this checkout' })
  const usedBase = sel.mode === 'changed-only' ? base : null
  console.log(describe(sel, usedBase, specs))
  if (dryRun) return console.log('\ndry run: nothing was run')

  const head = git(['rev-parse', 'HEAD']).trim()
  const dirtyAtStart = dirtyReason()
  const result = gitFile(RESULT_FILE)
  fs.rmSync(result, { force: true })

  // First, and never skipped. Also ahead of the unit tests, so that the last test total in the output is theirs.
  await npm('check:secrets')

  // The heavy steps from here on wait their turn.
  await withGateLock(noLock, async () => {
    await tool('next typegen', 'next/dist/bin/next', ['typegen'])
    await npm('typecheck')
    await lintStep(sel.lint)
    await npm('check:no-code-parsing')
    await npm('check:fs-boundary')
    await npm('check:asset-licenses')
    await unitStep(sel.unit)

    if (sel.package) {
      // Only an e2e spec was edited: the last package may still match the sources.
      if (sel.mode === 'changed-only' && !sel.appChanged && !staleBuildReason()) {
        console.log('\npackage: reusing the current build (the app did not change)')
      } else {
        await npm('package:dir')
        // It reads .next/standalone, so it can only follow a build.
        await npm('check:licenses')
        await npm('smoke:packaged')
      }
    } else console.log('\npackage, packaged smoke and license check: skipped (no app or e2e change)')
    await e2eStep(sel.e2e)

    const ran = { unit: sel.unit.mode !== 'none', e2e: sel.e2e.mode !== 'none', package: sel.package }
    fs.writeFileSync(result, JSON.stringify({ sha: head, mode: sel.mode, base: usedBase, ran }))
    console.log(`\ngate passed (${sel.mode})`)

    const end = { headAtStart: head, headAtEnd: git(['rev-parse', 'HEAD']).trim(), dirtyAtStart, dirtyAtEnd: dirtyReason() }
    if (mayRecord(end)) {
      fs.writeFileSync(file, head + '\n')
      console.log(`recorded ${head.slice(0, 7)} as the last passing commit`)
    } else console.log('not recorded as a baseline: the tree was not clean from start to end, or HEAD moved')
  })
}

async function main(argv) {
  const noLock = argv.includes('--no-lock')
  const args = argv.filter((a) => a !== '--no-lock')
  if (args[0] === 'step') return withGateLock(noLock, () => ciStep(args[1]))
  const since = args.find((a) => a.startsWith('--since='))?.slice('--since='.length)
  const unknown = args.find((a) => !['--full', '--dry-run'].includes(a) && !a.startsWith('--since='))
  if (unknown) throw new StepFailed(`unknown argument ${unknown}`)
  // --since previews a selection: a real run starts only from a recorded pass.
  if (since && !args.includes('--dry-run')) throw new StepFailed('--since works only with --dry-run')
  await localGate({ full: args.includes('--full'), dryRun: args.includes('--dry-run'), since, noLock })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`\ngate: ${e instanceof StepFailed ? e.message : e.stack}`)
    process.exit(interrupted ? 130 : 1)
  })
}
