// @vitest-environment jsdom
/**
 * The parts of the GitHub write screens that remain after the task page was merged into one set of fields
 * (docs/integrations/github-hybrid-tasks.md): the confirm button, the "may already exist" warning for a lost
 * create, and the Settings panel that allows edits. The task page's own parts are in ui-task-sync.int.spec.ts.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConfirmButton, MayExist } from '@/components/tasks/github/writeParts'
import { sendFailText } from '@/components/tasks/github/writeText'
import { WriteSetup } from '@/components/tasks/github/WriteSetup'
import { NOT_SENT_REASONS } from '@/github/writeOps'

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
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text)!
const text = () => host.textContent!
const status = () => [...host.querySelectorAll('[role="status"]')].map((s) => s.textContent).join(' ')

describe('what a Send that sent nothing says', () => {
  it('has a line for every reason, none of them promising to send later; a cancel says nothing', () => {
    for (const reason of NOT_SENT_REASONS) {
      const said = sendFailText(reason, '2026-01-02T03:04:00.000Z', () => '3:04')
      if (reason === 'cancelled') expect(said).toBeNull()
      else expect(said, reason).not.toMatch(/later|queued|waiting to send|retry/i)
    }
    expect(sendFailText('offline')).toBe('Not sent: you’re offline.')
    expect(sendFailText('rate-limited', 'x', () => '3:04')).toContain('wait until 3:04')
  })
})

describe('the confirm button and the lost create', () => {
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

  it('warns that a lost create may exist, with a link only to GitHub', async () => {
    await draw(React.createElement(MayExist, { issuesUrl: 'https://github.com/example-owner/game/issues', onCreateAnyway: vi.fn() }))
    expect(text()).toContain('This issue may already exist')
    expect(host.querySelector('a')!.getAttribute('href')).toBe('https://github.com/example-owner/game/issues')
    await draw(React.createElement(MayExist, { issuesUrl: 'javascript:alert(1)', onCreateAnyway: vi.fn() }))
    expect(host.querySelector('a')).toBeNull()
    expect(button('Create anyway: continue to confirm…')).toBeTruthy()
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

  it('says why Issue Fields can’t be read, and that changes wait for Send', async () => {
    await draw(React.createElement(WriteSetup, { ...props, fieldProblem: 'GameGrid can’t read your Issue Fields: refused.' }))
    expect(status()).toContain('can’t read your Issue Fields: refused.')
    expect(text()).toContain('stay in GameGrid until you press Send')
    expect(text()).not.toContain('Nothing is queued')
  })

  it('shows the re-read of descriptions, and does nothing twice while busy', async () => {
    const onTurnOff = vi.fn()
    await draw(React.createElement(WriteSetup, { ...props, permission: 'ok', allowed: true, busy: 'off', onTurnOff, reread: { done: 3, total: 40 } }))
    expect(status()).toContain('3 of 40')
    await click(button('Stop allowing edits'))
    expect(onTurnOff).not.toHaveBeenCalled()
  })
})
