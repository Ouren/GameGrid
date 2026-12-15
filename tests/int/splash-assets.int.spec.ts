import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { DEFAULT_SPLASH_APPEARANCE, parseSplashAppearance, splashInitScript, splashWindowBg } from '@/desktop/splashAppearance'

const root = process.cwd()

describe('PC splash screen assets', () => {
  it('splash.html has strict CSP, brand wordmark, banner, progressbar and live status', () => {
    const html = fs.readFileSync(path.join(root, 'electron', 'splash', 'splash.html'), 'utf8')
    expect(html).toContain("default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'")
    expect(html).toContain('brand/gamegrid-wordmark-dark.svg')
    expect(html).toContain('splash-banner')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-describedby="status"')
    expect(html).toContain('id="status"')
    expect(html).toContain('aria-live="polite"')
  })

  it('splash.css supports Classic and Tournament light/dark themes, high contrast, and reduced motion', () => {
    const css = fs.readFileSync(path.join(root, 'electron', 'splash', 'splash.css'), 'utf8')
    expect(css).toContain('#ece9d8')
    expect(css).toContain('prefers-color-scheme: dark')
    expect(css).toContain('#232834')
    expect(css).toContain(":root[data-style='tournament']")
    expect(css).toContain('#ddd5c3')
    expect(css).toContain(":root[data-style='tournament'][data-theme='dark']")
    expect(css).toContain('#1b212a')
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('left: 29%')
    expect(css).toContain('forced-colors: active')
    expect(css).toContain('forced-color-adjust: none')
  })

  it('parses allowlisted splash appearance, chooses matching backdrop, and emits safe init scripts', () => {
    expect(parseSplashAppearance(null)).toEqual(DEFAULT_SPLASH_APPEARANCE)
    expect(parseSplashAppearance({ style: 'ut99', theme: 'midnight' })).toEqual(DEFAULT_SPLASH_APPEARANCE)
    expect(parseSplashAppearance({ style: 'tournament', theme: 'dark' })).toEqual({ style: 'tournament', theme: 'dark' })

    expect(splashWindowBg({ style: 'classic', theme: 'light' }, false)).toBe('#091d36')
    expect(splashWindowBg({ style: 'classic', theme: 'system' }, true)).toBe('#08162a')
    expect(splashWindowBg({ style: 'tournament', theme: 'light' }, false)).toBe('#151008')
    expect(splashWindowBg({ style: 'tournament', theme: 'dark' }, false)).toBe('#090e16')

    expect(splashInitScript(DEFAULT_SPLASH_APPEARANCE)).toBeNull()
    expect(splashInitScript({ style: 'tournament', theme: 'system' })).toBe(
      "(() => { document.documentElement.dataset.style = 'tournament'; })()",
    )
    expect(splashInitScript({ style: 'tournament', theme: 'dark' })).toBe(
      "(() => { document.documentElement.dataset.style = 'tournament'; document.documentElement.dataset.theme = 'dark'; })()",
    )
    expect(splashInitScript(parseSplashAppearance({ style: 'x\';alert(1)', theme: 'dark' }))).toBe(
      "(() => { document.documentElement.dataset.theme = 'dark'; })()",
    )
  })

  it('brand wordmarks exist in assets/brand', () => {
    for (const file of ['gamegrid-wordmark-light.svg', 'gamegrid-wordmark-dark.svg']) {
      expect(fs.existsSync(path.join(root, 'assets', 'brand', file))).toBe(true)
    }
  })
})
