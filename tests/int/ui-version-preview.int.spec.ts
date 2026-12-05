// @vitest-environment jsdom
/**
 * Behaviour tests for the inline VersionPreview on `/versions/[id]`: file switcher strip,
 * 1-click inline compare with v(n-1), and honest handling of empty, missing, code, and
 * non-previewable files.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { VersionPreview, type VersionPreviewItem } from '@/components/app/VersionPreview'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import type { PreviewSource } from '@/preview'

vi.mock('@/components/app/PreviewWithPrefs', () => ({
  PreviewWithPrefs: ({ source }: { source: PreviewSource }) =>
    React.createElement('div', { 'data-testid': 'mock-preview', 'data-kind': source.kind }, source.kind === 'image' ? source.url : source.kind),
}))

vi.mock('@/components/app/CompareWithPrefs', () => ({
  CompareWithPrefs: ({ a, b }: { a: { label: string; source: PreviewSource }; b: { label: string; source: PreviewSource } }) =>
    React.createElement('div', { 'data-testid': 'mock-compare', 'data-a': a.label, 'data-b': b.label }, `${a.label} vs ${b.label}`),
}))

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({
    matches: false,
    media: '',
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

let root: Root
let box: HTMLDivElement
beforeEach(() => {
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

type ShellProps = React.ComponentProps<typeof PrefsProvider>
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(React.createElement(PrefsProvider, { initialPrefs: {}, profileId: '1' } as ShellProps, el)))
}
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
}

const imgItem = (id: number, name: string, prev?: VersionPreviewItem['previous']): VersionPreviewItem => ({
  id,
  name,
  relPath: `art/${name}`,
  status: 'present',
  isCode: false,
  source: { kind: 'image', url: `/files/${id}/raw` },
  previous: prev ?? null,
})

describe('VersionPreview', () => {
  it('shows an empty message when the version has no files', async () => {
    await render(React.createElement(VersionPreview, { versionId: 10, versionNumber: 1, items: [] }))
    expect(byId('version-preview-empty')?.textContent).toContain('No files in this version')
  })

  it('defaults to the first previewable file, switches files, and toggles inline v(n-1) compare', async () => {
    const items: VersionPreviewItem[] = [
      { id: 1, name: 'missing.png', relPath: 'art/missing.png', status: 'missing', isCode: false, source: null, previous: null },
      imgItem(2, 'hero_v2.png', {
        versionId: 9,
        versionNumber: 1,
        fileId: 20,
        fileName: 'hero_v1.png',
        source: { kind: 'image', url: '/files/20/raw' },
      }),
      imgItem(3, 'hero_mask.png', null),
    ]

    await render(React.createElement(VersionPreview, { versionId: 10, versionNumber: 2, items }))

    // Picks hero_v2.png over missing.png by default
    expect(byId('mock-preview')?.textContent).toBe('/files/2/raw')
    expect(byId('version-preview-active-link')?.getAttribute('href')).toBe('/files/2')

    // Compare with v1 toggle switches inline to CompareWithPrefs
    const toggle = byId<HTMLButtonElement>('version-preview-compare-toggle')!
    expect(toggle.textContent).toBe('Compare with v1')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')

    await click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(toggle.textContent).toBe('Exit compare (v1)')
    expect(byId('mock-compare')?.getAttribute('data-a')).toBe('v1: hero_v1.png')
    expect(byId('mock-compare')?.getAttribute('data-b')).toBe('v2: hero_v2.png')
    expect(byId('version-preview-compare-full')?.getAttribute('href')).toBe('/compare?a=20&b=2&va=9&vb=10')

    // Switching to a file without a counterpart exits compare mode cleanly
    const switcherButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="version-preview-file"]'))
    expect(switcherButtons).toHaveLength(3)
    expect(switcherButtons[1]!.getAttribute('aria-pressed')).toBe('true')

    await click(switcherButtons[2]!)
    expect(switcherButtons[2]!.getAttribute('aria-pressed')).toBe('true')
    expect(byId('mock-compare')).toBeNull()
    expect(byId('version-preview-compare-toggle')).toBeNull()
    expect(byId('mock-preview')?.textContent).toBe('/files/3/raw')
  })

  it('refuses code files and explains missing or non-previewable files honestly', async () => {
    const items: VersionPreviewItem[] = [
      { id: 4, name: 'player.gd', relPath: 'scripts/player.gd', status: 'present', isCode: true, source: null, previous: null },
      { id: 5, name: 'gone.glb', relPath: 'art/gone.glb', status: 'missing', isCode: false, source: null, previous: null },
      { id: 6, name: 'notes.bin', relPath: 'art/notes.bin', status: 'present', isCode: false, source: { kind: 'none', reason: 'no preview for this file type' }, previous: null },
    ]

    await render(React.createElement(VersionPreview, { versionId: 11, versionNumber: 1, items }))
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="version-preview-file"]'))

    expect(byId('mock-preview')).toBeNull()
    expect(byId('version-preview-compare-toggle')).toBeNull()
    expect(byId('version-preview-unavailable')?.textContent).toContain('Code files are tracked, not previewed.')

    await click(buttons[1]!)
    expect(byId('version-preview-unavailable')?.textContent).toContain('not present on disk (missing)')

    await click(buttons[2]!)
    expect(byId('version-preview-unavailable')?.textContent).toContain('no preview for this file type')
  })
})
