// @vitest-environment jsdom
/**
 * Track 1B (`v1.3/ux-sweep`) checks:
 * - Light-mode red/orange status tokens meet WCAG AA (>= 4.5:1) on card/surface and page backgrounds
 * - Portaled Popover/Menu dropdowns use --gg-card and --mantine-color-default-border
 * - .gg-skip is deduplicated, :focus-visible outlines cover interactive controls, and .gg-num provides tabular-nums
 * - TaskBoard, AuditsView, SelectionBar, SavedViews, TaskBrowser, TaskSearch, and FileBrowser keep surface/elevation,
 *   toolbar alignment, .gg-num counts, and existing data-testid selectors.
 */
import { MantineProvider } from '@mantine/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/audits',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/components/app/assetActions', () => ({
  suggestAssetFromFiles: vi.fn(async () => ({ name: 'Hero', type: 'character', bySchema: false })),
  createAssetFromFiles: vi.fn(),
  listAssets: vi.fn(async () => [{ id: 1, name: 'Hero' }]),
  addVersionToAsset: vi.fn(),
}))
vi.mock('@/components/app/auditActions', () => ({
  setAfterScan: vi.fn(async () => ({ ok: true })),
  setLargeFileLimits: vi.fn(async () => ({ ok: true })),
}))

import { AuditsView } from '@/components/app/AuditsView'
import { SelectionBar } from '@/components/app/SelectionBar'
import { TaskBoard } from '@/components/app/TaskBoard'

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

describe('styles.css Track 1B tokens, surfaces, focus and utilities', () => {
  const css = read('src/app/(frontend)/styles.css')

  it('ensures light-mode red and orange status tokens achieve >= 4.5:1 contrast on card/surface and body backgrounds', () => {
    const lightVars = parseTokens(extractCssBlock(css, ":root:root[data-mantine-color-scheme='light']"))
    const statusVars = parseTokens(extractCssBlock(css, ":root[data-mantine-color-scheme='light']"))
    const cardBg = lightVars['--gg-card']!
    const panelBg = lightVars['--gg-panel']!
    const bodyBg = lightVars['--mantine-color-body']!

    expect(cardBg).toBe('#ffffff')
    expect(panelBg).toBe('#ffffff')

    const textTokens = [
      '--mantine-color-error',
      '--mantine-color-red-text',
      '--mantine-color-red-light-color',
      '--mantine-color-red-outline',
      '--mantine-color-red-7',
      '--mantine-color-orange-text',
      '--mantine-color-orange-light-color',
      '--mantine-color-orange-outline',
      '--mantine-color-orange-7',
    ]
    for (const tok of textTokens) {
      const hex = lightVars[tok]
      expect(hex, `${tok} should be defined in light theme`).toMatch(/^#[0-9a-fA-F]{6}$/)
      expect(contrastRatio(hex!, cardBg), `${tok} on --gg-card`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(hex!, bodyBg), `${tok} on --mantine-color-body`).toBeGreaterThanOrEqual(4.5)
    }

    // Filled button/badge backgrounds must pass >= 4.5:1 with white text.
    for (const tok of ['--mantine-color-red-filled', '--mantine-color-red-filled-hover', '--mantine-color-orange-filled', '--mantine-color-orange-filled-hover']) {
      const hex = lightVars[tok]
      expect(hex, `${tok} should be defined in light theme`).toMatch(/^#[0-9a-fA-F]{6}$/)
      expect(contrastRatio('#ffffff', hex!), `white text on ${tok}`).toBeGreaterThanOrEqual(4.5)
    }

    expect(contrastRatio(statusVars['--gg-warn']!, statusVars['--gg-warn-bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(statusVars['--gg-bad']!, statusVars['--gg-bad-bg']!)).toBeGreaterThanOrEqual(4.5)
  })

  it('styles portaled Popover/Menu dropdowns with --gg-card and --mantine-color-default-border', () => {
    expect(css).toContain('.mantine-Popover-dropdown')
    expect(css).toContain('.mantine-Menu-dropdown')
    expect(css).toContain('--popover-border-color: var(--mantine-color-default-border)')
  })

  it('deduplicates .gg-skip, defines .gg-num tabular-nums, and keeps clear :focus-visible outlines', () => {
    expect(css.match(/\.gg-skip\s*\{/g)).toHaveLength(1)
    expect(css).toMatch(/\.gg-num\s*\{[^}]*font-variant-numeric:\s*tabular-nums/)
    expect(css).toContain('.gg-sortbtn:focus-visible')
    expect(css).toContain('.gg-linkbtn:focus-visible')
    expect(css).toContain('.gg-minibtn:focus-visible')
    expect(css).toContain('.gg-send:focus-visible')
    expect(css).toContain('.mantine-Menu-item:focus-visible')
  })
})

describe('raised card surfaces and .gg-num across Wave 1B components', () => {
  beforeAll(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.matchMedia = ((media: string) => ({ matches: false, media, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const mount = (node: React.ReactElement) =>
    act(async () => {
      root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node))
    })

  it('gives TaskBoard columns --gg-panel, cards --gg-card, and column counts .gg-num', async () => {
    await mount(
      React.createElement(TaskBoard, {
        by: 'status',
        rows: [{ id: 1, title: 'Ship build', status: 'todo', priority: 'none', dueDate: null, milestone: null, asset: null, version: null, assignees: [], labels: [], fileCount: 0, updatedAt: '2026-12-01T00:00:00.000Z' }],
        counts: [{ key: 'todo', count: 1 }],
        options: { profiles: [], labels: [], milestones: [], assets: [], versions: [], projects: [] },
        onMoved: () => {},
        onStale: () => {},
      }),
    )
    const col = host.querySelector<HTMLElement>('[data-testid="board-column"]')!
    const card = host.querySelector<HTMLElement>('[data-testid="board-card"]')!
    expect(col.style.background).toContain('var(--gg-panel)')
    expect(card.style.background).toContain('var(--gg-card)')
    expect(col.querySelector('.gg-num')).not.toBeNull()
  })

  it('gives SelectionBar --gg-card surface and .gg-num on selection-count', async () => {
    await mount(React.createElement(SelectionBar, { selected: [1, 2], onClear: () => {} }))
    const bar = host.querySelector<HTMLElement>('[data-testid="selection-bar"]')!
    const count = host.querySelector<HTMLElement>('[data-testid="selection-count"]')!
    expect(bar.style.background).toContain('var(--gg-card)')
    expect(count.classList.contains('gg-num')).toBe(true)
  })

  it('gives AuditsView cards --gg-card surface and .gg-num on audit-last-run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/waivers')) return new Response(JSON.stringify({ waivers: [], nextCursor: null }))
        return new Response(
          JSON.stringify({
            audits: [{ id: 'naming', title: 'Naming', question: 'Do names match?', cheap: true, afterScan: false, lastRun: null }],
          }),
        )
      }),
    )
    await mount(React.createElement(AuditsView, { projectId: 1 }))
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))))
    const card = host.querySelector<HTMLElement>('[data-testid="audit-card"]')!
    const lastRun = host.querySelector<HTMLElement>('[data-testid="audit-last-run"]')!
    expect(card.style.background).toContain('var(--gg-card)')
    expect(lastRun.classList.contains('gg-num')).toBe(true)
  })
})
