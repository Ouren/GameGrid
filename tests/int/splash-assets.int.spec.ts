import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_APPEARANCE,
  appearanceInitScript,
  parseAppearance,
  skinBackgroundColor,
} from '@/prefs/appearance'

const root = process.cwd()

describe('PC splash screen assets', () => {
  it('splash.html has strict CSP, shared skin-tokens link, brand wordmark, banner, progressbar and live status', () => {
    const html = fs.readFileSync(path.join(root, 'electron', 'splash', 'splash.html'), 'utf8')
    expect(html).toContain("default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'")
    expect(html).toContain('<link rel="stylesheet" href="skin-tokens.css">')
    expect(html).toContain('brand/gamegrid-wordmark-dark.svg')
    expect(html).toContain('splash-banner')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-describedby="status"')
    expect(html).toContain('id="status"')
    expect(html).toContain('aria-live="polite"')
  })

  it('skin-tokens.css and splash.css support Classic and Tournament Gold/Ice light/dark/system themes, high contrast, and reduced motion', () => {
    const tokens = fs.readFileSync(path.join(root, 'src', 'prefs', 'skin-tokens.css'), 'utf8')
    const css = fs.readFileSync(path.join(root, 'electron', 'splash', 'splash.css'), 'utf8')
    expect(tokens).toContain('#ece9d8')
    expect(tokens).toContain('prefers-color-scheme: dark')
    expect(tokens).toContain(':root:not([data-mantine-color-scheme])')
    expect(tokens).toContain(':root:not([data-mantine-color-scheme])[data-gg-theme=\'tournament\']')
    expect(tokens).toContain(':root:not([data-mantine-color-scheme])[data-gg-theme=\'tournament\'][data-gg-palette=\'ice\']')
    expect(tokens).toContain('#232834')
    expect(tokens).toContain(":root[data-gg-theme='tournament']")
    expect(tokens).toContain('#c1ceb5')
    expect(tokens).toContain(":root[data-gg-theme='tournament'][data-gg-palette='ice']")
    expect(tokens).toContain('#c2c7dc')
    expect(tokens).toContain(":root[data-gg-theme='tournament'][data-mantine-color-scheme='dark']")
    expect(tokens).toContain('#232b1f')
    expect(tokens).toContain(":root[data-gg-theme='tournament'][data-gg-palette='ice'][data-mantine-color-scheme='dark']")
    expect(tokens).toContain('#21273b')
    expect(css).toContain('var(--gg-skin-face)')
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('left: 29%')
    expect(css).toContain('forced-colors: active')
    expect(css).toContain('forced-color-adjust: none')
  })

  it('parses allowlisted splash appearance, chooses matching backdrop, and emits safe unified init scripts', () => {
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE)
    expect(parseAppearance({ style: 'ut99', theme: 'midnight', palette: 'bronze' })).toEqual(DEFAULT_APPEARANCE)
    expect(parseAppearance({ style: 'tournament', theme: 'dark', palette: 'ice' })).toEqual({
      style: 'tournament',
      theme: 'dark',
      palette: 'ice',
    })

    expect(skinBackgroundColor({ style: 'classic', theme: 'light', palette: 'gold' }, false)).toBe('#091d36')
    expect(skinBackgroundColor({ style: 'classic', theme: 'system', palette: 'gold' }, true)).toBe('#08162a')
    expect(skinBackgroundColor({ style: 'tournament', theme: 'light', palette: 'gold' }, false)).toBe('#1b2217')
    expect(skinBackgroundColor({ style: 'tournament', theme: 'dark', palette: 'gold' }, false)).toBe('#0e120c')
    expect(skinBackgroundColor({ style: 'tournament', theme: 'light', palette: 'ice' }, false)).toBe('#151b2c')
    expect(skinBackgroundColor({ style: 'tournament', theme: 'dark', palette: 'ice' }, false)).toBe('#0c101a')

    expect(appearanceInitScript(DEFAULT_APPEARANCE)).toBeNull()
    expect(appearanceInitScript({ style: 'tournament', theme: 'system', palette: 'gold' })).toBe(
      "(() => { document.documentElement.dataset.ggTheme = 'tournament'; })()",
    )
    expect(appearanceInitScript({ style: 'tournament', theme: 'dark', palette: 'ice' })).toBe(
      "(() => { document.documentElement.dataset.ggTheme = 'tournament'; document.documentElement.dataset.ggPalette = 'ice'; document.documentElement.dataset.mantineColorScheme = 'dark'; })()",
    )
    expect(appearanceInitScript(parseAppearance({ style: 'x\';alert(1)', theme: 'dark', palette: 'ice' }))).toBe(
      "(() => { document.documentElement.dataset.mantineColorScheme = 'dark'; })()",
    )
  })

  it('brand wordmarks exist in assets/brand', () => {
    for (const file of ['gamegrid-wordmark-light.svg', 'gamegrid-wordmark-dark.svg']) {
      expect(fs.existsSync(path.join(root, 'assets', 'brand', file))).toBe(true)
    }
  })
})
