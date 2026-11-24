import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, countFinds, mkAsset, mkFile, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-highlights-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Rule = import('@/model').HighlightRule
const rule = (id: string, clauses: [string, string, string][], over: Partial<Rule['style']> = {}, mode: 'all' | 'any' = 'all'): Rule => ({
  id,
  name: `Rule ${id}`,
  when: { mode, clauses: clauses.map(([field, op, value]) => ({ field, op, value })) } as Rule['when'],
  style: { icon: 'warn', word: `W-${id}`, color: 'orange', ...over },
})
const file = (id: number, over: Record<string, unknown> = {}) => ({ id, name: `f${id}.glb`, relPath: `d/f${id}.glb`, assetType: 'gltf', class: 'asset', status: 'present', sourceId: '1', ...over })

describe('highlightRuleSchema and limits', () => {
  const ok = (r: unknown) => model.highlightRuleSchema.safeParse(r).success
  const good = rule('a', [['name', 'contains', 'x']])

  it('accepts a good rule, including an empty condition group', () => {
    expect(ok(good)).toBe(true)
    expect(ok({ ...good, when: { mode: 'any', clauses: [] } })).toBe(true)
  })
  it('the word is 1 to 24 characters; icon and colour come from the fixed lists', () => {
    expect(ok({ ...good, style: { ...good.style, word: 'x'.repeat(24) } })).toBe(true)
    expect(ok({ ...good, style: { ...good.style, word: 'x'.repeat(25) } })).toBe(false)
    expect(ok({ ...good, style: { ...good.style, word: '' } })).toBe(false)
    expect(ok({ ...good, style: { ...good.style, word: '   ' } })).toBe(false)
    for (const icon of model.HIGHLIGHT_ICONS) expect(ok({ ...good, style: { ...good.style, icon } })).toBe(true)
    for (const color of model.HIGHLIGHT_COLORS) expect(ok({ ...good, style: { ...good.style, color } })).toBe(true)
    expect(ok({ ...good, style: { ...good.style, icon: 'skull' } })).toBe(false)
    expect(ok({ ...good, style: { ...good.style, color: 'pink' } })).toBe(false)
  })
  it('rejects bad ids, names, conditions and extra keys', () => {
    expect(ok({ ...good, id: '' })).toBe(false)
    expect(ok({ ...good, id: 'x'.repeat(65) })).toBe(false)
    expect(ok({ ...good, name: '' })).toBe(false)
    expect(ok({ ...good, name: 'n'.repeat(61) })).toBe(false)
    expect(ok({ ...good, when: { mode: 'all', clauses: [{ field: 'nope', op: 'is', value: 'x' }] } })).toBe(false)
    expect(ok({ ...good, extra: 1 })).toBe(false)
    expect(ok({ ...good, style: { ...good.style, extra: 1 } })).toBe(false)
    for (const bad of [null, undefined, 'x', 5, []]) expect(ok(bad)).toBe(false)
  })
  it('a rule can carry at most 20 conditions (the filter limit applies)', () => {
    const many = (n: number) => ({ ...good, when: { mode: 'all', clauses: Array.from({ length: n }, () => ({ field: 'name', op: 'contains', value: 'x' })) } })
    expect(ok(many(20))).toBe(true)
    expect(ok(many(21))).toBe(false)
  })
  it('at most 20 rules: the 21st is refused with a typed error, never dropped', () => {
    const rules = (n: number) => Array.from({ length: n }, (_, i) => rule(`r${i}`, [['name', 'contains', 'x']]))
    expect(model.parseHighlightRules(rules(20))).toHaveLength(20)
    expect(model.parseHighlightRules([])).toEqual([])
    let err: unknown
    try {
      model.parseHighlightRules(rules(21))
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(model.HighlightLimitError)
    expect((err as InstanceType<typeof model.HighlightLimitError>).code).toBe('too-many-rules')
    expect((err as InstanceType<typeof model.HighlightLimitError>).count).toBe(21)
    expect((err as Error).message).toMatch(/at most 20/)
    expect(() => model.parseHighlightRules([{ nonsense: true }])).toThrow()
    expect(() => model.evaluateHighlights([file(1)], rules(21))).toThrow(model.HighlightLimitError)
    expect(model.highlightRulesSchema.safeParse(rules(21)).success).toBe(false)
  })
})

describe('the schema modules stay pure (safe for client code to import)', () => {
  it('filterSchema and highlightSchema import nothing but zod and each other', async () => {
    const fs = await import('fs')
    const path = await import('path')
    for (const [file, allowed] of [['filterSchema.ts', ['zod']], ['highlightSchema.ts', ['zod', './filterSchema']]] as const) {
      const src = fs.readFileSync(path.join(process.cwd(), 'src', 'model', file), 'utf8')
      const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
      expect(imports.sort(), file).toEqual([...allowed].sort())
    }
  })

  it('highlights.ts re-exports the whole schema module, so existing imports keep working', () => {
    for (const name of ['HIGHLIGHT_ICONS', 'HIGHLIGHT_COLORS', 'MAX_HIGHLIGHT_RULES', 'MAX_HIGHLIGHT_WORD', 'highlightRuleSchema', 'highlightRulesSchema', 'BUILT_IN_HIGHLIGHT_SUGGESTIONS', 'HighlightLimitError', 'parseHighlightRules']) {
      expect((model as Record<string, unknown>)[name], name).toBeDefined()
    }
  })
})

describe('evaluateHighlights', () => {
  it('the first matching rule wins, in order', () => {
    const rules = [
      rule('big', [['name', 'contains', 'big']], { word: 'Big', color: 'red' }),
      rule('glb', [['type', 'is', 'gltf']], { word: 'Model', color: 'blue' }),
      rule('all', [], { word: 'Anything', color: 'gray' }), // empty condition: matches everything left
    ]
    const files = [file(1, { name: 'big_boss.glb' }), file(2), file(3, { assetType: 'png', name: 'pic.png' })]
    const out = model.evaluateHighlights(files, rules)
    expect(out.map((h) => h?.ruleId)).toEqual(['big', 'glb', 'all'])
    expect(out[0]).toEqual({ ruleId: 'big', name: 'Rule big', icon: 'warn', word: 'Big', color: 'red' })
    // reversing the order changes the winner for file 1
    expect(model.evaluateHighlights([files[0]], [...rules].reverse())[0]?.ruleId).toBe('all')
    expect(model.evaluateHighlights([files[0]], [rules[1], rules[0]])[0]?.ruleId).toBe('glb')
  })

  it('files no rule matches get null, the result lines up with the input, and no rules means no highlights', () => {
    const rules = [rule('png', [['type', 'is', 'png']])]
    const files = [file(1), file(2, { assetType: 'png' }), file(3)]
    expect(model.evaluateHighlights(files, rules).map((h) => h?.ruleId ?? null)).toEqual([null, 'png', null])
    expect(model.evaluateHighlights(files, [])).toEqual([null, null, null])
    expect(model.evaluateHighlights([], rules)).toEqual([])
  })

  it('uses the same evaluator as filters: a highlight matches exactly when matchesFilter does, for any/all/not', () => {
    const groups: Rule[] = [
      rule('a', [['name', 'contains', '7'], ['tag', 'is', 'animated']], {}, 'all'),
      rule('b', [['name', 'contains', '3'], ['review', 'is', 'approved']], {}, 'any'),
      rule('c', [['published', 'is-not', 'yes'], ['class', 'is-not', 'code']], {}, 'all'),
      rule('d', [['tag', 'not-contains', 'anim'], ['status', 'is', 'missing']], {}, 'any'),
    ]
    const facts = [
      { tags: ['animated'], review: 'approved' as const, published: 'no' as const },
      { tags: [], review: 'none' as const, published: 'yes' as const },
      { tags: ['animated', 'skinned'], review: 'pending' as const, published: 'changed' as const },
    ]
    const files = Array.from({ length: 60 }, (_, i) => ({ ...file(i, { name: `n${i}.glb`, status: i % 7 === 0 ? 'missing' : 'present' }), ...facts[i % 3] }))
    for (const r of groups) {
      const viaHighlight = model.evaluateHighlights(files, [r]).map((h) => h !== null)
      const viaFilter = files.map((f) => model.matchesFilter(f, r.when))
      expect(viaHighlight, r.id).toEqual(viaFilter)
    }
  })

  it('built-in suggestions are valid rules, offered but not applied by default', () => {
    const names = model.BUILT_IN_HIGHLIGHT_SUGGESTIONS.map((r) => r.name)
    expect(names).toEqual(['Missing on disk', 'Changed since publish', 'Needs changes', 'Oversize texture'])
    expect(model.parseHighlightRules([...model.BUILT_IN_HIGHLIGHT_SUGGESTIONS])).toHaveLength(4)
    expect(new Set(model.BUILT_IN_HIGHLIGHT_SUGGESTIONS.map((r) => r.id)).size).toBe(4)
    expect(model.evaluateHighlights([file(1)], [])).toEqual([null]) // nothing is enabled unless the user adds it
  })
})

describe('highlightFiles: facts from the database', () => {
  async function library() {
    const asset = await mkAsset(payload)
    const [missing, changed, needs, oversize, both, clean] = await mkFiles(payload, 6)
    const v = await mkVersion(payload, asset.id, [missing.id, changed.id, needs.id, oversize.id, both.id, clean.id])
    await model.setReviewStatus(payload, v.id, 'needs-changes') // every file in this version needs changes...
    const v2 = await mkVersion(payload, asset.id, [clean.id]) // ...except clean, whose newest version is approved
    await model.setReviewStatus(payload, v2.id, 'approved')
    await model.publishFile(payload, { versionId: v.id, fileId: changed.id })
    await model.publishFile(payload, { versionId: v.id, fileId: both.id })
    await payload.update({ collection: 'files', id: changed.id, data: { checksum: `sha256:${'c'.repeat(64)}` } })
    await payload.update({ collection: 'files', id: both.id, data: { status: 'missing' } })
    await payload.update({ collection: 'files', id: missing.id, data: { status: 'missing' } })
    await model.applyDerivedTags(payload, { relationTo: 'files', value: oversize.id }, 'image', ['oversize'])
    const all = (await payload.find({ collection: 'files', where: { id: { in: [missing.id, changed.id, needs.id, oversize.id, both.id, clean.id] } }, limit: 0, pagination: false, depth: 0 })).docs
    return { all, ids: { missing: missing.id, changed: changed.id, needs: needs.id, oversize: oversize.id, both: both.id, clean: clean.id } }
  }

  it('applies the built-in suggestions in order: the first match wins', async () => {
    const { all, ids } = await library()
    const got = await model.highlightFiles(payload, all, [...model.BUILT_IN_HIGHLIGHT_SUGGESTIONS])
    const word = (id: number | string) => got.get(String(id))?.word
    expect(word(ids.missing)).toBe('Missing')
    expect(word(ids.both)).toBe('Missing') // missing AND changed AND needs changes: the first rule decides
    expect(word(ids.changed)).toBe('Changed since publish') // changed AND needs changes: "changed" comes first
    expect(word(ids.needs)).toBe('Needs changes')
    expect(word(ids.oversize)).toBe('Needs changes') // oversize tag too, but "needs changes" is earlier
    expect(got.has(String(ids.clean))).toBe(false) // approved, present, untagged: no highlight
  })

  it('a different order gives a different winner, and a rule list that matches nothing gives an empty Map', async () => {
    const { all, ids } = await library()
    const reversed = [...model.BUILT_IN_HIGHLIGHT_SUGGESTIONS].reverse()
    const got = await model.highlightFiles(payload, all, reversed)
    expect(got.get(String(ids.oversize))?.word).toBe('Oversize')
    expect(got.get(String(ids.needs))?.word).toBe('Needs changes')
    expect((await model.highlightFiles(payload, all, [rule('none', [['name', 'is', 'nothing-matches-this']])])).size).toBe(0)
    expect((await model.highlightFiles(payload, [], reversed)).size).toBe(0)
    expect((await model.highlightFiles(payload, all, [])).size).toBe(0)
  })

  it('the batched and the bulk way of loading facts give the same highlights', async () => {
    const { all } = await library()
    const rules = [...model.BUILT_IN_HIGHLIGHT_SUGGESTIONS]
    const a = await model.highlightFiles(payload, all, rules, { strategy: 'batched' })
    const b = await model.highlightFiles(payload, all, rules, { strategy: 'bulk' })
    expect([...b].map(([k, h]) => [k, h.ruleId])).toEqual([...a].map(([k, h]) => [k, h.ruleId]))
  })

  it('loads each kind of fact once for all the rules, however many rules use it', async () => {
    const { all } = await library()
    const rules = [
      rule('r1', [['review', 'is', 'needs-changes']]),
      rule('r2', [['review', 'is', 'approved']]),
      rule('r3', [['tag', 'is', 'oversize']]),
      rule('r4', [['published', 'is', 'changed']]),
      rule('r5', [['review', 'is-not', 'none'], ['tag', 'contains', 'over']]),
    ]
    const { finds } = await countFinds(payload, () => model.highlightFiles(payload, all, rules, { strategy: 'bulk' }))
    expect(finds.versions).toBe(1)
    expect(finds.publishes).toBe(1)
    expect(finds['tag-assignments']).toBe(1)
    expect(finds['tag-overrides']).toBe(1)
  })

  it('rules over plain fields never touch the database', async () => {
    const { all } = await library()
    const { finds } = await countFinds(payload, () => model.highlightFiles(payload, all, [rule('p', [['status', 'is', 'missing']])]))
    expect(finds).toEqual({})
  })
})
