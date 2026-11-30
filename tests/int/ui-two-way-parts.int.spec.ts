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
const refused: FieldSync = { field: 'milestone', state: 'choice-pending', reason: 'not-applied', screen: 'not-applied', rows: [], mine: { kind: 'milestone', milestone: { number: 2, title: 'Beta' } }, github: { kind: 'milestone', milestone: null } }
const kept: FieldSync = { field: 'priority', state: 'kept', reason: 'kept-local', screen: 'kept', rows: [], mine: { kind: 'option', option: { id: 'h', name: 'High' } }, github: { kind: 'option', option: { id: 'l', name: 'Low' } } }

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

  it('does not pull the focus back once the person has clicked away to blank space', async () => {
    const line = (rows: Parameters<typeof sayTarget>[0]['rows']) => React.createElement(SyncLine, { name: 'Title', said: sayTarget({ state: 'local-pending', rows }), onAction: () => {} })
    await draw(line([{ key: 'k1', state: 'failed', error: 'network' }]))
    await act(async () => one('tw-action-retry').focus())
    await act(async () => one('tw-action-retry').blur())
    await draw(line([{ key: 'k1', state: 'sending' }]))
    expect(document.activeElement).toBe(document.body)
  })

  it('keeps the focus in the line when the pressed button goes away, and when the field comes into step', async () => {
    const line = (rows: Parameters<typeof sayTarget>[0]['rows'], state: 'local-pending' | 'clean' = 'local-pending') => React.createElement(SyncLine, { name: 'Title', said: sayTarget({ state, rows }), onAction: () => {} })
    await draw(line([{ key: 'k1', state: 'failed', error: 'network' }]))
    await act(async () => one('tw-action-retry').focus())
    await draw(line([{ key: 'k1', state: 'sending' }]))
    expect(document.activeElement).toBe(one('tw-line'))
    expect(one('tw-line').getAttribute('aria-label')).toBe('Title: Sending…')
    await draw(line([], 'clean'))
    expect(document.activeElement).toBe(one('tw-line'))
    expect(one('tw-line').textContent).toBe('Title: synced.')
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
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title, label, kept] }))
    expect(all('tw-conflict').map((b) => b.dataset.target)).toEqual(['title', 'labels:bug'])
    expect(host.querySelector('h3')!.textContent).toBe('Needs your choice: 2 fields')
    expect(document.activeElement).toBe(document.body)
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [kept] }))
    expect(host.textContent).not.toContain('Needs your choice')
  })

  it('asks nothing while the issue is missing or moved, which outranks every question', async () => {
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [{ ...title, screen: 'missing' }, { ...label, screen: 'moved' }] }))
    expect(all('tw-conflict')).toHaveLength(0)
  })

  it('shows both values before a value GitHub did not apply can be replaced', async () => {
    const onChoose = vi.fn(async (_body: ChooseBody) => ({}))
    await draw(React.createElement(ConflictPrompt, { fields: [refused], onChoose, announce: () => {} }))
    expect(host.textContent).toContain('Beta')
    expect(host.textContent).toContain('None')
    await click(one('tw-take-github'))
    expect(onChoose).toHaveBeenCalledWith({ field: 'milestone', choice: 'take-github', seenGithub: { kind: 'milestone', milestone: null } })
  })

  it('asks about a kept field only when the person asked, shows both values, and can be cancelled', async () => {
    const onCloseAsked = vi.fn()
    const onChoose = vi.fn(async (_body: ChooseBody) => ({}))
    await draw(React.createElement(ConflictPrompt, { fields: [kept], asked: new Set(['priority']), onCloseAsked, onChoose, announce: () => {} }))
    expect(host.textContent).toContain('replaces GitHub’s')
    expect(host.textContent).toContain('Low')
    await click(one('tw-cancel-sync'))
    expect(onCloseAsked).toHaveBeenCalledWith('priority')
    expect(onChoose).not.toHaveBeenCalled()
    await click(one('tw-keep-mine'))
    expect(onChoose).toHaveBeenCalledWith({ field: 'priority', choice: 'sync-again', seenGithub: { kind: 'option', option: { id: 'l', name: 'Low' } } })
  })

  it('never accepts a GitHub value that arrived while the question was open until the person has seen it', async () => {
    const onChoose = vi.fn(async (_body: ChooseBody) => ({}))
    const announce = vi.fn()
    const props = { onChoose, announce }
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title] }))
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [{ ...title, github: { kind: 'text', text: 'Other title' } }] }))
    expect(announce).toHaveBeenCalledWith('Title: GitHub changed this again. Check the new value.')
    for (const id of ['tw-keep-mine', 'tw-take-github']) {
      expect(one(id).getAttribute('aria-disabled')).toBe('true')
      await click(one(id))
    }
    expect(onChoose).not.toHaveBeenCalled()
    await click(one('tw-seen'))
    await click(one('tw-take-github'))
    expect(onChoose).toHaveBeenCalledWith({ field: 'title', choice: 'take-github', seenGithub: { kind: 'text', text: 'Other title' } })
  })

  it('offers nothing that replaces or sends while GitHub’s value has not been read', async () => {
    const onChoose = vi.fn(async () => ({}))
    await draw(React.createElement(ConflictPrompt, { fields: [{ ...title, github: undefined }], onChoose, announce: () => {} }))
    await click(one('tw-take-github'))
    await click(one('tw-keep-mine'))
    expect(onChoose).not.toHaveBeenCalled()
    expect(host.textContent).toContain('hasn’t been read yet')
  })

  it('keeps the focus when a sync settles the question it was in, and leaves it alone elsewhere', async () => {
    const away = document.body.appendChild(document.createElement('button'))
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title, label] }))
    await act(async () => one('tw-take-github').focus())
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [label] }))
    expect((document.activeElement as HTMLElement).dataset.target).toBe('labels:bug')
    await act(async () => away.focus())
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [] }))
    expect(document.activeElement).toBe(away)
    away.remove()
  })

  it('leaves a person who clicked away from a question where they are when a sync settles it', async () => {
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title, label] }))
    await act(async () => one('tw-take-github').focus())
    await act(async () => one('tw-take-github').blur())
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [label] }))
    expect(document.activeElement).toBe(document.body)
  })

  it('forgets an ask to sync a kept field again once it has been answered', async () => {
    const onCloseAsked = vi.fn()
    await draw(React.createElement(ConflictPrompt, { fields: [kept], asked: new Set(['priority']), onCloseAsked, onChoose: async () => ({}), announce: () => {} }))
    await click(one('tw-keep-mine'))
    expect(onCloseAsked).toHaveBeenCalledWith('priority')
  })

  it('still says why a choice was refused when the field has gone from the list meanwhile', async () => {
    function Page() {
      const [fields, setFields] = useState([title])
      return React.createElement(ConflictPrompt, {
        fields,
        announce: () => {},
        onChoose: async () => {
          setFields([])
          return { error: 'GitHub changed again.' }
        },
      })
    }
    await draw(React.createElement(Page))
    await click(one('tw-keep-mine'))
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Title: GitHub changed again.')
  })

  it('asks afresh, not folded, when the same field needs a choice again', async () => {
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title] }))
    await click(one('tw-decide-later'))
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [] }))
    await draw(React.createElement(ConflictPrompt, { ...props, fields: [title] }))
    expect(all('tw-keep-mine')).toHaveLength(1)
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
