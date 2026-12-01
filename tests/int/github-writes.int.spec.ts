/**
 * Main's GitHub writer (src/desktop/githubWrites.ts; docs/integrations/github-two-way-sync.md,
 * revision 7, §4 and §5): one write at a time, each confirmed in main's window. A mock GitHub and
 * a fake window only: no network, no Electron.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { createIpcBroker, handleBrokerMessage, isBrokerMessage, type ParentPort } from '@/desktop/ipcBroker'
import { MAX_CANCELS_IN_A_ROW, WINDOW_MS, WRITE_CALL_TIMEOUT_MS } from '@/desktop/githubWrites'
import { fillRoute } from '@/desktop/githubWriteExchange'
import type { WriteRequest } from '@/github/writeOps'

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
const no = (reason: string) => ({ kind: 'not_sent', reason })
const until = async (what: () => boolean) => {
  for (let i = 0; i < 500 && !what(); i++) await new Promise((r) => setTimeout(r, 5))
  if (!what()) throw new Error('never happened')
}
/** A write whose window stays open. */
async function openWindow(h: WriteHarness, r: WriteRequest = title(h), signal?: AbortSignal) {
  h.ui.state.click = 'wait'
  const result = h.writer.write(r, signal)
  await until(() => h.ui.open.length > 0)
  return { result, window: h.ui.open.at(-1)! }
}

describe('a write that is confirmed', () => {
  it("shows main's own reads, sends exactly the change once, and returns what GitHub holds and what it replaced", async () => {
    const h = await ready()
    const out = await h.writer.write(title(h))
    expect(out).toMatchObject({ kind: 'sent', applied: { number: 1, title: 'New title' }, before: { title: 'Issue 1' } })
    expect(h.ui.writes).toHaveLength(1)
    expect(h.ui.writes[0]).toMatchObject({ repo: { fullName: FULL, visibility: 'private' }, login: 'test-user', op: 'issue.setTitle', issue: { number: 1, title: 'Issue 1', state: 'open' }, args: { title: 'New title' }, current: { title: 'Issue 1' }, newToGameGrid: true })
    expect(h.gh.writes()).toHaveLength(1)
    expect(h.gh.writes()[0]).toMatchObject({ method: 'PATCH', path: `/repos/${FULL}/issues/1`, body: '{"title":"New title"}', redirect: 'manual' })
  })

  it.each([
    ['issue.setBody', { number: 1, body: 'text' }, 'PATCH', 'issues/1', { body: 'text' }],
    ['issue.setState', { number: 1, state: 'closed', stateReason: 'not_planned' }, 'PATCH', 'issues/1', { state: 'closed', state_reason: 'not_planned' }],
    ['issue.labels.add', { number: 1, label: 'art' }, 'POST', 'issues/1/labels', { labels: ['art'] }],
    ['issue.labels.remove', { number: 1, label: 'bug' }, 'DELETE', 'issues/1/labels/bug', undefined],
    ['issue.assignees.add', { number: 1, login: 'bo' }, 'POST', 'issues/1/assignees', { assignees: ['bo'] }],
    ['issue.assignees.remove', { number: 1, login: 'ada' }, 'DELETE', 'issues/1/assignees', { assignees: ['ada'] }],
    ['issue.create', { title: 'Made', body: 'b', labels: ['art'], assignees: ['ada'] }, 'POST', 'issues', { title: 'Made', body: 'b', labels: ['art'], assignees: ['ada'] }],
  ] as const)('%s has its own method, route and body', async (op, args, method, route, body) => {
    const h = await ready()
    expect((await h.writer.write(h.req(op, { ...args }))).kind).toBe('sent')
    expect(h.gh.writes()).toHaveLength(1)
    expect(h.gh.writes()[0]).toMatchObject({ method, path: `/repos/${FULL}/${route}` })
    const sent = h.gh.writes()[0]!.body
    expect(sent === undefined ? undefined : JSON.parse(sent)).toEqual(body)
  })

  it('marks an issue new to GameGrid once only, and a created issue is not new', async () => {
    const h = await ready()
    await h.writer.write(title(h, 'a'))
    await h.writer.write(title(h, 'b'))
    const created = await h.writer.write(h.req('issue.create', { title: 'Made', body: '', labels: [], assignees: [] }))
    const number = created.kind === 'sent' ? created.applied.number! : 0
    await h.writer.write(title(h, 'c', number))
    expect(h.ui.writes.map((w) => w.newToGameGrid)).toEqual([true, false, false, false])
  })

  it('logs an intent and a result, without any text', async () => {
    const h = await ready()
    await h.writer.write(h.req('issue.setBody', { number: 1, body: 'a private paragraph' }))
    expect(h.auditLines().map((l) => l.phase)).toEqual(['intent', 'result'])
    expect(JSON.stringify(h.auditLines())).not.toMatch(/private paragraph|old body/)
  })
})

describe('nothing is sent', () => {
  it.each([
    ['not an object', 'text'],
    ['an unknown op', { accountId: ID, op: 'issue.delete', args: {}, expected: null }],
    ['no expected value', { accountId: ID, op: 'issue.setTitle', args: { repoId: REPO_ID, number: 1, title: 'x' }, expected: null }],
  ])('for a request outside the contract: %s', async (_name, raw) => {
    const h = await ready()
    expect(await h.writer.write(raw as unknown as WriteRequest)).toEqual(no('invalid'))
    expect(h.ui.writes).toHaveLength(0)
  })

  it('without a grant, and no window opens', async () => {
    const h = harness()
    expect(await h.writer.write(title(h))).toEqual(no('no-grant'))
    expect(h.ui.writes).toHaveLength(0)
  })

  it('when the person cancels', async () => {
    const h = await ready()
    h.ui.state.click = 'cancel'
    expect(await h.writer.write(title(h))).toEqual(no('cancelled'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('without real input in the app, checked before any read', async () => {
    const h = await ready()
    h.input.recent = false
    const reads = h.gh.seen.length
    expect(await h.writer.write(title(h))).toEqual(no('busy'))
    expect(h.gh.seen).toHaveLength(reads)
  })

  it('while a window is open: one at a time, no queue', async () => {
    const h = await ready()
    const first = await openWindow(h)
    expect(await h.writer.write(addLabel(h))).toEqual(no('busy'))
    expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: false })
    first.window.click('send')
    expect((await first.result).kind).toBe('sent')
    h.ui.state.click = 'send'
    expect((await h.writer.write(addLabel(h))).kind).toBe('sent')
  })

  it('for a minute after three Cancels in a row; a Send starts the count again', async () => {
    const h = await ready()
    h.ui.state.click = 'cancel'
    for (let i = 0; i < MAX_CANCELS_IN_A_ROW - 1; i++) await h.writer.write(title(h))
    h.ui.state.click = 'send'
    await h.writer.write(title(h, 'a'))
    h.ui.state.click = 'cancel'
    for (let i = 0; i < MAX_CANCELS_IN_A_ROW; i++) expect(await h.writer.write(title(h, 'b'))).toEqual(no('cancelled'))
    expect(await h.writer.write(title(h, 'b'))).toEqual(no('busy'))
    h.mono.t += 60_001
    expect(await h.writer.write(title(h, 'b'))).toEqual(no('cancelled'))
  })

  it('with the default content check, for anything with text or a label', async () => {
    const h = await ready({ allowText: false })
    expect(await h.writer.write(title(h))).toEqual(no('invalid'))
    expect(await h.writer.write(addLabel(h))).toEqual(no('invalid'))
    expect((await h.writer.write(h.req('issue.setState', { number: 1, state: 'closed', stateReason: 'completed' }))).kind).toBe('sent')
  })

  it('for a pull request', async () => {
    const h = await ready()
    expect(await h.writer.write(title(h, 'x', 9))).toEqual(no('invalid'))
    expect(h.ui.writes).toHaveLength(0)
  })

  it('for a label the repo does not have, so no add creates one', async () => {
    const h = await ready()
    expect(await h.writer.write(addLabel(h, 'nope'))).toEqual(no('label-gone'))
    h.ui.state.beforeClick = () => void (h.gh.repo.labels = ['bug'])
    expect(await h.writer.write(addLabel(h, 'art'))).toEqual(no('label-gone'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('for a person GitHub would not take as assignee', async () => {
    const h = await ready()
    expect(await h.writer.write(h.req('issue.assignees.add', { number: 1, login: 'stranger' }))).toEqual(no('invalid'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('with the audit log unwritable', async () => {
    const h = await ready({
      auditFs: {
        appendFileSync: () => {
          throw new Error('disk')
        },
        readFileSync: () => Buffer.alloc(0),
        existsSync: () => false,
        renameSync: () => undefined,
        rmSync: () => undefined,
      },
    })
    expect(await h.writer.write(title(h))).toEqual(no('stopped'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('in an e2e run without the mock', async () => {
    const h = harness({ writer: { e2e: true } })
    expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: false })
    expect(await h.writer.write(title(h))).toEqual(no('stopped'))
    expect(h.gh.seen).toHaveLength(0)
  })

  it('when signed out', async () => {
    const h = await ready()
    await h.broker.signOut(ID)
    expect((await h.writer.write(title(h))).kind).toBe('not_sent')
    expect(await h.writer.state(ID)).toEqual({ stopped: false, repoIds: [] })
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('GitHub changed what the person edited from', () => {
  it("is a conflict with main's read, without a window", async () => {
    const h = await ready()
    const r = title(h)
    h.gh.issue(1).title = 'Theirs'
    expect(await h.writer.write(r)).toEqual({ kind: 'conflict', current: { title: 'Theirs' } })
    expect(h.ui.writes).toHaveLength(0)
  })

  it('is a conflict when it changes while the window is open', async () => {
    const h = await ready()
    h.ui.state.beforeClick = () => void (h.gh.issue(1).title = 'Theirs')
    expect(await h.writer.write(title(h))).toEqual({ kind: 'conflict', current: { title: 'Theirs' } })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('compares only the label being changed', async () => {
    const h = await ready()
    h.ui.state.beforeClick = () => void h.gh.issue(1).labels.push('other')
    expect((await h.writer.write(addLabel(h))).kind).toBe('sent')
  })
})

describe('the window lives at most ten minutes, and a late Send sends nothing', () => {
  it('closes itself as expired', async () => {
    const h = await ready({ writer: { windowMs: 30 } })
    const { result, window } = await openWindow(h)
    expect(await result).toEqual(no('expired'))
    expect(window.signal.aborted).toBe(true)
    window.click('send')
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('refuses a Send after the lifetime on the monotonic clock, whatever the wall clock says', async () => {
    const h = await ready()
    const { result, window } = await openWindow(h)
    h.mono.t += WINDOW_MS + 1
    h.clock.t -= 24 * 3600_000
    window.click('send')
    expect(await result).toEqual(no('expired'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('starts no send after its start deadline, however long the last reads took', async () => {
    const h = await ready()
    h.ui.state.beforeClick = () => {
      h.gh.intercepts.push((r) => {
        if (r.path.endsWith('/issues/1')) h.mono.t = 1_000 + WINDOW_MS + 90_001
        return undefined
      })
    }
    expect(await h.writer.write(title(h))).toEqual(no('expired'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('sends nothing once the caller has given up, even if Send is then clicked', async () => {
    const h = await ready()
    const abort = new AbortController()
    const { result, window } = await openWindow(h, title(h), abort.signal)
    abort.abort()
    expect(await result).toEqual(no('cancelled'))
    expect(window.signal.aborted).toBe(true)
    window.click('send')
    await new Promise((r) => setTimeout(r, 20))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it.each([
    ['the caller gives up', (_h: WriteHarness, caller: AbortController) => caller.abort(), 'cancelled'],
    ['the repo is revoked', (h: WriteHarness) => void h.writer.revoke(ID, REPO_ID), 'no-grant'],
    ['the server exits', (h: WriteHarness) => h.writer.abandonPending(), 'cancelled'],
  ] as const)('sends nothing if %s after Send, during the last reads', async (_name, act, reason) => {
    const h = await ready()
    const caller = new AbortController()
    let acted = false
    // Armed at the click: the next read of the issue is one of the last reads before the fetch.
    h.ui.state.beforeClick = () => {
      h.gh.intercepts.push((r) => {
        if (!acted && r.path.endsWith('/issues/1')) {
          acted = true
          act(h, caller)
        }
        return undefined
      })
    }
    expect(await h.writer.write(title(h), caller.signal)).toEqual(no(reason))
    expect(acted).toBe(true)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('the write call outlasts the window, the start deadline and the send', () => {
    expect(WRITE_CALL_TIMEOUT_MS).toBeGreaterThan(WINDOW_MS + 90_000 + 150_000)
  })

  it.each([
    ['revoking the repo', (h: WriteHarness) => h.writer.revoke(ID, REPO_ID), 'no-grant'],
    ['signing out', (h: WriteHarness) => h.broker.signOut(ID), 'signed-out'],
    ['the server exiting', (h: WriteHarness) => h.writer.abandonPending(), 'cancelled'],
    ['quitting', (h: WriteHarness) => h.writer.drain(), 'cancelled'],
  ] as const)('%s closes the window and sends nothing', async (_name, act, reason) => {
    const h = await ready()
    const { result, window } = await openWindow(h)
    await act(h)
    expect(await result).toEqual(no(reason))
    expect(window.signal.aborted).toBe(true)
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('what GitHub answers', () => {
  it("a lost answer is unknown, with main's read after it, and nothing is resent", async () => {
    const h = await ready()
    h.gh.onWrite((r) => {
      h.gh.route(r)
      throw new Error('reset')
    })
    expect(await h.writer.write(title(h))).toEqual({ kind: 'unknown', current: { title: 'New title' } })
    expect(h.gh.writes()).toHaveLength(1)
  })

  it.each([500, 502, 408])('a %i is unknown', async (status) => {
    const h = await ready()
    h.gh.onWrite(() => json({}, { status }))
    expect((await h.writer.write(title(h))).kind).toBe('unknown')
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('a refused connection is offline', async () => {
    const h = await ready()
    h.gh.onWrite(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    })
    expect(await h.writer.write(title(h))).toEqual(no('offline'))
  })

  it('with several addresses, offline only if every one never connected', async () => {
    const h = await ready()
    const several = (...codes: string[]) =>
      h.gh.onWrite(() => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { errors: codes.map((code) => ({ code })) } })
      })
    several('ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT')
    expect(await h.writer.write(title(h))).toEqual(no('offline'))
    several('ECONNREFUSED', 'ECONNRESET')
    expect((await h.writer.write(title(h))).kind).toBe('unknown')
  })

  it('a 2xx whose read-back fails is still sent, unverified', async () => {
    const h = await ready()
    h.gh.onWrite((r) => {
      h.gh.route(r)
      h.gh.intercepts.push((q) => (q.method === 'GET' && q.path.endsWith('/issues/1') ? json({}, { status: 500 }) : undefined))
      return new Response('not json', { status: 200 })
    })
    expect(await h.writer.write(title(h))).toEqual({ kind: 'sent', applied: { number: 1, unverified: true }, before: { title: 'Issue 1' } })
  })

  it('a redirect is moved, and not followed', async () => {
    const h = await ready()
    h.gh.onWrite(() => new Response(null, { status: 301, headers: { location: '/elsewhere' } }))
    expect(await h.writer.write(title(h))).toEqual(no('moved'))
    expect(h.gh.seen.some((r) => r.path === '/elsewhere')).toBe(false)
  })

  it("a redirect on main's own read of the issue is moved, and not followed", async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.path.endsWith('/issues/1') ? new Response(null, { status: 301, headers: { location: '/elsewhere' } }) : undefined))
    expect(await h.writer.write(title(h))).toEqual(no('moved'))
    expect(h.gh.seen.some((r) => r.path === '/elsewhere')).toBe(false)
  })

  it('a rate limit says when to retry, at most an hour ahead, and holds the next write until then', async () => {
    const h = await ready()
    h.gh.onWrite(() => json({}, { status: 429, headers: { 'retry-after': '999999' } }))
    expect(await h.writer.write(title(h))).toEqual({ ...no('rate-limited'), retryAt: new Date(h.clock.t + 3600_000).toISOString() })
    expect(await h.writer.write(title(h))).toMatchObject(no('rate-limited'))
    h.clock.t += 3600_001
    expect((await h.writer.write(title(h))).kind).toBe('sent')
  })

  it('a skewed reset time cannot block for longer than an hour', async () => {
    const h = await ready()
    h.gh.onWrite(() => json({}, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '99999999999', date: 'Thu, 01 Jan 1970 00:00:00 GMT' } }))
    expect(await h.writer.write(title(h))).toMatchObject({ retryAt: new Date(h.clock.t + 3600_000).toISOString() })
  })

  it('removing a label that is already gone is success', async () => {
    const h = await ready()
    const r = h.req('issue.labels.remove', { number: 1, label: 'bug' })
    h.gh.onWrite(() => {
      h.gh.issue(1).labels = []
      return json({}, { status: 404 })
    })
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', applied: { labels: [] } })
  })

  it("a refusal is classified, and GitHub's error text stays in main", async () => {
    const h = await ready()
    h.gh.onWrite(() => json({ message: 'secret detail' }, { status: 403 }))
    expect(await h.writer.write(title(h))).toEqual(no('no-permission'))
    h.gh.onWrite(() => json({ message: 'secret detail' }, { status: 422 }))
    expect(await h.writer.write(title(h))).toEqual(no('invalid'))
  })

  it('a 401 refreshes once, checks everything again, then gives up', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'PATCH' ? json({}, { status: 401 }) : undefined))
    expect(await h.writer.write(title(h))).toEqual(no('signed-out'))
    expect(h.ui.writes).toHaveLength(1)
  })
})

describe('grants', () => {
  it("shows main's reads and grants all or nothing", async () => {
    const h = harness()
    expect(await h.writer.requestGrant(ID, [REPO_ID, 12345])).toEqual({ granted: false })
    expect(await h.writer.state(ID)).toEqual({ stopped: false, repoIds: [] })
    expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: true })
    expect(h.ui.grants.at(-1)).toMatchObject({ login: 'test-user', repos: [{ id: REPO_ID, fullName: FULL, visibility: 'private', ownerType: 'Organization' }] })
    expect(await h.writer.state(ID)).toEqual({ stopped: false, repoIds: [REPO_ID] })
  })

  it('counts a cancelled grant window like a cancelled write, in the one throttle', async () => {
    const h = harness()
    h.ui.state.grant = false
    for (let i = 0; i < MAX_CANCELS_IN_A_ROW; i++) expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: false })
    expect(h.ui.grants).toHaveLength(MAX_CANCELS_IN_A_ROW)
    h.ui.state.grant = true
    expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: false })
    expect(h.ui.grants).toHaveLength(MAX_CANCELS_IN_A_ROW)
    expect(await h.writer.write(title(h))).toEqual(no('busy'))
    h.mono.t += 60_001
    expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: true })
  })

  it('writes and grants count together, and an Allow or a Send starts the count again', async () => {
    const h = await ready()
    h.ui.state.click = 'cancel'
    await h.writer.write(title(h))
    await h.writer.write(title(h))
    await h.writer.requestGrant(ID, [REPO_ID])
    await h.writer.write(title(h))
    await h.writer.write(title(h))
    h.ui.state.grant = false
    await h.writer.requestGrant(ID, [REPO_ID])
    expect(await h.writer.write(title(h))).toEqual(no('busy'))
  })

  it('refuses without Issues write on the installation', async () => {
    const h = harness()
    h.gh.intercepts.push((r) => (r.path === '/user/installations' ? json({ installations: [{ account: { login: FULL.split('/')[0] }, permissions: { issues: 'read' } }] }) : undefined))
    expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: false })
    expect(h.ui.grants).toHaveLength(0)
  })

  it('saves nothing the person did not see', async () => {
    const h = harness()
    h.ui.state.beforeClick = () => void (h.gh.repo.visibility = 'public')
    expect(await h.writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: false })
    expect(await h.writer.state(ID)).toMatchObject({ repoIds: [] })
  })

  it('a changed visibility needs a new grant', async () => {
    const h = await ready()
    h.gh.repo.visibility = 'public'
    expect(await h.writer.write(title(h))).toEqual(no('no-grant'))
    expect(await h.writer.state(ID)).toMatchObject({ repoIds: [] })
  })

  it('a visibility change while the window is open sends nothing', async () => {
    const h = await ready()
    h.ui.state.beforeClick = () => void (h.gh.repo.visibility = 'public')
    expect(await h.writer.write(title(h))).toEqual(no('no-grant'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('survive a restart', async () => {
    const h = await ready()
    expect(await h.makeWriter().state(ID)).toEqual({ stopped: false, repoIds: [REPO_ID] })
  })

  it('an unreadable store refuses every write', async () => {
    const h = await ready()
    const broken = h.makeWriter({
      store: {
        ...h.writeStore,
        read: () => {
          throw new Error('unreadable')
        },
      },
    })
    expect(await broken.write(title(h))).toEqual(no('stopped'))
    expect(await broken.state(ID)).toEqual({ stopped: true, repoIds: [] })
  })

  it('a revocation that cannot be saved stops all writing, until every grant has been removed on disk', async () => {
    const h = await ready()
    const disk = { broken: true }
    const writer = h.makeWriter({
      store: {
        ...h.writeStore,
        update: (change) => {
          if (disk.broken) throw new Error('disk')
          return h.writeStore.update(change)
        },
      },
    })
    await expect(writer.revoke(ID, 12345)).rejects.toThrow()
    expect(await writer.write(title(h))).toEqual(no('stopped'))
    expect(await writer.state(ID)).toEqual({ stopped: true, repoIds: [] })
    expect(h.writeStore.hasStopMarker()).toBe(true)
    // Saving works again: even the repo that wasn't asked about must be granted again.
    disk.broken = false
    expect(await writer.write(title(h))).toEqual(no('no-grant'))
    expect(h.writeStore.hasStopMarker()).toBe(false)
    expect(await writer.requestGrant(ID, [REPO_ID])).toEqual({ granted: true })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a restart after an unsaved revocation removes every grant before anything is written', async () => {
    const h = await ready()
    h.writeStore.markStop()
    expect(await h.makeWriter().state(ID)).toEqual({ stopped: false, repoIds: [] })
    expect(h.writeStore.read().grants).toEqual([])
    expect(h.writeStore.hasStopMarker()).toBe(false)
  })
})

describe('routes', () => {
  it.each(['.', '..', ''])('refuses the path value %j', (value) => {
    expect(() => fillRoute('/repos/{owner}/{repo}/issues/1/labels/{label}', { owner: 'o', repo: 'r', label: value })).toThrow()
  })
})

describe('over IPC', () => {
  /** Server and main joined by a pair of fake ports. */
  function joined(h: WriteHarness) {
    let toServer: (e: { data: unknown }) => void = () => undefined
    const running = new Map<number, AbortController>()
    const posted: unknown[] = []
    const port: ParentPort = {
      on: (_e, l) => void (toServer = l),
      postMessage: (m) => {
        posted.push(m)
        if (isBrokerMessage(m)) void handleBrokerMessage(h.broker, m, h.writer, running).then((reply) => toServer({ data: reply }))
      },
    }
    return { port, posted }
  }

  it('writes, grants, reads the state and revokes', async () => {
    const h = harness()
    const server = createIpcBroker(joined(h).port)
    expect(await server.requestGrant(ID, [REPO_ID])).toEqual({ granted: true })
    expect(await server.state(ID)).toEqual({ stopped: false, repoIds: [REPO_ID] })
    expect((await server.write(title(h))).kind).toBe('sent')
    await server.revoke(ID)
    expect(await server.write(title(h, 'again'))).toEqual(no('no-grant'))
  })

  it('a caller that stops waiting tells main, and a late Send sends nothing', async () => {
    const h = await ready()
    h.ui.state.click = 'wait'
    const { port, posted } = joined(h)
    const server = createIpcBroker(port, { writeMs: 60 })
    expect(await server.write(title(h))).toEqual({ kind: 'unknown' })
    expect(posted.at(-1)).toMatchObject({ op: 'github.abandon' })
    await until(() => h.ui.open[0]!.signal.aborted)
    h.ui.open[0]!.click('send')
    await new Promise((r) => setTimeout(r, 20))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('without a writer, nothing can be written', async () => {
    const h = harness()
    const reply = await handleBrokerMessage(h.broker, { channel: 'gamegrid', id: 1, op: 'github.write', arg: title(h) })
    expect(reply).toMatchObject({ ok: true, result: no('stopped') })
  })
})
