// @vitest-environment jsdom
/** The two-way screens' people picker and send review. */
import { MantineProvider } from '@mantine/core'
import React, { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { MAX_ASSIGNEES, PeoplePicker } from '@/components/tasks/github/PeoplePicker'
import { SendReview } from '@/components/tasks/github/SendReview'
import type { AssignableAnswer, ReviewAnswer, TwoWayTask } from '@/tasks/sync/screenTypes'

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

  it('offers no Retry when assignees cannot be changed, and keeps the focus after Remove here', async () => {
    const props = { assigned: ['zed'], answer: people, onChange: vi.fn(), notApplied: ['bo'], onRetry: vi.fn(), onRemoveHere: vi.fn() }
    await draw(React.createElement(PeoplePicker, { ...props, readOnly: 'No push access.' }))
    expect(button('Retry: @bo')).toBeUndefined()
    await draw(React.createElement(PeoplePicker, props))
    button('Remove here: @bo').focus()
    await click(button('Remove here: @bo'))
    expect(document.activeElement).toBe(search())
  })

  it('keeps someone who can no longer be assigned, says so, and can only remove them; focus stays in the picker', async () => {
    const onNext = vi.fn()
    await draw(React.createElement(Picker, { start: ['gone', 'zed'], onNext }))
    expect(all('tw-assignee')[0]!.textContent).toContain('@gone (can no longer be assigned)')
    button('Unassign @gone').focus()
    await click(button('Unassign @gone'))
    expect(onNext).toHaveBeenLastCalledWith(['zed'])
    expect(document.activeElement).toBe(search())
  })

  it('does not call anyone gone when GitHub’s list was cut', async () => {
    await draw(React.createElement(Picker, { start: ['gone'], answer: { ...people, capped: true } }))
    expect(host.textContent).not.toContain('no longer be assigned')
    expect(host.textContent).toContain('may be missing here')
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

const repo: NonNullable<TwoWayTask['repo']> = { fullName: 'studio/game', visibility: 'private', pushAccess: true }
const labels: ReviewAnswer = {
  needsMain: false,
  firstOfKind: [],
  items: [
    { field: 'labels', element: 'bug', op: 'add', from: { kind: 'present', present: false }, to: { kind: 'present', present: true } },
    { field: 'labels', element: 'ui', op: 'remove', from: { kind: 'present', present: true }, to: { kind: 'present', present: false } },
  ],
}
const adds: ReviewAnswer = { ...labels, items: [labels.items[0]!] }
const titled: ReviewAnswer = { needsMain: true, firstOfKind: [], items: [{ field: 'title', op: 'set', from: { kind: 'text', text: 'Old' }, to: { kind: 'text', text: 'New <img src=x>' } }] }

function review(over: Partial<React.ComponentProps<typeof SendReview>> = {}) {
  const props: React.ComponentProps<typeof SendReview> = { repo, accountLogin: 'ana-gh', review: labels, onSend: vi.fn(), onKeepHere: vi.fn(), onCancel: vi.fn(), ...over }
  return { props, node: React.createElement(SendReview, props) }
}

describe('SendReview', () => {
  it('says where, who can read it and as whom, focuses its heading, and lists label changes as adds and removes', async () => {
    const { props, node } = review()
    await draw(node)
    expect(document.activeElement!.textContent).toBe('This will be sent to studio/game')
    expect(host.textContent).toContain('Private repository. Sends as @ana-gh.')
    expect(all('tw-review-set')[0]!.textContent).toBe('Labels: adds bug; removes ui')
    await click(button('Send these changes'))
    expect(props.onSend).toHaveBeenCalledWith(labels, false)
  })

  it('offers no “don’t ask again” when anything is removed, or a milestone cleared', async () => {
    await draw(review().node)
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
    await draw(review({ review: { ...adds, items: [{ field: 'milestone', op: 'issue.setMilestone', from: null, to: { kind: 'milestone', milestone: null } }] } }).node)
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
  })

  it('does not carry the tick to a different set of changes, and says that they changed', async () => {
    await draw(review({ review: adds }).node)
    await click(host.querySelector('input[type="checkbox"]')!)
    const other: ReviewAnswer = { ...adds, items: [{ ...adds.items[0]!, element: 'art' }] }
    const next = review({ review: other })
    await draw(next.node)
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false)
    expect(host.querySelector('[role="status"]')!.textContent).toContain('has changed')
    await click(button('Send these changes'))
    expect(next.props.onSend).toHaveBeenCalledWith(other, false)
  })

  it('sends nothing it cannot show in full', async () => {
    const add = adds.items[0]!
    const bad: ReviewAnswer['items'][] = [
      [{ ...add, element: undefined }],
      [{ ...add, element: '' }],
      [{ ...add, to: null }],
      [{ ...add, op: 'issue.labels.remove' }],
      [add, add],
      [{ field: 'title', op: 'issue.setTitle', from: null, to: null }],
    ]
    for (const items of bad) {
      const next = review({ review: { ...adds, items } })
      await draw(next.node)
      expect(host.textContent).toContain('can’t show this change in full')
      await click(button('Send these changes'))
      expect(next.props.onSend).not.toHaveBeenCalled()
      expect(host.querySelector('input[type="checkbox"]')).toBeNull()
    }
  })

  it('stops saying it is reading when the read failed, and keeps Esc from a drawer around it', async () => {
    await draw(review({ review: null, refusal: 'GitHub couldn’t be reached.' }).node)
    expect(host.textContent).not.toContain('Reading what would be sent')
    for (const el of [document.activeElement!, button('Cancel'), button('Send these changes')]) expect(el.getAttribute('data-mantine-stop-propagation')).toBe('true')
  })

  it('shows old and new in full as text, and names the confirmation window where main requires it', async () => {
    const { node } = review({ review: titled })
    await draw(node)
    expect(all('tw-review-item')[0]!.textContent).toContain('New <img src=x>')
    expect(host.querySelector('img')).toBeNull()
    expect(button('Continue to confirm…')).toBeTruthy()
    expect(button('Send these changes')).toBeUndefined()
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
  })

  it('offers “don’t ask again” off by default, only in a private repository, and then leads to the window', async () => {
    const { props, node } = review({ review: adds })
    await draw(node)
    const tick = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(tick.checked).toBe(false)
    await click(tick)
    await click(button('Continue to confirm…'))
    expect(props.onSend).toHaveBeenCalledWith(adds, true)
    await draw(review({ review: adds, repo: { ...repo, visibility: 'public' } }).node)
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
  })

  it('cannot send before the dry run is in, or twice while sending, and Esc cancels only when idle', async () => {
    const loading = review({ review: null })
    await draw(loading.node)
    await click(button('Send these changes'))
    expect(loading.props.onSend).not.toHaveBeenCalled()
    const sending = review({ busy: 'send' })
    await draw(sending.node)
    await click(button('Sending…'))
    await key(all('tw-send-review')[0]!, 'Escape')
    expect(sending.props.onSend).not.toHaveBeenCalled()
    expect(sending.props.onCancel).not.toHaveBeenCalled()
    const idle = review()
    await draw(idle.node)
    await key(all('tw-send-review')[0]!, 'Escape')
    expect(idle.props.onCancel).toHaveBeenCalled()
  })

  it('gives the focus back to what opened it', async () => {
    function Host() {
      const [open, setOpen] = useState(false)
      return React.createElement(
        'div',
        null,
        React.createElement('button', { onClick: () => setOpen(true) }, 'Save and send'),
        open ? React.createElement(SendReview, { ...review().props, onCancel: () => setOpen(false) }) : null,
      )
    }
    await draw(React.createElement(Host))
    button('Save and send').focus()
    await click(button('Save and send'))
    await click(button('Cancel'))
    expect(document.activeElement).toBe(button('Save and send'))
  })
})
