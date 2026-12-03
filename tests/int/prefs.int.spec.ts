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
    expect(p.fileBrowser.gmIdeFolders).toBe(true)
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

  it('keeps the fly camera with the viewport, and a patch of another viewport field leaves it alone', () => {
    const a = setPref(DEFAULT_PREFS, 'viewport', { fly: { speed: 2, sensitivity: 0.5, invertY: true, fov: 85 } })
    expect(a.viewport.fly).toEqual({ speed: 2, sensitivity: 0.5, invertY: true, fov: 85 })
    expect(setPref(a, 'viewport', { grid: false }).viewport.fly).toEqual(a.viewport.fly)
    expect(parsePrefs(JSON.stringify(a)).viewport.fly).toEqual(a.viewport.fly)
    expect(resetSection(a, 'viewport').viewport.fly).toEqual(DEFAULT_PREFS.viewport.fly)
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

describe('current project preference', () => {
  it('keeps a valid project id and falls back to null', () => {
    expect(parsePrefs({ currentProject: 3 }).currentProject).toBe(3)
    for (const bad of [0, -1, 1.5, '2', null, undefined, {}]) expect(parsePrefs({ currentProject: bad }).currentProject).toBeNull()
    expect(DEFAULT_PREFS.currentProject).toBeNull()
    expect(setPref(DEFAULT_PREFS, 'currentProject', 7 as never).currentProject).toBe(7)
  })
})

describe('audio volume preference', () => {
  it('starts at 25%, keeps 0 to 1, and falls back to 25% for anything else', () => {
    expect(DEFAULT_PREFS.audio).toEqual({ volume: 0.25 })
    expect(parsePrefs({ audio: { volume: 0.6 } }).audio.volume).toBe(0.6)
    expect(parsePrefs({ audio: { volume: 0 } }).audio.volume).toBe(0)
    for (const bad of [-0.1, 1.5, '0.5', null, Number.NaN]) expect(parsePrefs({ audio: { volume: bad } }).audio.volume).toBe(0.25)
    expect(parsePrefs({ audio: 'loud' }).audio).toEqual({ volume: 0.25 })
    const set = setPref(DEFAULT_PREFS, 'audio', { volume: 0.4 })
    expect(parsePrefs(JSON.stringify(set)).audio.volume).toBe(0.4)
    expect(resetSection(set, 'audio').audio.volume).toBe(0.25)
  })
})

describe('panel layout preference', () => {
  it('has a default size and an open panel for every region', () => {
    expect(DEFAULT_PREFS.layout.sidebar).toEqual({ size: 16, collapsed: false })
    expect(Object.keys(DEFAULT_PREFS.layout).sort()).toEqual(['aside', 'meta', 'sidebar', 'tree'])
  })

  it('keeps good values, clamps sizes to each region\'s bounds and falls back on nonsense', () => {
    const p = parsePrefs({ layout: { sidebar: { size: 25, collapsed: true }, tree: { size: 99 }, meta: { size: 'wide', collapsed: 'yes' }, aside: 5 } })
    expect(p.layout.sidebar).toEqual({ size: 25, collapsed: true })
    expect(p.layout.tree).toEqual({ size: 40, collapsed: false })
    expect(p.layout.meta).toEqual({ size: 36, collapsed: false })
    expect(p.layout.aside).toEqual({ size: 30, collapsed: false })
    expect(parsePrefs({ layout: 'x' }).layout).toEqual(DEFAULT_PREFS.layout)
  })

  it('sets one region without touching the others, and resets to the defaults', () => {
    const a = setPref(DEFAULT_PREFS, 'layout', { tree: { size: 30, collapsed: true } } as never)
    expect(a.layout.tree).toEqual({ size: 30, collapsed: true })
    expect(a.layout.sidebar).toEqual(DEFAULT_PREFS.layout.sidebar)
    expect(resetSection(a, 'layout').layout).toEqual(DEFAULT_PREFS.layout)
  })
})
