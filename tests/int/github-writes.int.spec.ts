/**
 * Main's GitHub writer (src/desktop/githubWrites.ts; docs/integrations/github-two-way-sync.md §7,
 * §8.3): approvals, grants, binding checks, requests and caps. A mock GitHub only: no network.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { fillRoute } from '@/desktop/githubWriteExchange'
import { envelopeHash, type WriteRequest } from '@/github/writeOps'

import { createWriteGithub, createWriteHarness, FULL, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
import { json } from '../helpers/fixturesGit'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

function harness(opts: HarnessOptions = {}): WriteHarness {
  const h = createWriteHarness(createWriteGithub(), opts)
  made.push(h)
  return h
}
async function ready(opts: HarnessOptions = {}): Promise<WriteHarness> {
  const h = harness(opts)
  await h.setup()
  return h
}
const title = (h: WriteHarness, t = 'New title', n = 1) => h.req('issue.setTitle', { number: n, title: t })
const addLabel = (h: WriteHarness, label = 'art', n = 1) => h.req('issue.labels.add', { number: n, label })
const refused = (reason: string) => ({ kind: 'refused', reason })
/** A label of its own, so each add is another change. */
const newLabel = (h: WriteHarness, i: number) => (h.gh.repo.labels.push(`l${i}`), addLabel(h, `l${i}`))

describe('approvals (8.3)', () => {
  it('a write without an approval or a standing approval is refused, and nothing is sent', async () => {
    const h = await ready()
    expect(await h.writer.write(title(h))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('sends exactly what was approved, once, with a constant route', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', applied: { number: 1, title: 'New title' } })
    expect(h.gh.writes()).toHaveLength(1)
    expect(h.gh.writes()[0]).toMatchObject({ method: 'PATCH', path: `/repos/${FULL}/issues/1`, body: '{"title":"New title"}', redirect: 'manual' })
    expect(await h.writer.status(r.key)).toMatchObject({ kind: 'sent', applied: { number: 1 } })
  })

  it.each([
    ['issue.setBody', { number: 1, body: 'text' }, 'PATCH', 'issues/1', { body: 'text' }],
    ['issue.setState', { number: 1, state: 'closed', stateReason: 'not_planned' }, 'PATCH', 'issues/1', { state: 'closed', state_reason: 'not_planned' }],
    ['issue.setMilestone', { number: 1, milestone: 4 }, 'PATCH', 'issues/1', { milestone: 4 }],
    ['issue.labels.add', { number: 1, label: 'art' }, 'POST', 'issues/1/labels', { labels: ['art'] }],
    ['issue.labels.remove', { number: 1, label: 'bug' }, 'DELETE', 'issues/1/labels/bug', undefined],
    ['issue.assignees.add', { number: 1, login: 'bo' }, 'POST', 'issues/1/assignees', { assignees: ['bo'] }],
    ['issue.assignees.remove', { number: 1, login: 'ada' }, 'DELETE', 'issues/1/assignees', { assignees: ['ada'] }],
    ['issue.create', { title: 'Made', body: 'b', labels: ['art'], assignees: ['ada'], milestone: 3 }, 'POST', 'issues', { title: 'Made', body: 'b', labels: ['art'], assignees: ['ada'], milestone: 3 }],
  ] as const)('%s has its own method, route and body', async (op, args, method, route, body) => {
    const h = await ready()
    const r = await h.approve(h.req(op, { ...args }))
    expect((await h.writer.write(r)).kind).toBe('sent')
    const [w] = h.gh.writes()
    expect([w!.method, w!.path]).toEqual([method, `/repos/${FULL}/${route}`])
    expect(w!.body === undefined ? undefined : JSON.parse(w!.body)).toEqual(body)
  })

  it('a created issue joins the linked record', async () => {
    const h = await ready()
    const out = await h.writer.write(await h.approve(h.req('issue.create', { title: 'Made', body: '', labels: [], assignees: [], milestone: null })))
    expect(out).toMatchObject({ kind: 'sent', applied: { number: 10 } })
    expect(h.writer.linkedIssues(ID, REPO_ID)).toContain(10)
  })

  it.each([
    ['a payload changed after approval', (r: WriteRequest) => ({ ...r, args: { ...r.args, title: 'Swapped' } })],
    ['another issue', (r: WriteRequest) => ({ ...r, args: { ...r.args, number: 2 } })],
    ['title swapped for body', (r: WriteRequest) => ({ ...r, op: 'issue.setBody', args: { repoId: REPO_ID, number: 1, body: 'New title' }, expected: { body: 'old body' } })],
  ])('%s is refused', async (_name, change) => {
    const h = await ready()
    const r = await h.approve(title(h))
    expect(await h.writer.write(change(r) as WriteRequest)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('an approved add cannot run as a remove', async () => {
    const h = await ready()
    const r = await h.approve(addLabel(h))
    expect(await h.writer.write({ ...r, op: 'issue.labels.remove' })).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a comment swapped for setBody, and every Project op, are refused as invalid with no route', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.setBody', { number: 1, body: 'agreed' }))
    expect(await h.writer.write({ ...r, op: 'issue.comment.create', expected: null })).toEqual(refused('invalid'))
    const move = { accountId: ID, key: 'key-project-1', op: 'project.item.move', args: { projectId: 'PVT_abcd', itemId: 'PVTI_abcd', afterId: null }, expected: null } as unknown as WriteRequest
    expect(await h.writer.write(move)).toEqual(refused('invalid'))
    expect((await h.writer.prepare([move]))[0]).toMatchObject({ ok: false, reason: 'invalid' })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('something outside the contract is invalid', async () => {
    const h = await ready()
    // Keys that name object internals could not be recorded as seen.
    for (const key of ['__proto__', 'constructor', 'hasOwnProperty']) expect((await h.writer.write(h.req('issue.setMilestone', { number: 1, milestone: 3 }, key))).kind).toBe('refused')
    expect(await h.writer.write({ ...title(h), args: { repoId: REPO_ID, number: 1, title: 'x', extra: 1 } } as unknown as WriteRequest)).toEqual(refused('invalid'))
    for (const bad of ['.', '..']) expect(await h.writer.write(addLabel(h, bad))).toEqual(refused('invalid'))
  })

  it('prepare shows main\'s own reads and binds the envelope; pull requests and unlinked issues are refused', async () => {
    const h = await ready()
    await h.link([1])
    const r = title(h)
    const [p, pull, other] = await h.writer.prepare([r, title(h, 'x', 9), title(h, 'x', 42)])
    expect(p).toMatchObject({
      ok: true,
      target: { number: 1, title: 'Issue 1', state: 'open' },
      current: { title: 'Issue 1' },
      repo: { id: REPO_ID, fullName: FULL, visibility: 'private' },
      accountUserId: 1,
      envelopeHash: envelopeHash(r, { apiBase: 'https://api.github.com', accountUserId: 1 }),
      currentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(pull).toMatchObject({ ok: false })
    expect(other).toMatchObject({ ok: false, reason: 'not-linked' })
    await expect(h.writer.prepareLinkedIssues(ID, REPO_ID, [9])).rejects.toThrow()
  })

  it('a value changed on GitHub since approval holds the write (B2)', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.issue(1).title = 'A teammate changed it'
    expect(await h.writer.write(r)).toEqual({ ...refused('changed-since-approval'), current: { title: 'A teammate changed it' } })
    expect(h.gh.writes()).toHaveLength(0)
    expect(h.writer.held(ID).map((x) => x.key)).toEqual([r.key])
  })

  it('a change to another label does not hold a label add', async () => {
    const h = await ready()
    const r = await h.approve(addLabel(h))
    h.gh.issue(1).labels = []
    expect((await h.writer.write(r)).kind).toBe('sent')
  })

  it('cancel removes the approval', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.writer.cancel(r.key)
    expect(await h.writer.write(r)).toEqual(refused('no-approval'))
  })

  it('a repeated key is refused, after a restart too', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    expect((await h.writer.write(r)).kind).toBe('sent')
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
    expect(await h.makeWriter().write(r)).toEqual(refused('key-seen'))
    const [p] = await h.writer.prepare([r])
    expect(p).toMatchObject({ ok: false, reason: 'key-seen' })
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('two simultaneous calls with the same key send once', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    const [a, b] = await Promise.all([h.writer.write(r), h.writer.write(r)])
    expect([a.kind, b.kind].sort()).toEqual(['refused', 'sent'])
    expect(b).toEqual(refused('key-seen'))
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('single-use writes are limited to the linked record, and a removal from it is honoured', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.writer.removeLinkedIssue(ID, REPO_ID, 1)
    expect(await h.writer.write(r)).toEqual(refused('not-linked'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a duplicate create needs a separate confirmation', async () => {
    const h = await ready()
    const args = { title: 'Same', body: 'text', labels: [], assignees: [], milestone: null }
    const first = await h.approve(h.req('issue.create', args))
    // The same content with a trailing newline is still the same content.
    const second = h.req('issue.create', { ...args, body: 'text\n\n' })
    const early = await h.approve(h.req('issue.create', args))
    await h.writer.write(first)
    // Approved before the first was sent, without having seen it: held.
    expect(await h.writer.write(early)).toEqual(refused('no-approval'))
    const [p] = await h.writer.prepare([second])
    expect(p).toMatchObject({ ok: true, duplicate: { number: 10, at: expect.any(String) } })
    if (!p!.ok) return
    expect(h.writer.approve(p!.preparedId)).toEqual({ ok: false, reason: 'duplicate' })
    expect(h.writer.approve(p!.preparedId, { confirmDuplicate: true })).toEqual({ ok: true, approvalId: expect.any(String) })
    expect((await h.writer.write(second)).kind).toBe('sent')
    expect(h.gh.writes()).toHaveLength(2)
  })
})

describe('standing approvals and caps', () => {
  async function standing(opts: HarnessOptions = {}) {
    const h = await ready(opts)
    for (const op of ['issue.labels.add', 'issue.assignees.add', 'issue.setMilestone'] as const) await h.standing(op)
    return h
  }

  it('covers adds and sets, with values checked against main\'s own reads', async () => {
    const h = await standing()
    expect((await h.writer.write(addLabel(h))).kind).toBe('sent')
    expect((await h.writer.write(h.req('issue.assignees.add', { number: 1, login: 'bo' }))).kind).toBe('sent')
    expect((await h.writer.write(h.req('issue.setMilestone', { number: 1, milestone: 3 }))).kind).toBe('sent')
    expect((await h.writer.write(h.req('issue.assignees.add', { number: 1, login: 'stranger' }))).kind).toBe('refused')
    expect((await h.writer.write(h.req('issue.setMilestone', { number: 1, milestone: 99 }))).kind).toBe('refused')
    expect(h.gh.writes()).toHaveLength(3)
  })

  it('never covers a removal, a cleared milestone, text, state or a create', async () => {
    const h = await standing()
    for (const r of [
      h.req('issue.labels.remove', { number: 1, label: 'bug' }),
      h.req('issue.assignees.remove', { number: 1, login: 'ada' }),
      h.req('issue.setMilestone', { number: 1, milestone: null }),
      title(h),
      h.req('issue.setState', { number: 1, state: 'closed', stateReason: 'completed' }),
      h.req('issue.create', { title: 't', body: '', labels: [], assignees: [], milestone: null }),
    ])
      expect(await h.writer.write(r), r.op).toEqual(refused('no-approval'))
    for (const op of ['issue.labels.remove', 'issue.setTitle', 'issue.create', 'project.item.setField'] as const)
      await expect(h.writer.prepareStanding(ID, REPO_ID, op as WriteRequest['op'])).rejects.toThrow()
  })

  it('is only for private repos', async () => {
    const h = harness()
    h.gh.repo.visibility = 'public'
    await h.setup()
    await expect(h.standing('issue.labels.add')).rejects.toThrow()
  })

  it('needs the linked record', async () => {
    const h = await standing()
    h.writer.removeLinkedIssue(ID, REPO_ID, 1)
    expect(await h.writer.write(addLabel(h))).toEqual(refused('not-linked'))
  })

  it('a revoked standing approval no longer covers', async () => {
    const h = await standing()
    h.writer.revokeStanding(ID, REPO_ID, 'issue.labels.add')
    expect(await h.writer.write(addLabel(h))).toEqual(refused('no-approval'))
  })

  it('a parallel burst is capped at 10 a minute; the rest are Held, each exempt once', async () => {
    const h = await standing({ writer: { maxWaitMs: 60_000 } })
    const burst = Array.from({ length: 14 }, (_, i) => newLabel(h, i))
    const out = await Promise.all(burst.map((r) => h.writer.write(r)))
    expect(out.filter((o) => o.kind === 'sent')).toHaveLength(10)
    expect(out.slice(10)).toEqual(Array(4).fill(refused('no-approval')))
    expect(h.gh.writes()).toHaveLength(10)
    expect(h.writer.held(ID).map((x) => x.key)).toEqual(burst.slice(10).map((r) => r.key))
    expect(h.writer.takeHeld(h.again(burst[10]!))).toBe(true)
    expect(h.writer.takeHeld(h.again(burst[10]!))).toBe(false)
    // The cap survives a restart.
    expect(await h.makeWriter().write(newLabel(h, 99))).toEqual(refused('no-approval'))
  })

  it('caps at 60 an hour', async () => {
    const h = await standing()
    let sent = 0
    for (let i = 0; i < 62; i++) {
      if ((await h.writer.write(newLabel(h, i))).kind === 'sent') sent++
      h.advance(7000)
    }
    expect(sent).toBe(60)
  })
})

describe('pacing (5.7)', () => {
  it('spaces writes a second apart', async () => {
    const waits: number[] = []
    const h = harness()
    const writer = h.makeWriter({ sleep: async (ms) => (waits.push(ms), void h.advance(ms)) })
    await h.grant(writer)
    await h.link([1], writer)
    await h.standing('issue.labels.add', writer)
    await writer.write(addLabel(h))
    await writer.write(addLabel(h))
    expect(waits).toEqual([1000])
  })

  it.each([
    [30, 60_000],
    [300, 3_600_000],
  ])('after %i writes in the window the next is rate_limited, from persisted counters', async (count, windowMs) => {
    const h = await ready()
    const now = h.clock.t
    h.writeStore.update((s) => void (s.sends[ID] = Array.from({ length: count }, () => now - 10_000)))
    const r = await h.approve(title(h))
    expect(await h.makeWriter().write(r)).toEqual({ kind: 'rate_limited', retryAt: new Date(now - 10_000 + windowMs).toISOString() })
    expect(h.gh.writes()).toHaveLength(0)
    // Not sent, and the key is spent: once the window has passed it goes under a new one.
    expect(await h.writer.status(r.key)).toEqual({ kind: 'not_sent' })
    h.advance(windowMs)
    expect((await h.writer.write(await h.approve(h.again(r)))).kind).toBe('sent')
  })

  it.each([
    [429, { 'retry-after': '120' }, 120_000],
    [403, { 'retry-after': '5' }, 60_000],
    [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'RESET' }, 600_000],
  ])('GitHub %i rate limit is rate_limited and stops the account until then', async (status, headers, wait) => {
    const h = await ready()
    const r = await h.approve(title(h))
    const other = await h.approve(title(h, 'Other', 2))
    const h2: Record<string, string> = { ...(headers as Record<string, string>), date: new Date(h.clock.t).toUTCString() }
    if (h2['x-ratelimit-reset']) h2['x-ratelimit-reset'] = String(h.clock.t / 1000 + 600)
    h.gh.onWrite(() => json({ message: 'slow down' }, { status, headers: h2 }))
    const retryAt = new Date(h.clock.t + wait).toISOString()
    expect(await h.writer.write(r)).toEqual({ kind: 'rate_limited', retryAt })
    expect(await h.makeWriter().write(other)).toEqual({ kind: 'rate_limited', retryAt })
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('a job never waits past the deadline for the queue: rate_limited, and never sent later', async () => {
    const h = await ready({ writer: { maxWaitMs: 100 } })
    const first = await h.approve(title(h))
    const second = await h.approve(title(h, 'Second', 2))
    let release!: (r: Response) => void
    const hold = new Promise<Response>((r) => (release = r))
    h.gh.onWrite(() => hold)
    const a = h.writer.write(first)
    const b = h.writer.write(second)
    expect((await h.writer.status(second.key)).kind).toBe('queued')
    expect((await b).kind).toBe('rate_limited')
    expect(await h.writer.status(first.key)).toEqual({ kind: 'in_flight' })
    release(json({ number: 1 }))
    expect((await a).kind).toBe('sent')
    await new Promise((r) => setTimeout(r, 20))
    expect(h.gh.writes()).toHaveLength(1)
  })
})

describe('grants (8.3)', () => {
  it('none by default', async () => {
    const h = harness()
    expect(h.writer.grants(ID)).toEqual([])
    expect(await h.writer.write(title(h))).toEqual(refused('no-grant'))
  })

  it('takes names and visibility from main\'s own reads, and records the API base', async () => {
    const h = harness()
    const g = await h.grant()
    expect(g).toMatchObject({ repoId: REPO_ID, fullName: FULL, visibility: 'private', ownerType: 'Organization', accountUserId: 1, apiBase: 'https://api.github.com' })
  })

  it('a mock grant is refused against another API base', async () => {
    const mockBase = 'http://127.0.0.1:4567'
    const h = harness({ deps: { mockBase } })
    h.gh.intercepts.push((r) => {
      // The mock stands for both hosts: what matters here is where the request was addressed.
      expect(r.url.startsWith(mockBase)).toBe(true)
      return undefined
    })
    await h.setup()
    const r = await h.approve(title(h))
    expect((await h.writer.write(r)).kind).toBe('sent')
    const real = h.makeWriter({ port: { ...(await import('@/desktop/githubBroker')).writerPortOf(h.broker), mockBase: undefined } })
    expect(await real.write(title(h))).toEqual(refused('no-grant'))
  })

  it('with GG_E2E=1 and no accepted mock base, every write is refused', async () => {
    const h = harness({ writer: { e2e: true } })
    await expect(h.writer.prepareGrant(ID, REPO_ID)).rejects.toThrow()
    expect(await h.writer.write(title(h))).toEqual(refused('stopped'))
    expect(h.gh.seen).toHaveLength(0)
  })

  it('a replayed older grant (an old revocation counter) is refused', async () => {
    const h = await ready()
    const old = h.writeStore.read().grants[0]!
    h.writer.revoke(ID)
    h.writeStore.update((s) => void s.grants.push(old))
    expect(await h.writer.write(title(h))).toEqual(refused('no-grant'))
  })

  it('revoking one repo does not bring a replayed grant back', async () => {
    const h = await ready()
    const old = h.writeStore.read().grants[0]!
    h.writer.revoke(ID)
    h.writeStore.update((s) => void s.grants.push(old))
    h.writer.revoke(ID, REPO_ID + 1)
    expect(h.writer.grants(ID)).toEqual([])
  })

  it('revoking a grant clears its linked record, standing approvals and approvals', async () => {
    const h = await ready()
    await h.standing('issue.labels.add')
    const r = await h.approve(title(h))
    h.writer.revoke(ID, REPO_ID)
    expect(h.writer.linkedIssues(ID, REPO_ID)).toEqual([])
    await h.setup([1])
    expect(await h.writer.write(r)).toEqual(refused('no-approval'))
    expect(await h.writer.write(addLabel(h))).toEqual(refused('no-approval'))
  })

  it('stop all writing revokes grants and refuses until resumed', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.writer.stopAll()
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    expect(await h.makeWriter().write(h.again(r))).toEqual(refused('stopped'))
    expect(h.writer.grants(ID)).toEqual([])
    h.writer.resume()
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-grant'))
  })
})

describe('binding checks (8.3)', () => {
  it('a renamed repo is moved, and nothing is sent', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.repo.fullName = `${FULL}-renamed`
    expect(await h.writer.write(r)).toEqual({ kind: 'moved' })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a reused name (owner/name resolves to another id) is refused and revokes the grant', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.intercepts.push((q) => (q.path === `/repos/${FULL}` ? json({ id: 999, full_name: FULL, visibility: 'private' }) : undefined))
    expect(await h.writer.write(r)).toEqual(refused('no-grant'))
    expect(h.writer.grants(ID)).toEqual([])
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('changed visibility holds writes until the repo is granted again', async () => {
    const h = await ready()
    await h.standing('issue.labels.add')
    const r = await h.approve(title(h))
    h.gh.repo.visibility = 'public'
    expect(await h.writer.write(r)).toEqual(refused('no-approval'))
    // It stays held even if the repo turns private again, until it is granted again.
    h.gh.repo.visibility = 'private'
    expect(await h.writer.write(addLabel(h))).toEqual(refused('no-grant'))
    expect(h.writer.grants(ID)).toEqual([])
    expect(h.gh.writes()).toHaveLength(0)
    await h.grant()
    expect((await h.writer.write(addLabel(h))).kind).toBe('sent')
  })

  it('a standing approval does not send to a repo that is no longer private', async () => {
    const h = await ready()
    await h.standing('issue.labels.add')
    h.gh.repo.visibility = 'internal'
    expect(await h.writer.write(addLabel(h))).toEqual(refused('no-grant'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a label that has disappeared is refused, read just before the add', async () => {
    const h = await ready()
    const r = await h.approve(addLabel(h))
    h.gh.repo.labels = ['bug']
    expect(await h.writer.write(r)).toEqual(refused('label-gone'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('finds a label past the first page, and a create checks every label', async () => {
    const h = await ready()
    h.gh.repo.labels = [...Array.from({ length: 120 }, (_, i) => `l${i}`), 'art']
    expect((await h.writer.write(await h.approve(addLabel(h)))).kind).toBe('sent')
    const create = h.req('issue.create', { title: 't', body: '', labels: ['art', 'nope'], assignees: [], milestone: null })
    expect((await h.writer.prepare([create]))[0]).toMatchObject({ ok: false, reason: 'label-gone' })
    h.gh.repo.labels.push('nope')
    await h.approve(create)
    h.gh.repo.labels.pop()
    expect(await h.writer.write(create)).toEqual(refused('label-gone'))
  })

  it('a label with a slash and odd characters stays one path segment', async () => {
    const h = await ready()
    const label = 'area/ui ?#%2e'
    h.gh.repo.labels.push(label)
    h.gh.issue(1).labels.push(label)
    const r = await h.approve(h.req('issue.labels.remove', { number: 1, label }))
    expect((await h.writer.write(r)).kind).toBe('sent')
    expect(h.gh.writes()[0]!.path).toBe(`/repos/${FULL}/issues/1/labels/${encodeURIComponent(label)}`)
  })

  it('the filled path must equal the encoded template: dot segments are refused', () => {
    for (const bad of ['.', '..', '']) expect(() => fillRoute('/repos/{owner}/{repo}/issues', { owner: 'o', repo: bad })).toThrow()
    expect(fillRoute('/x/{a}', { a: '%2e%2e' }).pathname).toBe('/x/%252e%252e')
  })

  it('a pull request is refused at send time too', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.issue(1).pull = true
    expect(await h.writer.write(r)).toEqual(refused('invalid'))
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('content checks default (milestone 2 not built)', () => {
  it('refuses every write with any text or label, and lets structured ones through', async () => {
    const h = harness({ allowText: false })
    await h.setup()
    for (const r of [
      title(h),
      h.req('issue.setBody', { number: 1, body: '' }),
      addLabel(h),
      h.req('issue.labels.remove', { number: 1, label: 'bug' }),
      h.req('issue.create', { title: 't', body: '', labels: [], assignees: [], milestone: null }),
    ]) {
      expect((await h.writer.prepare([r]))[0], r.op).toMatchObject({ ok: false, reason: 'invalid' })
    }
    await h.standing('issue.labels.add')
    expect(await h.writer.write(addLabel(h))).toEqual(refused('invalid'))
    const ok = await h.approve(h.req('issue.setMilestone', { number: 1, milestone: 3 }))
    expect((await h.writer.write(ok)).kind).toBe('sent')
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('a content check that throws refuses', async () => {
    let fail = false
    const h = await ready({
      writer: {
        contentCheck: async () => {
          if (fail) throw new Error('worker timeout')
          return { ok: true }
        },
      },
    })
    const r = await h.approve(title(h))
    fail = true
    expect(await h.writer.write(r)).toEqual(refused('invalid'))
  })
})
