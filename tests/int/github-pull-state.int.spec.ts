/**
 * Plan 3, Task 1 (docs/superpowers/plans/2026-12-04-github-depth.md):
 * Linked PR status, review decision, and check-runs summary:
 * - Merged PR with one approval and passing checks -> { state: 'merged', review: 'approved', checks: 'pass' }
 * - Conditional GET caching by PR updated_at + ETag in remote-items (unchanged PR costs 1 conditional GET)
 * - Rate budget at 0 -> waitingUntil set and ZERO requests made (Review Focus 1)
 * - 404 / deleted PR or unreadable repo -> { unavailable: true } without throwing (Review Focus 4)
 * - Exposed on GET /runtime/tasks/:id/tracker (pulls + waitingUntil)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { createGithubBudget } from '@/github/budget'
import { createGithubProvider } from '@/tasks/providers/github'
import { githubDescriptor } from '@/tasks/providers/tracker'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-github-pull-state-')
let payload: Payload
let L: typeof import('@/tasks/sync/links')
let H: typeof import('@/tasks/httpSync')
let R: typeof import('@/tasks/sync/runtime')

beforeAll(async () => {
  payload = await boot()
  L = await import('@/tasks/sync/links')
  H = await import('@/tasks/httpSync')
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

async function seedLinkedTaskWithPr(prNumber: number, suffix: string) {
  const project = await create('projects', { name: `pr-state-${suffix}-${Date.now()}` })
  const conn = await create('task-connections', {
    project: project.id,
    provider: 'github',
    accountId: 'github-app:default',
    mode: 'two-way',
    repos: [{ fullName: REPO, repoId: 501 }],
  })
  const issue = await create('remote-items', {
    connection: conn.id,
    remoteId: `I_${suffix}_10`,
    repo: REPO,
    number: 10,
    kind: 'issue',
    state: 'open',
    title: 'Fix boss animation',
    bodyMarkdown: '',
    labels: [],
    assignees: [],
    url: `https://github.com/${REPO}/issues/10`,
    remoteUpdatedAt: '2026-12-05T00:00:00.000Z',
  })
  const prItem = await create('remote-items', {
    connection: conn.id,
    remoteId: `PR_${suffix}_${prNumber}`,
    repo: REPO,
    number: prNumber,
    kind: 'pull',
    state: 'open',
    title: `Fixes #10`,
    bodyMarkdown: `Closes #10`,
    labels: [],
    assignees: [],
    url: `https://github.com/${REPO}/pull/${prNumber}`,
    remoteUpdatedAt: '2026-12-05T01:00:00.000Z',
  })
  const task = await create('tasks', { project: project.id, title: 'Fix boss animation' })
  await create('task-links', { task: task.id, connection: conn.id, remoteItem: issue.id, syncState: 'linked' })
  return { project, conn, issue, prItem, task }
}

describe('GitHub linked PR state (Plan 3, Task 1)', () => {
  it('declares pullRequests capability on githubDescriptor', () => {
    expect(githubDescriptor.capabilities.pullRequests).toBe(true)
  })

  it('returns merged + approved + passing checks and caches by updated_at / ETag', async () => {
    const broker = new FakeGithubBroker()
    const headSha = 'abcdef1234567890abcdef1234567890abcdef12'
    broker.addRepo(REPO, 501, [
      {
        number: 42,
        title: 'Fixes #10',
        body: 'Closes #10',
        state: 'closed',
        pull: true,
        merged: true,
        merged_at: '2026-12-05T02:00:00.000Z',
        updated_at: '2026-12-05T02:00:00.000Z',
        headSha,
        reviews: [{ state: 'APPROVED', user: { login: 'reviewer1' } }],
        checkRuns: [
          { status: 'completed', conclusion: 'success' },
          { status: 'completed', conclusion: 'neutral' },
        ],
      },
    ])
    const budget = createGithubBudget()
    const provider = createGithubProvider({ broker, budget })
    const { task } = await seedLinkedTaskWithPr(42, 'merged')

    const pulls = await L.pullsForTask(payload, task.id, { provider })
    expect(pulls).toHaveLength(1)
    expect(pulls[0]).toMatchObject({
      repo: REPO,
      number: 42,
      state: 'merged',
      review: 'approved',
      checks: 'pass',
      closes: true,
    })
    expect(broker.calls).toEqual([
      `GET /repos/${REPO}/pulls/42`,
      `GET /repos/${REPO}/pulls/42/reviews?per_page=100`,
      `GET /repos/${REPO}/commits/${headSha}/check-runs?per_page=100`,
    ])

    // Second call with unchanged PR: hits conditional GET (304) and skips reviews + check-runs!
    broker.calls.length = 0
    const cachedPulls = await L.pullsForTask(payload, task.id, { provider })
    expect(cachedPulls[0]).toMatchObject({ state: 'merged', review: 'approved', checks: 'pass' })
    expect(broker.calls).toEqual([`GET /repos/${REPO}/pulls/42`])
  }, 60_000)

  it('backs off with waitingUntil and makes zero requests when budget is 0 (Review Focus 1)', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo(REPO, 501, [
      { number: 43, title: 'Fixes #10', pull: true, state: 'open', updated_at: '2026-12-05T02:00:00.000Z' },
    ])
    const fixedNow = new Date('2026-12-05T10:00:00.000Z')
    const resetSec = Math.floor((fixedNow.getTime() + 15 * 60_000) / 1000)
    const budget = createGithubBudget()
    budget.observe({ 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': String(resetSec), 'x-ratelimit-resource': 'core' }, fixedNow)
    const provider = createGithubProvider({ broker, budget, now: () => fixedNow })
    const { task } = await seedLinkedTaskWithPr(43, 'budget0')

    const res = await L.pullsWithStatusForTask(payload, task.id, { provider })
    expect(res.waitingUntil).toBe(new Date(resetSec * 1000).toISOString())
    expect(res.pulls[0]?.waitingUntil).toBe(res.waitingUntil)
    expect(broker.calls).toEqual([])

    // Also surfaced via GET /runtime/tasks/:id/tracker
    R.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })
    try {
      const httpRes = await H.handleTaskTracker(payload, String(task.id))
      expect(httpRes.status).toBe(200)
      const body = (await httpRes.json()) as { waitingUntil?: string; sync?: { waitingUntil?: string } }
      expect(body.waitingUntil).toBe(res.waitingUntil)
      expect(body.sync?.waitingUntil).toBe(res.waitingUntil)
      expect(broker.calls).toEqual([])
    } finally {
      R.setTaskSyncRuntime(undefined)
    }
  }, 60_000)

  it('returns { unavailable: true } without throwing when the PR returns 404 (Review Focus 4)', async () => {
    const broker = new FakeGithubBroker()
    // Repo exists, PR #44 does NOT exist (404)
    broker.addRepo(REPO, 501, [])
    const provider = createGithubProvider({ broker, budget: createGithubBudget() })
    const { task } = await seedLinkedTaskWithPr(44, 'notfound')

    const pulls = await L.pullsForTask(payload, task.id, { provider })
    expect(pulls).toHaveLength(1)
    expect(pulls[0]).toMatchObject({ repo: REPO, number: 44, unavailable: true })
  }, 60_000)
})
