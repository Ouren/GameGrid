// @vitest-environment jsdom
/**
 * The GitHub mark: the file is the exact one GitHub published (hash), its license and credit sit next to it and the
 * licence check accepts the folder, the component draws that very path in the current text colour, it is decorative
 * unless it stands alone (then it is named GitHub), and Settings > Credits carries the notice and the trademark line.
 * Modules under test: TrackerMark.tsx and src/components/app/github-mark/.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { GITHUB_MARK_PATH, TrackerMark } from '@/components/app/TrackerMark'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const FOLDER = 'src/components/app/github-mark'

describe('the GitHub mark files', () => {
  it('is the file GitHub published, unchanged', () => {
    const bytes = readFileSync(join(process.cwd(), FOLDER, 'mark-github-24.svg'))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('bce494189797623c34e39a41c2c38a132bdca23ce4e6ac06b70116ed7e91ce26')
    const svg = bytes.toString('utf8')
    // Plain path data: no script, no style, no link, nothing but an svg and one path.
    expect([...svg.matchAll(/<([a-zA-Z]+)/g)].map((m) => m[1])).toEqual(['svg', 'path'])
    expect(svg).not.toMatch(/script|href|style|onload/i)
  })

  it('has its MIT license and a credit that names the file, the release, the owner and the trademark', () => {
    expect(read(`${FOLDER}/LICENSE`)).toMatch(/MIT License[\s\S]*GitHub Inc\./)
    const credits = read(`${FOLDER}/CREDITS.md`)
    expect(credits).toContain('mark-github-24.svg')
    expect(credits).toContain('@primer/octicons-react-symbols@0.9.0')
    expect(credits).toContain('bce494189797623c34e39a41c2c38a132bdca23ce4e6ac06b70116ed7e91ce26')
    expect(credits).toMatch(/trademarks[\s\S]*not affiliated/i)
  })

  it('passes the repository’s asset licence check', () => {
    expect(() => execFileSync('node', ['scripts/check-asset-licenses.mjs'], { cwd: process.cwd(), stdio: 'pipe' })).not.toThrow()
  })

  it('is drawn from exactly that path', () => {
    const d = /<path d="([^"]+)"/.exec(read(`${FOLDER}/mark-github-24.svg`))![1]
    expect(GITHUB_MARK_PATH).toBe(d)
  })
})

let host: HTMLDivElement
let root: Root
beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the mark on screen', () => {
  it('follows the text colour, so it works in light and dark, with no frame', async () => {
    await act(async () => root.render(React.createElement(TrackerMark, { size: 20 })))
    const svg = host.querySelector('svg')!
    expect(svg.getAttribute('fill')).toBe('currentColor')
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.getAttribute('width')).toBe('20')
    expect(svg.querySelectorAll('path')).toHaveLength(1)
    expect(svg.querySelector('rect, circle, filter')).toBeNull() // no frame, no glow
    expect(svg.dataset.tracker).toBe('github')
  })

  it('is hidden from a screen reader beside text, and named GitHub when it stands alone', async () => {
    await act(async () => root.render(React.createElement(TrackerMark)))
    expect(host.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true')
    expect(host.querySelector('svg')!.getAttribute('role')).toBeNull()
    await act(async () => root.render(React.createElement(TrackerMark, { label: true })))
    expect(host.querySelector('svg')!.getAttribute('role')).toBe('img')
    expect(host.querySelector('svg')!.getAttribute('aria-label')).toBe('GitHub')
    expect(host.querySelector('svg')!.getAttribute('aria-hidden')).toBeNull()
  })
})

describe('where it is used', () => {
  it('sits with the GitHub settings, the task header chip, the Send button and the sign-in line, and its notice is in Credits', () => {
    expect(read('src/components/app/SettingsForm.tsx')).toContain('<ServiceTitle>GitHub</ServiceTitle>')
    expect(read('src/components/app/SettingsForm.tsx')).toContain('credits-github-mark')
    expect(read('src/components/app/SettingsForm.tsx')).toContain('GameGrid is not affiliated with, endorsed by or sponsored by GitHub')
    expect(read('src/components/tasks/github/TaskGithubSettings.tsx')).toContain('<ServiceTitle>GitHub issues for')
    expect(read('src/components/tasks/sync/SyncBadge.tsx')).toContain('<TrackerMark')
    expect(read('src/components/tasks/tracker/TrackerCard.tsx')).toContain('<SyncBadge')
    expect(read('src/components/tasks/sync/SendButton.tsx')).toContain('<TrackerMark')
    expect(read('src/components/app/GithubSignInState.tsx')).toContain('<TrackerMark')
  })
})
