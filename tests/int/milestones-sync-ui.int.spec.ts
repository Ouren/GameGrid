// @vitest-environment jsdom
/**
 * The Milestones pages show where each milestone comes from (GameGrid only, a GitHub repository's, deleted there and
 * kept here), a link to it on GitHub only for a plain owner/name, the counts read from GitHub, a clash, what stays in
 * GameGrid, and a choice where both sides changed a field. Modules under test: milestoneView.ts (the words),
 * MilestoneChoice.tsx (the choice, the route replaced) and the two page files (source text).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: () => {} }) }))

import { MilestoneChoice } from '@/components/app/MilestoneChoice'
import { choiceError, clashText, conflictFields, countsText, originOf, originText, remoteMilestoneUrl, stayingFields } from '@/components/app/milestoneView'
import type { MilestoneSource } from '@/components/app/milestoneView'

const github: MilestoneSource = { source: { repo: 'studio/game', number: 3, counts: { open: 2, closed: 5 }, readAt: '2026-12-02T10:00:00.000Z' }, repos: ['studio/game'], gone: false, clashes: [], fields: {} }

describe('where a milestone comes from', () => {
  it('says only in GameGrid, from a repository, or deleted on GitHub and kept here', () => {
    expect(originOf(undefined)).toEqual({ kind: 'local' })
    expect(originText(undefined, 1)).toBe('Only in GameGrid.')
    expect(originOf(github)).toEqual({ kind: 'github', repo: 'studio/game', number: 3 })
    expect(originText(github, 1)).toBe('From GitHub, milestone 3.')
    expect(originText(github, 2)).toBe('From studio/game, milestone 3.') // the repository is named when the connection has several
    const gone = { ...github, source: null, gone: true }
    expect(originOf(gone)).toEqual({ kind: 'gone' })
    expect(originText(gone, 1)).toBe('Deleted on GitHub, kept here.')
  })

  it('links to GitHub only for a plain owner/name and a real number', () => {
    expect(remoteMilestoneUrl('example-owner/game', 3)).toBe('https://github.com/example-owner/game/milestone/3')
    for (const bad of ['studio', 'a/b/c', 'javascript:alert(1)//x', 'a b/c', '../x/y', '']) expect(remoteMilestoneUrl(bad, 3), bad).toBeNull()
    expect(remoteMilestoneUrl('studio/game', 0)).toBeNull()
  })

  it('counts what GitHub reports, names a clash, and splits what stays from what needs a choice', () => {
    expect(countsText({ open: 1, closed: 4 })).toBe('1 issue open, 4 closed on GitHub')
    expect(countsText({ open: 2, closed: 0 })).toBe('2 issues open, 0 closed on GitHub')
    expect(countsText(null)).toBeNull()
    expect(clashText(['studio/game #7'])).toBe('GitHub also has studio/game #7 with this title. It is not merged.')
    expect(clashText([])).toBeNull()
    const v: MilestoneSource = { ...github, fields: { dueOn: { state: 'conflict', local: '2026-12-10', remote: '2026-12-12' }, description: { state: 'local', local: 'mine', remote: null } } }
    expect(conflictFields(v).map(([f]) => f)).toEqual(['dueOn'])
    expect(stayingFields(v).map(([f]) => f)).toEqual(['description'])
  })

  it('explains each refusal of the choice', () => {
    expect(choiceError(409)).toContain('already has GitHub’s title')
    expect(choiceError(404)).toBe('This milestone is not on GitHub any more.')
    expect(choiceError(500)).toBe('Could not save your choice.')
  })
})

let host: HTMLDivElement
let root: Root
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})
beforeEach(() => {
  refresh.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
const draw = () => act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(MilestoneChoice, { milestoneId: 12, field: 'dueOn', mine: '2026-12-10', theirs: '<b>2026-12-12</b>' }))))
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())

describe('the choice where both changed a field', () => {
  it('shows both values as text and posts the choice, then reads the page again', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await draw()
    expect(byId('milestone-conflict-dueOn')!.getAttribute('role')).toBe('group')
    expect(byId('milestone-conflict-dueOn')!.textContent).toContain('2026-12-10')
    // GitHub's text is only ever text: no element comes out of it.
    expect(byId('milestone-conflict-dueOn')!.querySelector('b b')).toBeNull()
    expect(byId('milestone-conflict-dueOn')!.textContent).toContain('<b>2026-12-12</b>')
    await click(byId('milestone-use-theirs'))
    expect(fetchMock).toHaveBeenCalledWith('/runtime/milestones/12/remote', expect.objectContaining({ method: 'POST', body: JSON.stringify({ field: 'dueOn', choice: 'theirs' }) }))
    expect(refresh).toHaveBeenCalled()
    await click(byId('milestone-keep-mine'))
    expect(fetchMock).toHaveBeenLastCalledWith('/runtime/milestones/12/remote', expect.objectContaining({ body: JSON.stringify({ field: 'dueOn', choice: 'mine' }) }))
  })

  it('says why when the title is taken, and changes nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 409 })))
    await draw()
    await click(byId('milestone-use-theirs'))
    expect(byId('milestone-choice-error')!.getAttribute('role')).toBe('alert')
    expect(byId('milestone-choice-error')!.textContent).toContain('already has GitHub’s title')
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('the pages', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('say there is no GitHub connection, with a way to connect, and use the mark beside what comes from GitHub', () => {
    const list = read('src/app/(frontend)/milestones/page.tsx')
    expect(list).toContain('No GitHub connection in this project')
    expect(list).toContain('href="/settings#h-gh"')
    expect(list).toContain('<TrackerMark')
    const detail = read('src/app/(frontend)/milestones/[id]/page.tsx')
    expect(detail).toContain('there is no GitHub connection in this project')
    expect(detail).toContain('<MilestoneChoice')
    expect(detail).toContain('target="_blank" rel="noopener noreferrer"')
  })
})
