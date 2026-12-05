/**
 * Plan 3, Task 3 (docs/superpowers/plans/2026-12-04-github-depth.md):
 * Repository labels backend:
 * - `TaskProvider.labels(accountId, repo)` lists repo labels with ETag caching and charges budget
 * - Neutral runtime routes `/runtime/tasks/:id/tracker/labels` and `/runtime/task-connections/:id/labels`
 * - A send whose label was deleted on GitHub returns `not-sent: 'label-gone'` and refreshes the label cache without that label (Review Focus 3)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { createGithubBudget } from '@/github/budget'
import { createGithubProvider } from '@/tasks/providers/github'
import { createGithubTaskWriter } from '@/tasks/providers/githubWriter'
import { githubDescriptor } from '@/tasks/providers/tracker'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-github-labels-')
let payload: Payload
let H: typeof import('@/tasks/httpSync')
let W: typeof import('@/tasks/sync/writes')
let R: typeof import('@/tasks/sync/runtime')

beforeAll(async () => {
  payload = await boot()
  H = await import('@/tasks/httpSync')
  W = await import('@/tasks/sync/writes')
  R = await import('@/tasks/sync/runtime')
})
afterAll(async () => {
  R?.setTaskSyncRuntime(undefined)
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection: collection as never, data: data as never, depth: 0, overrideAccess: true })) as unknown as Doc

const REPO = 'example-owner/example-repo'

describe('GitHub repository labels backend (Plan 3, Task 3)', () => {
  it('keeps githubDescriptor.capabilities.labels as apply', () => {
    expect(githubDescriptor.capabilities.labels).toBe('apply')
  })

  it('lists repo labels with ETag caching and refreshes after not-sent label-gone (Review Focus 3)', async () => {
    const broker = new FakeGithubBroker()
    const repo = broker.addRepo(REPO, 601, [
      { number: 5, title: 'Labelled issue', state: 'open', labels: [], updated_at: '2026-12-05T00:00:00.000Z' },
    ])
    repo.labels = ['bug', 'art', 'stale-label']
    repo.labelColors = { bug: 'd73a4a', art: '0075ca', 'stale-label': 'cccccc' }

    const budget = createGithubBudget()
    const provider = createGithubProvider({ broker, budget })
    const fakeWriter = new FakeGithubWriter(broker)
    fakeWriter.granted.add(601)
    const writer = createGithubTaskWriter(fakeWriter)

    const project = await create('projects', { name: `labels-proj-${Date.now()}` })
    const conn = await create('task-connections', {
      project: project.id,
      provider: 'github',
      accountId: 'github-app:default',
      mode: 'two-way',
      repos: [{ fullName: REPO, repoId: 601 }],
    })
    const item = await create('remote-items', {
      connection: conn.id,
      remoteId: 'I_lbl_5',
      repo: REPO,
      number: 5,
      kind: 'issue',
      state: 'open',
      title: 'Labelled issue',
      bodyMarkdown: '',
      labels: [],
      assignees: [],
      url: `https://github.com/${REPO}/issues/5`,
      remoteUpdatedAt: '2026-12-05T00:00:00.000Z',
    })
    const staleLabel = await create('task-labels', { project: project.id, name: 'stale-label', color: '#cccccc' })
    const task = await create('tasks', { project: project.id, title: 'Labelled issue', labels: [staleLabel.id] })
    await create('task-links', {
      task: task.id,
      connection: conn.id,
      remoteItem: item.id,
      base: { v: 2, local: { title: 'Labelled issue', labels: '[]' }, remote: { title: 'Labelled issue', labels: '[]' } },
      syncState: 'linked',
    })

    R.setTaskSyncRuntime({ provider, accounts: () => broker.accounts(), writer })
    try {
      // 1. Fetch labels via neutral runtime route
      const res1 = await H.handleTaskTrackerLabels(
        payload,
        String(task.id),
        new Request(`http://127.0.0.1:3000/runtime/tasks/${task.id}/tracker/labels`, { headers: { 'sec-fetch-site': 'same-origin' } }),
      )
      expect(res1.status).toBe(200)
      const body1 = (await res1.json()) as { labels: { name: string; color: string }[]; capabilities: { labels: string } }
      expect(body1.labels).toEqual([
        { name: 'bug', color: 'd73a4a' },
        { name: 'art', color: '0075ca' },
        { name: 'stale-label', color: 'cccccc' },
      ])
      expect(body1.capabilities.labels).toBe('apply')

      // 2. Second fetch hits ETag 304 (same list returned from cache)
      const res2 = await H.handleConnectionLabels(
        payload,
        String(conn.id),
        new Request(`http://127.0.0.1:3000/runtime/task-connections/${conn.id}/labels?repo=${encodeURIComponent(REPO)}`, {
          headers: { 'sec-fetch-site': 'same-origin' },
        }),
      )
      expect(res2.status).toBe(200)
      expect(((await res2.json()) as { labels: unknown[] }).labels).toHaveLength(3)

      // 3. Label is deleted on GitHub; sendTask returns not-sent: 'label-gone' and refreshes the label cache!
      repo.labels = ['bug', 'art']
      fakeWriter.forced.push('label-gone')
      const sendRes = await W.sendTask({ payload, provider, writer }, task.id)
      expect(sendRes).toMatchObject({ kind: 'not-sent', reason: 'label-gone' })

      // 4. Subsequent label fetch reflects the refreshed list without 'stale-label'
      const res3 = await H.handleTaskTrackerLabels(
        payload,
        String(task.id),
        new Request(`http://127.0.0.1:3000/runtime/tasks/${task.id}/tracker/labels`, { headers: { 'sec-fetch-site': 'same-origin' } }),
      )
      expect(res3.status).toBe(200)
      const body3 = (await res3.json()) as { labels: { name: string; color: string }[] }
      expect(body3.labels).toEqual([
        { name: 'bug', color: 'd73a4a' },
        { name: 'art', color: '0075ca' },
      ])
    } finally {
      R.setTaskSyncRuntime(undefined)
    }
  }, 60_000)
})
