/**
 * Main's GitHub writer, continued (docs/integrations/github-two-way-sync.md §7.4, §7.6, §8.3): the
 * write exchange, 401s and revocation, fail-closed stores, the audit log, status, quit and the IPC.
 * A mock GitHub only: no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { writerPortOf } from '@/desktop/githubBroker'
import { createWriteAudit } from '@/desktop/githubWriteAudit'
import { createWriteStore, WRITE_STORE_FILE, type WriteFs } from '@/desktop/githubWriteStore'
import { createIpcBroker, handleBrokerMessage, isBrokerMessage, type ParentPort } from '@/desktop/ipcBroker'
import type { WriteRequest } from '@/github/writeOps'

import { createWriteGithub, createWriteHarness, FULL, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
import { signedInAccount, testCipher } from '../helpers/githubBroker'
import { ACCESS_TOKEN_ROUTE, deviceStart, FAKE_TOKEN, json, unauthorized } from '../helpers/fixturesGit'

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
const refused = (reason: string) => ({ kind: 'refused', reason })
const approvedTitle = (h: WriteHarness) => h.approve(title(h))
const deferred = <T = void>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const fail = (code: string) => () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) }))

/** Assembled so the secret scan doesn't read it as a repository URL. */
const MOVED = `${['https://api', 'github', 'com'].join('.')}/repositories/5/issues/1`

const OLD = 'old-access-value-000000'
const NEW = 'new-access-value-111111'
const rotating = () => signedInAccount({ accessToken: OLD, refreshToken: 'old-refresh-value-000000', expiresAt: '2026-06-01T08:00:00Z' })
const grantReply = () => json({ access_token: NEW, refresh_token: 'new-refresh-value-111111', expires_in: 28800 })
function onRefresh(h: WriteHarness, reply: () => Response | Promise<Response>) {
  h.gh.intercepts.push((r) => (r.path === ACCESS_TOKEN_ROUTE.slice(5) ? reply() : undefined))
}

describe('the write exchange (B7)', () => {
  it.each(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])('%s is proven not sent, and the same approval can be used again', async (code) => {
    const h = await ready()
    const r = await approvedTitle(h)
    h.gh.onWrite(fail(code))
    expect(await h.writer.write(r)).toEqual({ kind: 'not_sent', error: 'network' })
    expect(await h.writer.status(r.key)).toEqual({ kind: 'not_sent' })
    // The released claim takes only the same envelope.
    expect(await h.writer.write({ ...r, args: { ...r.args, title: 'Other' } } as WriteRequest)).toEqual(refused('key-seen'))
    expect((await h.writer.write(r)).kind).toBe('sent')
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
  })

  it('a released claim is taken once by two simultaneous calls', async () => {
    const h = await ready()
    const r = await approvedTitle(h)
    h.gh.onWrite(fail('ECONNREFUSED'))
    await h.writer.write(r)
    const out = await Promise.all([h.writer.write(r), h.writer.write(r)])
    expect(out.map((o) => o.kind).sort()).toEqual(['refused', 'sent'])
  })

  it.each([
    ['a reset', fail('ECONNRESET')],
    ['an unknown cause', fail('SOMETHING_NEW')],
    ['no cause at all', () => Promise.reject(new TypeError('fetch failed'))],
    ['an abort', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['a 500', () => json({}, { status: 500 })],
    ['a 502', () => new Response('bad gateway', { status: 502 })],
  ])('%s is unknown_outcome, with no retry', async (_name, reply) => {
    const h = await ready()
    const r = await approvedTitle(h)
    h.gh.onWrite(reply)
    expect(await h.writer.write(r)).toEqual({ kind: 'unknown_outcome' })
    expect(await h.writer.status(r.key)).toEqual({ kind: 'unknown' })
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('no answer at all times out as unknown_outcome', async () => {
    const h = await ready({ writer: { timeoutMs: 50 } })
    const r = await approvedTitle(h)
    h.gh.onWrite(() => new Promise<Response>(() => undefined))
    expect(await h.writer.write(r)).toEqual({ kind: 'unknown_outcome' })
    expect(h.gh.writes()).toHaveLength(1)
  })

  it.each([
    ['stalled', () => new Response(new ReadableStream({ start: () => undefined }), { status: 201 })],
    ['oversized', () => new Response('x'.repeat(5000), { status: 201 })],
    ['garbled', () => new Response('{not json', { status: 201 })],
    ['broken', () => new Response(new ReadableStream({ start: (c) => c.error(new Error('cut')) }), { status: 201 })],
  ])('a 201 with a %s body stays sent, unverified', async (_name, reply) => {
    const h = await ready({ writer: { timeoutMs: 60, maxBytes: 4000 } })
    const r = await h.approve(h.req('issue.create', { title: 'Made', body: '', labels: [], assignees: [], milestone: null }))
    h.gh.onWrite(reply)
    expect(await h.writer.write(r)).toEqual({ kind: 'sent', applied: { unverified: true } })
    expect(await h.writer.status(r.key)).toEqual({ kind: 'sent', applied: { unverified: true } })
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
  })

  it('a failed read after the write stays sent, with the response values marked unverified', async () => {
    const h = await ready()
    const r = await approvedTitle(h)
    let written = false
    h.gh.intercepts.push((q) => {
      if (q.method === 'PATCH') written = true
      else if (written && q.path.endsWith('/issues/1')) return json({}, { status: 500 })
      return undefined
    })
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', applied: { number: 1, title: 'New title', unverified: true } })
  })

  it('silent drops are visible in what GitHub applied', async () => {
    const h = await ready()
    h.gh.repo.push = false
    const r = await h.approve(h.req('issue.labels.add', { number: 1, label: 'art' }))
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', applied: { labels: ['bug'] } })
  })

  it.each([301, 302, 307])('a %i is moved and never followed', async (status) => {
    const h = await ready()
    const r = await approvedTitle(h)
    h.gh.onWrite(() => new Response(null, { status, headers: { location: MOVED } }))
    expect(await h.writer.write(r)).toEqual({ kind: 'moved' })
    expect(h.gh.writes()).toHaveLength(1)
    expect(h.gh.seen.every((q) => !q.path.startsWith('/repositories/5'))).toBe(true)
  })

  it('classifies refusals by reading, and error bodies never leave main', async () => {
    const cases: [number, (h: WriteHarness) => void, string][] = [
      [403, () => undefined, 'no-permission'],
      [403, (h) => h.gh.intercepts.push((q) => (q.path === '/user/installations' ? json({ installations: [{ account: { login: FULL.split('/')[0] }, permissions: { issues: 'read' } }] }) : undefined)), 'not-approved-yet'],
      [403, (h) => (h.gh.repo.push = false), 'no-permission'],
      [410, () => undefined, 'no-permission'],
      [422, () => undefined, 'rejected'],
    ]
    for (const [status, arrange, error] of cases) {
      const h = await ready()
      const r = await approvedTitle(h)
      h.gh.onWrite(() => {
        arrange(h)
        return json({ message: 'secret server text' }, { status })
      })
      const out = await h.writer.write(r)
      expect(out, `${status} ${error}`).toEqual({ kind: 'not_sent', error })
      expect(JSON.stringify(out)).not.toContain('secret server text')
    }
  })

  it('a locked conversation without push is locked, and a vanished issue is gone', async () => {
    const h = await ready()
    const r = await approvedTitle(h)
    h.gh.onWrite(() => {
      h.gh.issue(1).locked = true
      h.gh.repo.push = false
      return json({}, { status: 403 })
    })
    expect(await h.writer.write(r)).toEqual({ kind: 'not_sent', error: 'locked' })
    const g = await ready()
    const s = await approvedTitle(g)
    g.gh.onWrite(() => {
      g.gh.repo.issues.splice(0, 1)
      return json({}, { status: 404 })
    })
    expect(await g.writer.write(s)).toEqual({ kind: 'not_sent', error: 'gone' })
    expect(g.writer.linkedIssues(ID, REPO_ID)).toEqual([2])
  })

  it('a 404 on a remove that main reads as already gone counts as sent', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.labels.remove', { number: 1, label: 'bug' }))
    h.gh.onWrite(() => {
      h.gh.issue(1).labels = []
      return json({}, { status: 404 })
    })
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', applied: { labels: [] } })
  })

  it('a 404 on a remove whose label is still there is not sent', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.labels.remove', { number: 1, label: 'bug' }))
    h.gh.onWrite(() => json({}, { status: 404 }))
    expect(await h.writer.write(r)).toEqual({ kind: 'not_sent', error: 'no-permission' })
  })

  it('strips temp_clone_token and keeps tokens, bodies and titles out of console output', async () => {
    const lines: string[] = []
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a) => void lines.push(a.join(' '))))
    try {
      const h = await ready()
      const r = await h.approve(title(h, 'private words'))
      const out = await h.writer.write(r)
      expect(JSON.stringify(out)).not.toContain('test-clone-value')
      expect(lines.join('\n')).toBe('')
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
  })
})

describe('401, refresh and revocation (B9, A5)', () => {
  it('refreshes and runs the whole attempt again, once', async () => {
    const h = await ready({ account: rotating() })
    const r = await approvedTitle(h)
    onRefresh(h, grantReply)
    h.gh.onWrite(() => unauthorized())
    const before = h.gh.seen.length
    expect((await h.writer.write(r)).kind).toBe('sent')
    expect(h.gh.writes().map((w) => w.headers.authorization)).toEqual([`Bearer ${OLD}`, `Bearer ${NEW}`])
    // The checks ran again: the repo was read by id twice.
    expect(h.gh.seen.slice(before).filter((q) => q.path === `/repositories/${REPO_ID}`).length).toBeGreaterThanOrEqual(2)
  })

  it('a second 401 is signed_out, and grants go', async () => {
    const h = await ready({ account: rotating() })
    const r = await approvedTitle(h)
    onRefresh(h, grantReply)
    h.gh.intercepts.push((q) => (q.method === 'PATCH' ? unauthorized() : undefined))
    expect(await h.writer.write(r)).toEqual({ kind: 'signed_out' })
    expect(h.gh.writes()).toHaveLength(2)
    expect(h.writer.grants(ID)).toEqual([])
  })

  it('a refresh GitHub rejects is signed_out and revokes grants', async () => {
    const h = await ready({ account: rotating() })
    const r = await approvedTitle(h)
    onRefresh(h, () => json({ error: 'bad_refresh_token' }))
    h.gh.onWrite(() => unauthorized())
    expect(await h.writer.write(r)).toEqual({ kind: 'signed_out' })
    expect(h.writer.grants(ID)).toEqual([])
  })

  it.each([
    ['a 500', () => json({}, { status: 500 })],
    ['an unknown OAuth error', () => json({ error: 'something_else' })],
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
  ])('a refresh that fails with %s keeps grants: not_sent network', async (_n, reply) => {
    const h = await ready({ account: rotating() })
    const r = await approvedTitle(h)
    onRefresh(h, reply)
    h.gh.onWrite(() => unauthorized())
    expect(await h.writer.write(r)).toEqual({ kind: 'not_sent', error: 'network' })
    expect(h.writer.grants(ID)).toHaveLength(1)
  })

  it('Stop all writing pressed during the 401 refresh refuses the retry', async () => {
    const h = await ready({ account: rotating() })
    const r = await approvedTitle(h)
    onRefresh(h, () => {
      h.writer.stopAll()
      return grantReply()
    })
    h.gh.onWrite(() => unauthorized())
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    expect(h.gh.writes()).toHaveLength(1)
  })

  it.each([
    ['Stop all writing', (h: WriteHarness) => h.writer.stopAll(), refused('stopped')],
    ['revoking the grant', (h: WriteHarness) => h.writer.revoke(ID, REPO_ID), refused('no-grant')],
    ['unlinking', (h: WriteHarness) => h.writer.removeLinkedIssue(ID, REPO_ID, 1), refused('not-linked')],
    ['cancel', (h: WriteHarness, key: string) => h.writer.cancel(key), refused('no-approval')],
    ['sign-out', (h: WriteHarness) => void h.broker.signOut(ID), { kind: 'signed_out' }],
  ])('%s during the checks stops the send', async (_n, act, expected) => {
    const h = await ready()
    const r = await approvedTitle(h)
    let done = false
    // The last read before the send is the issue itself.
    h.gh.intercepts.push((q) => {
      if (!done && q.method === 'GET' && q.path.endsWith('/issues/1')) {
        done = true
        act(h, r.key)
      }
      return undefined
    })
    expect(await h.writer.write(r)).toEqual(expected)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('sign-out during a write: it is still logged and reported sent, and grants go', async () => {
    const h = await ready()
    const r = await approvedTitle(h)
    h.gh.onWrite(async (q) => {
      await h.broker.signOut(ID)
      return h.gh.route(q)
    })
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent' })
    expect(await h.writer.status(r.key)).toMatchObject({ kind: 'sent' })
    expect(h.auditLines().at(-1)).toMatchObject({ phase: 'result', key: r.key, status: 'sent' })
    expect(h.writer.grants(ID)).toEqual([])
  })

  it('a client id change revokes every grant', async () => {
    const h = await ready()
    await h.broker.changeClientId('another-client-id', async () => true)
    expect(h.writer.grants(ID)).toEqual([])
  })

  it('an account dropped because the client id changed in the file or environment revokes', async () => {
    const h = await ready()
    h.clientId.set('another-client-id')
    await h.broker.accounts()
    expect(h.writer.grants(ID)).toEqual([])
  })

  it('a rejected refresh on the read path revokes', async () => {
    const h = await ready({ account: rotating() })
    onRefresh(h, () => json({ error: 'bad_refresh_token' }))
    h.gh.intercepts.push((q) => (q.path === `/repos/${FULL}` ? unauthorized() : undefined))
    await expect(h.broker.request({ accountId: ID, method: 'GET', path: `/repos/${FULL}` })).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(h.writer.grants(ID)).toEqual([])
  })

  it.each([
    ['the same person keeps grants but not approvals', 1, 1, refused('no-approval')],
    ['another person loses grants', 2, 0, refused('no-grant')],
  ])('a replacing sign-in suspends writes at once: %s', async (_n, userId, grants, after) => {
    const h = await ready()
    const waiting = await approvedTitle(h)
    const second = await h.approve(title(h, 'Second', 2))
    const gate = deferred()
    const reached = deferred()
    let held = false
    h.gh.intercepts.push((q) => {
      if (!held && q.path === `/repositories/${REPO_ID}`) {
        held = true
        reached.resolve()
        return gate.promise.then(() => h.gh.route(q))
      }
      if (q.path === '/login/device/code') return deviceStart(5, 900)
      if (q.path === '/login/oauth/access_token') return json({ access_token: NEW })
      return undefined
    })
    const inQueue = h.writer.write(waiting)
    await reached.promise
    await h.broker.startSignIn(ID)
    h.advance(5000)
    h.gh.user.id = userId
    expect(await h.broker.pollSignIn(ID)).toEqual({ status: 'authorized' })
    gate.resolve()
    expect((await inQueue).kind).not.toBe('sent')
    expect(h.writer.grants(ID)).toHaveLength(grants)
    expect(await h.writer.write(second)).toEqual(after)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a user id that GET /user cannot give refuses the write', async () => {
    const h = await ready()
    const r = await approvedTitle(h)
    h.gh.intercepts.push((q) => (q.path === '/user' ? json({}, { status: 500 }) : undefined))
    // A new broker over the same writer files has not read the id yet.
    const { createTestBroker } = await import('../helpers/githubBroker')
    const fresh = createTestBroker(h.gh.fetch)
    made.push(fresh)
    const writer = h.makeWriter({ port: writerPortOf(fresh.broker) })
    expect(await writer.write(r)).toEqual({ kind: 'not_sent', error: 'network' })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('no token is reachable from anything on the broker the IPC layer is given', async () => {
    const h = await ready()
    expect(Object.keys(h.broker).sort()).toEqual(['accounts', 'cancelSignIn', 'changeClientId', 'flush', 'isConfigured', 'pollSignIn', 'request', 'signOut', 'startSignIn'])
  })
})

describe('stores fail closed (A4)', () => {
  const storeFile = (h: WriteHarness) => path.join(h.dir, WRITE_STORE_FILE)

  it('keeps one encrypted file with no plain text', async () => {
    const h = await ready()
    await h.approve(title(h, 'private words'))
    const raw = fs.readFileSync(storeFile(h), 'utf8')
    expect(raw).not.toContain('private words')
    expect(raw).not.toContain(FULL)
  })

  it.each([
    ['undecryptable', Buffer.from('rubbish')],
    ['empty', Buffer.alloc(0)],
    ['not JSON', testCipher.encryptString('{{')],
    ['the wrong shape', testCipher.encryptString('{"v":1}')],
  ])('a %s store refuses every write and is never overwritten', async (_n, bytes) => {
    const h = await ready()
    const r = await approvedTitle(h)
    fs.writeFileSync(storeFile(h), bytes)
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    await expect(h.writer.prepareGrant(ID, REPO_ID)).rejects.toThrow()
    expect(() => h.writer.revoke(ID)).toThrow()
    expect(() => h.writer.stopAll()).toThrow()
    expect(await h.writer.status(r.key)).toEqual({ kind: 'unknown' })
    expect(fs.readFileSync(storeFile(h)).equals(bytes)).toBe(true)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a file that cannot be read is not a first run', () => {
    const h = harness()
    const io: WriteFs = {
      ...fs,
      readFileSync: () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      },
    } as unknown as WriteFs
    expect(() => createWriteStore(h.dir, testCipher, io).read()).toThrow()
  })

  it('without OS encryption nothing is written', () => {
    const h = harness()
    const store = createWriteStore(h.dir, { ...testCipher, isEncryptionAvailable: () => false }, fs)
    expect(() => store.read()).toThrow()
  })

  it.each(['writeFileSync', 'flushFileSync', 'renameSync'] as const)('when %s fails, the claim is not on disk and nothing is sent', async (op) => {
    let broken = false
    const io = { existsSync: fs.existsSync, readFileSync: fs.readFileSync, writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, rmSync: fs.rmSync, flushFileSync: () => undefined } as unknown as WriteFs
    const real = io[op] as (...a: unknown[]) => unknown
    ;(io as unknown as Record<string, unknown>)[op] = (...a: unknown[]) => {
      if (broken) throw Object.assign(new Error('disk'), { code: 'ENOSPC' })
      return real(...a)
    }
    const h = await ready({ writeFs: io })
    const r = await approvedTitle(h)
    broken = true
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('the claim and the intent are flushed before the fetch', async () => {
    const order: string[] = []
    const io = { existsSync: fs.existsSync, readFileSync: fs.readFileSync, writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, rmSync: fs.rmSync, flushFileSync: () => order.push('store-flush') } as unknown as WriteFs
    const auditFs = { appendFileSync: fs.appendFileSync, existsSync: fs.existsSync, readFileSync: fs.readFileSync, renameSync: fs.renameSync, rmSync: fs.rmSync, flushFileSync: () => order.push('audit-flush') }
    const h = await ready({ writeFs: io, auditFs })
    const r = await approvedTitle(h)
    order.length = 0
    h.gh.onWrite((q) => {
      order.push('fetch')
      expect(h.writeStore.read().keys[r.key]).toMatchObject({ status: 'in_flight' })
      expect(h.auditLines().at(-1)).toMatchObject({ phase: 'intent', key: r.key })
      return h.gh.route(q)
    })
    await h.writer.write(r)
    expect(order.slice(0, order.indexOf('fetch'))).toEqual(expect.arrayContaining(['store-flush', 'audit-flush']))
  })

  it('an intent line that cannot be written refuses the write', async () => {
    const auditFs = {
      ...fs,
      appendFileSync: () => {
        throw new Error('disk full')
      },
    } as unknown as NonNullable<HarnessOptions['auditFs']>
    const h = await ready({ auditFs })
    const r = await approvedTitle(h)
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('concurrent updates do not lose each other', async () => {
    const h = await ready()
    const other = createWriteStore(h.dir, testCipher, fs)
    await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        await Promise.resolve()
        ;(i % 2 ? other : h.writeStore).update((s) => void (s.sends[`a${i}`] = [i]))
      }),
    )
    expect(Object.keys(h.writeStore.read().sends)).toHaveLength(20)
  })
})

describe('the audit log (7.4)', () => {
  it('has an intent and a result line, with no token, body or title', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.create', { title: 'private title', body: 'private body', labels: [], assignees: [], milestone: null }))
    await h.writer.write(r)
    const lines = h.auditLines()
    expect(lines.map((l) => l.phase)).toEqual(['intent', 'result'])
    expect(lines[0]).toMatchObject({ op: 'issue.create', repoId: REPO_ID, number: null, accountUserId: 1, key: r.key, argsHash: expect.any(String), approvalId: expect.any(String), time: expect.any(String) })
    expect(lines[1]).toMatchObject({ status: 'sent', applied: { number: 10 } })
    const raw = fs.readFileSync(h.audit.file, 'utf8')
    for (const secret of [FAKE_TOKEN, 'private title', 'private body']) expect(raw).not.toContain(secret)
  })

  it('is size-capped with rotation', () => {
    const h = harness()
    const log = createWriteAudit(h.dir, fs, { maxBytes: 600 })
    for (let i = 0; i < 40; i++) log.append({ phase: 'intent', time: 't', key: `k${i}`, op: 'issue.setTitle', repoId: 1, number: 1, accountUserId: 1, argsHash: 'h', approvalId: 'a', status: 'intent' })
    expect(fs.statSync(log.file).size).toBeLessThanOrEqual(600)
    expect(fs.statSync(`${log.file}.1`).size).toBeLessThanOrEqual(600)
  })
})

describe('recovery copies (B2, 5.5)', () => {
  it('keeps main\'s own pre-write value until it is acknowledged, through an unknown outcome and a restart', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.setBody', { number: 1, body: 'new' }))
    h.gh.onWrite(() => json({}, { status: 500 }))
    await h.writer.write(r)
    expect(h.makeWriter().recovery(r.key)).toMatchObject({ op: 'issue.setBody', number: 1, before: 'old body' })
    h.writer.acknowledgeRecovery(r.key)
    expect(h.writer.recovery(r.key)).toBeUndefined()
  })

  it('keeps whole lists, and none for a write that was not sent', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.labels.add', { number: 1, label: 'art' }))
    h.gh.onWrite(fail('ECONNREFUSED'))
    await h.writer.write(r)
    expect(h.writer.recovery(r.key)).toBeUndefined()
    await h.writer.write(r)
    expect(h.writer.recovery(r.key)).toMatchObject({ before: ['bug'] })
  })
})

describe('status and quit (B11)', () => {
  it('is none for a key never seen', async () => {
    const h = await ready()
    expect(await h.writer.status('key-never-seen')).toEqual({ kind: 'none' })
  })

  it('an intent with no result reads unknown after a restart', async () => {
    const h = await ready()
    const r = await approvedTitle(h)
    const never = deferred<Response>()
    const started = deferred()
    h.gh.onWrite(() => {
      started.resolve()
      return never.promise
    })
    const running = h.writer.write(r)
    await started.promise
    expect(await h.writer.status(r.key)).toEqual({ kind: 'in_flight' })
    const restarted = h.makeWriter()
    expect(await restarted.status(r.key)).toEqual({ kind: 'unknown' })
    expect(await restarted.write(r)).toEqual(refused('key-seen'))
    expect(await h.writer.status(r.key)).toEqual({ kind: 'in_flight' })
    never.resolve(json({}))
    await running
  })

  it('a claim that never reached its fetch reads not_sent after a restart', async () => {
    const h = await ready()
    const a = await approvedTitle(h)
    const b = await h.approve(title(h, 'B', 2))
    const never = deferred<Response>()
    h.gh.onWrite(() => never.promise)
    const first = h.writer.write(a)
    const second = h.writer.write(b)
    expect(await h.makeWriter().status(b.key)).toEqual({ kind: 'not_sent' })
    never.resolve(json({}))
    await Promise.all([first, second])
  })

  it('drain refuses new writes, ends queued ones not_sent for good, and waits for the one in flight', async () => {
    const h = await ready()
    const a = await approvedTitle(h)
    const b = await h.approve(title(h, 'B', 2))
    const c = await h.approve(title(h, 'C', 2))
    const answer = deferred()
    const started = deferred()
    h.gh.onWrite((q) => {
      started.resolve()
      return answer.promise.then(() => h.gh.route(q))
    })
    const first = h.writer.write(a)
    const second = h.writer.write(b)
    await started.promise
    let drained: boolean | undefined
    const draining = h.writer.drain().then((v) => (drained = v))
    expect(await second).toEqual({ kind: 'not_sent', error: 'network' })
    expect(await h.writer.write(c)).toEqual({ kind: 'not_sent', error: 'network' })
    await new Promise((r) => setTimeout(r, 20))
    expect(drained).toBeUndefined()
    answer.resolve()
    await draining
    expect(drained).toBe(true)
    expect((await first).kind).toBe('sent')
    expect(h.auditLines().at(-1)).toMatchObject({ phase: 'result', key: a.key, status: 'sent' })
    expect(h.gh.writes()).toHaveLength(1)
    expect(await h.makeWriter().write(b)).toEqual(refused('key-seen'))
  })

  it('drain gives up after a bounded wait, and the lone intent reads unknown', async () => {
    const h = await ready({ writer: { drainMs: 30 } })
    const r = await approvedTitle(h)
    const started = deferred()
    h.gh.onWrite(() => {
      started.resolve()
      return new Promise<Response>(() => undefined)
    })
    void h.writer.write(r)
    await started.promise
    expect(await h.writer.drain()).toBe(false)
    expect(await h.makeWriter().status(r.key)).toEqual({ kind: 'unknown' })
  })
})

describe('IPC', () => {
  function pair(h: WriteHarness, drop = false) {
    let toServer: (e: { data: unknown }) => void = () => undefined
    const posted: unknown[] = []
    const port: ParentPort = {
      postMessage(m) {
        posted.push(m)
        if (!drop && isBrokerMessage(m)) void handleBrokerMessage(h.broker, m, h.writer).then((reply) => toServer({ data: structuredClone(reply) }))
      },
      on: (_e, l) => (toServer = l),
    }
    return { client: createIpcBroker(port), posted, reply: (data: unknown) => toServer({ data }) }
  }

  it('carries write and write status, and nothing main-only', async () => {
    const h = await ready()
    const { client } = pair(h)
    const r = await approvedTitle(h)
    expect((await client.write(r)).kind).toBe('sent')
    expect((await client.status(r.key)).kind).toBe('sent')
    for (const op of ['prepare', 'approve', 'cancel', 'grant', 'revoke', 'linked.add', 'standing.add', 'stopAll', 'resume', 'drain', 'recovery'])
      expect(isBrokerMessage({ channel: 'gamegrid', id: 1, op: `github.write.${op}` }), op).toBe(false)
    expect(isBrokerMessage({ channel: 'gamegrid', id: 1, op: 'github.write' })).toBe(true)
    expect(isBrokerMessage({ channel: 'gamegrid', id: 1, op: 'github.write.status' })).toBe(true)
  })

  it('with no writer wired, nothing is sent', async () => {
    const h = await ready()
    const reply = await handleBrokerMessage(h.broker, { channel: 'gamegrid', id: 1, op: 'github.write', arg: title(h) })
    expect(reply).toMatchObject({ ok: true, result: refused('stopped') })
  })

  it('an IPC timeout after a write is unknown_outcome, never a network error', async () => {
    const h = await ready()
    const { client } = pair(h, true)
    vi.useFakeTimers()
    try {
      const out = client.write(title(h))
      await vi.advanceTimersByTimeAsync(151_000)
      expect(await out).toEqual({ kind: 'unknown_outcome' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('any failure reply or post failure for a write is unknown_outcome', async () => {
    const h = await ready()
    const failing = pair(h, true)
    const out = failing.client.write(title(h))
    failing.reply({ channel: 'gamegrid', id: 1, ok: false, kind: 'network' })
    expect(await out).toEqual({ kind: 'unknown_outcome' })
    const broken = createIpcBroker({
      postMessage: () => {
        throw new Error('port closed')
      },
      on: () => undefined,
    })
    expect(await broken.write(title(h))).toEqual({ kind: 'unknown_outcome' })
  })
})
