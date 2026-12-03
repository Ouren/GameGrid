// Decides what the gate has to run for a set of changed files. Used by scripts/gate.mjs (local) and by the
// "plan" job in .github/workflows/build.yml. No dependencies: CI runs it before "npm ci".
// The path rules live in tests/e2e/areas.json. Anything the rules do not cover runs everything.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

export const MAP_FILE = 'tests/e2e/areas.json'
// Past this many files the Windows command line gets too long for "vitest related": run all unit tests.
const MAX_RELATED = 150

/** A small glob: ** crosses folders, * stays inside one. Everything else, brackets included, is literal. */
export function globToRegExp(glob) {
  const body = glob
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?'
      if (part === '**') return '.*'
      if (part === '*') return '[^/]*'
      return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
  return new RegExp(`^${body}$`)
}

const matches = (file, globs) => globs.some((g) => globToRegExp(g).test(file))

export const specName = (file) => /^tests\/e2e\/(.+)\.e2e\.spec\.ts$/.exec(file)?.[1]
export const specPath = (name) => `tests/e2e/${name}.e2e.spec.ts`

/** The specs an area selects: those it names, and those of the suites it names, from the same version of the map. */
export function areaSpecs(area, map) {
  return [
    ...(area.specs ?? []),
    // A suite the map does not define must never read as "no specs".
    ...(area.suites ?? []).flatMap((name) => map.suites?.[name]?.specs ?? ['*']),
  ]
}

/** The specs of the named suites, for "--suite". Throws, listing the suites, for a name the map does not have. */
export function suiteSpecs(map, names) {
  const known = Object.keys(map.suites ?? {})
  const unknown = names.filter((n) => !known.includes(n))
  if (!names.length || unknown.length) throw new Error(`unknown suite "${unknown.join(', ')}": choose from ${known.join(', ')}`)
  return [...new Set(names.flatMap((n) => map.suites[n].specs))].sort()
}

/** Every problem with the map: a spec it never names, or a name with no file. An empty list means it is sound. */
export function checkMap(map, specFiles) {
  const onDisk = new Set(specFiles.map(specName).filter(Boolean))
  const suites = map.suites ?? {}
  const inSuite = new Set(Object.values(suites).flatMap((s) => s.specs))
  const unknownSuites = [...new Set(map.areas.flatMap((a) => a.suites ?? []))].filter((n) => !suites[n])
  const byArea = new Set(map.areas.flatMap((a) => areaSpecs(a, map)).filter((s) => s !== '*'))
  const named = new Set([...byArea, ...inSuite])
  return [
    ...unknownSuites.map((n) => `an area names the suite "${n}", which the map does not define`),
    ...map.areas.filter((a) => !areaSpecs(a, map).length).map((a) => `the area for ${a.paths[0]} selects no spec`),
    ...[...onDisk].filter((s) => !inSuite.has(s)).map((s) => `spec "${s}" is in no suite`),
    ...[...onDisk].filter((s) => !byArea.has(s)).map((s) => `spec "${s}" is in no area: it would never be selected`),
    ...[...named].filter((s) => !onDisk.has(s)).map((s) => `the map names "${s}", but ${specPath(s)} does not exist`),
  ]
}

/**
 * The e2e specs that use a shared test helper, directly or through other helpers. Null means "cannot tell", which
 * runs everything: a runner config uses it, or nothing names it (so something may load it another way).
 */
export function helperUsers(file, tree = readTestTree()) {
  const name = /^tests\/helpers\/(.+)\.ts$/.exec(file)?.[1]
  if (!name) return null
  // Any quoted "…helpers/<name>" or "./<name>" counts, a path in a string included.
  const mentions = (text, helper) => new RegExp(`(helpers/|['"\`]\\./)${helper.replace(/\./g, '\\.')}(\\.ts)?['"\`]`).test(text)
  const seen = new Set([name])
  const specs = new Set()
  let used = false
  for (const helper of seen) {
    for (const [other, text] of tree) {
      if (!mentions(text, helper)) continue
      const next = /^tests\/helpers\/(.+)\.ts$/.exec(other)?.[1]
      if (next) {
        seen.add(next)
        continue
      }
      if (/^(playwright|vitest)\.(config|setup)\./.test(other)) return null
      used = true
      if (specName(other)) specs.add(specName(other))
    }
  }
  return used ? [...specs].sort() : null
}

/** The text of every file that may use a test helper. */
function readTestTree() {
  const found = new Map()
  for (const f of ['playwright.config.ts', 'vitest.config.mts', 'vitest.setup.ts']) {
    if (fs.existsSync(f)) found.set(f, fs.readFileSync(f, 'utf8'))
  }
  for (const dir of ['tests/helpers', 'tests/e2e', 'tests/int']) {
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir, { recursive: true })) {
      const file = `${dir}/${String(f).split('\\').join('/')}`
      // The selection's own test names helpers as sample data.
      if (file.endsWith('.ts') && file !== 'tests/int/test-select.int.spec.ts') found.set(file, fs.readFileSync(file, 'utf8'))
    }
  }
  return found
}

/** What one version of the map says about one changed file under no other rule; null if it does not know it. */
function classify(file, map) {
  const hit = map.areas.filter((a) => matches(file, a.paths))
  const noE2e = map.noE2e.filter((n) => matches(file, n.paths))
  const nothing = { specs: [], allSpecs: false, appChanged: false, packaging: false }
  if (hit.length) {
    const mine = [...new Set(hit.flatMap((a) => areaSpecs(a, map)))].sort()
    return {
      ...nothing,
      appChanged: true,
      allSpecs: mine.includes('*'),
      specs: mine.filter((s) => s !== '*'),
      why: `e2e: ${mine.includes('*') ? 'every spec' : mine.join(', ')}`,
    }
  }
  if (noE2e.length) return { ...nothing, packaging: noE2e.some((n) => n.package), why: `no e2e: ${noE2e[0].why}` }
  if (matches(file, map.fallback.paths)) return { ...nothing, appChanged: true, allSpecs: true, unmapped: true, why: `e2e: every spec (${map.fallback.why})` }
  return null
}

/**
 * One problem for each file a change ADDS under src/ that no area, no-e2e rule or run-everything list names: it would
 * select every e2e spec for as long as it exists. Docs and tests are not held to this. Naming the spec list ["*"] in
 * an area says it on purpose.
 * @param changes [{ status, file }] since the baseline (null when there is none)
 */
export function newFileProblems(changes, map) {
  return (changes ?? [])
    .filter(({ status, file }) => status === 'A' && file.startsWith('src/') && !matches(file, map.runAll) && !matches(file, map.none) && classify(file, map)?.unmapped)
    .map(
      ({ file }) =>
        `${file} was added with no area in ${MAP_FILE}, so every later change to it would run every e2e spec. Add a rule under "areas" that names the specs able to notice it (or "specs": ["*"] if it needs them all).`,
    )
}

/**
 * @param changes [{ status: 'A'|'M'|'D'|..., file }] since the baseline, or null when there is no usable baseline.
 * @param oldMap the map as it was at the baseline. Both versions apply, and what either selects runs, so a change
 *   cannot drop a test of its own files by editing the map.
 * @param ci GitHub also runs everything for the paths under "ciRunAll".
 * @param targetMap on GitHub, the target branch's map where this branch left it: its run-everything lists count too,
 *   so that no series of pushes to a branch can take a path off them.
 * @param usersOf the e2e specs that use a test helper (helperUsers).
 * @returns what to run, with a reason for every file.
 */
export function select({ changes, map, oldMap = null, targetMap = null, full = false, ci = false, usersOf = helperUsers, noBaselineReason = 'there is no known passing baseline' }) {
  const everything = (why, files = []) => ({
    mode: 'full',
    why,
    unit: { mode: 'all', files: [] },
    e2e: { mode: 'all', specs: [] },
    package: true,
    lint: { mode: 'all', files: [] },
    files,
  })
  if (full) return everything(['a full run was asked for'])
  if (changes === null) return everything([noBaselineReason])

  const bothMaps = oldMap ? [map, oldMap] : [map]
  const everySpecFrom = []
  const extraSpecs = []
  const current = new Set(map.areas.flatMap((a) => areaSpecs(a, map)))
  const files = []
  const runAll = []
  const specs = new Set()
  const related = new Set()
  const unitAlways = new Set()
  const lint = new Set()
  let allUnit = false
  let appChanged = false
  let allSpecs = false
  let packaging = false
  let allLint = false

  for (const { status, file } of changes) {
    // A file added since the baseline did not exist under the earlier map, which can only call it "unknown": the
    // current map alone judges it (newFileProblems stops one it does not cover).
    const maps = status === 'A' ? [map] : bothMaps
    const note = (why) => files.push({ file, why })
    const everythingFor = (why) => {
      runAll.push(why)
      note('run everything')
    }
    if (maps.some((m) => matches(file, m.runAll))) {
      everythingFor(`${file} is on the run-everything list`)
      continue
    }
    const targetLists = targetMap ? [...targetMap.runAll, ...(targetMap.ciRunAll ?? [])] : []
    if (ci && (maps.some((m) => matches(file, m.ciRunAll ?? [])) || matches(file, targetLists))) {
      everythingFor(`${file} runs everything on GitHub`)
      continue
    }
    // Without the earlier map, a map change could hide what it dropped.
    if (file === MAP_FILE && !oldMap) {
      everythingFor(`${file} changed and the earlier map cannot be read`)
      continue
    }
    for (const m of maps) for (const rule of m.unitAlways) if (matches(file, rule.when)) for (const t of rule.tests) unitAlways.add(t)
    if (maps.some((m) => matches(file, m.lintAll))) allLint = true
    if (maps.every((m) => matches(file, m.none))) {
      note('docs or repository notes: cheap checks only')
      continue
    }
    const deleted = status === 'D'
    if (!deleted && /\.(?:[cm]?[jt]sx?)$/.test(file)) lint.add(file)

    if (file.startsWith('tests/int/')) {
      if (!deleted) related.add(file)
      note(deleted ? 'deleted unit test' : 'unit test')
      continue
    }
    if (specName(file)) {
      if (!deleted) specs.add(specName(file))
      note(deleted ? 'deleted e2e spec' : 'e2e spec: runs itself')
      continue
    }
    if (file.startsWith('tests/helpers/')) {
      const users = deleted ? null : usersOf(file)
      if (users === null) everythingFor(`${file} is a test helper whose users cannot be told`)
      else {
        related.add(file)
        for (const s of users) specs.add(s)
        note(`test helper: its unit tests, and e2e ${users.join(', ') || 'none'}`)
      }
      continue
    }

    const mine = classify(file, map)
    const theirs = oldMap && status !== 'A' ? classify(file, oldMap) : null
    // Unknown to either version of the map runs everything: the new one cannot make a path known by itself.
    if (!mine || (oldMap && status !== 'A' && !theirs && !matches(file, oldMap.none))) {
      everythingFor(`${file} is not covered by ${MAP_FILE}${mine ? ' as it was at the baseline' : ''}`)
      continue
    }
    // A deleted source cannot be traced through the import graph any more.
    if (deleted) allUnit = true
    else related.add(file)
    for (const found of [mine, theirs]) {
      if (!found) continue
      if (found.appChanged) appChanged = true
      if (found.allSpecs) allSpecs = true
      if (found.packaging) packaging = true
      // A spec that is gone cannot be run.
      for (const s of found.specs) if (current.has(s)) specs.add(s)
    }
    if (mine.allSpecs) everySpecFrom.push(file)
    else if (theirs?.allSpecs) everySpecFrom.push(`${file} (the map at the baseline)`)
    else {
      const more = (theirs?.specs ?? []).filter((s) => current.has(s) && !mine.specs.includes(s))
      if (more.length) extraSpecs.push(`${file}: ${more.join(', ')} (the map at the baseline)`)
    }
    note(theirs?.allSpecs && !mine.allSpecs ? `${mine.why}; the map at the baseline says every spec` : mine.why)
  }

  if (runAll.length) return everything(runAll, files)

  for (const t of unitAlways) related.add(t)
  const unit =
    allUnit || related.size > MAX_RELATED
      ? { mode: 'all', files: [] }
      : related.size
        ? { mode: 'related', files: [...related].sort() }
        : { mode: 'none', files: [] }
  return {
    mode: 'changed-only',
    why: [
      `${changes.length} changed file(s), none on the run-everything list`,
      ...(allSpecs && everySpecFrom.length ? [`every e2e spec because of: ${everySpecFrom.join(', ')}`] : []),
      ...(extraSpecs.length ? [`specs added only by the map at the baseline: ${extraSpecs.join('; ')}`] : []),
    ],
    unit,
    e2e: allSpecs ? { mode: 'all', specs: [] } : specs.size ? { mode: 'selected', specs: [...specs].sort() } : { mode: 'none', specs: [] },
    // e2e runs against the packaged app, so an edited spec needs a package too.
    package: appChanged || packaging || specs.size > 0,
    // A build may be reused only when nothing that goes into it changed.
    appChanged: appChanged || packaging,
    lint: allLint ? { mode: 'all', files: [] } : lint.size ? { mode: 'changed', files: [...lint].sort() } : { mode: 'none', files: [] },
    files,
  }
}

export function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  return r.status === 0 ? r.stdout : null
}

/** Parses "git diff --name-status --no-renames -z": status, file, status, file ... */
export function parseNameStatus(text) {
  const parts = text.split('\0').filter(Boolean)
  const out = []
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i][0], file: parts[i + 1] })
  return out
}

/**
 * The changes since `base`. With workingTree, uncommitted and untracked files count too (the local gate tests
 * what is on disk). Returns null if git cannot tell, which means "run everything".
 */
export function changesSince(base, { workingTree = false } = {}) {
  if (!base || git(['cat-file', '-e', `${base}^{commit}`]) === null) return null
  const diff = git(['diff', '--name-status', '--no-renames', '-z', base, ...(workingTree ? [] : ['HEAD']), '--'])
  if (diff === null) return null
  const changes = parseNameStatus(diff)
  if (workingTree) {
    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'])
    if (untracked === null) return null
    for (const file of untracked.split('\0').filter(Boolean)) changes.push({ status: 'A', file })
  }
  return changes
}

export const loadMap = () => JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'))

/** The map as it was at a commit, or null if it cannot be read. */
export function mapAt(commit) {
  const text = commit ? git(['show', `${commit}:${MAP_FILE}`]) : null
  try {
    return text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
}

/** Every spec under tests/e2e, subfolders included: Playwright collects them all. */
export const listSpecs = (root = 'tests/e2e') =>
  fs
    .readdirSync(root, { recursive: true })
    .map((f) => `${root}/${String(f).split('\\').join('/')}`)
    .filter((f) => f.endsWith('.e2e.spec.ts') && !f.includes('/node_modules/'))

/** The selected and skipped list, as markdown. */
export function describe(sel, base, allSpecs) {
  const names = allSpecs.map(specName).sort()
  const run = sel.e2e.mode === 'all' ? names : sel.e2e.specs
  const skipped = names.filter((n) => !run.includes(n))
  const unit =
    sel.unit.mode === 'all' ? 'all' : sel.unit.mode === 'none' ? 'skipped (no code changed)' : `only tests related to ${sel.unit.files.length} file(s)`
  const lint =
    sel.lint.mode === 'all' ? 'all' : sel.lint.mode === 'none' ? 'skipped (no code changed)' : `${sel.lint.files.length} changed file(s)`
  const list = sel.files.slice(0, 100).map((f) => `- \`${f.file}\`: ${f.why}`)
  return [
    `### Test selection: ${sel.mode}`,
    `Baseline: ${base ? base.slice(0, 7) : 'none'}`,
    ...sel.why.slice(0, 12).map((w) => `- ${w}`),
    '',
    '| What | Decision |',
    '|---|---|',
    '| typecheck, static checks and secret scan | always |',
    `| lint | ${lint} |`,
    `| unit | ${unit} |`,
    `| package, packaged smoke, license check | ${sel.package ? 'run' : 'skipped (no app or e2e change)'} |`,
    `| e2e run | ${run.join(', ') || 'none'} |`,
    `| e2e skipped | ${skipped.join(', ') || 'none'} |`,
    ...(list.length ? ['', '<details><summary>Changed files</summary>', '', ...list, '', '</details>'] : []),
  ].join('\n')
}

// ---- CI ----------------------------------------------------------------------------------------------------

/** The runs that may serve as a baseline: successful pushes of one branch. */
export const runsPath = (branch) =>
  `actions/workflows/build.yml/runs?branch=${encodeURIComponent(branch)}&event=push&status=success&per_page=100`

/**
 * The branch this run's work will land on, whose map must also be asked: a pull request's base, or main for a push
 * to another branch. Null on main itself, and for a tag (which runs everything anyway).
 * @param {Record<string, string | undefined>} env the GitHub Actions variables
 */
export function targetBranch(env) {
  if (env.GITHUB_BASE_REF) return env.GITHUB_BASE_REF
  const { branch } = refPlan(env)
  return branch && branch !== 'main' ? 'main' : null
}

/** The target's map where this branch left it, or why it cannot be had. */
export function targetMapAt(target, gitRun = git, read = mapAt) {
  const base = gitRun(['merge-base', `origin/${target}`, 'HEAD'])?.trim()
  const map = base ? read(base) : null
  return map ? { map } : { why: `the area map of ${target} where this branch left it cannot be read` }
}

/** A release tag: vN.M.P (major from 1, no leading zeros, no suffix). Stricter than the workflow's tag pattern. */
export const isReleaseTag = (name) => /^v[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(name)

/**
 * What the ref and the inputs ask for. A tag has no branch, so it has no baseline and runs everything.
 * Only a PUSHED release tag is a release; a manual run on one is not.
 * @param {Record<string, string | undefined>} env the GitHub Actions variables
 */
export function refPlan(env) {
  const tag = env.GITHUB_REF_TYPE === 'tag'
  return {
    branch: tag ? null : env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || null,
    full: tag || env.GG_FULL === 'true',
    release: tag && env.GITHUB_EVENT_NAME === 'push' && isReleaseTag(env.GITHUB_REF_NAME ?? ''),
  }
}

/**
 * The baseline for a run. A full run, or one without a branch, looks nothing up. fetchRuns returns null when
 * the list cannot be read, which runs everything.
 * @param {{ full: boolean, branch: string | null, fetchRuns: (branch: string) => Promise<any[] | null>, isUsable: (sha: string) => boolean }} input
 */
export async function findBaseline({ full, branch, fetchRuns, isUsable }) {
  if (full || !branch) return { base: null, why: 'a full run' }
  const unreadable = { base: null, why: 'the list of earlier runs could not be read' }
  const branchRuns = await fetchRuns(branch)
  if (branchRuns === null) return unreadable
  const own = pickBaseline({ branch, branchRuns, isUsable })
  if (own.base || branch === 'main') return own
  const mainRuns = await fetchRuns('main')
  return mainRuns === null ? unreadable : pickBaseline({ branch, branchRuns, mainRuns, isUsable })
}

/**
 * The newest commit in this history that a successful push run of this branch tested; failing that, one of
 * main's. Cancelled, timed-out and failed runs never count, and neither does the push's previous commit: its
 * run may never have finished. With neither, everything runs.
 * @param {{ branch: string, branchRuns: any[], mainRuns?: any[], isUsable: (sha: string) => boolean }} input
 */
export function pickBaseline({ branch, branchRuns, mainRuns = [], isUsable }) {
  // Checked here as well as in the query: a pull request or manual run must never count.
  const newest = (runs, on) =>
    runs.find((r) => r.conclusion === 'success' && r.event === 'push' && r.head_branch === on && isUsable(r.head_sha))
  const own = newest(branchRuns, branch)
  if (own) return { base: own.head_sha, why: `last successful push run on this branch (${own.head_sha.slice(0, 7)})` }
  const main = newest(mainRuns, 'main')
  if (main) return { base: main.head_sha, why: `last successful push run on main in this history (${main.head_sha.slice(0, 7)})` }
  return { base: null, why: 'no successful push run in this history, on this branch or on main' }
}

async function ciMain() {
  const env = process.env
  const { branch, full, release } = refPlan(env)
  const isUsable = (sha) => git(['merge-base', '--is-ancestor', sha, 'HEAD']) !== null
  // null means "unknown", which runs everything.
  const fetchRuns = async (name) => {
    try {
      const res = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/${runsPath(name)}`, {
        headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
      })
      return res.ok ? (await res.json()).workflow_runs : null
    } catch {
      return null
    }
  }

  const picked = await findBaseline({ full, branch, fetchRuns, isUsable })

  const map = loadMap()
  const specs = listSpecs()
  const problems = checkMap(map, specs)
  if (problems.length) throw new Error(problems.join('\n'))
  const target = full ? null : targetBranch(env)
  const against = target ? targetMapAt(target) : { map: null }
  const changes = full ? [] : changesSince(picked.base)
  const added = newFileProblems(changes, map)
  if (added.length) throw new Error(added.join('\n'))
  // Without the target's map, a path taken off the run-everything lists earlier on this branch could not be seen.
  const sel = against.why
    ? select({ changes: null, map, noBaselineReason: against.why })
    : select({ changes, map, oldMap: mapAt(picked.base), targetMap: against.map, full, ci: true, noBaselineReason: picked.why })

  const e2eNote = release
    ? 'A major version tag: the whole e2e suite runs here, and it blocks.'
    : 'Of the e2e tests, this workflow runs only the @smoke set, when it packages. Run the e2e specs listed above locally (`npm run ci:local`). The whole suite runs on a major version tag, or on a manual run with full_e2e.'
  const summary = `${describe(sel, picked.base, specs)}\n\n${e2eNote}`
  console.log(summary)
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n')
  if (env.GITHUB_OUTPUT) {
    const out = {
      mode: sel.mode,
      unit: sel.unit.mode,
      package: String(sel.package),
      release: String(release),
      lint: sel.lint.mode,
      // Paths from a pushed commit reach the later jobs only as JSON in an environment variable.
      selection: JSON.stringify({ unit: sel.unit.files, lint: sel.lint.files }),
    }
    fs.appendFileSync(env.GITHUB_OUTPUT, Object.entries(out).map(([k, v]) => `${k}=${v}\n`).join(''))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  ciMain().catch((e) => {
    console.error(`test-select: ${e.stack ?? e}`)
    process.exit(1)
  })
}
