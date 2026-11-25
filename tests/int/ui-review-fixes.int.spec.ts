// @vitest-environment jsdom
/**
 * Behaviour tests for the v1/completion review findings in the UI: panel layout across the 1280 px
 * breakpoint (drafts survive, the drawer's queue pause is released), counted modal pauses, number custom
 * fields that keep what was typed, and an edited note showing its new text.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CustomFieldsForm, parseNumberText } from '@/components/app/CustomFieldsForm'
import type { CustomValues, FieldDef } from '@/components/app/CustomFieldsForm'
import { NoteThread } from '@/components/app/NoteThread'
import type { NoteView } from '@/components/app/NoteThread'
import { holdModalPause, openModalCount, useShellPauseGuard } from '@/components/app/runtimeActivity'
import { SplitPane, useLayoutShortcuts } from '@/components/app/SplitPane'
import { PrefsProvider } from '@/prefs/PrefsProvider'

vi.mock('next/navigation', () => ({ usePathname: () => '/assets/1', useRouter: () => ({ refresh: () => undefined, push: () => undefined, replace: () => undefined }) }))
vi.mock('@/components/app/noteActions', () => ({ createNote: vi.fn(), editNote: vi.fn(), deleteNote: vi.fn() }))

// ---- a window whose width the test can change
let narrow = false
const listeners = new Set<{ query: string; fn: (e: { matches: boolean }) => void }>()
const matches = (query: string) => (query.includes('max-width: 1279px') ? narrow : false)
const modalPosts: boolean[] = []
const preferenceSaves: unknown[] = []

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((query: string) => ({
    get matches() {
      return matches(query)
    },
    media: query,
    onchange: null,
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.add({ query, fn }),
    removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => {
      for (const l of listeners) if (l.fn === fn) listeners.delete(l)
    },
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    if (String(url).startsWith('/api/profiles/')) preferenceSaves.push(JSON.parse(String(init?.body)))
    if (String(url) === '/runtime/activity') {
      const body = JSON.parse(String(init?.body)) as { modal?: boolean }
      if (typeof body.modal === 'boolean') modalPosts.push(body.modal)
    }
    return new Response('{}', { status: 200 })
  }) as typeof fetch
})

let root: Root
let box: HTMLDivElement
beforeEach(() => {
  narrow = false
  modalPosts.length = 0
  preferenceSaves.length = 0
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

type ShellProps = React.ComponentProps<typeof PrefsProvider>
const withPrefs = (prefs: unknown, child: React.ReactElement) => React.createElement(PrefsProvider, { initialPrefs: prefs, profileId: '1' } as ShellProps, child)

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))))
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(withPrefs({}, el)))
  await tick()
}
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const resize = async (toNarrow: boolean) => {
  await act(async () => {
    narrow = toNarrow
    for (const l of [...listeners]) l.fn({ matches: matches(l.query) })
  })
  await tick()
}
const type = async (input: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await tick()
}

function Page() {
  useLayoutShortcuts()
  const props = {
    region: 'aside',
    side: 'right',
    label: 'Notes and tasks',
    sideChildren: React.createElement('input', { 'data-testid': 'side-draft' }),
  } as React.ComponentProps<typeof SplitPane>
  return React.createElement(SplitPane, props, React.createElement('input', { 'data-testid': 'main-draft' }))
}

describe('crossing the 1280 px breakpoint', () => {
  it('keeps the main content and the side content mounted, with what was typed in them', async () => {
    await render(React.createElement(Page))
    const main = byId<HTMLInputElement>('main-draft')!
    const side = byId<HTMLInputElement>('side-draft')!
    await type(main, 'unsaved form')
    await type(side, 'half a note')
    expect(byId('resize-aside')).not.toBeNull()

    await resize(true)
    expect(byId('drawer-open-aside')).not.toBeNull()
    expect(byId('resize-aside')).toBeNull()
    expect(byId('main-draft')).toBe(main)
    expect(main.value).toBe('unsaved form')

    await click(byId('drawer-open-aside')!)
    expect(byId('side-draft')).toBe(side)
    expect(side.value).toBe('half a note')

    await resize(false)
    expect(byId('main-draft')).toBe(main)
    expect(byId('side-draft')).toBe(side)
    expect(side.value).toBe('half a note')
    expect(main.value).toBe('unsaved form')
  })

  it('does not remount on a first load that turns out to be narrow', async () => {
    narrow = true
    await render(React.createElement(Page))
    const main = byId<HTMLInputElement>('main-draft')!
    await type(main, 'typed on a small window')
    await resize(false)
    expect(byId('main-draft')).toBe(main)
    expect(main.value).toBe('typed on a small window')
  })

  it('closes the drawer on widening and releases the queue pause, once', async () => {
    narrow = true
    await render(React.createElement(Page))
    await click(byId('drawer-open-aside')!)
    expect(openModalCount()).toBe(1)
    await resize(false)
    expect(openModalCount()).toBe(0)
    expect(modalPosts).toEqual([true, false])
    // Narrowing again must not bring the drawer back by itself.
    await resize(true)
    expect(openModalCount()).toBe(0)
  })

  it('ignores the bracket shortcuts while a dialog is open, and obeys them otherwise', async () => {
    narrow = true
    await render(React.createElement(Page))
    const press = async (key: string) => {
      await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key })))
      await tick()
    }
    const release = holdModalPause()
    await press(']')
    expect(openModalCount()).toBe(1)
    await act(async () => release())
    expect(openModalCount()).toBe(0)
    await press(']')
    expect(openModalCount()).toBe(1)
  })
})

describe('a narrow window', () => {
  it('saves nothing on load, so a collapsed panel stays collapsed', async () => {
    narrow = true
    const layout = { aside: { size: 45, collapsed: true } }
    await act(async () => root.render(withPrefs({ layout }, React.createElement(Page))))
    await act(async () => void (await new Promise((r) => setTimeout(r, 700))))
    expect(preferenceSaves).toEqual([])
  })

  it('does not lock scrolling over the side content in the drawer', async () => {
    narrow = true
    await render(React.createElement(Page))
    await click(byId('drawer-open-aside')!)
    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
    await act(async () => void byId('side-draft')!.dispatchEvent(wheel))
    expect(wheel.defaultPrevented).toBe(false)
  })
})

describe('a pause left behind by a page load', () => {
  function Shell({ enabled }: { enabled: boolean }) {
    useShellPauseGuard(enabled)
    return null
  }

  it('is released when the app shell mounts, and the open one when the page goes away', async () => {
    await render(React.createElement(Shell, { enabled: true }))
    expect(modalPosts).toEqual([false])
    const release = holdModalPause()
    await act(async () => void window.dispatchEvent(new Event('pagehide')))
    expect(modalPosts).toEqual([false, true, false])
    release()
  })

  it('is left alone by the hidden poster window', async () => {
    await render(React.createElement(Shell, { enabled: false }))
    expect(modalPosts).toEqual([])
  })
})

describe('the counted modal pause', () => {
  it('pauses once for several dialogs and resumes only when the last one closes', () => {
    modalPosts.length = 0
    const a = holdModalPause()
    const b = holdModalPause()
    a()
    a()
    expect(modalPosts).toEqual([true])
    expect(openModalCount()).toBe(1)
    b()
    expect(modalPosts).toEqual([true, false])
    expect(openModalCount()).toBe(0)
  })
})

describe('number custom fields', () => {
  const defs: FieldDef[] = [{ key: 'scale', label: 'Scale', type: 'number' }]
  let latest: CustomValues = {}
  function Form() {
    const [values, setValues] = React.useState<CustomValues>({})
    React.useEffect(() => {
      latest = values
    })
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(CustomFieldsForm, { defs, values, onChange: setValues }),
      React.createElement('button', { 'data-testid': 'clear', onClick: () => setValues({}) }, 'clear'),
    )
  }

  it('can be typed one key at a time as 1.05 and 2.50', async () => {
    await render(React.createElement(Form))
    const input = byId<HTMLInputElement>('cf-scale')!
    for (const text of ['1', '1.', '1.0', '1.05']) {
      await type(input, text)
      expect(input.value).toBe(text)
    }
    expect(latest.scale).toBe(1.05)
    for (const text of ['2', '2.', '2.5', '2.50']) {
      await type(input, text)
      expect(input.value).toBe(text)
    }
    expect(latest.scale).toBe(2.5)
  })

  it('keeps text that is not a number so the server can refuse it, and follows an outside reset', async () => {
    await render(React.createElement(Form))
    const input = byId<HTMLInputElement>('cf-scale')!
    await type(input, '-')
    expect(input.value).toBe('-')
    expect(latest.scale).toBe('-')
    await type(input, '-3')
    expect(latest.scale).toBe(-3)
    await click(byId('clear')!)
    expect(input.value).toBe('')
  })

  it('shows a stored value of another type instead of looping', async () => {
    for (const stored of ['24', true, '1.50']) {
      await render(React.createElement(CustomFieldsForm, { key: String(stored), defs, values: { scale: stored }, onChange: () => undefined }))
      expect(byId<HTMLInputElement>('cf-scale')!.value).toBe(String(stored))
    }
  })

  it('parses only real decimal numbers', () => {
    expect(parseNumberText('  ')).toBeUndefined()
    expect(parseNumberText('1e3')).toBe(1000)
    expect(parseNumberText('.5')).toBe(0.5)
    for (const bad of ['abc', '0x10', 'Infinity', '1,5']) expect(parseNumberText(bad)).toBe(bad)
  })
})

describe('an edited note', () => {
  const note = (text: string, updatedAt: string): NoteView => ({
    id: 1,
    parentId: null,
    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    deleted: false,
    authorId: 7,
    authorName: 'Ada',
    createdAt: '2026-11-24T10:00:00.000Z',
    updatedAt,
  })
  const thread = (n: NoteView) => React.createElement(NoteThread, { targetType: 'assets', targetId: 1, notes: [n], me: 7 })

  it('shows the new text as soon as the refreshed note arrives', async () => {
    await render(thread(note('old text', '2026-11-24T10:00:00.000Z')))
    expect(byId('note-body')!.textContent).toBe('old text')
    await render(thread(note('new text', '2026-11-24T10:05:00.000Z')))
    expect(byId('note-body')!.textContent).toBe('new text')
  })
})
