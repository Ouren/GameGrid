import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { dirtyReason, mayRecord } from '../../scripts/gate.mjs'
import { describeStatus, parseCounts } from '../../scripts/post-local-status.mjs'
import { checkMap, findBaseline, globToRegExp, listSpecs, loadMap, pickBaseline, refPlan, runsPath, select } from '../../scripts/test-select.mjs'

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
    expect(s.e2e.specs).toEqual(['review', 'tasks-github', 'tasks-t1', 'v1-complete'])
    expect(s.unit.files).toEqual(['src/tasks/actions.ts'])
    expect(s.package).toBe(true)
  })

  it.each([
    'package.json', 'package-lock.json', 'tsconfig.json', 'next.config.ts', 'playwright.config.ts', 'vitest.config.mts',
    'electron/main.ts', 'src/payload.config.ts', 'src/migrations/index.ts', 'src/storage/local.ts', 'src/proxy.ts',
    'tests/helpers/e2eApp.ts', 'tests/e2e/areas.json', 'vitest.setup.ts',
    '.github/workflows/build.yml', '.github/actions/setup/action.yml',
  ])('runs everything when %s changes', (file) => {
    expect(run(file, 'docs/ci.md')).toMatchObject({ mode: 'full', unit: { mode: 'all' }, e2e: { mode: 'all' }, package: true, lint: { mode: 'all' } })
  })

  it.each(['src/lib/anything.ts', 'src/components/app/AppFrame.tsx', 'src/components/brand-new/Thing.tsx', 'src/runtime/index.ts'])(
    'runs every e2e spec, but only related unit tests, for shared code such as %s',
    (file) => {
      expect(run(file)).toMatchObject({ mode: 'changed-only', e2e: { mode: 'all' }, unit: { mode: 'related', files: [file] }, package: true })
    },
  )

  it.each(['tests/e2e/notes.txt', 'brand-new-root-file.toml'])('runs everything for %s, a path nothing knows', (file) => {
    expect(run(file).mode).toBe('full')
  })

  it('lints everything when the lint rules change', () => {
    expect(run('eslint.config.mjs')).toMatchObject({ package: false, lint: { mode: 'all' } })
  })

  it.each([
    'src/payload-types.ts', 'src/app/(payload)/admin/[[...segments]]/page.tsx', 'src/app/(payload)/api/graphql/route.ts',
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

describe('release tags', () => {
  const tagRun = (name: string, event = 'push') => ({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: name, GITHUB_EVENT_NAME: event })
  const lookups = async (plan: { full: boolean; branch: string | null }) => {
    const asked: string[] = []
    const picked = await findBaseline({ ...plan, fetchRuns: async (b: string) => (asked.push(b), []), isUsable: () => true })
    return { asked, base: picked.base }
  }

  it.each(['v1.0.0', 'v2.0.0', 'v10.0.0'])('treats a pushed %s as a release that runs everything, with no baseline lookup', async (name) => {
    const plan = refPlan(tagRun(name))
    expect(plan).toEqual({ branch: null, full: true, release: true })
    expect(await lookups(plan)).toEqual({ asked: [], base: null })
    expect(select({ changes: [], map, full: plan.full }).mode).toBe('full')
  })

  it.each(['v1.1.0', 'v1.0.1', 'v1.2.0.0', 'v1.0.0-rc.0.0', 'v0.0.0', 'vnext.0.0'])('runs everything for the tag %s, but it is no release', (name) => {
    expect(refPlan(tagRun(name))).toEqual({ branch: null, full: true, release: false })
  })

  it('does not call a manual run on a major tag a release', () => {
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
    expect(workflow).toContain("tags: ['v*.0.0']")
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
