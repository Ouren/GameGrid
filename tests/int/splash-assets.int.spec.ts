import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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

  it('splash.css supports Classic light/dark themes, high contrast, and reduced motion', () => {
    const css = fs.readFileSync(path.join(root, 'electron', 'splash', 'splash.css'), 'utf8')
    expect(css).toContain('#ece9d8')
    expect(css).toContain('prefers-color-scheme: dark')
    expect(css).toContain('#232834')
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('left: 29%')
    expect(css).toContain('forced-colors: active')
    expect(css).toContain('forced-color-adjust: none')
  })

  it('brand wordmarks exist in assets/brand', () => {
    for (const file of ['gamegrid-wordmark-light.svg', 'gamegrid-wordmark-dark.svg']) {
      expect(fs.existsSync(path.join(root, 'assets', 'brand', file))).toBe(true)
    }
  })
})
