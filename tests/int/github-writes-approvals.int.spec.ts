/**
 * How long an approval and a bar last in main's GitHub writer (design §7.2): a Cancel or Held bar
 * is lifted only once the person's own approval is sent, revoking one standing kind leaves the
 * other kinds' bars, an approval expires, and status() keeps a sent title. A mock GitHub only.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { APPROVAL_TTL_MS } from '@/desktop/githubWrites'

import { createWriteGithub, createWriteHarness, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
import { json } from '../helpers/fixturesGit'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

async function ready(opts: HarnessOptions = {}): Promise<WriteHarness> {
  const h = createWriteHarness(createWriteGithub(), opts)
  made.push(h)
  await h.setup()
  return h
}
const addLabel = (h: WriteHarness) => h.req('issue.labels.add', { number: 1, label: 'art' })
const refused = (reason: string) => ({ kind: 'refused', reason })
const refuseConnection = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))
/** Runs `act` once, as main reads issue 1. */
function duringRead(h: WriteHarness, act: () => void): void {
  let done = false
  h.gh.intercepts.push((q) => {
    if (!done && q.method === 'GET' && q.path.endsWith('/issues/1')) {
      done = true
      act()
    }
    return undefined
  })
}
/** A labels.add standing approval, 'add art to #1' cancelled, then approved once by the person. */
async function barredThenApproved() {
  const h = await ready()
  await h.standing('issue.labels.add')
  h.gh.issue(1).labels = []
  expect(h.writer.cancel(addLabel(h))).toBe(true)
  return { h, r: await h.approve(addLabel(h)) }
}

describe('a bar is lifted only when the approved send happens', () => {
  const endings: [string, (h: WriteHarness) => void][] = [
    ['rate limited', (h) => h.gh.onWrite(() => json({}, { status: 429 }))],
    ['a refused connection', (h) => h.gh.onWrite(refuseConnection)],
    ['rejected by GitHub', (h) => h.gh.onWrite(() => json({}, { status: 422 }))],
    ['the label gone', (h) => duringRead(h, () => (h.gh.repo.labels = ['bug']))],
    ['the server exiting', (h) => duringRead(h, () => h.writer.abandonPending())],
    ['an unknown outcome', (h) => h.gh.onWrite(() => json({}, { status: 502 }))],
  ]

  it.each(endings)('ending in %s, the standing approval still never sends the change', async (_n, arrange) => {
    const { h, r } = await barredThenApproved()
    arrange(h)
    expect((await h.writer.write(r)).kind).not.toBe('sent')
    h.gh.repo.labels = ['bug', 'art']
    h.advance(3_600_000)
    const before = h.gh.writes().length
    expect(await h.makeWriter().write(h.again(r))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(before)
  })

  it('one approval sends one write while the approved job is live', async () => {
    const { h, r } = await barredThenApproved()
    let second: Promise<unknown> | undefined
    duringRead(h, () => (second = h.writer.write({ ...h.again(r), expected: { labels: ['art'] } })))
    expect((await h.writer.write(r)).kind).toBe('sent')
    expect(await second).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('a cancel while the approved write is in flight keeps the change barred though it is sent', async () => {
    const { h, r } = await barredThenApproved()
    h.gh.onWrite((q) => {
      h.writer.cancel(r.key)
      return h.gh.route(q)
    })
    expect((await h.writer.write(r)).kind).toBe('sent')
    h.gh.issue(1).labels = []
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
  })
})

describe('revoking one standing kind', () => {
  it('as the last one, leaves the bars of kinds it never covered', async () => {
    const h = await ready()
    await h.standing('issue.labels.add')
    const r = h.req('issue.setMilestone', { number: 1, milestone: 3 })
    expect(h.writer.cancel(r)).toBe(true)
    h.writer.revokeStanding(ID, REPO_ID, 'issue.labels.add')
    await h.standing('issue.setMilestone')
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('an approval expires', () => {
  const remove = (h: WriteHarness) => h.req('issue.labels.remove', { number: 1, label: 'bug' })

  it('held back by the caller, it sends nothing, even after a restart', async () => {
    const h = await ready()
    const r = await h.approve(remove(h))
    h.advance(90 * 86_400_000)
    expect(await h.makeWriter().write(r)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
    expect(h.writer.held(ID)).toMatchObject([{ key: r.key, reason: 'changed-since-approval' }])
  })

  it('still sends just inside its time', async () => {
    const h = await ready()
    const r = await h.approve(remove(h))
    h.advance(APPROVAL_TTL_MS - 1000)
    expect((await h.writer.write(r)).kind).toBe('sent')
  })

  it('running out between the claim and the send, it is Held', async () => {
    const h = await ready()
    const r = await h.approve(remove(h))
    h.advance(APPROVAL_TTL_MS - 1000)
    duringRead(h, () => h.advance(2000))
    expect(await h.writer.write(r)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
    expect(h.writer.held(ID).map((x) => x.key)).toEqual([r.key])
  })

  it('expired, it bars the change from the standing approval', async () => {
    const h = await ready()
    await h.standing('issue.labels.add')
    h.gh.issue(1).labels = []
    const r = await h.approve(addLabel(h))
    h.advance(APPROVAL_TTL_MS + 1000)
    expect(await h.writer.write(r)).toEqual(refused('no-approval'))
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('status() gives a sent title back', () => {
  it('after a restart, and after the ack, while main keeps its copy', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.setTitle', { number: 1, title: 'New title' }))
    expect((await h.writer.write(r)).kind).toBe('sent')
    const sent = { kind: 'sent', applied: { number: 1, title: 'New title' }, before: { title: 'Issue 1' } }
    expect(await h.makeWriter().status(r.key)).toMatchObject(sent)
    await h.writer.ack(r.key)
    expect(await h.makeWriter().status(r.key)).toMatchObject(sent)
    h.advance(8 * 86_400_000)
    expect(await h.writer.status(r.key)).not.toHaveProperty('applied.title')
  })
})
