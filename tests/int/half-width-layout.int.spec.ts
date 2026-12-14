/**
 * Wave 2F checks:
 * - Electron BrowserWindow minWidth lowered from 1024 to 768 (window bounds are remembered later, display-clamped)
 * - Fluid 768px minimum width and narrow table/settings overflow containment in styles.css
 * - App-wide Mantine and plain table cell vertical padding driven by --gg-row-h (data-density)
 * - docs/decisions.md and docs/areas/ux-ui.md updated to reflect the 768px window minimum
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('Wave 2F: Half-screen snapping (768px) & app-wide table density', () => {
  it('keeps the 768px minimum width and the 1280x800 default, and remembers the window only through the clamped helpers', () => {
    const main = read('electron/main.ts')
    const start = main.indexOf('function prepareWindow(')
    expect(start).toBeGreaterThan(-1)
    const block = main.slice(start, start + 1400)

    // The size comes from the saved place, checked against the displays (src/desktop/windowBounds.ts).
    expect(block).toContain('placeWindow(')
    expect(block).toContain('minWidth: MIN_WIDTH,')
    expect(block).toContain('minHeight: MIN_HEIGHT,')
    expect(block).not.toContain('minWidth: 1024')
    expect(main).toContain('win.getNormalBounds()')
    // maximize() shows a hidden window: it happens in reveal(), before win.show(), never while the window is still hidden.
    const revealAt = main.indexOf('const reveal = () => {', start)
    expect(revealAt).toBeGreaterThan(-1)
    expect(main.slice(start, revealAt)).not.toContain('.maximize()')
    const reveal = main.slice(revealAt, main.indexOf("win.once('ready-to-show'", revealAt))
    expect(reveal).toContain('if (placement.maximized) win.maximize()')
    expect(reveal.indexOf('win.maximize()')).toBeLessThan(reveal.indexOf('win.show()'))
    const bounds = read('src/desktop/windowBounds.ts')
    expect(bounds).toContain('export const DEFAULT_WIDTH = 1280')
    expect(bounds).toContain('export const DEFAULT_HEIGHT = 800')
    expect(bounds).toContain('export const MIN_WIDTH = 768')
    expect(bounds).toContain('export const MIN_HEIGHT = 600')
  })

  it('lowers styles.css root min-width to 768px and preserves narrow drawer, settings, and task-page breakpoints', () => {
    const css = read('src/app/(frontend)/styles.css')

    expect(css).toMatch(/html,\s*body\s*\{[^}]*min-width:\s*768px;/)
    expect(css).not.toMatch(/html,\s*body\s*\{[^}]*min-width:\s*1024px;/)

    // Existing breakpoints remain intact.
    expect(css).toContain('@media (max-width: 1279.98px)')
    expect(css).toContain('@media (max-width: 900px)')
    expect(css).toContain('@container (max-width: 760px)')

    // Narrow table containers scroll inside their own bounds instead of overflowing the document.
    expect(css).toContain('@media (max-width: 1023.98px)')
    expect(css).toMatch(/:has\(>\s*\.mantine-Table-table\)[^}]*overflow-x:\s*auto;/)
    expect(css).toMatch(/:has\(>\s*\.mantine-Table-table\)[^}]*min-width:\s*0;/)

    // Settings containers and cards stay shrinkable in grid/flex layouts.
    expect(css).toMatch(/\.gg-settings-body[\s\S]*?min-width:\s*0;/)
    expect(css).toContain('max-width: min(460px, 100%);')
  })

  it('wires --gg-row-h density tokens into Mantine and plain table cell vertical padding', () => {
    const css = read('src/app/(frontend)/styles.css')

    // All three density scales remain defined on :root.
    expect(css).toMatch(/:root\s*\{[^}]*--gg-row-h:\s*36px;/)
    expect(css).toMatch(/:root\[data-density='compact'\]\s*\{[^}]*--gg-row-h:\s*28px;/)
    expect(css).toMatch(/:root\[data-density='comfortable'\]\s*\{[^}]*--gg-row-h:\s*36px;/)
    expect(css).toMatch(/:root\[data-density='spacious'\]\s*\{[^}]*--gg-row-h:\s*44px;/)

    // Mantine Table cells derive padding-block from --gg-row-h (not hardcoded 8px).
    const cellRule = css.match(/main\s+\.mantine-Table-td,\s*main\s+\.mantine-Table-th\s*\{([^}]*)\}/)
    expect(cellRule).not.toBeNull()
    expect(cellRule![1]).toContain('padding-block:')
    expect(cellRule![1]).toContain('var(--gg-row-h)')
    expect(cellRule![1]).not.toMatch(/padding-block:\s*8px;/)

    // Mantine's own vertical spacing token and plain HTML tables also track --gg-row-h.
    expect(css).toMatch(/main\s+\.mantine-Table-table\s*\{[^}]*--table-vertical-spacing:[^;]*var\(--gg-row-h\)/)
    expect(css).toMatch(/table:not\(\[class\]\)\s+th,\s*table:not\(\[class\]\)\s+td\)\s*\{[^}]*padding:[^;]*var\(--gg-row-h\)/)
  })

  it('keeps docs/decisions.md and docs/areas/ux-ui.md consistent with the 768px window minimum', () => {
    const decisions = read('docs/decisions.md')
    expect(decisions).toMatch(/\|\s*2026-12-07\s*\|[^|\n]*768px[^|\n]*--gg-row-h/)
    expect(decisions).toContain('960px')
    expect(decisions).toContain('768px')

    const uxUi = read('docs/areas/ux-ui.md')
    expect(uxUi).toContain('below 768 px wide')
    expect(uxUi).toContain('768 px window minimum')
    expect(uxUi).toContain('**Window minimum** 768 px')
    expect(uxUi).not.toContain('1024 px')
  })

  it('preserves existing layout e2e assertions and adds 768px/960px half-screen overflow coverage', () => {
    const e2e = read('tests/e2e/layout.e2e.spec.ts')
    expect(e2e).toContain('await setWindow(1100)')
    expect(e2e).toContain('await setWindow(1600)')
    expect(e2e).toContain("getByTestId('drawer-open-meta')")
    expect(e2e).toContain('for (const width of [768, 960])')
    expect(e2e).toContain('document.documentElement.scrollWidth')
    expect(e2e).toContain("path: '/'")
    expect(e2e).toContain("path: '/files'")
    expect(e2e).toContain("path: '/tasks'")
    expect(e2e).toContain("path: '/settings'")
  })
})
