import type { Payload } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { handleSyncNow, handleWriteCheck } from '@/tasks/httpSync'
import type { TaskProvider } from '@/tasks/providers/types'
import { resolveConnectionRuntime, setTaskSyncRuntime } from '@/tasks/sync/runtime'
import { createTaskSyncScheduler } from '@/tasks/sync/scheduler'

function makeGithubProvider() {
  return {
    id: 'github',
    listRepos: vi.fn(async () => []),
    listIssues: vi.fn(async () => ({ items: [], hasMore: false })),
    listPulls: vi.fn(async () => ({ items: [], hasMore: false })),
    repoInfo: vi.fn(async () => ({ visibility: 'private' as const, push: true })),
    appCanWriteIssues: vi.fn(async () => true),
  } as unknown as TaskProvider & {
    listRepos: ReturnType<typeof vi.fn>
    listIssues: ReturnType<typeof vi.fn>
    listPulls: ReturnType<typeof vi.fn>
    repoInfo: ReturnType<typeof vi.fn>
  }
}

describe('per-connection tracker runtime resolution', () => {
  afterEach(() => {
    setTaskSyncRuntime(undefined)
  })

  it('never routes a non-GitHub connection to the GitHub runtime', () => {
    const github = makeGithubProvider()
    setTaskSyncRuntime({ provider: github, accounts: async () => [] })

    expect(resolveConnectionRuntime({ provider: 'github' })?.provider).toBe(github)
    expect(resolveConnectionRuntime({ provider: undefined })?.provider).toBe(github)
    expect(resolveConnectionRuntime({ provider: 'linear' })).toBeNull()
    expect(resolveConnectionRuntime('jira')).toBeNull()
  })

  it('skips unregistered non-GitHub connections in createTaskSyncScheduler without calling GitHub', async () => {
    const github = makeGithubProvider()
    setTaskSyncRuntime({ provider: github, accounts: async () => [] })

    const payload = {
      find: vi.fn(async () => ({
        docs: [
          {
            id: 77,
            project: 1,
            provider: 'linear',
            accountId: 'acc-1',
            mode: 'read-only',
            pollSec: 60,
            state: 'idle',
            repos: [{ repoId: 10, fullName: 'team/game' }],
          },
        ],
      })),
      update: vi.fn(async () => ({})),
    } as unknown as Payload

    const scheduler = createTaskSyncScheduler({ payload, provider: github, accounts: async () => [] })
    await scheduler.tick()

    expect(github.listIssues).not.toHaveBeenCalled()
    expect(github.listPulls).not.toHaveBeenCalled()
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('returns 503 for handleSyncNow and handleWriteCheck on an unregistered Linear connection', async () => {
    const github = makeGithubProvider()
    setTaskSyncRuntime({ provider: github, accounts: async () => [] })

    const linearConn = {
      id: 91,
      project: 1,
      provider: 'linear',
      accountId: 'acc-1',
      mode: 'read-only',
      pollSec: 300,
      state: 'idle',
      repos: [{ repoId: 10, fullName: 'team/game' }],
    }
    const payload = {
      find: vi.fn(async (args: { collection: string }) =>
        args.collection === 'task-connections' ? { docs: [linearConn] } : { docs: [] },
      ),
    } as unknown as Payload

    const syncRes = await handleSyncNow(
      payload,
      '91',
      new Request('http://localhost/runtime/task-connections/91/sync', {
        method: 'POST',
        headers: { origin: 'http://localhost', host: 'localhost' },
      }),
    )
    expect(syncRes.status).toBe(503)
    expect(github.listIssues).not.toHaveBeenCalled()

    const checkRes = await handleWriteCheck(
      payload,
      '91',
      new Request('http://localhost/runtime/task-connections/91/check', {
        headers: { 'sec-fetch-site': 'same-origin' },
      }),
    )
    expect(checkRes.status).toBe(503)
    expect(github.repoInfo).not.toHaveBeenCalled()
  })
})
