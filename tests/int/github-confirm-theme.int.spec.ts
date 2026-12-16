// @vitest-environment jsdom
/**
 * Main's windows follow GameGrid's light or dark setting (lead's conditions): main takes only
 * 'light' or 'dark' from the app page, anything else leaves the system theme, and it changes
 * colours only: never text, layout, the default button or timing.
 */
import fs from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { parseConfirmAppearance } from '@/prefs/appearance'
import { writeModel } from '@/desktop/confirmModel'

const read = (name: string) => fs.readFileSync(`electron/confirm/${name}`, 'utf8')
const readSkinTokens = () => fs.readFileSync('src/prefs/skin-tokens.css', 'utf8')

describe('what main accepts from the app page', () => {
  it.each(['light', 'dark'] as const)('accepts theme %s', (value) => {
    expect(parseConfirmAppearance({ theme: value, style: 'classic', palette: null })).toEqual({
      theme: value,
      style: 'classic',
      palette: null,
    })
  })

  it.each([undefined, null, '', 'system', 'auto', 'Dark', ' dark', 'dark;color:red', 1, true, ['dark'], { toString: () => 'dark' }])(
    'leaves the system theme for %j',
    (value) => {
      expect(parseConfirmAppearance({ theme: value, style: null, palette: null }).theme).toBeNull()
    },
  )

  it.each(['classic', 'tournament'] as const)('accepts style %s', (value) => {
    expect(parseConfirmAppearance({ theme: null, style: value, palette: null }).style).toBe(value)
  })

  it.each([undefined, null, '', 'modern', 'ut99', 'Tournament', 1, true])('ignores invalid or modern style %j', (value) => {
    expect(parseConfirmAppearance({ theme: 'light', style: value, palette: 'ice' })).toEqual({
      theme: 'light',
      style: null,
      palette: null,
    })
  })

  it.each(['gold', 'ice'] as const)('accepts palette %s only when style is tournament', (value) => {
    expect(parseConfirmAppearance({ theme: null, style: 'tournament', palette: value }).palette).toBe(value)
    expect(parseConfirmAppearance({ theme: null, style: 'classic', palette: value }).palette).toBeNull()
  })

  it.each([undefined, null, '', 'metal', 'Gold', 1, true])('ignores invalid palette %j', (value) => {
    expect(parseConfirmAppearance({ theme: null, style: 'tournament', palette: value }).palette).toBeNull()
  })

  it('rejects non-plain inputs and prototype-inherited properties', () => {
    expect(parseConfirmAppearance(null)).toEqual({ theme: null, style: null, palette: null })
    expect(parseConfirmAppearance(['dark'])).toEqual({ theme: null, style: null, palette: null })
    const inherited = Object.create({ theme: 'dark', style: 'tournament', palette: 'ice' })
    expect(parseConfirmAppearance(inherited)).toEqual({ theme: null, style: null, palette: null })
  })
})

describe('the page', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.documentElement.removeAttribute('data-mantine-color-scheme')
    document.documentElement.removeAttribute('data-gg-theme')
    document.documentElement.removeAttribute('data-gg-palette')
  })

  const model = writeModel({
    accountId: 'a',
    login: 'test-user',
    repo: { id: 1, fullName: 'some-org/game', visibility: 'public', ownerType: 'Organization' },
    op: 'issue.update',
    args: { repoId: 1, number: 12, title: 'New title', labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] },
    issue: { number: 12, title: 'Old title', state: 'open' },
    current: { title: 'Old title' },
    newToGameGrid: false,
    warnings: [],
    envelope: '{}',
  })

  async function show(appearance: () => Promise<unknown>) {
    vi.useFakeTimers()
    document.documentElement.removeAttribute('data-mantine-color-scheme')
    document.documentElement.removeAttribute('data-gg-theme')
    document.documentElement.removeAttribute('data-gg-palette')
    const html = read('confirm.html')
    document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'))
    ;(window as unknown as { confirmApi: unknown }).confirmApi = {
      model: async () => model,
      answer: async () => true,
      appearance,
    }
    new Function(read('confirm.js'))()
    await vi.advanceTimersByTimeAsync(0)
    return {
      theme: document.documentElement.getAttribute('data-mantine-color-scheme'),
      style: document.documentElement.getAttribute('data-gg-theme'),
      palette: document.documentElement.getAttribute('data-gg-palette'),
      body: document.body.innerHTML,
      focused: document.activeElement?.textContent,
    }
  }
  const system = () => show(async () => ({ theme: null, style: null, palette: null }))

  it.each(['light', 'dark'])('takes %s, and nothing but colours differs', async (value) => {
    const plain = await system()
    const themed = await show(async () => ({ theme: value, style: null, palette: null }))
    expect(themed.theme).toBe(value)
    expect(themed.body).toBe(plain.body)
    expect(themed.focused).toBe('Cancel')
  })

  it.each([null, 'auto', 'blue', 7])('leaves the system theme for %j', async (value) => {
    expect((await show(async () => ({ theme: value, style: null, palette: null }))).theme).toBeNull()
  })

  it('applies data-gg-theme and data-gg-palette for tournament/classic while keeping body and focus identical', async () => {
    const plain = await system()
    const ut = await show(async () => ({ theme: 'dark', style: 'tournament', palette: 'ice' }))
    expect(ut.theme).toBe('dark')
    expect(ut.style).toBe('tournament')
    expect(ut.palette).toBe('ice')
    expect(ut.body).toBe(plain.body)
    expect(ut.focused).toBe('Cancel')

    const cls = await show(async () => ({ theme: 'light', style: 'classic', palette: 'ice' }))
    expect(cls.style).toBe('classic')
    expect(cls.palette).toBeNull()

    for (const bad of ['modern', null, 'ut99']) {
      expect((await show(async () => ({ theme: 'light', style: bad, palette: 'ice' }))).style).toBeNull()
      expect((await show(async () => ({ theme: 'light', style: bad, palette: 'ice' }))).palette).toBeNull()
    }
  })

  it.each([
    ['never answers', () => new Promise<never>(() => undefined)],
    ['fails', () => Promise.reject(new Error('no'))],
  ])('shows everything at once when the appearance %s', async (_name, appearance) => {
    const plain = await system()
    const out = await show(appearance)
    expect(out).toEqual({ ...plain, theme: null, style: null, palette: null })
  })

  it('has shared skin-tokens.css that sets colours and nothing else', () => {
    const html = read('confirm.html')
    expect(html).toContain('<link rel="stylesheet" href="skin-tokens.css">')
    const css = readSkinTokens()
    const rules = [...css.matchAll(/(:root[^{]*)\{([^{}]*)\}/g)]
    expect(rules.length).toBeGreaterThanOrEqual(8)
    for (const [, , body] of rules) {
      const names = body!.split(';').map((d) => d.split(':')[0]!.trim()).filter(Boolean)
      expect(names.length).toBeGreaterThanOrEqual(1)
      expect(names.filter((n) => n !== 'color-scheme' && !n.startsWith('--gg-skin-'))).toEqual([])
    }
  })
})
