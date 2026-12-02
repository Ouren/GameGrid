// @vitest-environment jsdom
/**
 * The orange "GitHub needs you to sign in again" note on the project's issues (Settings > Connections > GitHub)
 * follows the account card: when the sign-in is read again and is good, the note goes, and the connection is read
 * again too, because signing out ends main's permission to write. Module under test: TaskGithubSettings with
 * useGithubStatus.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetGithubStatus, refreshGithubStatus } from '@/components/app/useGithubStatus'
import { TaskGithubSettings } from '@/components/tasks/github/TaskGithubSettings'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

const conn = { id: 5, project: 7, accountId: 'default', repos: [{ fullName: 'studio/game', visibility: 'public' }], pollSec: 300, loginMap: [], state: 'idle', lastPolledAt: null, lastError: null, edits: 'off' }
let host: HTMLDivElement
let root: Root
let status: Record<string, unknown>
let connectionReads: number
beforeEach(() => {
  forgetGithubStatus()
  connectionReads = 0
  status = { available: true, configured: true, signedIn: false, needsSignIn: true, login: 'test-user', poller: 'idle' }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/git/github/status')) return { ok: true, status: 200, json: async () => status }
      if (url.startsWith('/runtime/task-connections?project=')) {
        connectionReads += 1
        return { ok: true, status: 200, json: async () => ({ connections: [conn] }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }),
  )
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))))
const note = () => host.querySelector('[data-testid="tgh-signin-note"]')

describe('the sign-in note under the account card', () => {
  it('goes when the sign-in is read again and is good, and the connection is read again', async () => {
    await act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(TaskGithubSettings, { projectId: 7, projectName: 'Game' }))))
    await settle()
    expect(note()?.textContent).toContain('GitHub needs you to sign in again')
    const readsBefore = connectionReads

    status = { ...status, signedIn: true, needsSignIn: false }
    await act(async () => void (await refreshGithubStatus())) // the card, or a good Sync now, reads it again
    await settle()
    expect(note()).toBeNull()
    expect(connectionReads).toBeGreaterThan(readsBefore)
  })
})
