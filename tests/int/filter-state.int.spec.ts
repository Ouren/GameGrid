import { describe, expect, it } from 'vitest'

import { EMPTY_FILTER, FILTER_OPS, MAX_VIEWS, cleanViews, negate, readFilter, readGroupBy, writeFilter } from '@/prefs/filterState'
import { DEFAULT_PREFS, parsePrefs, setPref } from '@/prefs/schema'

const view = (name: string, id = name) => ({ id, name, layout: 'grid', sort: { key: 'name', dir: 'asc' }, filters: { mode: 'any', clauses: [{ field: 'tag', op: 'is-not', value: 'wip' }] } })

describe('filter in the URL', () => {
  it('round-trips, keeps colons in values and drops invalid clauses', () => {
    const g = { mode: 'any' as const, clauses: [{ field: 'tag' as const, op: 'is' as const, value: 'a:b:c' }, { field: 'path' as const, op: 'not-contains' as const, value: 'old stuff' }] }
    const p = new URLSearchParams('folder=1%3Ax')
    writeFilter(p, g)
    expect(readFilter(new URLSearchParams(p.toString()))).toEqual(g)
    expect(p.get('folder')).toBe('1:x')
    expect(readFilter(new URLSearchParams('c=bogus&c=tag:is:ok&c=review:is:nope&mode=zzz'))).toEqual({ mode: 'all', clauses: [{ field: 'tag', op: 'is', value: 'ok' }] })
    expect(readFilter(new URLSearchParams(''))).toEqual(EMPTY_FILTER)
  })

  it('negate flips each op and back', () => {
    for (const op of FILTER_OPS) expect(negate(negate(op))).toBe(op)
    expect(negate('is')).toBe('is-not')
    expect(negate('contains')).toBe('not-contains')
  })
})

describe('saved views', () => {
  it('keeps valid views, unique names (ignoring case), at most 50', () => {
    expect(cleanViews([view('A'), view('a', 'other'), view('B'), { id: 'x', name: '' }, 5])).toHaveLength(2)
    expect(cleanViews(Array.from({ length: 80 }, (_, i) => view(`v${i}`)))).toHaveLength(MAX_VIEWS)
    expect(cleanViews([view('x'.repeat(61))])).toHaveLength(0)
    expect(cleanViews('nope')).toEqual([])
  })

  it('lives in the file browser preferences and survives a round trip', () => {
    const p = setPref(DEFAULT_PREFS, 'fileBrowser', { savedViews: [view('Mine')] as never })
    expect(p.fileBrowser.savedViews.map((v) => v.name)).toEqual(['Mine'])
    expect(parsePrefs(JSON.stringify(p)).fileBrowser.savedViews).toHaveLength(1)
    expect(parsePrefs({ fileBrowser: { savedViews: [view('a'), view('A', 'z')] } }).fileBrowser.savedViews).toHaveLength(1)
    expect(parsePrefs({}).fileBrowser.savedViews).toEqual([])
  })
})

describe('group by and highlights in preferences', () => {
  const rule = (id: string, name = id) => ({ id, name, when: { mode: 'all', clauses: [{ field: 'status', op: 'is', value: 'missing' }] }, style: { icon: 'alert', word: 'Missing', color: 'red' } })

  it('reads group from the URL and keeps groupBy in saved views', () => {
    expect(readGroupBy(new URLSearchParams('group=type'))).toBe('type')
    expect(readGroupBy(new URLSearchParams('group=nope'))).toBe('none')
    expect(readGroupBy(new URLSearchParams(''))).toBe('none')
    const kept = cleanViews([{ ...view('G'), groupBy: 'folder' }, { ...view('Bad'), groupBy: 'colour' }])
    expect(kept.map((v) => v.groupBy)).toEqual(['folder'])
  })

  it('keeps valid highlight rules (unique ids, at most 20) and replaces the list on set', () => {
    const p = parsePrefs({ highlights: [rule('a'), rule('a', 'dup'), { id: 'bad' }, rule('b')] })
    expect(p.highlights.map((r) => r.id)).toEqual(['a', 'b'])
    expect(parsePrefs({ highlights: Array.from({ length: 30 }, (_, i) => rule(`r${i}`)) }).highlights).toHaveLength(20)
    expect(parsePrefs({}).highlights).toEqual([])
    const q = setPref(p, 'highlights', [rule('z')] as never)
    expect(q.highlights.map((r) => r.id)).toEqual(['z'])
    expect(Array.isArray(q.highlights)).toBe(true)
  })
})
