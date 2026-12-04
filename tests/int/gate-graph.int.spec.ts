/**
 * The gate as a dependency graph (scripts/gate-graph.mjs, built in scripts/gate.mjs): what starts together, what is
 * marked "not run", and that only a graph in which every step passed counts as a pass.
 */
import { describe, expect, it } from 'vitest'

import { checkGraph, describeVerdict, runGraph, verdict } from '../../scripts/gate-graph.mjs'
import { countsFromLogs, gateNodes, timingReport } from '../../scripts/gate.mjs'

type Node = { id: string; needs?: string[]; after?: string[]; run: () => Promise<unknown> }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
type Outcome = { status: 'passed' | 'failed' | 'not run'; ms: number; reason: string | null }
const passed: Outcome = { status: 'passed', ms: 1, reason: null }
const outcomes = (entries: [string, Outcome][]) => new Map<string, Outcome>(entries)

/** Nodes that record when they start and end, so that overlap and order can be read back. */
function recorder() {
  const events: string[] = []
  let live = 0
  let most = 0
  const node = (id: string, opts: { needs?: string[]; after?: string[]; fail?: boolean; ms?: number } = {}): Node => ({
    id,
    needs: opts.needs,
    after: opts.after,
    run: async () => {
      events.push(`start ${id}`)
      live++
      most = Math.max(most, live)
      await wait(opts.ms ?? 5)
      live--
      events.push(`end ${id}`)
      if (opts.fail) throw new Error(`${id} broke`)
    },
  })
  return { events, node, most: () => most, live: () => live }
}

describe('running the graph', () => {
  it('starts steps that need nothing from each other together, and a step only after what it needs', async () => {
    const r = recorder()
    const nodes = [r.node('a', { ms: 30 }), r.node('b', { ms: 30 }), r.node('c', { needs: ['a', 'b'] })]
    const out = await runGraph(nodes)
    expect(r.most()).toBe(2)
    expect(r.events.indexOf('start c')).toBeGreaterThan(Math.max(r.events.indexOf('end a'), r.events.indexOf('end b')))
    expect([...out.values()].map((o) => o.status).sort()).toEqual(['passed', 'passed', 'passed'])
    expect(verdict(nodes, out).ok).toBe(true)
  })

  it('marks only what needs a failed step as "not run: needs X", and still runs the rest', async () => {
    const r = recorder()
    const nodes = [
      r.node('typecheck', { fail: true }),
      r.node('build', { needs: ['typecheck'] }),
      r.node('unit', { needs: ['build'] }),
      r.node('lint'),
      r.node('secrets'),
    ]
    const out = await runGraph(nodes)
    expect(out.get('typecheck')).toMatchObject({ status: 'failed', reason: 'typecheck broke' })
    expect(out.get('build')).toMatchObject({ status: 'not run', reason: 'needs typecheck' })
    // A step behind a step that did not run names that step.
    expect(out.get('unit')).toMatchObject({ status: 'not run', reason: 'needs build' })
    expect(out.get('lint')?.status).toBe('passed')
    expect(out.get('secrets')?.status).toBe('passed')
    expect(r.events).not.toContain('start build')
    const v = verdict(nodes, out)
    expect(v.ok).toBe(false)
    expect(describeVerdict(v)).toBe('failed: typecheck; not run: build (needs typecheck), unit (needs build)')
  })

  it('names every failure, not only the first', async () => {
    const r = recorder()
    const nodes = [r.node('lint', { fail: true }), r.node('unit', { fail: true, ms: 20 }), r.node('smoke', { needs: ['unit'] })]
    const v = verdict(nodes, await runGraph(nodes))
    expect(v.failed.map((f) => f.id)).toEqual(['lint', 'unit'])
    expect(v.notRun).toEqual([{ id: 'smoke', reason: 'needs unit' }])
  })

  it('never counts a step that did not run, or was never scheduled, as a pass', () => {
    const nodes = [{ id: 'a', run: async () => undefined }, { id: 'b', run: async () => undefined }]
    expect(verdict(nodes, outcomes([['a', passed]])).ok).toBe(false)
    expect(verdict(nodes, outcomes([['a', passed], ['b', { status: 'not run', ms: 0, reason: 'needs a' }]])).ok).toBe(false)
    expect(verdict(nodes, outcomes([['a', passed], ['b', passed]])).ok).toBe(true)
  })

  it('waits for a step marked "after" however it ended, so the one-at-a-time run still happens after a failure', async () => {
    const r = recorder()
    const nodes = [r.node('parallel', { fail: true, ms: 20 }), r.node('lint', { ms: 40 }), r.node('alone', { after: ['parallel', 'lint'] })]
    const out = await runGraph(nodes)
    expect(out.get('alone')?.status).toBe('passed')
    // Nothing else was running beside it.
    expect(r.events.indexOf('start alone')).toBeGreaterThan(Math.max(r.events.indexOf('end parallel'), r.events.indexOf('end lint')))
  })

  it('still runs a step that only follows one that did not run, and does not mark it', async () => {
    const r = recorder()
    const nodes = [r.node('a', { fail: true }), r.node('b', { needs: ['a'] }), r.node('c', { after: ['b'] })]
    const out = await runGraph(nodes)
    expect(out.get('b')?.status).toBe('not run')
    expect(out.get('c')?.status).toBe('passed')
  })

  it('in serial mode runs the list in order, one at a time, and stops at the first failure', async () => {
    const r = recorder()
    // The old order: unit before the build, although the graph says unit needs the build.
    const nodes = [r.node('typecheck'), r.node('unit', { needs: ['build'] }), r.node('build', { needs: ['typecheck'], fail: true }), r.node('smoke', { needs: ['build'] }), r.node('e2e')]
    const out = await runGraph(nodes, { serial: true })
    expect(r.most()).toBe(1)
    expect(r.events.filter((e) => e.startsWith('start'))).toEqual(['start typecheck', 'start unit', 'start build'])
    expect(out.get('smoke')).toMatchObject({ status: 'not run', reason: 'stopped after build' })
    expect(out.get('e2e')).toMatchObject({ status: 'not run', reason: 'stopped after build' })
  })

  it('starts nothing more once the run was interrupted, and leaves no step running when it ends', async () => {
    const r = recorder()
    let stop = false
    const first = r.node('a', { ms: 30 })
    const nodes = [{ ...first, run: async () => ((stop = true), first.run()) }, r.node('b', { needs: ['a'] })]
    const out = await runGraph(nodes, { stop: () => stop })
    expect(out.get('a')?.status).toBe('passed')
    expect(out.get('b')).toMatchObject({ status: 'not run', reason: 'interrupted' })
    expect(r.live()).toBe(0)
  })

  it('has settled every step when a failed lane ends the run: none is left running', async () => {
    const r = recorder()
    const nodes = [r.node('fast', { fail: true, ms: 1 }), r.node('slow', { ms: 60 }), r.node('after', { needs: ['fast'] })]
    await runGraph(nodes)
    expect(r.live()).toBe(0)
    expect(r.events).toContain('end slow')
  })

  it('refuses a graph that could never finish', () => {
    const run = async () => undefined
    expect(() => checkGraph([{ id: 'a', run }, { id: 'a', run }])).toThrow(/twice/)
    expect(() => checkGraph([{ id: 'a', needs: ['zzz'], run }])).toThrow(/not a step/)
    expect(() => checkGraph([{ id: 'a', needs: ['b'], run }, { id: 'b', needs: ['a'], run }])).toThrow(/cycle/)
    expect(() => checkGraph([{ id: 'a', after: ['b'], run }, { id: 'b', needs: ['a'], run }])).toThrow(/cycle/)
  })
})

describe("the gate's own steps", () => {
  const sel = (over: Record<string, unknown> = {}) => ({
    mode: 'full',
    package: true,
    lint: { mode: 'all', files: [] },
    unit: { mode: 'all', files: [] },
    e2e: { mode: 'selected', specs: ['git', 'review', 'viewport', 'shell-keys'] },
    ...over,
  })
  const byId = (nodes: Node[]) => new Map(nodes.map((n) => [n.id, n]))

  it('lists a graph that can finish, in the old order', () => {
    const nodes = gateNodes(sel()) as Node[]
    checkGraph(nodes)
    expect(nodes.map((n) => n.id)).toEqual(['secrets', 'typegen', 'typecheck', 'lint', 'no-code-parsing', 'fs-boundary', 'asset-licenses', 'unit', 'build', 'package', 'licenses', 'smoke', 'e2e-parallel', 'e2e-alone'])
  })

  it('starts the build only after the typecheck, and the unit tests only after the build', () => {
    const nodes = byId(gateNodes(sel()) as Node[])
    expect(nodes.get('build')?.needs).toEqual(['typecheck'])
    expect(nodes.get('unit')?.needs).toEqual(['build'])
    expect(nodes.get('licenses')?.needs).toEqual(['package'])
    expect(nodes.get('smoke')?.needs).toEqual(['package'])
  })

  it('runs the e2e parallel group after the package, its smoke check and the unit tests, and the one-at-a-time run after everything', () => {
    const nodes = gateNodes(sel()) as Node[]
    const map = byId(nodes)
    expect(map.get('e2e-parallel')?.needs).toEqual(['unit', 'smoke'])
    const alone = map.get('e2e-alone')!
    expect(alone.needs).toEqual(['unit', 'smoke'])
    expect([...(alone.after ?? [])].sort()).toEqual(nodes.map((n) => n.id).filter((id) => id !== 'e2e-alone').sort())
  })

  it('has no package steps without a package, and then the unit tests need nothing', () => {
    const nodes = byId(gateNodes(sel({ package: false })) as Node[])
    for (const id of ['build', 'package', 'licenses', 'smoke']) expect(nodes.has(id)).toBe(false)
    expect(nodes.get('unit')?.needs).toEqual([])
    expect(nodes.get('e2e-parallel')?.needs).toEqual(['unit'])
  })

  it('keeps a lone e2e run away from every other step', () => {
    const nodes = byId(gateNodes(sel({ e2e: { mode: 'selected', specs: ['shell-keys', 'github-write'] } })) as Node[])
    expect(nodes.has('e2e-parallel')).toBe(false)
    expect(nodes.get('e2e-alone')?.after?.length).toBeGreaterThan(5)
  })

  it('makes a failing step of an empty e2e selection, never a pass', async () => {
    const nodes = gateNodes(sel({ e2e: { mode: 'selected', specs: [] } })) as Node[]
    await expect(byId(nodes).get('e2e')!.run()).rejects.toThrow(/no spec was named/)
  })
})

describe('counts and times of a graph run', () => {
  const logs = (m: Record<string, string>) => (id: string) => m[id] ?? ''

  it('adds the Playwright runs and reads the last vitest total, whatever order the blocks were printed in', () => {
    const counts = countsFromLogs(
      { unit: { mode: 'all' }, e2e: { mode: 'all' } },
      logs({
        unit: '      Tests  1 passed (1)\n      Tests  4266 passed (4266)\n',
        'e2e-parallel': '  120 passed (3.1m)\n',
        'e2e-alone': '  34 passed (2.9m)\n',
      }),
    )
    expect(counts).toEqual({ unit: 4266, e2e: 154 })
  })

  it('gives nothing when a part that ran has no readable total, and null for parts that did not run', () => {
    expect(countsFromLogs({ unit: { mode: 'all' }, e2e: { mode: 'none' } }, logs({ unit: 'no totals here' }))).toBeNull()
    expect(countsFromLogs({ unit: { mode: 'none' }, e2e: { mode: 'all' } }, logs({ 'e2e-parallel': '  5 passed (1.0m)\n', 'e2e-alone': 'crashed' }))).toBeNull()
    expect(countsFromLogs({ unit: { mode: 'none' }, e2e: { mode: 'none' } }, logs({}))).toEqual({ unit: null, e2e: null })
    expect(countsFromLogs({ unit: { mode: 'related' }, e2e: { mode: 'none' } }, logs({ unit: 'No test files found, exiting with code 0' }))).toEqual({ unit: 0, e2e: null })
  })

  it('reports the run itself next to the sum of the steps, which is more than it when steps overlap', () => {
    const text = timingReport([{ label: 'a', ms: 1000 }, { label: 'b', ms: 1000 }], 1200)
    expect(text).toBe('      1.0 s  a\n      1.0 s  b\n      2.0 s  all steps added up\n      1.2 s  the run itself, start to end')
  })
})
