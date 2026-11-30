/**
 * Red-team findings against main's GitHub writer (src/desktop/githubWrites.ts; design §7.2, §7.3,
 * §7.6 A4-A6, B2, B10). A mock GitHub only: no network.
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

import { createWriteStore, type WriteFs } from '@/desktop/githubWriteStore'

import { createWriteGithub, createWriteHarness, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
import { signedInAccount, testCipher } from '../helpers/githubBroker'
import { deviceStart, json, unauthorized } from '../helpers/fixturesGit'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

async function ready(opts: HarnessOptions = {}): Promise<WriteHarness> {
  const h = createWriteHarness(createWriteGithub(), opts)
  made.push(h)
  await h.setup()
  return h
}
const title = (h: WriteHarness, t = 'New title', n = 1) => h.req('issue.setTitle', { number: n, title: t })
const addLabel = (h: WriteHarness, label = 'art', n = 1) => h.req('issue.labels.add', { number: n, label })
const refused = (reason: string) => ({ kind: 'refused', reason })

/** Runs `act` once, during main's last read of issue 1 before a send. */
function duringIssueRead(h: WriteHarness, act: () => void) {
  let done = false
  h.gh.intercepts.push((q) => {
    if (!done && q.method === 'GET' && q.path.endsWith('/issues/1')) {
      done = true
      act()
    }
    return undefined
  })
}

async function capped() {
  const h = await ready({ writer: { maxWaitMs: 60_000 } })
  await h.writer.addStanding(ID, REPO_ID, 'issue.labels.add')
  for (let i = 0; i < 10; i++) expect((await h.writer.write(addLabel(h))).kind).toBe('sent')
  const held = addLabel(h)
  return { h, held }
}

describe('a Held or cancelled key is never sent by a standing approval (7.2)', () => {
  it('a row held at the cap stays held after the window passes and after a restart', async () => {
    const { h, held } = await capped()
    expect(await h.writer.write(held)).toEqual(refused('no-approval'))
    h.advance(61_000)
    expect(await h.writer.write(held)).toEqual(refused('no-approval'))
    expect(await h.makeWriter().write(held)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(10)
    // The batch window's Send is what sends it.
    await h.approve(held)
    expect((await h.writer.write(held)).kind).toBe('sent')
  })

  it('Cancel in the batch window lasts', async () => {
    const { h, held } = await capped()
    await h.writer.write(held)
    expect(h.writer.takeHeld(held.key)).toBe(true)
    h.writer.cancel(held.key)
    h.advance(61_000)
    expect(await h.writer.write(held)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(10)
  })

  it('holds even when the Held list is full', async () => {
    const { h, held } = await capped()
    h.writeStore.update((s) => {
      for (let i = 0; i < 200; i++) s.held.push({ accountId: ID, key: `filler-${i}`, envelopeHash: 'h', reason: 'cap', at: 't', used: false })
    })
    await h.writer.write(held)
    h.advance(61_000)
    expect(await h.writer.write(held)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(10)
  })

  it('a cancelled window blocks a key that was never claimed, and a standing job already running', async () => {
    const h = await ready()
    await h.writer.addStanding(ID, REPO_ID, 'issue.labels.add')
    const shown = addLabel(h)
    await h.writer.prepare([shown])
    h.writer.cancel(shown.key)
    expect(await h.writer.write(shown)).toEqual(refused('no-approval'))
    const running = addLabel(h)
    duringIssueRead(h, () => h.writer.cancel(running.key))
    expect(await h.writer.write(running)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a request that differs from its approval is Held, and the standing approval does not take it next', async () => {
    const h = await ready()
    h.gh.issue(1).labels = []
    await h.writer.addStanding(ID, REPO_ID, 'issue.labels.add')
    const r = await h.approve(addLabel(h, 'art'))
    const swapped = { ...r, args: { ...r.args, label: 'bug' } }
    expect(await h.writer.write(swapped)).toEqual(refused('changed-since-approval'))
    expect(h.writer.held(ID)).toMatchObject([{ key: r.key, reason: 'changed-since-approval' }])
    expect(await h.writer.write(swapped)).toEqual(refused('no-approval'))
    expect(await h.writer.write(r)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('a row held as changed-since-approval can be reviewed again (7.2, B2)', () => {
  it('can be prepared, approved and sent; the old approval is gone', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.issue(1).title = 'A teammate changed it'
    expect(await h.writer.write(r)).toEqual(refused('changed-since-approval'))
    expect(await h.writer.status(r.key)).toEqual({ kind: 'not_sent' })
    expect(await h.writer.write(r)).toEqual(refused('no-approval'))
    expect(h.writer.takeHeld(r.key)).toBe(true)
    await h.approve(r)
    expect((await h.writer.write(r)).kind).toBe('sent')
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('takes only the same envelope', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.issue(1).title = 'A teammate changed it'
    await h.writer.write(r)
    expect((await h.writer.prepare([{ ...r, args: { ...r.args, title: 'Other' } } as typeof r]))[0]).toMatchObject({ ok: false, reason: 'key-seen' })
  })
})

describe('consent covers what was displayed (7.2, 7.3)', () => {
  it.each([
    ['made public', (h: WriteHarness) => void (h.gh.repo.visibility = 'public')],
    ['renamed', (h: WriteHarness) => void (h.gh.repo.fullName = `${h.gh.repo.fullName}-renamed`)],
    ['moved to another kind of owner', (h: WriteHarness) => void (h.gh.repo.ownerType = 'User')],
    ['revoked', (h: WriteHarness) => h.writer.revoke(ID, REPO_ID)],
    ['stopped and resumed', (h: WriteHarness) => (h.writer.stopAll(), h.writer.resume())],
  ])('a repo %s after the grant window showed it is not granted', async (_n, change) => {
    const h = createWriteHarness(createWriteGithub())
    made.push(h)
    const shown = await h.writer.prepareGrant(ID, REPO_ID)
    expect(shown).toMatchObject({ repo: { id: REPO_ID, visibility: 'private', ownerType: 'Organization' }, accountUserId: 1, accountGeneration: expect.any(Number) })
    change(h)
    await expect(h.writer.confirmGrant(shown.preparedId)).rejects.toThrow()
    expect(h.writer.grants(ID)).toEqual([])
  })

  it('a grant is confirmed only by a prepared id, once', async () => {
    const h = createWriteHarness(createWriteGithub())
    made.push(h)
    await expect(h.writer.confirmGrant('nothing')).rejects.toThrow()
    const shown = await h.writer.prepareGrant(ID, REPO_ID)
    expect(h.writer.grants(ID)).toEqual([])
    expect(await h.writer.confirmGrant(shown.preparedId)).toMatchObject({ visibility: 'private' })
    await expect(h.writer.confirmGrant(shown.preparedId)).rejects.toThrow()
    expect(Object.keys(h.writer)).not.toContain('grant')
    expect(Object.keys(h.writer)).not.toContain('addLinkedIssues')
  })

  it('linked issues are added only as they were shown', async () => {
    const h = await ready()
    const shown = await h.writer.prepareLinkedIssues(ID, REPO_ID, [3 - 1])
    expect(shown.issues).toEqual([{ number: 2, title: 'Issue 2' }])
    h.writer.removeLinkedIssue(ID, REPO_ID, 2)
    h.gh.issue(2).title = 'Not what was shown'
    await expect(h.writer.confirmLinkedIssues(shown.preparedId)).rejects.toThrow()
    expect(h.writer.linkedIssues(ID, REPO_ID)).toEqual([1])
    const again = await h.writer.prepareLinkedIssues(ID, REPO_ID, [2])
    h.writer.revoke(ID, REPO_ID)
    await expect(h.writer.confirmLinkedIssues(again.preparedId)).rejects.toThrow()
  })

  it.each([
    ['a revocation and a new grant', async (h: WriteHarness) => (h.writer.revoke(ID, REPO_ID), await h.setup())],
    ['a new grant alone', async (h: WriteHarness) => await h.setup()],
  ])('a write shown before %s cannot be approved', async (_n, change) => {
    const h = await ready()
    const [p] = await h.writer.prepare([title(h)])
    if (!p!.ok) throw new Error(p!.reason)
    await change(h)
    expect(h.writer.approve(p!.preparedId).ok).toBe(false)
  })

  it('a revocation while a write is being prepared keeps it from being approved', async () => {
    const h = await ready()
    await h.writer.addStanding(ID, REPO_ID, 'issue.labels.add')
    duringIssueRead(h, () => h.writer.revoke(ID, REPO_ID + 1))
    const [p] = await h.writer.prepare([title(h)])
    expect(p!.ok && h.writer.approve(p!.preparedId).ok).toBe(false)
  })
})

describe('a replaced sign-in keeps grants only for a proven identity (B10)', () => {
  const NEW = 'new-access-value-111111'
  function signInMock(h: WriteHarness) {
    const mock = { userFails: false }
    h.gh.intercepts.push((q) => {
      if (q.path === '/login/device/code') return deviceStart(5, 900)
      if (q.path === '/login/oauth/access_token') return json({ access_token: NEW })
      if (q.path === '/user' && mock.userFails) return json({}, { status: 500 })
      return undefined
    })
    return mock
  }
  async function signIn(h: WriteHarness, userId: number) {
    h.gh.user.id = userId
    await h.broker.startSignIn(ID)
    h.advance(5000)
    expect(await h.broker.pollSignIn(ID)).toEqual({ status: 'authorized' })
  }
  const stored = (h: WriteHarness) => h.writeStore.read().grants.length

  it('another person identified later, by any path, loses the grants', async () => {
    const h = await ready()
    const mock = signInMock(h)
    mock.userFails = true
    await signIn(h, 2)
    mock.userFails = false
    await h.broker.accounts()
    expect(stored(h)).toBe(0)
    expect(h.writeStore.read().linked).toEqual([])
  })

  it('the same person identified later keeps them', async () => {
    const h = await ready()
    const mock = signInMock(h)
    mock.userFails = true
    await signIn(h, 1)
    mock.userFails = false
    await h.broker.accounts()
    expect(stored(h)).toBe(1)
    await signIn(h, 1)
    expect(stored(h)).toBe(1)
  })

  it('a second replacement before anyone was identified revokes', async () => {
    const h = await ready()
    const mock = signInMock(h)
    mock.userFails = true
    await signIn(h, 2)
    await signIn(h, 1)
    mock.userFails = false
    await h.broker.accounts()
    expect(stored(h)).toBe(0)
  })

  it('the mark survives a restart of the writer', async () => {
    const h = await ready()
    const mock = signInMock(h)
    mock.userFails = true
    await signIn(h, 2)
    const next = h.makeWriter()
    mock.userFails = false
    await h.broker.accounts()
    expect(next.grants(ID)).toEqual([])
    expect(stored(h)).toBe(0)
  })
})

describe('quit and server exit: never sent later (A6)', () => {
  it.each([
    ['a 401', () => unauthorized()],
    ['a rate limit', () => json({}, { status: 429, headers: { 'retry-after': '60' } })],
    ['a refused connection', () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))],
  ])('%s answering the write in flight during quit does not give the claim back', async (_n, reply) => {
    for (const end of ['drain', 'abandonPending'] as const) {
      // A refresh token, so a 401 would refresh and run the attempt again.
      const h = await ready({ account: signedInAccount({ accessToken: 'old-access-value-000000', refreshToken: 'old-refresh-value-000000' }) })
      h.gh.intercepts.push((q) => (q.path === '/login/oauth/access_token' ? json({ access_token: 'new-access-value-111111', refresh_token: 'new-refresh-value-111111', expires_in: 28800 }) : undefined))
      const r = await h.approve(title(h))
      let ended: unknown
      h.gh.onWrite(() => {
        ended = h.writer[end]()
        return reply()
      })
      expect((await h.writer.write(r)).kind, end).not.toBe('sent')
      await ended
      h.advance(3_600_000)
      expect(await h.makeWriter().write(r), end).toEqual(refused('key-seen'))
      expect(h.gh.writes(), end).toHaveLength(1)
    }
  })

  it('abandonPending ends queued and checking jobs for good, and the writer keeps working', async () => {
    const h = await ready()
    const a = await h.approve(title(h))
    const b = await h.approve(title(h, 'B', 2))
    duringIssueRead(h, () => h.writer.abandonPending())
    const first = h.writer.write(a)
    const second = h.writer.write(b)
    expect(await first).toEqual({ kind: 'not_sent', error: 'network' })
    expect(await second).toEqual({ kind: 'not_sent', error: 'network' })
    expect(await h.writer.write(a)).toEqual(refused('key-seen'))
    expect(await h.writer.write(b)).toEqual(refused('key-seen'))
    expect(h.gh.writes()).toHaveLength(0)
    const c = await h.approve(title(h, 'C', 2))
    expect((await h.writer.write(c)).kind).toBe('sent')
  })
})

describe('revocations that cannot be saved (A4)', () => {
  /** broken: 'store' fails only the store's own file; 'all' fails every write. */
  function disk() {
    const state = { broken: undefined as 'store' | 'all' | undefined }
    const io = {
      ...fs,
      writeFileSync: (file: string, data: Buffer, options: { mode: number }) => {
        if (state.broken === 'all' || (state.broken === 'store' && file.endsWith('.tmp'))) throw Object.assign(new Error('disk'), { code: 'ENOSPC' })
        fs.writeFileSync(file, data, options)
      },
    } as unknown as WriteFs
    return { state, io }
  }
  const acts = [
    ['Stop all writing', (h: WriteHarness): void => h.writer.stopAll(), refused('stopped')],
    ['revoking a grant', (h: WriteHarness) => h.writer.revoke(ID, REPO_ID), refused('stopped')],
  ] as const

  it.each(acts)('%s whose store write fails still holds after a restart', async (_n, act, after) => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    const r = await h.approve(title(h))
    state.broken = 'store'
    expect(() => act(h)).toThrow()
    state.broken = undefined
    const next = h.makeWriter()
    expect(await next.write(r)).toEqual(after)
    expect(next.grants(ID)).toEqual([])
    expect(h.gh.writes()).toHaveLength(0)
    // Once the person resumes, the marker is gone for good, and nothing old comes back.
    next.resume()
    expect(h.makeWriter().grants(ID)).toEqual([])
    expect(await h.makeWriter().write(r)).toEqual(refused('no-grant'))
  })

  it.each([
    ...acts.map(([n, act]) => [n, act] as const),
    ['a sign-out', (h: WriteHarness): void => void h.broker.signOut(ID)] as const,
  ])('%s with nothing writable is saved by quit once the disk is back', async (_n, act) => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    state.broken = 'all'
    try {
      act(h)
    } catch {
      // reported to the caller
    }
    expect(h.writer.grants(ID)).toEqual([])
    state.broken = undefined
    await h.writer.drain()
    expect(createWriteStore(h.dir, testCipher, fs).read().grants).toEqual([])
  })

  it.each(acts)('%s is saved with the next write that works', async (_n, act) => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    state.broken = 'all'
    expect(() => act(h)).toThrow()
    state.broken = undefined
    h.writer.acknowledgeRecovery('key-nothing')
    expect(h.writeStore.read().grants).toEqual([])
  })
})

describe('a wait GitHub asks for during the checks (5.7)', () => {
  it('holds the write that is about to go', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    const until = h.clock.t + 600_000
    duringIssueRead(h, () => h.writeStore.update((s) => void (s.blockedUntil[ID] = until)))
    expect(await h.writer.write(r)).toEqual({ kind: 'rate_limited', retryAt: new Date(until).toISOString() })
    expect(h.gh.writes()).toHaveLength(0)
    h.advance(600_000)
    expect((await h.writer.write(r)).kind).toBe('sent')
  })
})
