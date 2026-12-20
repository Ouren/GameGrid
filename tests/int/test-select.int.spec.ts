import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'

import {
  buildMaySkipTypecheck, countsAsPass, DEFAULT_E2E_WORKERS, describesPackage, dirtyReason, e2eHeadlessEnv, e2eRuns, e2eWorkersFrom, environmentHash, inputsHash, mayRecord, nearestPass, parseArgs, passesFor, refusesFull, reuseVerdict, SOURCES, timingReport, withPass, withSuites,
} from '../../scripts/gate.mjs'
import { builderCommand, packageDir, runBuilder } from '../../scripts/package-dir.mjs'
import { describeStatus, parseCounts } from '../../scripts/post-local-status.mjs'
import { checkMap, findBaseline, globToRegExp, helperUsers, listSpecs, targetBranch, targetMapAt, loadMap, newFileProblems, pickBaseline, refPlan, runsPath, select, suiteSpecs } from '../../scripts/test-select.mjs'

const map = loadMap()
const run = (...files: string[]) => select({ changes: files.map((file) => ({ status: 'M', file })), map })

describe('the e2e area map', () => {
  it('names every spec on disk, and only specs that exist', () => {
    expect(checkMap(map, listSpecs())).toEqual([])
  })

  it('finds specs in subfolders, as Playwright does', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-specs-')).split(path.sep).join('/')
    try {
      fs.mkdirSync(`${root}/deep/er`, { recursive: true })
      for (const f of ['top.e2e.spec.ts', 'deep/er/nested.e2e.spec.ts', 'deep/helper.ts']) fs.writeFileSync(`${root}/${f}`, '')
      expect(listSpecs(root).map((f) => f.slice(root.length + 1)).sort()).toEqual(['deep/er/nested.e2e.spec.ts', 'top.e2e.spec.ts'])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
    expect(checkMap(map, [...listSpecs(), 'tests/e2e/deep/nested.e2e.spec.ts']).join()).toMatch(/"deep\/nested" is in no area/)
  })

  it('reports a spec that no area names, and a name with no file', () => {
    const problems = checkMap(map, [...listSpecs().filter((f) => !f.includes('/git.')), 'tests/e2e/new-thing.e2e.spec.ts'])
    expect(problems.join('\n')).toMatch(/"new-thing" is in no area/)
    expect(problems.join('\n')).toMatch(/names "git"/)
  })

  it('treats brackets and parentheses in paths literally', () => {
    expect(globToRegExp('src/app/(frontend)/files/*/raw/**').test('src/app/(frontend)/files/[id]/raw/route.ts')).toBe(true)
    expect(run('src/app/(frontend)/files/[id]/page.tsx').mode).toBe('changed-only')
    expect(run('src/app/(frontend)/tasks/[id]/page.tsx').e2e.specs).toEqual(['tasks-github', 'tasks-t1'])
  })
})

describe('choosing what to run', () => {
  it('runs only the cheap checks for a docs-only change', () => {
    const s = run('docs/ci.md', 'README.md', '.claude/plans/note.md')
    expect(s).toMatchObject({ mode: 'changed-only', unit: { mode: 'none' }, e2e: { mode: 'none' }, package: false, lint: { mode: 'none' } })
  })

  it('runs the task areas for a change under src/tasks', () => {
    const s = run('src/tasks/actions.ts')
    expect(s.mode).toBe('changed-only')
    expect(s.e2e.specs).toEqual(['github-hybrid', 'review', 'tasks-github', 'tasks-t1', 'v1-complete'])
    // Beside the changed file, the test that scans every source file.
    expect(s.unit.files).toEqual(['src/tasks/actions.ts', 'tests/int/third-party-notices.int.spec.ts'])
    expect(s.package).toBe(true)
  })

  it.each([
    'package.json', 'package-lock.json', 'tsconfig.json', 'next.config.ts', 'playwright.config.ts', 'vitest.config.mts',
    'src/payload.config.ts', 'src/proxy.ts', 'vitest.setup.ts',
  ])('runs everything when %s changes', (file) => {
    expect(run(file, 'docs/ci.md')).toMatchObject({ mode: 'full', unit: { mode: 'all' }, e2e: { mode: 'all' }, package: true, lint: { mode: 'all' } })
  })

  it.each(['src/lib/anything.ts', 'src/storage/paths.ts', 'src/components/brand-new/Thing.tsx', 'src/runtime/index.ts'])(
    'runs every e2e spec, but only related unit tests, for shared code such as %s',
    (file) => {
      expect(run(file)).toMatchObject({ mode: 'changed-only', e2e: { mode: 'all' }, unit: { mode: 'related' }, package: true })
      expect(run(file).unit.files).toContain(file)
      // The changed file and at most the few tests that read sources as text.
      expect(run(file).unit.files.length).toBeLessThanOrEqual(3)
    },
  )

  it.each(['tests/e2e/notes.txt', 'brand-new-root-file.toml', 'electron/brand-new.ts', '.github/brand-new.yml', 'tests/helpers/brandNew.ts'])('runs everything for %s, a path nothing knows', (file) => {
    expect(run(file).mode).toBe('full')
  })

  it('lints everything when the lint rules change', () => {
    expect(run('eslint.config.mjs')).toMatchObject({ package: false, lint: { mode: 'all' } })
  })

  it.each([
    'src/payload-types.ts', 'src/app/(payload)/admin/[[...segments]]/page.tsx', 'src/app/(payload)/admin/importMap.js',
    'src/app/(payload)/custom.scss',
  ])('packages when %s changes, since it is in the Next build', (file) => {
    expect(run(file)).toMatchObject({ package: true, e2e: { mode: 'none' } })
  })

  it('scans for secrets before any other check on CI', () => {
    const workflow = fs.readFileSync('.github/workflows/build.yml', 'utf8')
    const job = workflow.slice(workflow.indexOf('  windows-checks:'), workflow.indexOf('  windows-unit:'))
    const runs = [...job.matchAll(/^\s+(?:- )?run: (.+)$/gm)].map((m) => m[1]!.trim())
    expect(runs[0]).toBe('npm run check:secrets')
  })

  it('packages, without picking e2e specs, when a packaging script changes', () => {
    expect(run('scripts/after-pack.mjs')).toMatchObject({ package: true, appChanged: true, e2e: { mode: 'none' } })
  })

  it('keeps the secret scan that every run filters by name', () => {
    // "-t" with a name that matches nothing passes with every test skipped, so a rename must fail here.
    const script = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts['check:secrets'] as string
    const name = /-t "([^"]+)"/.exec(script)![1]!
    expect(fs.readFileSync('tests/int/step8-gate.int.spec.ts', 'utf8')).toContain(`describe('${name}`)
  })

  it('runs everything without a baseline, or when asked', () => {
    expect(select({ changes: null, map }).mode).toBe('full')
    expect(select({ changes: [], map, full: true }).mode).toBe('full')
  })

  it('does not package for a unit test change', () => {
    const s = run('tests/int/classify.int.spec.ts')
    expect(s).toMatchObject({ package: false, e2e: { mode: 'none' } })
    expect(s.unit.files).toContain('tests/int/classify.int.spec.ts')
  })

  it('runs an edited e2e spec, without calling the app changed', () => {
    expect(run('tests/e2e/git.e2e.spec.ts')).toMatchObject({ package: true, appChanged: false, e2e: { specs: ['git'] } })
  })

  it('runs all unit tests when a source file is deleted', () => {
    expect(select({ changes: [{ status: 'D', file: 'src/tasks/dates.ts' }], map }).unit.mode).toBe('all')
  })

  it('adds the tests that read files without importing them', () => {
    expect(run('src/jobs/workers/fbxScan.worker.ts').unit.files).toContain('tests/int/analysis-fbx-unit.int.spec.ts')
  })
})

describe('suites by part of the product', () => {
  const TASKS = ['asset-matrix-palette', 'git', 'git-root', 'github-hybrid', 'github-signin', 'github-write', 'review', 'review-queue', 'tasks-github', 'tasks-t1']
  const one = (file: string) => [{ status: 'M', file }]

  it('puts every spec in a suite, and says when one is missing or a name is wrong', () => {
    expect(Object.keys(map.suites)).toEqual(['files', 'viewer', 'shell', 'tasks', 'settings', 'smoke'])
    expect(suiteSpecs(map, Object.keys(map.suites))).toEqual(listSpecs().map((f) => f.slice('tests/e2e/'.length, -'.e2e.spec.ts'.length)).sort())
    const without = { ...map, suites: { ...map.suites, tasks: { specs: TASKS.filter((s) => s !== 'git') } } }
    expect(checkMap(without, listSpecs())).toContain('spec "git" is in no suite')
    const typo = { ...map, areas: [...map.areas, { paths: ['src/x.ts'], suites: ['task'] }] }
    expect(checkMap(typo, listSpecs()).join()).toContain('the suite "task", which the map does not define')
  })

  it('never reads an undefined suite as nothing to run', () => {
    const typo = { ...map, areas: [{ paths: ['src/x.ts'], suites: ['task'] }, ...map.areas] }
    expect(select({ changes: one('src/x.ts'), map: typo }).e2e.mode).toBe('all')
  })

  it('selects only the tasks/GitHub suite for a TaskSync change, with the package and its smoke test', () => {
    const s = run('src/collections/TaskSync.ts')
    expect(s).toMatchObject({ mode: 'changed-only', e2e: { mode: 'selected', specs: TASKS }, unit: { mode: 'related' }, package: true })
    expect(s.unit.files).toContain('src/collections/TaskSync.ts')
  })

  it.each([
    ['src/collections/TaskCollections.ts', TASKS],
    ['src/collections/Git.ts', TASKS],
    ['src/collections/Review.ts', [...new Set(['browse-extras', ...TASKS])].sort()],
    ['src/collections/FileEvents.ts', ['top5']],
    ['src/components/app/AppFrame.tsx', [...new Set([...suiteSpecs(map, ['shell', 'smoke']), 'asset-matrix-palette', 'overview-counts', 'render-idle', 'render-idle-a', 'render-idle-b'])].sort()],
    ['src/collections/Files.ts', [...suiteSpecs(map, ['files', 'viewer']), 'top5'].sort()],
    ['src/collections/FileMetadata.ts', suiteSpecs(map, ['files', 'viewer', 'smoke'])],
    ['src/collections/Model.ts', [...new Set([...suiteSpecs(map, ['files', 'tasks', 'smoke']), 'layout'])].sort()],
  ])('maps %s to the specs that use it', (file, specs) => {
    expect(run(file).e2e).toEqual({ mode: 'selected', specs })
  })

  it('has a rule for every collection file, none of which selects every spec', () => {
    for (const f of fs.readdirSync('src/collections')) {
      const s = run(`src/collections/${f}`)
      expect(s.files[0].why, f).not.toContain(map.fallback.why)
      expect(s.e2e.mode, f).not.toBe('all')
    }
  })

  it('leaves layout, viewport, render-idle and Quake out of task, git and GitHub changes', () => {
    for (const file of ['src/collections/TaskSync.ts', 'src/git/sync.ts', 'src/github/poller.ts', 'src/tasks/sync/engine.ts']) {
      const { specs } = run(file).e2e
      expect(specs.length, file).toBeGreaterThan(0)
      expect(specs.filter((n: string) => /^(layout|viewport|render-idle|quake-)/.test(n)), file).toEqual([])
    }
  })

  it('runs the task page that lists commits for a git change, and the task specs for the Markdown worker', () => {
    expect(run('src/git/refs.ts').e2e.specs).toContain('tasks-github')
    expect(run('src/jobs/workers/markdown.worker.ts').e2e.specs).toEqual(expect.arrayContaining(['tasks-t1', 'tasks-github']))
  })

  it('still runs every spec for the database layer, the storage core and a file the map has not heard of', () => {
    for (const file of ['src/lib/singleWriter.ts', 'src/storage/local.ts', 'src/runtime/index.ts', 'src/runtime/sourceLifecycle.ts', 'src/brand-new/thing.ts']) {
      expect(run(file).e2e.mode, file).toBe('all')
    }
  })

  it('still runs everything for migrations, the Payload config and unknown paths', () => {
    for (const file of ['src/payload.config.ts', 'brand-new/thing.ts']) {
      expect(run(file, 'src/collections/TaskSync.ts').mode, file).toBe('full')
    }
  })

  it('keeps the wider choice while the baseline still has the old map, and GitHub still runs all of storage', () => {
    const old = { ...map, areas: map.areas.filter((a: { paths: string[] }) => !a.paths.includes('src/collections/TaskSync.ts')) }
    expect(select({ changes: one('src/collections/TaskSync.ts'), map, oldMap: old }).e2e.mode).toBe('all')
    expect(select({ changes: one('src/storage/classify.ts'), map, ci: true }).mode).toBe('full')
  })

  it('reads a suite as the version of the map that names it defines it', () => {
    const old = { ...map, suites: { ...map.suites, tasks: { specs: [...TASKS, 'ux'] } } }
    expect(select({ changes: one('src/collections/TaskSync.ts'), map, oldMap: old }).e2e.specs).toContain('ux')
  })
})

describe('what no longer selects everything', () => {
  const one = (file: string, status = 'M') => [{ status, file }]

  it('lets a migration choose its own tests: the schema tests, the packaged app and v1-complete', () => {
    for (const file of ['src/migrations/index.ts', 'src/migrations/20261206_200000_v1_3_baseline.ts']) {
      const s = run(file)
      expect(s, file).toMatchObject({ mode: 'changed-only', e2e: { mode: 'selected', specs: ['v1-complete'] }, package: true })
      expect(s.unit.files, file).toEqual(expect.arrayContaining(['tests/int/schema-tasks.int.spec.ts', 'tests/int/v1_3-baseline-migration.int.spec.ts', 'tests/int/migrations-manifest.int.spec.ts']))
    }
  })

  it('adds the suites of the collections changed in the same diff, and nothing else', () => {
    const s = run('src/migrations/20261206_200000_v1_3_baseline.ts', 'src/collections/TaskSync.ts')
    expect(s.e2e.specs).toEqual([...new Set([...suiteSpecs(map, ['tasks']), 'v1-complete'])].sort())
    expect(s.e2e.specs).not.toContain('viewport')
  })

  it('still runs everything for package files, configs and the Payload config, even beside a migration', () => {
    for (const file of ['package.json', 'tsconfig.json', 'next.config.ts', 'src/payload.config.ts']) {
      expect(run('src/migrations/index.ts', file).mode, file).toBe('full')
    }
  })

  it('still runs everything on GitHub for a migration, until the target branch has this map', () => {
    const old = { ...map, runAll: [...map.runAll, 'src/migrations/**'] }
    expect(select({ changes: one('src/migrations/index.ts'), map, targetMap: old, ci: true }).mode).toBe('full')
    expect(select({ changes: one('src/migrations/index.ts'), map, targetMap: map, ci: true }).mode).toBe('changed-only')
  })

  it('names a narrow area for every file under src/tasks and src/components/tasks', () => {
    for (const dir of ['src/tasks', 'src/components/tasks']) {
      for (const file of (fs.readdirSync(dir, { recursive: true }) as string[]).map((f) => `${dir}/${f.split('\\').join('/')}`).filter((f) => /\.(ts|tsx)$/.test(f))) {
        const s = run(file)
        expect(s.mode, file).toBe('changed-only')
        expect(s.e2e.mode, file).toBe('selected')
        expect(s.files[0].why, file).not.toContain(map.fallback.why)
      }
    }
  })

  it.each([
    ['src/components/tasks/sync/syncView.ts', ['github-hybrid', 'github-write', 'tasks-github', 'theme-readability']],
    ['src/tasks/sync/writes.ts', ['github-hybrid', 'github-write']],
    ['src/tasks/sync/engine.ts', ['github-hybrid', 'tasks-github']],
    ['src/tasks/markdownParse.ts', ['github-hybrid', 'tasks-github', 'tasks-t1']],
    ['src/components/app/noteTime.ts', ['browse-extras', 'layout', 'review', 'tasks-t1', 'v1-complete']],
  ])('gives %s only the specs that can notice it', (file, specs) => {
    expect(run(file).e2e).toEqual({ mode: 'selected', specs })
  })

  it('keeps Model.ts to the files, tasks and smoke specs, plus layout, and says why it goes no further', () => {
    const s = run('src/collections/Model.ts')
    expect(s.e2e.specs).toEqual([...new Set([...suiteSpecs(map, ['files', 'tasks', 'smoke']), 'layout'])].sort())
    expect(s.e2e.specs).not.toEqual(expect.arrayContaining(['viewport', 'preview', 'quake-viewer', 'ux']))
    const why = map.areas.find((a: { paths: string[] }) => a.paths.includes('src/collections/Model.ts')).why
    expect(why).toMatch(/path cannot say which changed/)
  })
})

describe('a file the baseline never had is judged by the current map alone', () => {
  const oldMap = { ...map, areas: [], noE2e: [] } // the baseline's map knows no area: only the fallback
  const pick = (changes: { status: string; file: string }[]) => select({ changes, map, oldMap })

  it('does not let the fallback of the earlier map turn an added file into every spec', () => {
    const added = pick([{ status: 'A', file: 'src/components/tasks/sync/syncView.ts' }])
    expect(added.mode).toBe('changed-only')
    expect(added.e2e.mode).toBe('selected')
    expect(added.e2e.specs).toEqual(run('src/components/tasks/sync/syncView.ts').e2e.specs)
  })

  it('still lets the earlier map widen a file that existed at the baseline', () => {
    expect(pick([{ status: 'M', file: 'src/components/tasks/sync/syncView.ts' }]).e2e.mode).toBe('all')
  })

  it('names the file that made it every spec, and the specs only the earlier map added', () => {
    const wide = pick([{ status: 'M', file: 'src/components/tasks/sync/syncView.ts' }])
    expect(wide.why.join('\n')).toContain('every e2e spec because of: src/components/tasks/sync/syncView.ts (the map at the baseline)')
    expect(wide.files[0].why).toMatch(/the map at the baseline says every spec/)
    const earlier = { ...map, areas: [{ paths: ['src/components/app/noteTime.ts'], specs: ['git'], why: 'old' }], noE2e: [] }
    const extra = select({ changes: [{ status: 'M', file: 'src/components/app/noteTime.ts' }], map, oldMap: earlier })
    expect(extra.why.join('\n')).toMatch(/specs added only by the map at the baseline: src\/components\/app\/noteTime\.ts: .*git/)
  })
})

describe('a file that a change adds must have an area', () => {
  const added = (...files: string[]) => files.map((file) => ({ status: 'A', file }))

  it('names each new file under src/ that no area covers, and how to fix it', () => {
    const problems = newFileProblems(added('src/brand-new/thing.ts', 'src/lib/another.ts'), map)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(/^src\/brand-new\/thing\.ts was added with no area in tests\/e2e\/areas\.json/)
    expect(problems[0]).toContain('"specs": ["*"]')
    expect(problems[1]).toContain('src/lib/another.ts')
  })

  it('lets through a new file that has an area, a noE2e rule or an explicit "*", and what is not source', () => {
    expect(newFileProblems(added('src/components/tasks/sync/BrandNew.tsx', 'src/payload-types.ts', 'src/migrations/20270101_000000_x.ts'), map)).toEqual([])
    expect(newFileProblems(added('docs/new.md', 'tests/int/new.int.spec.ts', 'tests/helpers/new.ts', 'scripts/new.mjs', 'src/readme.md'), map)).toEqual([])
    const star = { ...map, areas: [...map.areas, { paths: ['src/lib/needs-all.ts'], specs: ['*'], why: 'on purpose' }] }
    expect(newFileProblems(added('src/lib/needs-all.ts'), star)).toEqual([])
  })

  it('looks only at added files: a change, a deletion or no baseline is not held to it', () => {
    expect(newFileProblems([{ status: 'M', file: 'src/lib/singleWriter.ts' }, { status: 'D', file: 'src/lib/old.ts' }], map)).toEqual([])
    expect(newFileProblems(null, map)).toEqual([])
  })

  it('is part of the gate before it chooses anything, and of the plan on GitHub', () => {
    const gate = fs.readFileSync('scripts/gate.mjs', 'utf8')
    const plan = gate.slice(gate.indexOf('function plan('), gate.indexOf('async function localGate'))
    expect(plan.indexOf('newFileProblems(')).toBeGreaterThan(plan.indexOf('changesSince('))
    expect(plan.indexOf('newFileProblems(')).toBeLessThan(plan.indexOf('select({'))
    const sel = fs.readFileSync('scripts/test-select.mjs', 'utf8')
    const ci = sel.slice(sel.indexOf('async function ciMain'))
    expect(ci.indexOf('newFileProblems(')).toBeGreaterThan(0)
    expect(ci.indexOf('newFileProblems(')).toBeLessThan(ci.indexOf('select({'))
  })
})

describe('the full gate', () => {
  it('refuses to start without GG_RELEASE=1, and says where to read why', () => {
    const why = refusesFull({ full: true, dryRun: false }, {})
    expect(why).toMatch(/commit that will be tagged/)
    expect(why).toContain('GG_RELEASE=1')
    expect(why).toContain('docs/testing.md')
    expect(refusesFull({ full: true, dryRun: false }, { GG_RELEASE: '0' })).not.toBeNull()
    expect(refusesFull({ full: true, dryRun: false }, { GG_RELEASE: '1' })).toBeNull()
  })

  it('leaves the changed-only run, a dry run and the status report alone', () => {
    expect(refusesFull({ full: false, dryRun: false }, {})).toBeNull()
    expect(refusesFull({ full: true, dryRun: true }, {})).toBeNull()
    // The report starts the same npm script, and the child inherits the variable.
    expect(fs.readFileSync('scripts/post-local-status.mjs', 'utf8')).toContain("full ? 'ci:local:full' : 'ci:local'")
    expect(fs.readFileSync('scripts/post-local-status.mjs', 'utf8')).not.toMatch(/env:\s*\{/)
  })

  it('is checked before the lock is asked for', () => {
    const gate = fs.readFileSync('scripts/gate.mjs', 'utf8')
    const main = gate.slice(gate.indexOf('async function main'))
    expect(main.indexOf('refusesFull(')).toBeGreaterThan(0)
    expect(main.indexOf('refusesFull(')).toBeLessThan(main.indexOf('localGate('))
  })
})

describe('--suite', () => {
  it('runs the named suites in place of the selected specs, builds a package, and never counts as a pass', () => {
    const sel = withSuites(run('docs/ci.md'), map, ['tasks', 'settings'])
    expect(sel.e2e).toEqual({ mode: 'selected', specs: suiteSpecs(map, ['tasks', 'settings']) })
    expect(sel.package).toBe(true)
    expect(countsAsPass(sel)).toBe(false)
    expect(countsAsPass(run('docs/ci.md'))).toBe(true)
  })

  it('records nothing for a suite run: the gate leaves before it writes any result or pass', () => {
    const gate = fs.readFileSync('scripts/gate.mjs', 'utf8')
    const leaves = gate.indexOf('if (!countsAsPass(sel)) return')
    expect(leaves).toBeGreaterThan(0)
    for (const write of ['fs.writeFileSync(result,', 'fs.writeFileSync(file, head', 'fs.writeFileSync(shared,']) {
      expect(gate.indexOf(write), write).toBeGreaterThan(leaves)
    }
  })

  it('is read from the arguments, and refuses what does not fit', () => {
    expect(parseArgs(['--suite=tasks,viewer', '--dry-run'])).toMatchObject({ suites: ['tasks', 'viewer'], dryRun: true, full: false })
    expect(parseArgs(['--full']).suites).toBeUndefined()
    expect(() => parseArgs(['--suite=taks'])).toThrow(/choose from files, viewer, shell, tasks, settings, smoke/)
    expect(() => parseArgs(['--suite='])).toThrow(/choose from/)
    expect(() => parseArgs(['--suite'])).toThrow(/unknown argument/)
    expect(() => parseArgs(['--suite=tasks', '--full'])).toThrow(/does not go with --full/)
    expect(() => parseArgs(['--suite=tasks', '--suite=viewer'])).toThrow(/once/)
    expect(() => parseArgs(['--since=abc'])).toThrow(/only with --dry-run/)
  })
})

describe('the CI baseline', () => {
  const isUsable = () => true
  const pushed = (head_sha: string, conclusion = 'success', head_branch = 'feature', event = 'push') => ({ head_sha, conclusion, head_branch, event })

  it('is the newest successful push run of the branch', () => {
    const branchRuns = [pushed('c', 'failure'), pushed('b'), pushed('a')]
    expect(pickBaseline({ branch: 'feature', branchRuns, isUsable }).base).toBe('b')
  })

  it.each(['cancelled', 'timed_out', 'failure'])('never starts from a %s run, so its changes are tested again', (conclusion) => {
    // A's run did not pass; B must not start from A.
    expect(pickBaseline({ branch: 'feature', branchRuns: [pushed('A', conclusion)], isUsable }).base).toBeNull()
  })

  it('falls back to a successful push run on main that is in this history', () => {
    const mainRuns = [pushed('not-ours', 'success', 'main'), pushed('shared', 'success', 'main')]
    const picked = pickBaseline({ branch: 'feature', branchRuns: [pushed('A', 'cancelled')], mainRuns, isUsable: (s: string) => s !== 'not-ours' })
    expect(picked.base).toBe('shared')
  })

  it('ignores pull request and manual runs, and runs of another branch', () => {
    const branchRuns = [pushed('pr', 'success', 'feature', 'pull_request'), pushed('manual', 'success', 'feature', 'workflow_dispatch'), pushed('other', 'success', 'else')]
    expect(pickBaseline({ branch: 'feature', branchRuns, isUsable }).base).toBeNull()
    expect(runsPath('v1/a b')).toBe('actions/workflows/build.yml/runs?branch=v1%2Fa%20b&event=push&status=success&per_page=100')
  })

  it('ignores a successful commit that is not in this history', () => {
    expect(pickBaseline({ branch: 'feature', branchRuns: [pushed('gone')], isUsable: () => false }).base).toBeNull()
  })
})

describe('narrowed rules', () => {
  const unitFiles = (file: string) => run(file).unit.files

  it('runs only the workflow unit tests for a workflow or action change, with no package', () => {
    for (const file of ['.github/workflows/build.yml', '.github/actions/setup/action.yml']) {
      expect(run(file)).toMatchObject({ mode: 'changed-only', package: false, e2e: { mode: 'none' } })
      expect(unitFiles(file)).toEqual(expect.arrayContaining(['tests/int/release.int.spec.ts', 'tests/int/third-party-notices.int.spec.ts']))
    }
  })

  it('runs the notices tests and their spec for a change to the source list', () => {
    expect(run('.github/lgpl-sources.json')).toMatchObject({ package: true, e2e: { specs: ['third-party-notices'] } })
    expect(unitFiles('.github/lgpl-sources.json')).toContain('tests/int/third-party-notices.int.spec.ts')
  })

  it.each(['electron/shutdown.ts', 'src/desktop/lifecycle.ts', 'src/desktop/shutdown.ts'])('runs the quit tests and packages, for the packaged quit smoke, for %s', (file) => {
    expect(run(file)).toMatchObject({ mode: 'changed-only', package: true, appChanged: true })
    expect(run(file).e2e.specs).toEqual(expect.arrayContaining(['shell-keys', 'ux']))
  })

  it('runs only the quit tests for electron/shutdown.ts', () => {
    expect(run('electron/shutdown.ts').e2e.specs).toEqual(['shell-keys', 'ux'])
  })

  it('runs the shell specs, not the rendering ones, for electron/main.ts', () => {
    const s = run('electron/main.ts')
    expect(s).toMatchObject({ mode: 'changed-only', package: true })
    expect(s.e2e.specs).toEqual(expect.arrayContaining(['shell-keys', 'ux', 'browse-extras', 'github-signin', 'quake-analyzers', 'preview']))
    for (const slow of ['render-idle', 'render-idle-a', 'render-idle-b', 'viewport']) expect(s.e2e.specs).not.toContain(slow)
    expect(unitFiles('electron/main.ts')).toContain('tests/int/brand-icon.int.spec.ts')
  })

  it.each([
    ['electron/windowKeys.ts', ['shell-keys']],
    ['electron/startup.ts', ['shell-keys', 'ux']],
    ['electron/openable.ts', ['browse-extras']],
    ['electron/preload.ts', ['browse-extras', 'github-hybrid', 'github-signin', 'github-write', 'tasks-github', 'top5', 'v1-complete']],
    ['electron/origin.ts', ['browse-extras', 'github-hybrid', 'github-signin', 'github-write', 'tasks-github', 'top5', 'v1-complete']],
    ['electron/writeWindows.ts', ['github-hybrid', 'github-write']],
    ['electron/confirm/confirm.js', ['github-hybrid', 'github-write']],
    ['src/storage/appLog.ts', ['top5']],
    ['src/storage/appNotices.ts', ['third-party-notices']],
    ['src/storage/gitFs.ts', ['git', 'git-root']],
  ])('runs the specs that can notice %s', (file, wanted) => {
    expect(run(file).e2e.specs).toEqual(wanted)
  })

  it('has a rule for every file under electron/', () => {
    for (const f of fs.readdirSync('electron')) expect(run(`electron/${f}`), f).toMatchObject({ mode: 'changed-only', package: true })
  })

  it('still runs every e2e spec for other storage code, with related unit tests', () => {
    expect(run('src/storage/local.ts')).toMatchObject({ mode: 'changed-only', e2e: { mode: 'all' }, package: true })
  })

  it('runs the specs that use a test helper, through other helpers too', () => {
    const tree = new Map([
      ['tests/helpers/a.ts', ''],
      ['tests/helpers/b.ts', "import { x } from './a'"],
      ['tests/e2e/one.e2e.spec.ts', "import { y } from '../helpers/b'"],
      ['tests/e2e/two.e2e.spec.ts', "const worker = 'tests/helpers/a.ts'"],
      ['tests/e2e/three.e2e.spec.ts', ''],
      ['tests/int/x.int.spec.ts', "import '../helpers/onlyUnit'"],
      ['vitest.config.mts', "globalSetup: ['./tests/helpers/global.ts']"],
    ])
    expect(helperUsers('tests/helpers/a.ts', tree)).toEqual(['one', 'two'])
    expect(helperUsers('tests/helpers/onlyUnit.ts', tree)).toEqual([])
    expect(helperUsers('tests/helpers/global.ts', tree)).toBeNull()
    expect(helperUsers('tests/helpers/nobody.ts', tree)).toBeNull()
    expect(helperUsers('tests/helpers/data.json', tree)).toBeNull()
  })

  it('reads the real helpers: runner setup runs everything, a narrow helper only its users', () => {
    expect(helperUsers('tests/helpers/tmp.ts')).toBeNull()
    expect(helperUsers('tests/helpers/e2eCi.ts')).toBeNull()
    expect(helperUsers('tests/helpers/e2eApp.ts')!.length).toBeGreaterThan(15)
    expect(helperUsers('tests/helpers/fixturesPbr.ts')).toHaveLength(1)
    expect(helperUsers('tests/helpers/perfBudget.ts')).toEqual([])
    expect(run('tests/helpers/perfBudget.ts')).toMatchObject({ mode: 'changed-only', package: false, e2e: { mode: 'none' } })
    expect(select({ changes: [{ status: 'D', file: 'tests/helpers/perfBudget.ts' }], map }).mode).toBe('full')
  })

  it('keeps GitHub running everything for what it did before', () => {
    for (const file of ['.github/workflows/build.yml', 'electron/main.ts', 'src/storage/local.ts', 'tests/helpers/perfBudget.ts', 'tests/e2e/areas.json']) {
      expect(select({ changes: [{ status: 'M', file }], map, oldMap: map, ci: true }).mode, file).toBe('full')
    }
  })

  const changed = (files: string[], oldMap: typeof map | null) => select({ changes: files.map((file) => ({ status: 'M', file })), map, oldMap })

  it.each(['electron/main.ts', 'src/storage/local.ts', 'tests/helpers/perfBudget.ts', '.github/workflows/build.yml', 'tests/e2e/areas.json'])(
    'keeps the full run on GitHub for %s when the same change takes it off ciRunAll',
    (file) => {
      const pr = { ...map, ciRunAll: [] as string[] }
      const changes = [file, 'tests/e2e/areas.json'].map((f) => ({ status: 'M', file: f }))
      expect(select({ changes, map: pr, oldMap: map, ci: true }).mode).toBe('full')
    },
  )

  it.each(['electron/main.ts', 'src/storage/local.ts', 'tests/helpers/perfBudget.ts', '.github/workflows/build.yml'])(
    'keeps the full run on GitHub for a change of only %s when just the earlier map lists it',
    (file) => {
      const pr = { ...map, ciRunAll: [] as string[] }
      const changes = [{ status: 'M', file }]
      expect(select({ changes, map: pr, oldMap: map, ci: true }).mode).toBe('full')
      // Without the earlier map nothing would hold it.
      expect(select({ changes, map: pr, oldMap: pr, ci: true }).mode).toBe('changed-only')
    },
  )

  it('holds over two pushes: the first takes a path off the list, the second changes it', () => {
    // Push A took electron/** off ciRunAll (its own run was full and passed), so A is push B's baseline.
    const afterA = { ...map, ciRunAll: map.ciRunAll.filter((g: string) => g !== 'electron/**') }
    const pushB = { changes: [{ status: 'M', file: 'electron/main.ts' }], map: afterA, oldMap: afterA, ci: true }
    expect(select(pushB).mode).toBe('changed-only')
    expect(select({ ...pushB, targetMap: map }).mode).toBe('full')
    // A target whose map had the path on its run-everything list counts the same.
    const older = { ...map, ciRunAll: [] as string[], runAll: [...map.runAll, 'electron/**'] }
    expect(select({ ...pushB, targetMap: older }).mode).toBe('full')
    // Locally the target's lists are not asked.
    expect(select({ ...pushB, targetMap: map, ci: false }).mode).toBe('changed-only')
  })

  it('asks the target branch for a pull request and for a push to another branch, not on main or a tag', () => {
    expect(targetBranch({ GITHUB_BASE_REF: 'main', GITHUB_HEAD_REF: 'main', GITHUB_REF_NAME: '7/merge' })).toBe('main')
    expect(targetBranch({ GITHUB_BASE_REF: 'release', GITHUB_HEAD_REF: 'feature' })).toBe('release')
    expect(targetBranch({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'feature' })).toBe('main')
    expect(targetBranch({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' })).toBeNull()
    expect(targetBranch({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.0.0' })).toBeNull()
  })

  it("reads the target's map where the branch left it, and says why when it cannot", () => {
    const asked: string[][] = []
    const found = targetMapAt('main', (args: string[]) => (asked.push(args), 'abc\n'), (sha: string) => (sha === 'abc' ? map : null))
    expect(asked).toEqual([['merge-base', 'origin/main', 'HEAD']])
    expect(found).toEqual({ map })
    expect(targetMapAt('main', () => null, () => map).why).toMatch(/cannot be read/)
    expect(targetMapAt('main', () => 'abc', () => null).why).toMatch(/cannot be read/)
  })

  it('runs everything for a path the earlier map did not know, whatever the new map says', () => {
    const pr = { ...map, areas: [...map.areas, { paths: ['brand-new-root-file.toml'], specs: ['git'] }] }
    const changes = ['brand-new-root-file.toml', 'tests/e2e/areas.json'].map((file) => ({ status: 'M', file }))
    expect(select({ changes, map: pr, oldMap: map }).mode).toBe('full')
    // A file the change ADDS did not exist at the baseline: the current map alone judges it.
    const added = changes.map((c) => ({ ...c, status: 'A' }))
    expect(select({ changes: added, map: pr, oldMap: map }).mode).toBe('changed-only')
    // A path the earlier map called docs is known.
    expect(select({ changes: [{ status: 'M', file: 'docs/ci.md' }], map, oldMap: map }).mode).toBe('changed-only')
  })

  it('runs only the map tests for a map change, and everything if the earlier map is unreadable', () => {
    const s = changed(['tests/e2e/areas.json'], map)
    expect(s).toMatchObject({ mode: 'changed-only', package: false, e2e: { mode: 'none' } })
    expect(s.unit.files).toContain('tests/int/test-select.int.spec.ts')
    expect(changed(['tests/e2e/areas.json'], null).mode).toBe('full')
  })

  it('cannot drop a spec of a changed file by editing the map in the same change', () => {
    const had = { ...map, areas: [...map.areas, { paths: ['electron/openable.ts'], specs: ['git'] }] }
    expect(changed(['electron/openable.ts', 'tests/e2e/areas.json'], had).e2e.specs).toEqual(['browse-extras', 'git'])
    expect(changed(['electron/openable.ts'], { ...map, runAll: [...map.runAll, 'electron/**'] }).mode).toBe('full')
    // A spec that no longer exists is not asked for.
    const gone = { ...map, areas: [...map.areas, { paths: ['electron/openable.ts'], specs: ['deleted-spec'] }] }
    expect(changed(['electron/openable.ts'], gone).e2e.specs).toEqual(['browse-extras'])
  })

  it('has a unitAlways rule for every source or workflow file a unit test reads as text', () => {
    // "vitest related" follows imports only. A new read of this kind needs a rule.
    const missing: string[] = []
    for (const test of fs.readdirSync('tests/int').filter((f) => f.endsWith('.int.spec.ts'))) {
      const text = fs.readFileSync(`tests/int/${test}`, 'utf8')
      for (const m of text.matchAll(/readFile(?:Sync)?\(\s*(?:path\.resolve\(\s*)?['"]((?:src|electron|\.github)\/[^'"$]+\.[a-z]+)['"]/g)) {
        const picked = run(m[1]!)
        const files: string[] = picked.unit.files
        if (picked.unit.mode !== 'all' && !files.includes(`tests/int/${test}`)) missing.push(`${test} reads ${m[1]}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('runs the lock tests, which read the gate as text, for a change to the gate or the lock', () => {
    for (const file of ['scripts/gate.mjs', 'scripts/gate-lock.mjs']) {
      expect(run(file).unit.files, file).toContain('tests/int/gate-lock.int.spec.ts')
    }
  })

  it('names only unit tests that exist', () => {
    for (const rule of map.unitAlways) for (const t of rule.tests) expect(fs.existsSync(t), t).toBe(true)
  })
})

describe('the shared baseline', () => {
  const distances: Record<string, number | null> = { old: 9, near: 2, elsewhere: null }
  it('takes the recorded pass closest to HEAD, from any worktree, and none outside this history', () => {
    expect(nearestPass(['old', 'elsewhere', 'near', 'near'], (s: string) => distances[s]!)).toBe('near')
    expect(nearestPass(['elsewhere'], (s: string) => distances[s]!)).toBeNull()
    expect(nearestPass([], () => 0)).toBeNull()
  })

  it("ignores crash dumps and graphify's cache, and names the untracked files that block a recording", () => {
    // git's own answer. The selector and the clean-tree check list untracked files with --exclude-standard.
    const ignored = (file: string) => spawnSync('git', ['check-ignore', '--no-index', '-q', file]).status
    for (const file of ['bash.exe.stackdump', 'graphify-out/cache/graph.json']) expect(ignored(file), file).toBe(0)
    expect(ignored('notes.txt')).toBe(1)
    expect(fs.readFileSync('scripts/test-select.mjs', 'utf8')).toContain("['ls-files', '--others', '--exclude-standard', '-z']")
    expect(dirtyReason((args: string[]) => (args[0] === 'status' ? '' : 'notes.txt\n'))).toContain('(notes.txt)')
  })
})

describe('reusing a package', () => {
  const files: Record<string, string> = { 'src/a.ts': 'one', 'package.json': '{}' }
  const hash = (list: Record<string, string>, installed = '') =>
    inputsHash(() => Object.keys(list).join('\0'), (f: string) => (f in list ? Buffer.from(list[f]!) : installed ? Buffer.from(installed) : null))

  it('changes its hash with any content, any new or removed file, and what is installed', () => {
    const base = hash(files)
    expect(hash({ ...files })).toBe(base)
    expect(hash({ ...files, 'src/a.ts': 'two' })).not.toBe(base)
    expect(hash({ ...files, 'src/b.ts': '' })).not.toBe(base)
    expect(hash({ 'package.json': '{}' })).not.toBe(base)
    expect(hash(files, 'installed')).not.toBe(base)
    expect(inputsHash(() => null)).toBeNull()
  })

  it('counts the files the notices are built from', () => {
    expect(SOURCES).toEqual(expect.arrayContaining(['src', 'electron', 'scripts', 'package-lock.json', '.github/lgpl-sources.json']))
  })

  it('reports the time of each step and their total', () => {
    expect(timingReport([{ label: 'a', ms: 1500 }, { label: 'b', ms: 500 }])).toBe('      1.5 s  a\n      0.5 s  b\n      2.0 s  all steps')
  })
})

describe('what a reused package must match', () => {
  const ids = { release: 'release/1', packaged: 'build-a', standalone: 'build-a' }
  const record = { inputs: 's1', buildId: 'build-a' }

  it('reuses only the very build the gate made from these inputs', () => {
    expect(reuseVerdict({ record, inputs: 's1', ids })).toBeNull()
    expect(reuseVerdict({ record, inputs: 's2', ids })).toMatch(/changed since/)
    expect(reuseVerdict({ record: null, inputs: 's1', ids })).toMatch(/not built by the gate/)
    expect(reuseVerdict({ record, inputs: null, ids })).not.toBeNull()
    expect(reuseVerdict({ record, inputs: 's1', ids: { ...ids, standalone: 'build-b' } })).toMatch(/rebuilt/)
    expect(reuseVerdict({ record, inputs: 's1', ids: { ...ids, packaged: null } })).toMatch(/gone/)
  })

  it('refuses a package built by hand from other sources after the gate, even with the sources put back', () => {
    // The gate built s1; package:dir then ran by hand at s2 (build-b); the sources went back to s1.
    const byHand = { release: 'release/2', packaged: 'build-b', standalone: 'build-b' }
    expect(reuseVerdict({ record, inputs: 's1', ids: byHand })).toMatch(/not the one the gate built/)
    expect(describesPackage(record, 's1', 'build-b')).toBe(false)
  })

  // No process is started: the real builder is never reached from a test.
  it("package:dir removes the gate's note before it builds anything, and a failed build names no package", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-pkgdir-'))
    const note = path.join(root, 'release', 'latest.inputs')
    try {
      fs.mkdirSync(path.join(root, 'release'))
      fs.writeFileSync(note, JSON.stringify(record))
      let noteWhileBuilding = true
      const status = packageDir({ root, run: () => ((noteWhileBuilding = fs.existsSync(note)), 7) })
      expect(status).toBe(7)
      expect(noteWhileBuilding).toBe(false)
      expect(fs.existsSync(note)).toBe(false)
      expect(fs.existsSync(path.join(root, 'release', 'latest.txt'))).toBe(false)
      expect(packageDir({ root, run: () => 0 })).toBe(0)
      expect(fs.readFileSync(path.join(root, 'release', 'latest.txt'), 'utf8')).toMatch(/release[\\/]\d{14}$/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  const OUT = path.join('release', '20260101000000')
  const cli = path.resolve('node_modules', 'electron-builder', 'cli.js')

  it('hands node the installed electron-builder with exactly these arguments, through no shell and no npx', () => {
    const calls: unknown[][] = []
    const status = runBuilder(OUT, ((...call: unknown[]) => (calls.push(call), { status: 3 })) as never)
    expect(status).toBe(3)
    expect(calls).toEqual([
      [process.execPath, [expect.any(String), '--dir', '--publish', 'never', `-c.directories.output=${OUT}`], { stdio: 'inherit' }],
    ])
    expect(fs.realpathSync(builderCommand(OUT).args[0]!)).toBe(fs.realpathSync(cli))
  })

  it("passes electron-builder's own strict parser, with publish and the output folder as meant", async () => {
    // The parser and options its command line uses (out/cli/cli.js), without building anything.
    const { createYargs, configureBuildCommand } = await import('electron-builder/out/builder')
    const parse = (args: string[]) =>
      createYargs()
        .command(['build', '*'], 'Build', configureBuildCommand)
        .strict()
        .exitProcess(false)
        .fail((message: string, error: Error) => {
          throw error ?? new Error(message)
        })
        .parse(args) as unknown as Record<string, unknown>
    const parsed = parse(builderCommand(OUT).args.slice(1))
    expect(parsed.publish).toBe('never')
    expect(parsed.dir).toBe(true)
    expect(JSON.stringify([parsed.c, parsed.config])).toContain(JSON.stringify({ directories: { output: OUT } }))
    // The failure this replaces: "--publish" lost on the way, leaving a stray "never".
    expect(() => parse(['--dir', 'never'])).toThrow(/never/)
  })
})

describe('sharing a pass between worktrees', () => {
  const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gg-env-'))
  const write = (dir: string, name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }

  it('changes with the installed packages, .env and the real assets the tests are pointed at', () => {
    const dir = folder()
    const assets = folder()
    try {
      expect(environmentHash(dir, {})).toBeNull()
      write(dir, 'node_modules/.package-lock.json', '{"a":1}')
      const base = environmentHash(dir, {})
      expect(environmentHash(dir, { UNRELATED: 'x', GG_KEEP_TMP: '1' })).toBe(base)
      write(dir, 'node_modules/.package-lock.json', '{"a":2}')
      const other = environmentHash(dir, {})
      expect(other).not.toBe(base)
      write(dir, '.env', 'X=1')
      expect(environmentHash(dir, {})).not.toBe(other)
      const pointed = environmentHash(dir, { GG_SAMPLES_DIR: assets })
      expect(pointed).not.toBe(environmentHash(dir, {}))
      write(assets, 'model.obj', 'v 0 0 0')
      expect(environmentHash(dir, { GG_SAMPLES_DIR: assets })).not.toBe(pointed)
    } finally {
      for (const d of [dir, assets]) fs.rmSync(d, { recursive: true, force: true })
    }
  })

  const withDirs = (body: (dir: string, assets: string) => void) => {
    const dir = folder()
    const assets = folder()
    try {
      write(dir, 'node_modules/.package-lock.json', '{}')
      body(dir, assets)
    } finally {
      for (const d of [dir, assets]) fs.rmSync(d, { recursive: true, force: true })
    }
  }

  it('covers the folders that .env names, not only those set outside', () => {
    withDirs((dir, assets) => {
      write(dir, '.env', `# real assets\nGG_REAL_GODOT="${assets.split(path.sep).join('/')}"\n`)
      const before = environmentHash(dir, {})
      write(assets, 'a.tscn', 'x')
      expect(environmentHash(dir, {})).not.toBe(before)
    })
  })

  it('follows a linked folder or junction, and ends on a link back to its parent', () => {
    withDirs((dir, assets) => {
      const outside = folder()
      const links = ['linked', 'loop'].map((name) => path.join(assets, name))
      try {
        // A junction needs no special rights on Windows; elsewhere this makes a folder link.
        fs.symlinkSync(outside, links[0]!, 'junction')
        fs.symlinkSync(assets, links[1]!, 'junction')
        const env = { GG_SAMPLES_DIR: assets }
        const before = environmentHash(dir, env)
        expect(before).not.toBeNull()
        write(outside, 'model.obj', 'v 0 0 0')
        expect(environmentHash(dir, env)).not.toBe(before)
        // A link to nowhere cannot be read.
        fs.rmSync(outside, { recursive: true, force: true })
        expect(environmentHash(dir, env)).toBeNull()
      } finally {
        // The links go first, so that no removal walks through one.
        for (const link of links) if (fs.lstatSync(link, { throwIfNoEntry: false })) fs.unlinkSync(link)
        fs.rmSync(outside, { recursive: true, force: true })
      }
    })
  })

  it.each(['EPERM', 'ENOENT', 'EACCES', 'EBUSY'])('shares nothing, and does not throw, when the walk hits %s', (code) => {
    withDirs((dir, assets) => {
      write(assets, 'sub/a.obj', 'x')
      const failing = {
        ...fs,
        readdirSync: (p: string, o: { withFileTypes: true }) => {
          if (p.endsWith('sub')) throw Object.assign(new Error(code), { code })
          return fs.readdirSync(p, o)
        },
      }
      expect(environmentHash(dir, { GG_SAMPLES_DIR: assets }, failing as never)).toBeNull()
    })
  })

  it('takes a variable that names no folder as just its value', () => {
    withDirs((dir, assets) => {
      expect(environmentHash(dir, { GG_SAMPLES_DIR: path.join(assets, 'not-there') })).not.toBeNull()
      expect(environmentHash(dir, { GG_REAL_CONCURRENCY: '2' })).not.toBe(environmentHash(dir, { GG_REAL_CONCURRENCY: '3' }))
    })
  })

  it('accepts only passes recorded with the same packages and inputs', () => {
    const lines = withPass(withPass(['oldformat'], 'aaa', 'env1'), 'bbb', 'env2')
    expect(passesFor(lines, 'env1')).toEqual(['aaa'])
    expect(passesFor(lines, 'env2')).toEqual(['bbb'])
    expect(passesFor(lines, 'env3')).toEqual([])
    expect(passesFor(lines, null)).toEqual([])
    expect(withPass(lines, 'ccc', null)).toEqual(lines)
    // The same commit may hold a pass for each environment, once each.
    const both = withPass(withPass(lines, 'aaa', 'env2'), 'aaa', 'env1')
    expect(passesFor(both, 'env1')).toEqual(['aaa'])
    expect(passesFor(both, 'env2')).toEqual(['bbb', 'aaa'])
  })
})

describe('two e2e workers', () => {
  // The GitHub write specs: main accepts Send only while its window has the system's focus. shell-keys uses the real clipboard,
  // render-idle holds keys that are released when the window loses focus, quake-viewer holds keys too and checks that the
  // pointer is NOT taken (which only means something in the window that has the focus), preview checks pixels and animation frames.
  const alone = ['github-hybrid', 'github-write', 'preview', 'quake-viewer', 'render-idle', 'samples', 'shell-keys', 'top5', 'viewport', 'viewport-reset']

  it('never runs a spec that shares focus, the window, the clipboard, held keys or drawing times with another', () => {
    const named = listSpecs().map((f) => f.split('/').pop())
    for (const name of alone) expect(map.twoWorkers, name).not.toContain(name)
    for (const name of map.twoWorkers) expect(named, name).toContain(`${name}.e2e.spec.ts`)
  })

  it('keeps the parts of the render-idle spec in exactly the same areas and suites, so a change selects all of them', () => {
    const parts = listSpecs().map((f) => f.split('/').pop()!.replace('.e2e.spec.ts', '')).filter((n) => /^render-idle/.test(n)).sort()
    expect(parts).toEqual(['render-idle', 'render-idle-a', 'render-idle-b'])
    const holders = (name: string) => [...map.areas, ...Object.values(map.suites)].filter((a: { specs?: string[] }) => a.specs?.includes(name))
    for (const name of parts) {
      expect(holders(name).length, name).toBeGreaterThan(0)
      expect(holders(name), name).toEqual(holders('render-idle'))
    }
  })

  it('runs every selected spec exactly once: the listed ones two at a time, the rest alone', () => {
    const selected = ['git', 'shell-keys', 'review', 'brand-new', 'render-idle']
    const runs = e2eRuns(selected, map.twoWorkers)
    expect(runs).toEqual([
      { workers: DEFAULT_E2E_WORKERS, specs: ['git', 'review'] },
      { workers: 1, specs: ['shell-keys', 'brand-new', 'render-idle'] },
    ])
    expect(runs.flatMap((r) => r.specs).sort()).toEqual([...selected].sort())
  })

  it('makes one run, one at a time, when there is nothing to share out or one worker is asked for', () => {
    expect(e2eRuns(['git', 'shell-keys'], map.twoWorkers)).toEqual([{ workers: 1, specs: ['git', 'shell-keys'] }])
    expect(e2eRuns(['git', 'review'], map.twoWorkers, 1)).toEqual([{ workers: 1, specs: ['git', 'review'] }])
    expect(e2eRuns(['git', 'review'], map.twoWorkers)).toEqual([{ workers: DEFAULT_E2E_WORKERS, specs: ['git', 'review'] }])
    expect(e2eRuns(['git', 'review'], map.twoWorkers, 4)).toEqual([{ workers: 4, specs: ['git', 'review'] }])
  })

  it('takes the worker count from GG_E2E_WORKERS: 1 to 8, and anything else stops the gate', () => {
    expect(e2eWorkersFrom({})).toBe(DEFAULT_E2E_WORKERS)
    expect(e2eWorkersFrom({ GG_E2E_WORKERS: '' })).toBe(DEFAULT_E2E_WORKERS)
    expect(e2eWorkersFrom({ GG_E2E_WORKERS: '1' })).toBe(1)
    expect(e2eWorkersFrom({ GG_E2E_WORKERS: '8' })).toBe(8)
    for (const bad of ['abc', '0', '9', '-1', '2.5', '3x', 'NaN']) expect(() => e2eWorkersFrom({ GG_E2E_WORKERS: bad }), bad).toThrow(/GG_E2E_WORKERS/)
  })

  it('enables headless E2E for local runs of twoWorkers specs unless opted out or in CI', () => {
    expect(e2eHeadlessEnv({ workers: 4, specs: ['git', 'review'] }, map.twoWorkers, {})).toEqual({ GG_E2E_HEADLESS: '1' })
    expect(e2eHeadlessEnv({ workers: 1, specs: ['git'] }, map.twoWorkers, {})).toEqual({ GG_E2E_HEADLESS: '1' })
    expect(e2eHeadlessEnv({ workers: 1, specs: ['shell-keys'] }, map.twoWorkers, {})).toEqual({})
    expect(e2eHeadlessEnv({ workers: 1, specs: ['git', 'viewport'] }, map.twoWorkers, {})).toEqual({})
    expect(e2eHeadlessEnv({ workers: 4, specs: ['git', 'review'] }, map.twoWorkers, { GG_E2E_HEADLESS: '0' })).toEqual({})
    expect(e2eHeadlessEnv({ workers: 4, specs: ['git', 'review'] }, map.twoWorkers, { CI: 'true' })).toEqual({})
  })
})

describe("the build's type check", () => {
  it('is skipped only when the files are the ones the gate typechecked', () => {
    expect(buildMaySkipTypecheck('aaa', 'aaa')).toBe(true)
    expect(buildMaySkipTypecheck('aaa', 'bbb')).toBe(false)
    // git could not list the files: nothing was shown to be the same.
    expect(buildMaySkipTypecheck(null, null)).toBe(false)
    expect(buildMaySkipTypecheck('aaa', null)).toBe(false)
  })
})

describe('release tags', () => {
  const tagRun = (name: string, event = 'push') => ({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: name, GITHUB_EVENT_NAME: event })
  const lookups = async (plan: { full: boolean; branch: string | null }) => {
    const asked: string[] = []
    const picked = await findBaseline({ ...plan, fetchRuns: async (b: string) => (asked.push(b), []), isUsable: () => true })
    return { asked, base: picked.base }
  }

  it.each(['v1.0.0', 'v2.0.0', 'v10.0.0', 'v1.0.1', 'v1.1.0', 'v1.1.1', 'v1.12.3'])('treats a pushed %s as a release that runs everything, with no baseline lookup', async (name) => {
    const plan = refPlan(tagRun(name))
    expect(plan).toEqual({ branch: null, full: true, release: true })
    expect(await lookups(plan)).toEqual({ asked: [], base: null })
    expect(select({ changes: [], map, full: plan.full }).mode).toBe('full')
  })

  it.each(['v1.2.0.0', 'v1.0.0-rc.0.0', 'v1.0.1-rc.1', 'v1.01.0', 'v1.0.01', 'v0.0.0', 'v0.1.0', 'vnext.0.0'])('runs everything for the tag %s, but it is no release', (name) => {
    expect(refPlan(tagRun(name))).toEqual({ branch: null, full: true, release: false })
  })

  it('does not call a manual run on a release tag a release', () => {
    expect(refPlan(tagRun('v1.0.0', 'workflow_dispatch')).release).toBe(false)
  })

  it('looks nothing up without a branch, even if a full run was not asked for', async () => {
    expect(await lookups({ full: false, branch: null })).toEqual({ asked: [], base: null })
  })

  it('keeps a branch push changed-only, even for a branch named like a version', async () => {
    const plan = refPlan({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'v1.0.0', GITHUB_EVENT_NAME: 'push' })
    expect(plan).toEqual({ branch: 'v1.0.0', full: false, release: false })
    expect((await lookups(plan)).asked).toEqual(['v1.0.0', 'main'])
  })

  it('runs the whole e2e suite only for a release or a manual full_e2e, and blocks only a release', () => {
    const workflow = fs.readFileSync('.github/workflows/build.yml', 'utf8')
    expect(workflow).toContain("tags: ['v*.*.*']")
    expect(workflow).not.toMatch(/schedule|cron|nightly|e2e-selected/)
    const job = workflow.slice(workflow.indexOf('  windows-e2e-full:'), workflow.indexOf('  untested-platforms:'))
    expect(job).toContain("needs.plan.outputs.release == 'true' || (github.event_name == 'workflow_dispatch' && inputs.full_e2e)")
    expect(job).toContain("continue-on-error: ${{ needs.plan.outputs.release != 'true' }}")
  })
})

describe('recording a local pass', () => {
  const ok = { headAtStart: 'a', headAtEnd: 'a', dirtyAtStart: null, dirtyAtEnd: null }
  it('needs the same commit and a clean tree at both ends', () => {
    expect(mayRecord(ok)).toBe(true)
    expect(mayRecord({ ...ok, dirtyAtStart: 'dirty' })).toBe(false)
    expect(mayRecord({ ...ok, dirtyAtEnd: 'dirty' })).toBe(false)
    expect(mayRecord({ ...ok, headAtEnd: 'b' })).toBe(false)
  })

  it('counts any untracked file, under tests/ too, and a git failure, as dirty', () => {
    const fake = (status: string | null, untracked: string | null) => (args: string[]) => (args[0] === 'status' ? status : untracked)
    expect(dirtyReason(fake('', ''))).toBeNull()
    expect(dirtyReason(fake(' M a.ts\n', ''))).toMatch(/tracked/)
    expect(dirtyReason(fake('', 'tests/int/new.int.spec.ts\n'))).toMatch(/untracked/)
    expect(dirtyReason(fake(null, ''))).not.toBeNull()
    const asked: string[][] = []
    dirtyReason((args: string[]) => (asked.push(args), ''))
    // The whole tree is listed, not a few folders.
    // Both lists leave out only the notes folder, which the lead keeps uncommitted (the morning report).
    expect(asked[0]!.slice(asked[0]!.indexOf('--') + 1)).toEqual(['.', ':(exclude).claude'])
    expect(asked[1]!.slice(asked[1]!.indexOf('--') + 1)).toEqual(['.', ':(exclude).claude'])
  })
})

describe('the local gate status text', () => {
  it('says what ran and from which commit, within 140 characters', () => {
    const ran = { unit: true, e2e: false, package: false }
    const text = describeStatus({ mode: 'changed-only', base: 'abc1234def', ran }, parseCounts('      Tests  12 passed (12)\n', ran)!)
    expect(text).toBe('changed-only since abc1234: 12 unit passed, e2e not needed')
    const full = describeStatus({ mode: 'full', base: null, ran: { unit: true, e2e: true, package: true } }, { unit: 1560, e2e: 164 })
    expect(full).toBe('full: 1560 unit passed, 164 e2e passed, packaged')
    expect(full.length).toBeLessThanOrEqual(140)
  })
  it('gives no counts when a part that ran has no readable total', () => {
    expect(parseCounts('      Tests  3 passed (3)\n', { unit: true, e2e: true })).toBeNull()
  })
})
