// @vitest-environment jsdom
/**
 * Classic (2000s installer) default theme & Modern non-default opt-in checks:
 * - PrefsProvider sets `data-gg-theme="classic"` on `document.documentElement` by default and updates live to `"modern"`
 * - SettingsForm exposes `pref-style` defaulting to `classic`, toggles to `modern`, and matches `classic`/`modern` search keywords
 * - `themeForStyle('classic')` and `themeForStyle('modern')` return distinct Mantine themes (`installer` vs `grid`)
 * - Classic light and dark surface/text/link/status tokens in styles.css satisfy WCAG AA (>= 4.5:1)
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/components/app/AppVersion', () => ({ AppVersion: () => null }))
vi.mock('@/components/app/DiagnosticsSettings', () => ({ DiagnosticsSettings: () => null }))
vi.mock('@/components/app/FieldDefinitionsSettings', () => ({ FieldDefinitionsSettings: () => null }))
vi.mock('@/components/app/GithubClientId', () => ({ GithubClientId: () => null }))
vi.mock('@/components/app/GithubConnect', () => ({ GithubConnect: () => null }))
vi.mock('@/components/app/HighlightsSettings', () => ({ HighlightsSettings: () => null }))
vi.mock('@/components/app/LocalProfiles', () => ({ LocalProfiles: () => null }))
vi.mock('@/components/app/LocalProjects', () => ({ LocalProjects: () => null }))
vi.mock('@/components/app/NamingSettings', () => ({ NamingSettings: () => null }))
vi.mock('@/components/app/QuakePaletteSettings', () => ({ QuakePaletteSettings: () => null }))
vi.mock('@/components/app/TaskSettings', () => ({ TaskSettings: () => null }))
vi.mock('@/components/app/ThirdPartyNotices', () => ({ ThirdPartyNotices: () => null }))
vi.mock('@/components/app/ToolsSettings', () => ({ ToolsSettings: () => null }))

import { PinWorkButton } from '@/components/app/PinWorkButton'
import { SettingsForm } from '@/components/app/SettingsForm'
import { WorkingOnCard } from '@/components/app/WorkingOnCard'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { DEFAULT_PREFS } from '@/prefs/schema'
import { classicTheme, theme, themeForStyle } from '@/prefs/theme'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.trim().replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const f = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relLuminance(hexToRgb(a)), relLuminance(hexToRgb(b))].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function extractCssBlock(css: string, header: string): string {
  const escaped = header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`(?:^|\\n)${escaped}\\s*\\{`).exec(css)
  if (!m) return ''
  const open = css.indexOf('{', m.index)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

function parseTokens(block: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of block.split('\n')) {
    const m = /^\s*(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/.exec(line)
    if (m) out[m[1]!] = m[2]!
  }
  return out
}

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Object.defineProperty(document, 'fonts', { configurable: true, value: { addEventListener: () => undefined, removeEventListener: () => undefined } })
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  delete document.documentElement.dataset.ggTheme
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete document.documentElement.dataset.ggTheme
  vi.unstubAllGlobals()
})

describe('Classic installer theme default & Modern switch', () => {
  it('selects classicTheme by default and modern theme when requested', () => {
    expect(themeForStyle(undefined)).toBe(classicTheme)
    expect(themeForStyle('classic')).toBe(classicTheme)
    expect(themeForStyle('modern')).toBe(theme)
    expect(classicTheme.primaryColor).toBe('installer')
    expect(theme.primaryColor).toBe('grid')
  })

  it('sets data-gg-theme="classic" by default on root and switches live to "modern" via SettingsForm', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          PrefsProvider,
          { initialPrefs: DEFAULT_PREFS, profileId: '1' } as React.ComponentProps<typeof PrefsProvider>,
          React.createElement(SettingsForm),
        ),
      )
    })

    expect(document.documentElement.dataset.ggTheme).toBe('classic')
    const styleSeg = host.querySelector('[data-testid="pref-style"]')
    expect(styleSeg).not.toBeNull()
    const classicInput = styleSeg!.querySelector<HTMLInputElement>('input[value="classic"]')
    const modernInput = styleSeg!.querySelector<HTMLInputElement>('input[value="modern"]')
    expect(classicInput?.checked).toBe(true)
    expect(modernInput?.checked).toBe(false)

    await act(async () => {
      modernInput!.click()
    })
    expect(document.documentElement.dataset.ggTheme).toBe('modern')

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="settings-search"]')
    expect(searchInput).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, 'modern')
      searchInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('[data-testid="settings-appearance"]')).not.toBeNull()
  })

  it('meets WCAG AA contrast ratios (>= 4.5:1) across Classic, Modern, Confirm and Splash palettes and prevents sidebar selector leak', () => {
    const css = read('src/app/(frontend)/styles.css')
    expect(css).not.toMatch(/\[data-region='sidebar'\]\s*\.gg-side/)
    expect(css).toContain(".gg-side[data-side-region='sidebar']")

    const modernLight = parseTokens(extractCssBlock(css, ":root:root[data-mantine-color-scheme='light']"))
    const modernDark = parseTokens(extractCssBlock(css, ":root:root[data-mantine-color-scheme='dark']"))
    const light = parseTokens(extractCssBlock(css, ":root:root[data-gg-theme='classic'][data-mantine-color-scheme='light']"))
    const dark = parseTokens(extractCssBlock(css, ":root:root[data-gg-theme='classic'][data-mantine-color-scheme='dark']"))
    const taskLight = parseTokens(extractCssBlock(css, ":root[data-mantine-color-scheme='light']"))
    const taskDark = parseTokens(extractCssBlock(css, ":root[data-mantine-color-scheme='dark']"))

    const lightSemanticKeys = [
      '--mantine-color-red-light-color',
      '--mantine-color-orange-light-color',
      '--mantine-color-green-light-color',
      '--mantine-color-blue-light-color',
      '--mantine-color-yellow-light-color',
      '--mantine-color-gray-light-color',
      '--mantine-color-teal-light-color',
      '--mantine-color-cyan-light-color',
      '--mantine-color-grape-text',
    ]

    const lightFilledKeys = [
      '--mantine-color-red-filled',
      '--mantine-color-orange-filled',
      '--mantine-color-green-filled',
      '--mantine-color-blue-filled',
      '--mantine-color-gray-filled',
      '--mantine-color-teal-filled',
      '--mantine-color-cyan-filled',
    ]

    for (const key of lightFilledKeys) {
      expect(contrastRatio('#ffffff', modernLight[key]!), `white on modern light ${key}`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio('#ffffff', light[key]!), `white on classic light ${key}`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio('#ffffff', modernDark[key]!), `white on modern dark ${key}`).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrastRatio('#ffffff', modernDark['--mantine-primary-color-filled']!), 'white on modern dark primary filled').toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', modernDark['--mantine-color-grid-filled']!), 'white on modern dark grid filled').toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', dark['--mantine-primary-color-filled']!), 'white on classic dark primary filled').toBeGreaterThanOrEqual(4.5)

    for (const bg of [modernLight['--mantine-color-body']!, modernLight['--gg-card']!]) {
      expect(contrastRatio('#1A1D23', bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(modernLight['--mantine-color-dimmed']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(taskLight['--gg-warn']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(taskLight['--gg-bad']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(taskLight['--gg-ok']!, bg)).toBeGreaterThanOrEqual(4.5)
      for (const key of lightSemanticKeys) {
        expect(contrastRatio(modernLight[key]!, bg), `modern light ${key} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }

    for (const bg of ['#171B25', modernDark['--gg-card']!]) {
      expect(contrastRatio('#D5D9E2', bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(modernDark['--mantine-color-dimmed']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(modernDark['--mantine-color-anchor']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(modernDark['--mantine-color-error']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(taskDark['--gg-warn']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(taskDark['--gg-bad']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(taskDark['--gg-ok']!, bg)).toBeGreaterThanOrEqual(4.5)
      for (const key of lightSemanticKeys) {
        expect(contrastRatio(modernDark[key]!, bg), `modern dark ${key} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }

    for (const bg of [light['--mantine-color-body']!, light['--gg-card']!]) {
      expect(contrastRatio(light['--mantine-color-text']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(light['--mantine-color-dimmed']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(light['--mantine-color-anchor']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(light['--gg-warn']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(light['--gg-bad']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(light['--gg-ok']!, bg)).toBeGreaterThanOrEqual(4.5)
      for (const key of lightSemanticKeys) {
        expect(contrastRatio(light[key]!, bg), `classic light ${key} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }

    for (const bg of [dark['--mantine-color-body']!, dark['--gg-card']!]) {
      expect(contrastRatio(dark['--mantine-color-text']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(dark['--mantine-color-dimmed']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(dark['--mantine-color-anchor']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(dark['--mantine-color-error']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(dark['--gg-warn']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(dark['--gg-bad']!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(dark['--gg-ok']!, bg)).toBeGreaterThanOrEqual(4.5)
      for (const key of lightSemanticKeys) {
        expect(contrastRatio(dark[key]!, bg), `classic dark ${key} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }

    // Navy installer sidebar & wizard titlebar gradient stops contrast against white (#194d78 / #2b5d96 light, #143658 / #2a4e82 dark)
    expect(contrastRatio('#ffffff', '#194d78')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#cbe2fc', '#194d78')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#b9d8f8', '#194d78')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', '#2b5d96')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', '#143658')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#cbe2fc', '#143658')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#b9d8f8', '#143658')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', '#2a4e82')).toBeGreaterThanOrEqual(4.5)

    // Classic workstation status bar, modal/drawer padding, scrollbars, active explorer row, and sunken viewport bezel rules exist
    expect(css).toContain('.gg-classic-statusbar')
    expect(css).toContain('.gg-classic-status-pane')
    expect(css).toContain('.gg-classic-status-text')
    expect(css).toContain(":root[data-gg-theme='classic'] .mantine-Drawer-body")
    expect(css).toContain(":root[data-gg-theme='classic'] ::-webkit-scrollbar-thumb")
    expect(css).toContain(":root[data-gg-theme='classic'] [data-testid='preview']")
    expect(css).toContain(":root[data-gg-theme='classic'] .gg-quake-tab")
    expect(css).toContain(":root[data-gg-theme='classic'] .gg-viewer-bar")
    expect(css).toContain(":root[data-gg-theme='classic'] :is(.gg-viewer-toggle")
    expect(css).toContain(":root[data-gg-theme='classic'] :where(main) button:is(:not([class]), [class='']):not([data-vp-overlay])")

    const confirmCss = read('electron/confirm/confirm.css')
    const confirmLight = parseTokens(extractCssBlock(confirmCss, ":root[data-theme='light']"))
    const confirmDark = parseTokens(extractCssBlock(confirmCss, ":root[data-theme='dark']"))
    expect(contrastRatio(confirmLight['--fg']!, confirmLight['--bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(confirmLight['--muted']!, confirmLight['--bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(confirmLight['--warn']!, confirmLight['--warn-bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(confirmDark['--fg']!, confirmDark['--bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(confirmDark['--muted']!, confirmDark['--bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(confirmDark['--warn']!, confirmDark['--warn-bg']!)).toBeGreaterThanOrEqual(4.5)

    const splashCss = read('electron/splash/splash.css')
    expect(splashCss).toContain('.splash-banner')
    expect(splashCss).toContain('.progress-track')
    const splashLight = parseTokens(extractCssBlock(splashCss, ':root'))
    const splashDark = parseTokens(splashCss.slice(splashCss.indexOf('@media (prefers-color-scheme: dark)')))
    expect(contrastRatio(splashLight['--fg']!, splashLight['--face']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(splashLight['--muted']!, splashLight['--face']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#d9ecff', '#194d78')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(splashDark['--fg']!, splashDark['--face']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(splashDark['--muted']!, splashDark['--face']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#d9ecff', '#143658')).toBeGreaterThanOrEqual(4.5)
  })

  it('pins and unpins workbench items across PinWorkButton and WorkingOnCard', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          PrefsProvider,
          { initialPrefs: DEFAULT_PREFS, profileId: '1' } as React.ComponentProps<typeof PrefsProvider>,
          React.createElement(
            React.Fragment,
            null,
            React.createElement(PinWorkButton, { kind: 'asset', id: 42, label: 'Shadow Boss', href: '/assets/42' }),
            React.createElement(WorkingOnCard),
          ),
        ),
      )
    })

    expect(host.querySelector('[data-testid="working-on-card"]')).toBeNull()
    const pinBtn = host.querySelector<HTMLButtonElement>('[data-testid="pin-work-button"]')!
    expect(pinBtn.textContent).toBe('Pin to workbench')

    await act(async () => {
      pinBtn.click()
    })
    expect(pinBtn.textContent).toBe('Pinned')
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true')
    const card = host.querySelector('[data-testid="working-on-card"]')
    expect(card?.textContent).toContain('Shadow Boss')

    const unpinBtn = card!.querySelector<HTMLButtonElement>('button[aria-label="Unpin Shadow Boss"]')!
    await act(async () => {
      unpinBtn.click()
    })
    expect(host.querySelector('[data-testid="working-on-card"]')).toBeNull()
    expect(pinBtn.textContent).toBe('Pin to workbench')
  })
})
