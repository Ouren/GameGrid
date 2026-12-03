// @vitest-environment jsdom
/**
 * The account card and the project's issues share one section, so they share one reading of the GitHub sign-in:
 * when either reads it again, both follow (the card said "Signed in" while the part below still said "sign in
 * again"). Module under test: useGithubStatus.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetGithubStatus, refreshGithubStatus, useGithubStatus } from '@/components/app/useGithubStatus'

beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))

let host: HTMLDivElement
let root: Root
let answer: Record<string, unknown>
beforeEach(() => {
  forgetGithubStatus()
  answer = { available: true, configured: true, signedIn: false, needsSignIn: true, login: 'test-user', poller: 'idle' }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => answer })))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function Show({ id }: { id: string }) {
  const { status } = useGithubStatus()
  return React.createElement('p', { 'data-testid': id }, status?.needsSignIn ? 'needs' : status?.signedIn ? 'signed-in' : '…')
}
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)!.textContent

describe('one reading of the sign-in for the card and the issues under it', () => {
  it('lets the issues part follow when the card (or a good sync) reads the status again', async () => {
    await act(async () => root.render(React.createElement('div', null, React.createElement(Show, { id: 'card' }), React.createElement(Show, { id: 'issues' }))))
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))))
    expect([text('card'), text('issues')]).toEqual(['needs', 'needs'])

    answer = { ...answer, signedIn: true, needsSignIn: false }
    await act(async () => void (await refreshGithubStatus()))
    expect([text('card'), text('issues')]).toEqual(['signed-in', 'signed-in'])
  })
})
