/**
 * Contract §8 budget: a filter plus highlights over 50,000 files in under 1.5 s in total. The
 * library is the same synthetic one the filter scale test uses (tests/helpers/scaleLibrary.ts).
 */
import fs from 'fs'
import path from 'path'
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, fastestOf, tempDb } from '../helpers/reviewFixtures'
import { buildScaleLibrary } from '../helpers/scaleLibrary'
import type { ScaleFile } from '../helpers/scaleLibrary'
import { perfBudget } from '../helpers/perfBudget'

tempDb('gg-highlightscale-')
const N = 50_000
let payload: Payload
let model: typeof import('@/model')
let files: ScaleFile[]

const log = (line: string) => fs.appendFileSync(path.join(process.env.TEMP ?? '.', 'gg-highlightscale.log'), line + '\n')
const G = (mode: 'all' | 'any', ...clauses: [string, string, string][]) =>
  ({ mode, clauses: clauses.map(([field, op, value]) => ({ field, op, value })) }) as import('@/model').FilterGroup
const rule = (id: string, group: import('@/model').FilterGroup, word: string): import('@/model').HighlightRule => ({
  id,
  name: id,
  when: group,
  style: { icon: 'warn', word, color: 'orange' },
})

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
  ;({ files } = await buildScaleLibrary(payload, N))
  expect(files).toHaveLength(N)
}, 600_000)
afterAll(async () => {
  await payload?.destroy?.()
})

describe('filters plus highlights at 50,000 files', () => {
  const filter = () => G('any', ['tag', 'is', 'animated'], ['review', 'is', 'approved'], ['published', 'is-not', 'yes'])
  const builtIns = () => [...model.BUILT_IN_HIGHLIGHT_SUGGESTIONS]

  it('the filter and the four built-in highlights, run one after the other, take under 1.5 s', async () => {
    await model.filterFiles(payload, files.slice(0, 10), filter(), { strategy: 'bulk' }) // warm up
    const { ms: total, result } = await fastestOf(async () => {
      const matched = await model.filterFiles(payload, files, filter())
      const highlights = await model.highlightFiles(payload, matched, builtIns())
      return { matched, highlights }
    }, 3, 1000)
    const { matched, highlights } = result
    log(`filter + 4 highlights = ${total.toFixed(0)} ms over ${N} files (${matched.length} matched, ${highlights.size} highlighted)`)
    expect(matched.length).toBeGreaterThan(0)
    expect(highlights.size).toBeGreaterThan(0)
    expect(total).toBeLessThan(perfBudget(1500))
  }, 120_000)

  it('with the full 20 rules (several fields each), filter plus highlights still takes under 1.5 s', async () => {
    const rules: import('@/model').HighlightRule[] = [
      ...builtIns(),
      ...Array.from({ length: 16 }, (_, i) =>
        rule(`extra-${i}`, G(i % 2 ? 'any' : 'all', ['name', 'contains', `f${i}`], ['tag', i % 3 ? 'is' : 'contains', i % 3 ? 'hero' : 'anim'], ['review', 'is-not', 'pending'], ['published', i % 2 ? 'is' : 'is-not', 'yes']), `Rule ${i}`),
      ),
    ]
    expect(rules).toHaveLength(20)
    expect(model.parseHighlightRules(rules)).toHaveLength(20)
    const { ms: total, result } = await fastestOf(async () => {
      const matched = await model.filterFiles(payload, files, filter())
      const highlights = await model.highlightFiles(payload, files, rules) // every file is highlighted, not just the matches
      return { matched, highlights }
    }, 3, 1000)
    const { matched, highlights } = result
    log(`20 rules over ${N} files, whole list: ${total.toFixed(0)} ms (${matched.length} matched, ${highlights.size} highlighted)`)
    expect(total).toBeLessThan(perfBudget(1500))
  }, 120_000)

  it('the pure evaluation of 20 rules over 50,000 files (facts already loaded) is fast', async () => {
    const rules = Array.from({ length: 20 }, (_, i) => rule(`p${i}`, G('all', ['name', 'contains', `zz${i}`], ['tag', 'is', 'animated']), `P${i}`)) // never match: worst case, every rule tried
    const withFacts = files.map((f, i) => ({ ...f, tags: i % 5 === 0 ? ['animated'] : [], review: 'pending' as const, published: 'no' as const }))
    const t = performance.now()
    const out = model.evaluateHighlights(withFacts, rules)
    const ms = performance.now() - t
    log(`evaluateHighlights, 20 never-matching rules x ${N} files, facts loaded: ${ms.toFixed(0)} ms`)
    expect(out.every((h) => h === null)).toBe(true)
    expect(ms).toBeLessThan(perfBudget(1500))
  }, 60_000)

  it('highlights from the database agree with matchesFilter on a sample (one evaluator)', async () => {
    const sample = files.slice(0, 2000)
    const rules = builtIns()
    const got = await model.highlightFiles(payload, sample, rules)
    const facts = await model.loadFilterFacts(payload, sample, { mode: 'any', clauses: rules.flatMap((r) => r.when.clauses) } as import('@/model').FilterGroup, { strategy: 'batched' })
    for (const f of sample) {
      const withFacts = { ...f, ...facts.get(String(f.id)) }
      const expected = rules.find((r) => model.matchesFilter(withFacts, r.when))
      expect(got.get(String(f.id))?.ruleId, `file ${f.id}`).toBe(expected?.id)
    }
  }, 120_000)
})
