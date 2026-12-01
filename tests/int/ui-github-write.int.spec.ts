// @vitest-environment jsdom
/** The GitHub write screens (design rev 7): people picker, confirm button, save answers, conflict prompt and setup. */
import { MantineProvider } from '@mantine/core'
import React, { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { MAX_ASSIGNEES, PeoplePicker } from '@/components/tasks/github/PeoplePicker'
import { ConflictPrompt, type Conflict } from '@/components/tasks/github/ConflictPrompt'
import { IssueCreate, IssueEdit, rebased, textHash } from '@/components/tasks/github/IssueWrites'
import { bodyHash } from '@/tasks/sync/writes'
import { ConfirmButton, MayExist, SaveResult } from '@/components/tasks/github/writeParts'
import { notSentText } from '@/components/tasks/github/writeText'
import { WriteSetup } from '@/components/tasks/github/WriteSetup'
import { NOT_SENT_REASONS } from '@/github/writeOps'
import type { AssignableAnswer, SaveAnswer } from '@/tasks/sync/screenTypes'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Element.prototype.scrollIntoView = () => {}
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
const key = (el: Element, k: string, more: KeyboardEventInit = {}) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true, ...more })))
const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text)!
const search = () => host.querySelector<HTMLInputElement>('[data-testid="tw-people"] input')!

const people: AssignableAnswer = { people: [{ login: 'zed' }, { login: 'ana-gh', profile: { id: 1, name: 'Ana' } }], fetchedAt: '2026-01-02T03:04:00.000Z', capped: false }

function Picker({ start, answer = people, onNext, readOnly }: { start: string[]; answer?: AssignableAnswer | null; onNext?: (v: string[]) => void; readOnly?: string }) {
  const [assigned, setAssigned] = useState(start)
  return React.createElement(PeoplePicker, {
    assigned,
    answer,
    readOnly,
    onChange: (v: string[]) => {
      setAssigned(v)
      onNext?.(v)
    },
  })
}

describe('PeoplePicker', () => {
  it('lists matched people first, in two named groups, and assigns with the keyboard', async () => {
    const onNext = vi.fn()
    await draw(React.createElement(Picker, { start: [], onNext }))
    await key(search(), 'ArrowDown')
    const options = all('tw-person-option')
    expect(options.map((o) => o.textContent)).toEqual(['@ana-gh · Ana', '@zed'])
    expect(host.textContent!.indexOf('Matched to a profile')).toBeLessThan(host.textContent!.indexOf('Other people who can be assigned'))
    await key(search(), 'Enter')
    // Mantine clicks the highlighted option a tick later.
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(onNext).toHaveBeenLastCalledWith(['ana-gh'])
    expect(all('tw-assignee')[0]!.textContent).toContain('@ana-gh · Ana')
  })

  it('does not pick a second person on a second Enter, and never lets Enter submit a form', async () => {
    const onNext = vi.fn()
    await draw(React.createElement(Picker, { start: [], onNext }))
    const tick = () => act(() => new Promise((r) => setTimeout(r, 20)))
    await act(async () => search().focus())
    await key(search(), 'ArrowDown')
    await tick()
    expect(search().getAttribute('aria-activedescendant')).toBeTruthy()
    await key(search(), 'Enter')
    await tick()
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(search().getAttribute('aria-activedescendant')).toBeFalsy()
    const again = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
    await act(async () => void search().dispatchEvent(again))
    await tick()
    expect(again.defaultPrevented).toBe(true)
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(all('tw-people-said')[0]!.textContent).toContain('Assigned @ana-gh.')
    expect(host.querySelector('[role="listbox"]')!.getAttribute('aria-multiselectable')).toBe('true')
  })

  it('removes the last assignee with Backspace only on an empty search, and not on a held key', async () => {
    const onNext = vi.fn()
    await draw(React.createElement(Picker, { start: ['zed', 'ana-gh'], onNext }))
    await key(search(), 'Backspace', { repeat: true })
    expect(onNext).not.toHaveBeenCalled()
    await key(search(), 'Backspace')
    expect(onNext).toHaveBeenLastCalledWith(['zed'])
  })

  it('stops at GitHub’s limit and says why', async () => {
    const onNext = vi.fn()
    const full = Array.from({ length: MAX_ASSIGNEES }, (_, i) => `u${i}`)
    await draw(React.createElement(Picker, { start: full, onNext }))
    expect(host.textContent).toContain('Up to 10 assignees.')
    await key(search(), 'ArrowDown')
    await click(all('tw-person-option')[0]!)
    expect(onNext).not.toHaveBeenCalled()
  })

  it('only shows the assignees when they cannot be changed', async () => {
    await draw(React.createElement(Picker, { start: ['zed'], readOnly: 'You can’t change assignees in this repository.' }))
    expect(host.querySelector('input')).toBeNull()
    expect(host.querySelector('button')).toBeNull()
    expect(host.textContent).toContain('You can’t change assignees')
  })
})

const text = () => host.textContent!
const status = () => [...host.querySelectorAll('[role="status"]')].map((s) => s.textContent).join(' ')

describe('what a save says', () => {
  it('has a line for every reason nothing was sent, none of them promising to send later; a cancel says nothing', () => {
    for (const reason of NOT_SENT_REASONS) {
      const said = notSentText(reason, '2026-01-02T03:04:00.000Z', () => '3:04')
      if (reason === 'cancelled') expect(said).toBeNull()
      else {
        expect(said, reason).toContain('Your change is still in the form.')
        expect(said, reason).not.toMatch(/later|queued|waiting to send|retry/i)
      }
    }
    expect(notSentText('offline')).toBe('Not saved: you’re offline. Your change is still in the form.')
    expect(notSentText('rate-limited', 'x', () => '3:04')).toContain('wait until 3:04')
  })

  it('announces a lost update with what GitHub holds, and offers Send mine only when it could be read', async () => {
    const onSendMine = vi.fn()
    await draw(React.createElement(SaveResult, { answer: { kind: 'unknown', github: { kind: 'text', text: 'Theirs <img src=x>' } }, field: 'title', onSendMine }))
    expect(status()).toContain('can’t tell whether this was saved')
    expect(status()).toContain('Title: Theirs <img src=x>')
    expect(host.querySelector('img')).toBeNull()
    await click(button('Send mine: continue to confirm…'))
    expect(onSendMine).toHaveBeenCalledTimes(1)
    await draw(React.createElement(SaveResult, { answer: { kind: 'unknown' }, field: 'title', onSendMine }))
    expect(status()).toContain('couldn’t read it back')
    expect(host.querySelector('button')).toBeNull()
  })

  it('warns that a lost create may exist, with a link only to GitHub, and no send of its own', async () => {
    const answer: SaveAnswer = { kind: 'unknown', create: { issuesUrl: 'https://github.com/example-owner/game/issues' } }
    await draw(React.createElement(SaveResult, { answer, field: 'title' }))
    expect(text()).toContain('This issue may already exist')
    expect(host.querySelector('a')!.getAttribute('href')).toBe('https://github.com/example-owner/game/issues')
    expect(host.querySelector('button')).toBeNull()
    await draw(React.createElement(MayExist, { issuesUrl: 'javascript:alert(1)', onCreateAnyway: vi.fn() }))
    expect(host.querySelector('a')).toBeNull()
    expect(button('Create anyway: continue to confirm…')).toBeTruthy()
  })

  it('names what GitHub didn’t apply', async () => {
    await draw(React.createElement(SaveResult, { answer: { kind: 'saved', github: {}, partly: ['labels', 'assignees'] }, field: 'labels' }))
    expect(status()).toContain('GitHub didn’t apply: labels, assignees.')
  })

  it('cannot be pressed twice while the confirmation window is open, and keeps the focus', async () => {
    const onConfirm = vi.fn()
    await draw(React.createElement(ConfirmButton, { waiting: false, onConfirm }))
    button('Continue to confirm…').focus()
    await click(button('Continue to confirm…'))
    await draw(React.createElement(ConfirmButton, { waiting: true, onConfirm }))
    await click(button('Continue to confirm…'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(button('Continue to confirm…'))
    expect(status()).toContain('closes itself after 10 minutes')
  })
})

const conflict: Conflict = { kind: 'conflict', field: 'title', mine: { kind: 'text', text: 'My <b>title</b>' }, github: { kind: 'text', text: 'Their title' }, githubBy: { login: 'bo', at: '2026-01-02T03:04:00.000Z' } }
const named = (start: string) => [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith(start))!

describe('ConflictPrompt', () => {
  it('shows both values as text, focuses its heading, and sends the shown GitHub value with the choice', async () => {
    const onChoose = vi.fn()
    await draw(React.createElement(ConflictPrompt, { conflict, onChoose }))
    expect(document.activeElement!.textContent).toBe('Title changed on GitHub')
    expect(text()).toContain('My <b>title</b>')
    expect(text()).toContain('Their title')
    expect(text()).toContain('by @bo')
    expect(host.querySelector('b')).toBeNull()
    await click(named('Send mine'))
    expect(onChoose).toHaveBeenCalledWith({ field: 'title', element: undefined, choice: 'send-mine', seenGithub: conflict.github })
  })

  it('says when GitHub changed again and goes back to the heading', async () => {
    const onChoose = vi.fn()
    await draw(React.createElement(ConflictPrompt, { conflict, onChoose }))
    named('Use GitHub').focus()
    const newer: Conflict = { ...conflict, github: { kind: 'text', text: 'Newer title' } }
    await draw(React.createElement(ConflictPrompt, { conflict: newer, onChoose }))
    expect(status()).toContain('GitHub changed it again')
    expect(document.activeElement!.textContent).toBe('Title changed on GitHub')
    await click(named('Use GitHub'))
    expect(onChoose).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'use-github', seenGithub: newer.github }))
  })

  it('Esc cancels, but not while a choice is being carried out', async () => {
    const onChoose = vi.fn()
    await draw(React.createElement(ConflictPrompt, { conflict, onChoose, busy: 'send-mine' }))
    await key(all('tw-conflict')[0]!, 'Escape')
    await click(named('Cancel'))
    expect(onChoose).not.toHaveBeenCalled()
    await draw(React.createElement(ConflictPrompt, { conflict, onChoose }))
    await key(all('tw-conflict')[0]!, 'Escape')
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ choice: 'cancel' }))
  })
})

describe('WriteSetup', () => {
  const props: React.ComponentProps<typeof WriteSetup> = { permission: null, repos: [{ fullName: 'studio/game', visibility: 'public' }], allowed: false, onCheck: vi.fn(), onAllow: vi.fn(), onTurnOff: vi.fn() }

  it('offers the grant only after the permission check passes, and marks who can read each repo', async () => {
    await draw(React.createElement(WriteSetup, props))
    expect(text()).toContain('studio/game. Public: anyone can read what you send.')
    expect(button('Continue to confirm…')).toBeUndefined()
    await draw(React.createElement(WriteSetup, { ...props, permission: 'missing', appSettingsUrl: 'https://github.com/settings/apps/gg' }))
    expect(status()).toContain('can’t write issues')
    expect(button('Continue to confirm…')).toBeUndefined()
    await draw(React.createElement(WriteSetup, { ...props, permission: 'ok' }))
    await click(button('Continue to confirm…'))
    expect(props.onAllow).toHaveBeenCalledTimes(1)
  })

  it('shows the re-read of descriptions, and does nothing twice while busy', async () => {
    const onTurnOff = vi.fn()
    await draw(React.createElement(WriteSetup, { ...props, permission: 'ok', allowed: true, busy: 'off', onTurnOff, reread: { done: 3, total: 40 } }))
    expect(status()).toContain('3 of 40')
    await click(button('Stop allowing edits'))
    expect(onTurnOff).not.toHaveBeenCalled()
  })
})

const linked = { canWrite: { ok: true as const }, bodyEditable: { ok: false as const, why: 'cut' as const }, began: { title: 'Old', body: 'h', state: { state: 'open' as const, stateReason: null }, labels: ['bug'], assignees: [] } }

/** Our routes, answering in turn; every posted body is kept. */
function routes(...answers: SaveAnswer[]) {
  const posted: { url: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    // The people list is a GET: answered with nobody, and not counted as a post.
    if (!init?.body) return new Response(JSON.stringify({ people: [], fetchedAt: '2026-01-02T03:04:00.000Z', capped: false }), { status: 200 })
    posted.push({ url, body: JSON.parse(String(init.body)) })
    return new Response(JSON.stringify(answers.shift()), { status: 200 })
  })
  return posted
}
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const labelled = (label: string) => [...host.querySelectorAll('label')].find((l) => l.textContent === label)!.control as HTMLInputElement

describe('the task’s GitHub section writing', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('hashes a description the way the server does', async () => {
    expect(await textHash('Héllo\n- one')).toBe(bodyHash('Héllo\n- one'))
    expect(await rebased({ field: 'body', value: {}, began: 'x' }, { kind: 'text', text: 'new' })).toEqual({ field: 'body', value: {}, began: bodyHash('new') })
    expect(await rebased({ field: 'title', value: 'a', began: 'b' }, { kind: 'present', present: true })).toBeNull()
  })

  it('saves one field from the value it began at, and after a conflict sends mine from the value shown', async () => {
    const posted = routes({ kind: 'conflict', field: 'title', mine: { kind: 'text', text: 'Mine' }, github: { kind: 'text', text: 'Theirs' } }, { kind: 'saved', github: {} })
    const onChanged = vi.fn()
    await draw(React.createElement(IssueEdit, { taskId: 7, connection: 3, repo: 'studio/game', writes: linked, body: null, issueUrl: null, onChanged }))
    await type(labelled('Issue title'), 'Mine')
    // A sync while typing moves the shown value, not what the edit began from.
    await draw(React.createElement(IssueEdit, { taskId: 7, connection: 3, repo: 'studio/game', writes: { ...linked, began: { ...linked.began, title: 'Moved' } }, body: null, issueUrl: null, onChanged }))
    await click(button('Continue to confirm…'))
    await settle()
    expect(posted[0]).toEqual({ url: '/runtime/tasks/7/github/save', body: { field: 'title', value: 'Mine', began: 'Old' } })
    expect(onChanged).not.toHaveBeenCalled()
    await click(named('Send mine'))
    await settle()
    expect(posted[1]!.body).toEqual({ field: 'title', value: 'Mine', began: 'Theirs' })
    expect(onChanged).toHaveBeenCalled()
    expect(all('tw-conflict')).toHaveLength(0)
  })

  it('on “Use GitHub’s”, sends the person’s value to be kept, and says nothing was sent', async () => {
    const posted = routes({ kind: 'conflict', field: 'title', mine: { kind: 'text', text: 'Mine' }, github: { kind: 'text', text: 'Theirs' } }, { kind: 'saved', github: {} })
    await draw(React.createElement(IssueEdit, { taskId: 7, connection: 3, repo: 'studio/game', writes: linked, body: null, issueUrl: null, onChanged: vi.fn() }))
    await type(labelled('Issue title'), 'Mine')
    await click(button('Continue to confirm…'))
    await settle()
    await click(named('Use GitHub'))
    await settle()
    expect(posted[1]).toEqual({ url: '/runtime/tasks/7/github/use-github', body: { field: 'title', mine: { kind: 'text', text: 'Mine' } } })
    expect(status()).toContain('Yours is kept in the change log.')
    expect(status()).not.toContain('Saved to GitHub')
    expect(labelled('Issue title').value).toBe('Old')
  })

  it('keeps what was typed when nothing was sent', async () => {
    routes({ kind: 'not-sent', reason: 'offline' })
    await draw(React.createElement(IssueEdit, { taskId: 7, connection: 3, repo: 'studio/game', writes: linked, body: null, issueUrl: null, onChanged: vi.fn() }))
    await type(labelled('Issue title'), 'Mine')
    await click(button('Continue to confirm…'))
    await settle()
    expect(labelled('Issue title').value).toBe('Mine')
    expect(status()).toContain('Not saved: you’re offline.')
  })

  it('does not clear a typed label that is already on the issue, and says why it can’t be added', async () => {
    await draw(React.createElement(IssueEdit, { taskId: 7, connection: 3, repo: 'studio/game', writes: linked, body: null, issueUrl: null, onChanged: vi.fn() }))
    await type(labelled('Add a label from the repository'), 'bug')
    expect(labelled('Add a label from the repository').value).toBe('bug')
    expect(text()).toContain('Already on the issue.')
  })

  it('creates again only with “Create anyway” when a create was left unanswered', async () => {
    const posted = routes({ kind: 'saved', github: {}, issue: { number: 3, url: 'https://github.com/example-owner/game/issues/3' } })
    const createPending = { repo: 'studio/game', at: '2026-01-02T03:04:00.000Z', issuesUrl: 'https://github.com/example-owner/game/issues' }
    await draw(React.createElement(IssueCreate, { taskId: 7, writes: { canWrite: { ok: true }, repos: ['studio/game'], createPending }, onChanged: vi.fn() }))
    expect(button('Continue to confirm…')).toBeUndefined()
    await click(button('Create anyway: continue to confirm…'))
    await settle()
    expect(posted).toEqual([{ url: '/runtime/tasks/7/github/create', body: { repo: 'studio/game', anyway: true } }])
  })

  it('an issue known to exist, not linked yet: “Issue #N was created on GitHub” and “Link it”, never “may already exist”', async () => {
    const posted = routes({ kind: 'saved', github: {}, issue: { number: 4, url: 'https://github.com/example-owner/game/issues/4' } })
    const createPending = { repo: 'studio/game', at: '2026-01-02T03:04:00.000Z', issuesUrl: 'https://github.com/example-owner/game/issues', number: 4, issueUrl: 'https://github.com/example-owner/game/issues/4' }
    await draw(React.createElement(IssueCreate, { taskId: 7, writes: { canWrite: { ok: true }, repos: ['studio/game'], createPending }, onChanged: vi.fn() }))
    expect(text()).toContain('Issue #4 was created on GitHub')
    expect(text()).not.toContain('may already exist')
    expect(button('Create anyway: continue to confirm…')).toBeUndefined()
    expect(host.querySelector('a[href="https://github.com/example-owner/game/issues/4"]')).not.toBeNull()
    await click(button('Link it'))
    await settle()
    expect(posted).toEqual([{ url: '/runtime/tasks/7/github/create', body: { repo: 'studio/game', anyway: false } }])
  })
})
