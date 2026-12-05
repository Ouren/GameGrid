/**
 * The line under a task's title: the badge of the linked issue. A missing issue (deleted, moved or made
 * private) is never shown as open or closed.
 */
import { MantineProvider } from '@mantine/core'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }))
vi.mock('@/components/tasks/sync/TaskSync', () => ({ useTaskSync: () => at.value }))

import { TrackerCard } from '@/components/tasks/tracker/TrackerCard'

function drawn(item: { state: 'open' | 'closed'; missing: boolean }, syncState: 'linked' | 'remote-missing') {
  at.value = {
    data: {
      link: { syncState, linkedAt: '2026-12-01T10:00:00Z', lastSyncedAt: null, lastError: null, connection: 1 },
      item: { repo: 'studio/game', number: 1, kind: 'issue', title: 'Jump', url: '', labels: [], assignees: [], milestone: null, ...item },
      pulls: [],
      commits: [],
      willClose: [],
    },
    connections: [],
    sync: null,
    view: null,
    repos: [],
    repo: '',
    setRepo: () => {},
    createPending: null,
    waiting: false,
    send: async () => {},
    reload: async () => {},
  }
  return renderToStaticMarkup(React.createElement(MantineProvider, null, React.createElement(TrackerCard, { taskId: 1, profiles: [] })))
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
}

describe('the linked issue’s badge', () => {
  it('says missing, and why, for an issue GitHub no longer has, whatever its last state was', () => {
    for (const state of ['open', 'closed'] as const) {
      const text = drawn({ state, missing: true }, 'remote-missing')
      expect(text).toContain('Issue missing')
      expect(text).not.toMatch(/Issue (open|closed)/)
      expect(text).toContain('Missing on GitHub')
      expect(text).toContain('The task is kept')
    }
  })

  it('says open or closed for an issue that is there', () => {
    expect(drawn({ state: 'open', missing: false }, 'linked')).toContain('Issue open')
    expect(drawn({ state: 'closed', missing: false }, 'linked')).toContain('Issue closed')
  })
})
