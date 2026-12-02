// @vitest-environment jsdom
/**
 * Main's windows follow GameGrid's light or dark setting (lead's conditions): main takes only
 * 'light' or 'dark' from the app page, anything else leaves the system theme, and it changes
 * colours only: never text, layout, the default button or timing.
 */
import fs from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { themeFrom } from '@/desktop/confirmTheme'
import { writeModel } from '@/desktop/confirmModel'

const read = (name: string) => fs.readFileSync(`electron/confirm/${name}`, 'utf8')

describe('what main accepts from the app page', () => {
  it.each(['light', 'dark'])('%s', (value) => {
    expect(themeFrom(value)).toBe(value)
  })

  it.each([undefined, null, '', 'auto', 'Dark', ' dark', 'dark;color:red', 1, true, ['dark'], { toString: () => 'dark' }])('nothing for %j: the system theme stays', (value) => {
    expect(themeFrom(value)).toBeNull()
  })
})

describe('the page', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.documentElement.removeAttribute('data-theme')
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

  async function show(theme: () => Promise<unknown>) {
    vi.useFakeTimers()
    document.documentElement.removeAttribute('data-theme')
    const html = read('confirm.html')
    document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'))
    ;(window as unknown as { confirmApi: unknown }).confirmApi = { model: async () => model, answer: async () => true, theme }
    new Function(read('confirm.js'))()
    await vi.advanceTimersByTimeAsync(0)
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      body: document.body.innerHTML,
      focused: document.activeElement?.textContent,
    }
  }
  const system = () => show(async () => null)

  it.each(['light', 'dark'])('takes %s, and nothing but colours differs', async (value) => {
    const plain = await system()
    const themed = await show(async () => value)
    expect(themed.theme).toBe(value)
    expect(themed.body).toBe(plain.body)
    expect(themed.focused).toBe('Cancel')
  })

  it.each([null, 'auto', 'blue', 7])('leaves the system theme for %j', async (value) => {
    expect((await show(async () => value)).theme).toBeNull()
  })

  it.each([
    ['never answers', () => new Promise<never>(() => undefined)],
    ['fails', () => Promise.reject(new Error('no'))],
  ])('shows everything at once when the theme %s', async (_name, theme) => {
    const plain = await system()
    const out = await show(theme)
    expect(out).toEqual({ ...plain, theme: null })
  })

  it('has themes that set colours and nothing else', () => {
    const css = read('confirm.css')
    const rules = [...css.matchAll(/([^{}]*\[data-theme[^{}]*)\{([^{}]*)\}/g)]
    expect(rules).toHaveLength(2)
    for (const [, , body] of rules) {
      const names = body!.split(';').map((d) => d.split(':')[0]!.trim()).filter(Boolean)
      expect(names.length).toBeGreaterThan(5)
      expect(names.filter((n) => n !== 'color-scheme' && !n.startsWith('--'))).toEqual([])
    }
  })
})
