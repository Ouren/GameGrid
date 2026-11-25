import fs from 'fs'
import { describe, expect, it } from 'vitest'

import { describeStatus, parseCounts } from '../../scripts/post-local-status.mjs'
import { checkMap, globToRegExp, listSpecs, loadMap, pickBaseline, select } from '../../scripts/test-select.mjs'

const map = loadMap()
const run = (...files: string[]) => select({ changes: files.map((file) => ({ status: 'M', file })), map })

describe('the e2e area map', () => {
  it('names every spec on disk, and only specs that exist', () => {
    expect(checkMap(map, listSpecs())).toEqual([])
  })

  it('reports a spec that no area names, and a name with no file', () => {
    const problems = checkMap(map, [...listSpecs().filter((f) => !f.includes('/git.')), 'tests/e2e/new-thing.e2e.spec.ts'])
    expect(problems.join('\n')).toMatch(/"new-thing" is in no area/)
    expect(problems.join('\n')).toMatch(/names "git"/)
  })

  it('treats brackets and parentheses in paths literally', () => {
    expect(globToRegExp('src/app/(frontend)/files/*/raw/**').test('src/app/(frontend)/files/[id]/raw/route.ts')).toBe(true)
    expect(run('src/app/(frontend)/files/[id]/page.tsx').mode).toBe('changed-only')
    expect(run('src/app/(frontend)/tasks/[id]/page.tsx').e2e.specs).toEqual(['tasks-t1'])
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
    expect(s.e2e.specs).toEqual(['review', 'tasks-t1', 'v1-complete'])
    expect(s.unit.files).toEqual(['src/tasks/actions.ts'])
    expect(s.package).toBe(true)
  })

  it.each([
    'package.json', 'package-lock.json', 'tsconfig.json', 'next.config.ts', 'playwright.config.ts', 'vitest.config.mts',
    'electron/main.ts', 'src/payload.config.ts', 'src/migrations/index.ts', 'src/storage/local.ts', 'src/proxy.ts',
    'tests/helpers/e2eApp.ts', 'tests/e2e/areas.json', 'vitest.setup.ts',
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

  it('runs nothing extra for workflow files, and lints everything when the lint rules change', () => {
    expect(run('.github/workflows/build.yml')).toMatchObject({ package: false, unit: { mode: 'none' } })
    expect(run('eslint.config.mjs')).toMatchObject({ package: false, lint: { mode: 'all' } })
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
  it('is the newest successful run', () => {
    const runs = [
      { conclusion: 'failure', head_sha: 'c' },
      { conclusion: 'success', head_sha: 'b' },
      { conclusion: 'success', head_sha: 'a' },
    ]
    expect(pickBaseline({ runs, before: 'z', isUsable }).base).toBe('b')
  })
  it('uses the previous commit only when nothing has finished on the branch', () => {
    expect(pickBaseline({ runs: [{ conclusion: 'cancelled', head_sha: 'c' }], before: 'p', isUsable }).base).toBe('p')
    expect(pickBaseline({ runs: [{ conclusion: 'failure', head_sha: 'c' }], before: 'p', isUsable }).base).toBeNull()
    expect(pickBaseline({ runs: [], before: '0000000', isUsable }).base).toBeNull()
  })
  it('ignores a successful commit that is not in this history', () => {
    const runs = [{ conclusion: 'success', head_sha: 'gone' }]
    expect(pickBaseline({ runs, before: undefined, isUsable: () => false }).base).toBeNull()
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
