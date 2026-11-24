import { describe, expect, it } from 'vitest'

import { DEFAULT_PREFS, parsePrefs, resetSection, setPref } from '@/prefs/schema'

describe('preferences schema', () => {
  it('gives defaults for anything that is not an object', () => {
    for (const bad of [undefined, null, 5, 'nope', '[1]', '{bad json', [], true]) {
      expect(parsePrefs(bad)).toEqual(DEFAULT_PREFS)
    }
  })

  it('falls back per field and keeps the rest', () => {
    const p = parsePrefs({
      appearance: { theme: 'neon' },
      density: 'spacious',
      motion: 42,
      fileBrowser: { layout: 'grid', thumbSize: 9999, sortKey: 'bogus', showTree: 'yes' },
      units: { length: 'ft', fileSize: 'x' },
    })
    expect(p.appearance.theme).toBe('system')
    expect(p.density).toBe('spacious')
    expect(p.motion).toBe('system')
    expect(p.fileBrowser.layout).toBe('grid')
    expect(p.fileBrowser.thumbSize).toBe(320)
    expect(p.fileBrowser.sortKey).toBe('name')
    expect(p.fileBrowser.showTree).toBe(true)
    expect(p.units).toEqual({ length: 'ft', fileSize: 'iec' })
  })

  it('strips unknown keys and ignores prototype pollution', () => {
    const p = parsePrefs('{"__proto__":{"admin":true},"secret":"x","density":"compact"}') as Record<string, unknown>
    expect(p.secret).toBeUndefined()
    expect(({} as Record<string, unknown>).admin).toBeUndefined()
    expect(p.density).toBe('compact')
  })

  it('parses viewport through the rendering schema', () => {
    const p = parsePrefs({ viewport: { orbitSpeed: 99, grid: false, lighting: { preset: 'nope' } } })
    expect(p.viewport.orbitSpeed).toBe(1)
    expect(p.viewport.grid).toBe(false)
    expect(p.viewport.lighting.preset).toBe('neutral')
  })

  it('set and reset only touch their section', () => {
    const a = setPref(DEFAULT_PREFS, 'fileBrowser', { layout: 'grid' })
    expect(a.fileBrowser.layout).toBe('grid')
    expect(a.fileBrowser.sortKey).toBe(DEFAULT_PREFS.fileBrowser.sortKey)
    const b = setPref(a, 'density', 'compact')
    expect(b.density).toBe('compact')
    expect(resetSection(b, 'fileBrowser').fileBrowser).toEqual(DEFAULT_PREFS.fileBrowser)
    expect(resetSection(b, 'fileBrowser').density).toBe('compact')
  })

  it('is idempotent and round-trips through JSON', () => {
    const a = setPref(DEFAULT_PREFS, 'appearance', { theme: 'dark' })
    expect(parsePrefs(JSON.stringify(a))).toEqual(a)
    expect(parsePrefs(a)).toEqual(a)
  })
})
