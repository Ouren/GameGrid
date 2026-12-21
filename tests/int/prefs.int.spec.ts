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
    const p = parsePrefs('{"__proto__":{"admin":true},"secret":"x","density":"compact"}') as unknown as Record<string, unknown>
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

describe('palette recents preference', () => {
  const entry = (n: number) => ({ id: `file-${n}`, group: 'Files', label: `f${n}.png`, href: `/files/${n}` })

  it('is empty by default, and for a profile saved before it existed', () => {
    expect(DEFAULT_PREFS.paletteRecents).toEqual({})
    expect(parsePrefs({ density: 'compact' }).paletteRecents).toEqual({})
    for (const bad of [null, 5, 'x', [], [entry(1)]]) expect(parsePrefs({ paletteRecents: bad }).paletteRecents).toEqual({})
  })

  it('keeps at most 5 entries per project, newest first, with unique ids', () => {
    const list = [1, 2, 3, 4, 5, 6, 7].map(entry)
    expect(parsePrefs({ paletteRecents: { 1: list } }).paletteRecents['1']!.map((e) => e.id)).toEqual(['file-1', 'file-2', 'file-3', 'file-4', 'file-5'])
    expect(parsePrefs({ paletteRecents: { 1: [entry(1), entry(1), entry(2)] } }).paletteRecents['1']).toEqual([entry(1), entry(2)])
  })

  it('keeps at most 20 projects (the last ones) and only whole-number project ids', () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i + 1), [entry(i + 1)]]))
    const kept = Object.keys(parsePrefs({ paletteRecents: { ...many, '0': [entry(1)], abc: [entry(1)], '-3': [entry(1)], '1.5': [entry(1)] } }).paletteRecents)
    expect(kept).toHaveLength(20)
    expect(kept[0]).toBe('11')
    expect(kept.at(-1)).toBe('30')
  })

  it('drops entries that are not safe app-relative links or not a palette group', () => {
    const bad = [
      { ...entry(1), href: '//evil.example' },
      { ...entry(2), href: 'https://evil.example/x' },
      { ...entry(3), href: '/\\evil.example' },
      { ...entry(4), href: 'javascript:alert(1)' },
      { ...entry(5), href: '/files/5\n' },
      { ...entry(6), href: `/files/${'1'.repeat(200)}` },
      { ...entry(7), group: 'Commands' },
      { ...entry(8), group: 'Navigate' },
      { ...entry(9), label: '' },
      { ...entry(10), id: 'x'.repeat(41) },
      { id: 5, group: 'Files', label: 'x', href: '/files/1' },
      null,
      'str',
    ]
    expect(parsePrefs({ paletteRecents: { 1: [...bad, entry(11)] } }).paletteRecents).toEqual({ 1: [entry(11)] })
    expect(parsePrefs({ paletteRecents: { 1: bad } }).paletteRecents).toEqual({})
  })

  it('cuts a long label, drops unknown keys such as a description, and stays small', () => {
    const p = parsePrefs({ paletteRecents: { 1: [{ ...entry(1), label: 'L'.repeat(500), description: 'C:/secret/dir', extra: true }] } })
    expect(p.paletteRecents['1']).toEqual([{ ...entry(1), label: 'L'.repeat(80) }])
    const full = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [String(i + 1), [1, 2, 3, 4, 5].map((n) => ({ ...entry(n), id: 'i'.repeat(40), label: 'L'.repeat(500), href: `/files/${'9'.repeat(90)}` }))]))
    expect(JSON.stringify(parsePrefs({ paletteRecents: full }).paletteRecents).length).toBeLessThan(40 * 1024)
  })

  it('sets one project without touching the others, round-trips, and resets', () => {
    const a = setPref(DEFAULT_PREFS, 'paletteRecents', { '1': [entry(1)] } as never)
    const b = setPref(a, 'paletteRecents', { '2': [entry(2)] } as never)
    expect(b.paletteRecents).toEqual({ 1: [entry(1)], 2: [entry(2)] })
    expect(parsePrefs(JSON.stringify(b))).toEqual(b)
    expect(resetSection(b, 'paletteRecents').paletteRecents).toEqual({})
  })

  it('is filled in by the synchronous merge used before the schema loads', async () => {
    const { mergeInitialPrefs } = await import('@/prefs/constants')
    expect(mergeInitialPrefs({ density: 'compact' }).paletteRecents).toEqual({})
    expect(mergeInitialPrefs({ paletteRecents: { 3: [entry(1), { ...entry(2), href: '//evil' }] } }).paletteRecents).toEqual({ 3: [entry(1)] })
    const full = parsePrefs({ paletteRecents: { 3: [entry(1)] } })
    expect(mergeInitialPrefs(full)).toEqual(full)
  })
})

describe('appearance style preference', () => {
  it('defaults to classic/gold, keeps modern and tournament palettes, and falls back for invalid or older profiles', async () => {
    expect(DEFAULT_PREFS.appearance).toEqual({ theme: 'system', style: 'classic', tournamentPalette: 'gold' })
    expect(parsePrefs({ appearance: { theme: 'dark' } }).appearance).toEqual({
      theme: 'dark',
      style: 'classic',
      tournamentPalette: 'gold',
    })
    expect(parsePrefs({ appearance: { theme: 'light', style: 'modern' } }).appearance).toEqual({
      theme: 'light',
      style: 'modern',
      tournamentPalette: 'gold',
    })
    expect(parsePrefs({ appearance: { theme: 'dark', style: 'tournament', tournamentPalette: 'ice' } }).appearance).toEqual({
      theme: 'dark',
      style: 'tournament',
      tournamentPalette: 'ice',
    })
    expect(parsePrefs({ appearance: { theme: 'light', style: 'futuristic', tournamentPalette: 'titanium' } }).appearance).toEqual({
      theme: 'light',
      style: 'classic',
      tournamentPalette: 'gold',
    })

    const { mergeInitialPrefs } = await import('@/prefs/constants')
    const legacy = { ...DEFAULT_PREFS, appearance: { theme: 'dark' } }
    expect(mergeInitialPrefs(legacy).appearance).toEqual({
      theme: 'dark',
      style: 'classic',
      tournamentPalette: 'gold',
    })
    expect(mergeInitialPrefs({ appearance: { theme: 'dark', style: 'modern' } }).appearance).toEqual({
      theme: 'dark',
      style: 'modern',
      tournamentPalette: 'gold',
    })
    expect(
      mergeInitialPrefs({ appearance: { theme: 'light', style: 'tournament', tournamentPalette: 'ice' } }).appearance,
    ).toEqual({ theme: 'light', style: 'tournament', tournamentPalette: 'ice' })

    const updated = setPref(DEFAULT_PREFS, 'appearance', { style: 'modern' })
    expect(updated.appearance).toEqual({ theme: 'system', style: 'modern', tournamentPalette: 'gold' })
    expect(parsePrefs(JSON.stringify(updated)).appearance).toEqual({
      theme: 'system',
      style: 'modern',
      tournamentPalette: 'gold',
    })
    const updatedUt = setPref(DEFAULT_PREFS, 'appearance', { style: 'tournament', tournamentPalette: 'ice' })
    expect(updatedUt.appearance).toEqual({ theme: 'system', style: 'tournament', tournamentPalette: 'ice' })
    expect(parsePrefs(JSON.stringify(updatedUt)).appearance).toEqual({
      theme: 'system',
      style: 'tournament',
      tournamentPalette: 'ice',
    })
    expect(resetSection(updated, 'appearance').appearance).toEqual({
      theme: 'system',
      style: 'classic',
      tournamentPalette: 'gold',
    })
  })
})

describe('textPreview syntax highlighting preference', () => {
  it('provides defaults, validates/clamps invalid values, and survives legacy mergeInitialPrefs', async () => {
    expect(DEFAULT_PREFS.textPreview).toEqual({
      syntaxHighlighting: true,
      theme: 'auto',
      fontSize: 13,
      lineNumbers: true,
      wordWrap: false,
      tabSize: 2,
    })

    const legacy = { density: 'compact' }
    expect(parsePrefs(legacy).textPreview).toEqual(DEFAULT_PREFS.textPreview)

    const { mergeInitialPrefs } = await import('@/prefs/constants')
    expect(mergeInitialPrefs(legacy).textPreview).toEqual(DEFAULT_PREFS.textPreview)

    const parsed = parsePrefs({
      textPreview: {
        syntaxHighlighting: false,
        theme: 'monokai',
        fontSize: 99,
        lineNumbers: false,
        wordWrap: true,
        tabSize: 4,
      },
    })
    expect(parsed.textPreview).toEqual({
      syntaxHighlighting: false,
      theme: 'monokai',
      fontSize: 20,
      lineNumbers: false,
      wordWrap: true,
      tabSize: 4,
    })

    expect(parsePrefs({ textPreview: { theme: 'neon-bogus', tabSize: 7, fontSize: 3 } }).textPreview).toEqual({
      syntaxHighlighting: true,
      theme: 'auto',
      fontSize: 11,
      lineNumbers: true,
      wordWrap: false,
      tabSize: 2,
    })

    const updated = setPref(DEFAULT_PREFS, 'textPreview', { theme: 'solarized', wordWrap: true })
    expect(updated.textPreview.theme).toBe('solarized')
    expect(updated.textPreview.wordWrap).toBe(true)
    expect(updated.textPreview.lineNumbers).toBe(true)
    expect(resetSection(updated, 'textPreview').textPreview).toEqual(DEFAULT_PREFS.textPreview)
  })
})
