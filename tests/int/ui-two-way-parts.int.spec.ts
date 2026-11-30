// @vitest-environment jsdom
/** The two-way screens' pieces: the state line and its actions, the banner and the conflict prompt. */
import { MantineProvider } from '@mantine/core'
import React, { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConflictPrompt } from '@/components/tasks/github/ConflictPrompt'
import { ConnectionNotice, SyncLine } from '@/components/tasks/github/twoWayParts'
import { fieldName, sayTarget, sideText } from '@/components/tasks/github/twoWayView'
import type { ChooseBody, FieldSync } from '@/tasks/sync/screenTypes'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (node: React.ReactNode) => act(async () => root.render(React.createElement(MantineProvider, null, node)))
const click = (el: Element) => act(async () => void (el as HTMLElement).click())
const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const one = (id: string) => all(id)[0]!
const described = (el: Element) => document.getElementById(el.getAttribute('aria-describedby')!)!.textContent

const title: FieldSync = {
  field: 'title',
  state: 'conflict',
  screen: 'choice',
  rows: [],
  before: { kind: 'text', text: 'Old title' },
  mine: { kind: 'text', text: 'My <b>title</b>' },
  github: { kind: 'text', text: 'Their title' },
  mineBy: { profile: 'Ana', at: '2026-01-02T03:04:00.000Z' },
  githubBy: null,
}
const label: FieldSync = { field: 'labels', element: 'bug', state: 'choice-pending', reason: 'setup-fill', screen: 'choice', rows: [], mine: { kind: 'present', present: true }, github: { kind: 'present', present: false } }
const refused: FieldSync = { field: 'milestone', state: 'choice-pending', reason: 'not-applied', screen: 'not-applied', rows: [] }

describe('SyncLine', () => {
  it('names each action by the field and describes it by the line, and says the state in words', async () => {
    const onAction = vi.fn()
    const said = sayTarget({ state: 'local-pending', rows: [{ key: 'k9', state: 'held', holdReason: 'needs-confirmation' }] })
    await draw(React.createElement(SyncLine, { name: 'Title', said, onAction }))
    expect(one('tw-line').textContent).toContain('Held')
    const review = one('tw-action-review')
    expect(review.getAttribute('aria-label')).toBe('Review and send: Title')
    expect(described(review)).toBe('Held: it needs your confirmation.')
    await click(review)
    expect(onAction).toHaveBeenCalledWith('review', 'k9')
  })

  it('greys every action while one runs, keeps them focusable, and ignores a press', async () => {
    const onAction = vi.fn()
    const said = sayTarget({ state: 'local-pending', rows: [{ key: 'k1', state: 'failed', error: 'network' }] })
    await draw(React.createElement(SyncLine, { name: 'Title', said, onAction, busy: 'retry' }))
    const retry = one('tw-action-retry') as HTMLButtonElement
    expect(retry.getAttribute('aria-disabled')).toBe('true')
    expect(retry.disabled).toBe(false)
    await click(retry)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('draws nothing for a field that is in step', async () => {
    await draw(React.createElement(SyncLine, { name: 'Title', said: sayTarget({ state: 'clean', rows: [] }), onAction: () => {} }))
    expect(all('tw-line')).toHaveLength(0)
  })

  it('says a connection problem once, and nothing when there is none', async () => {
    await draw(React.createElement(ConnectionNotice, { banner: 'grant-missing', repo: 'owner/repo' }))
    expect(one('tw-banner').textContent).toContain('not allowed to write to owner/repo')
    await draw(React.createElement(ConnectionNotice, { banner: null, repo: 'owner/repo' }))
    expect(all('tw-banner')).toHaveLength(0)
  })
})

describe('ConflictPrompt', () => {
  const props = { onChoose: async () => ({}), announce: () => {} }

  it('asks only about fields that need a choice, without taking the focus', async () => {
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title, label, refused] }))
    expect(all('tw-conflict').map((b) => b.dataset.target)).toEqual(['title', 'labels:bug'])
    expect(host.querySelector('h3')!.textContent).toBe('Needs your choice: 2 fields')
    expect(document.activeElement).toBe(document.body)
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [refused] }))
    expect(host.textContent).not.toContain('Needs your choice')
  })

  it('shows before, yours and GitHub’s as plain text, and does not invent who changed GitHub’s', async () => {
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title] }))
    const block = one('tw-conflict')
    expect(block.textContent).toContain('Old title')
    expect(block.textContent).toContain('My <b>title</b>')
    expect(block.querySelector('b')).toBeNull()
    expect(block.textContent).toContain('by Ana')
    expect(block.textContent).toContain('who changed it, and when, is not known')
    for (const side of block.querySelectorAll('[role="group"][aria-labelledby]')) expect(side.getAttribute('tabindex')).toBe('0')
  })

  it('words a value never synced without a Before, with the fill’s own choices', async () => {
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [label] }))
    expect(host.textContent).not.toContain('Before (')
    expect(host.textContent).toContain('Only one side has a value.')
    expect(one('tw-keep-mine').textContent).toBe('Send mine')
    expect(one('tw-take-github').textContent).toBe('Use GitHub’s')
    expect(fieldName('labels', 'bug')).toBe('Label “bug”')
    expect(sideText({ kind: 'present', present: false }, 'labels')).toBe('Not on the issue')
  })

  it('says what each choice does before it is pressed, and sends the GitHub value that was shown', async () => {
    const onChoose = vi.fn(async (_body: ChooseBody) => ({}))
    const announce = vi.fn()
    await draw(React.createElement(ConflictPrompt, { fields: [title], onChoose, announce }))
    expect(described(one('tw-keep-mine'))).toContain('replacing GitHub’s')
    expect(described(one('tw-decide-later'))).toBe('Nothing changes on either side.')
    await click(one('tw-take-github'))
    expect(onChoose).toHaveBeenCalledWith({ field: 'title', choice: 'take-github', seenGithub: { kind: 'text', text: 'Their title' } })
    expect(announce).toHaveBeenCalledWith('Title: took GitHub’s.')
  })

  it('keeps the question and says why when a choice is refused', async () => {
    const announce = vi.fn()
    await draw(React.createElement(ConflictPrompt, { fields: [title], onChoose: async () => ({ error: 'GitHub changed again. Look at the new value.' }), announce }))
    await click(one('tw-keep-mine'))
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('GitHub changed again. Look at the new value.')
    expect(all('tw-conflict')).toHaveLength(1)
    expect(announce).not.toHaveBeenCalled()
  })

  it('moves the focus to the next question once one is settled, and to the heading after the last', async () => {
    function Page() {
      const [fields, setFields] = useState([title, label])
      return React.createElement(ConflictPrompt, {
        fields,
        announce: () => {},
        onChoose: async (body: ChooseBody) => {
          setFields((was) => was.filter((f) => f.field !== body.field))
          return {}
        },
      })
    }
    await draw(React.createElement(Page))
    await click(all('tw-take-github')[0]!)
    expect((document.activeElement as HTMLElement).dataset.target).toBe('labels:bug')
    await click(one('tw-take-github'))
    expect(document.activeElement?.tagName).toBe('H3')
    expect(document.activeElement?.textContent).toBe('Nothing left to choose')
  })

  it('folds a question for later without posting anything, and moves the focus with it', async () => {
    const onChoose = vi.fn(async () => ({}))
    await draw(React.createElement(ConflictPrompt, { fields: [title], onChoose, announce: () => {} }))
    await click(one('tw-decide-later'))
    expect(onChoose).not.toHaveBeenCalled()
    expect(host.textContent).toContain('nothing is sent or replaced')
    expect(document.activeElement?.textContent).toBe('Choose now')
    await click(document.activeElement!)
    expect(document.activeElement).toBe(one('tw-conflict'))
    expect(all('tw-keep-mine')).toHaveLength(1)
  })
})
