import { describe, expect, it } from 'vitest'

import { explicitRefs } from '@/git'
import { createGithubAdapter, createGithubBudget, createGithubPoller, getGithubBudget } from '@/github'

import { COMMITS_ROUTE, createMockGithub, FAKE_OWNER, FAKE_REPO, paginatedCommits } from '../helpers/fixturesGit'
import { createTestBroker } from '../helpers/githubBroker'

const NOW = new Date('2026-06-01T00:00:00Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const limits = (remaining: number, resetInSec: number, extra: Record<string, string> = {}) => ({
  'x-ratelimit-remaining': String(remaining),
  'x-ratelimit-limit': '5000',
  'x-ratelimit-reset': String(NOW.getTime() / 1000 + resetInSec),
  'x-ratelimit-resource': 'core',
  ...extra,
})

describe('shared GitHub rate budget', () => {
  it('is free and unstretched until told otherwise', () => {
    const b = createGithubBudget()
    expect([b.waitMs(NOW), b.stretch(NOW)]).toEqual([0, 1])
  })

  it('stretches by 4 below 20% and recovers after the reset', () => {
    const b = createGithubBudget()
    b.observe(limits(1000, 600), NOW)
    expect(b.stretch(NOW)).toBe(1) // exactly 20% is not below
    b.observe(limits(999, 600), NOW)
    expect(b.stretch(NOW)).toBe(4)
    expect(b.waitMs(NOW)).toBe(0)
    expect(b.stretch(at(601_000))).toBe(1)
  })

  it('at 0 remaining waits for the reset', () => {
    const b = createGithubBudget()
    b.observe(limits(0, 600), NOW)
    expect(b.waitMs(NOW)).toBe(600_000)
    expect(b.waitMs(at(600_000))).toBe(0)
  })

  it('handles late reports: the lowest count wins in a window and older windows are dropped', () => {
    const b = createGithubBudget()
    b.observe(limits(0, 600), NOW)
    b.observe(limits(40, 600), NOW)
    b.observe(limits(4000, 300), NOW)
    expect(b.waitMs(NOW)).toBe(600_000)
    b.observe(limits(4999, 900), NOW) // a new window replaces it
    expect(b.waitMs(NOW)).toBe(0)
  })

  it('honours retry-after, and other resources do not touch the core count', () => {
    const b = createGithubBudget()
    b.observe({ 'retry-after': '30' }, NOW)
    expect(b.waitMs(NOW)).toBe(30_000)
    const s = createGithubBudget()
    s.observe(limits(0, 600, { 'x-ratelimit-resource': 'search' }), NOW)
    expect([s.waitMs(NOW), s.stretch(NOW)]).toEqual([0, 1])
  })

  it('noteLimited: secondary waits at least 60 s without retry-after; primary waits for the known reset', () => {
    const a = createGithubBudget()
    a.observe(limits(4000, 600), NOW)
    a.noteLimited('secondary', undefined, NOW)
    expect(a.waitMs(NOW)).toBe(60_000)
    const b = createGithubBudget()
    b.observe(limits(3, 600), NOW)
    b.noteLimited('primary', undefined, NOW)
    expect(b.waitMs(NOW)).toBe(600_000)
    const c = createGithubBudget()
    c.noteLimited('secondary', 5, NOW)
    expect(c.waitMs(NOW)).toBe(5000)
    c.noteLimited('primary', 1, NOW) // never shortens an existing wait
    expect(c.waitMs(NOW)).toBe(5000)
  })

  it('survives bad headers and caps absurd waits at an hour', () => {
    const b = createGithubBudget()
    b.observe({ 'retry-after': 'soon', 'x-ratelimit-remaining': '', 'x-ratelimit-reset': 'x' }, NOW)
    expect(b.waitMs(NOW)).toBe(0)
    b.observe({ 'retry-after': '999999' }, NOW)
    expect(b.waitMs(NOW)).toBe(3_600_000)
    const c = createGithubBudget()
    c.observe(limits(0, 999_999), NOW) // an unbelievable reset: a short pause only
    expect(c.waitMs(NOW)).toBe(60_000)
    c.observe(limits(0, 600), at(61_000)) // and a real report afterwards still counts
    expect(c.waitMs(at(61_000))).toBe(539_000)
  })

  it('is one object per process', () => {
    expect(getGithubBudget()).toBe(getGithubBudget())
  })
})

describe('commit poller on the shared budget (mocked API)', () => {
  it('does not call while the budget says wait, and stretches its interval when the limit runs low', async () => {
    const gh = createMockGithub()
    gh.on(COMMITS_ROUTE, paginatedCommits(1))
    let clock = NOW.getTime()
    // Calls go through the main-process broker since D6 (merged from main): the test broker over the mock API.
    const t = createTestBroker(gh.fetch, { start: clock })
    const adapter = createGithubAdapter({ broker: t.broker, now: () => new Date(clock) })
    const payload = {
      find: async ({ collection }: { collection: string }) => ({
        docs: collection === 'git-repos' ? [{ id: '1', sourceId: '1', rootRelPath: '', githubRepo: `${FAKE_OWNER}/${FAKE_REPO}` }] : [],
        totalDocs: 0,
      }),
      create: async () => ({}),
      update: async () => ({}),
    }
    const budget = createGithubBudget()
    const delays: number[] = []
    const poller = createGithubPoller({
      payload: payload as never,
      adapter,
      budget,
      intervalMs: 1000,
      now: () => new Date(clock),
      schedule: (_fn, ms) => {
        delays.push(ms)
        return () => undefined
      },
    })
    budget.noteLimited('secondary', undefined, new Date(clock)) // as issue sync would
    await poller.tick()
    expect(gh.requests).toHaveLength(0)
    clock += 61_000
    await poller.tick()
    expect(gh.requests).toHaveLength(1)
    budget.observe(
      { 'x-ratelimit-remaining': '10', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': String(clock / 1000 + 600) },
      new Date(clock),
    )
    poller.start()
    poller.stop()
    expect(delays).toEqual([4000])
  })
})

describe('commit adapter feeds the shared budget (mocked API)', () => {
  it('observes each response and asks the budget before the next page', async () => {
    const gh = createMockGithub()
    const pages = paginatedCommits(250)
    gh.on(COMMITS_ROUTE, async (req) => {
      const res = await pages(req)
      const headers = new Headers(res.headers)
      for (const [k, v] of Object.entries(limits(0, 600))) headers.set(k, v) // the first page spends the last call
      return new Response(await res.text(), { status: res.status, headers })
    })
    const t = createTestBroker(gh.fetch, { start: NOW.getTime() })
    const budget = createGithubBudget()
    const adapter = createGithubAdapter({ broker: t.broker, budget, now: () => NOW })
    await expect(adapter.listCommits(`${FAKE_OWNER}/${FAKE_REPO}`)).rejects.toMatchObject({ kind: 'rate_limited', retryAt: at(600_000) })
    expect(gh.requests).toHaveLength(1) // page 2 was never asked for
    expect(budget.waitMs(NOW)).toBe(600_000) // issue sync sees it too
    await expect(adapter.listCommits(`${FAKE_OWNER}/${FAKE_REPO}`)).rejects.toMatchObject({ kind: 'rate_limited' })
    expect(gh.requests).toHaveLength(1)
  })
})

describe('commit message refs (contract tasks-t2 §5)', () => {
  it('keeps GG- (version) and GGT- (task) refs apart', () => {
    expect(explicitRefs('GGT-12 and GG-12, GGT-0012, ggt-3 XGGT-4 GGTT-5 GGT-1234567890 (GGT-7)')).toEqual(['GGT-12', 'GG-12', 'GGT-7'])
  })
})
