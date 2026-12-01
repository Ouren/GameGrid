/**
 * Main's GitHub writer against the merged contract (src/github/writeOps.ts; design §5.5, §7.2,
 * §7.6 B2, B11): `expected`, `before`, ack, spent keys, barred changes, owed removals and the
 * standing-approval window. A mock GitHub only: no network.
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

import { type WriteFs } from '@/desktop/githubWriteStore'
import { MAX_BARRED_PER_REPO } from '@/desktop/githubWrites'
import { createIpcBroker, handleBrokerMessage, isBrokerMessage, type ParentPort } from '@/desktop/ipcBroker'
import type { WriteRequest } from '@/github/writeOps'

import { createWriteGithub, createWriteHarness, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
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
async function withStanding(opts: HarnessOptions = {}): Promise<WriteHarness> {
  const h = await ready(opts)
  for (const op of ['issue.labels.add', 'issue.assignees.add', 'issue.setMilestone'] as const) await h.standing(op)
  return h
}
const title = (h: WriteHarness, t = 'New title', n = 1) => h.req('issue.setTitle', { number: n, title: t })
const addLabel = (h: WriteHarness, label = 'art', n = 1) => h.req('issue.labels.add', { number: n, label })
const refused = (reason: string) => ({ kind: 'refused', reason })
const DAY = 86_400_000
const refuseConnection = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))

/** A disk that can be broken. 'all': every write fails. 'store': only the store's own file. */
function disk() {
  const state = { broken: undefined as 'all' | 'store' | undefined }
  const io = {
    ...fs,
    writeFileSync: (file: string, data: Buffer, options: { mode: number }) => {
      if (state.broken === 'all' || (state.broken === 'store' && file.endsWith('.tmp'))) throw Object.assign(new Error('disk'), { code: 'ENOSPC' })
      fs.writeFileSync(file, data, options)
    },
  } as unknown as WriteFs
  return { state, io }
}

describe('expected and B2 (7.6)', () => {
  it('a request without expected, or with another field, is invalid', async () => {
    const h = await ready()
    const { expected: _e, ...bare } = title(h)
    expect(await h.writer.write(bare as WriteRequest)).toEqual(refused('invalid'))
    expect(await h.writer.write({ ...title(h), expected: { body: 'x' } })).toEqual(refused('invalid'))
  })

  it("main's read differing from expected is refused with main's own read, standing too", async () => {
    const h = await withStanding()
    const r = h.req('issue.setMilestone', { number: 1, milestone: 3 })
    h.gh.issue(1).milestone = 4
    expect(await h.writer.write(r)).toEqual({ kind: 'refused', reason: 'changed-since-approval', current: { milestone: 4 } })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a body is compared and returned raw', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.setBody', { number: 1, body: 'new' }))
    h.gh.issue(1).body = 'old body\r\n​'
    expect(await h.writer.write(r)).toEqual({ kind: 'refused', reason: 'changed-since-approval', current: { body: 'old body\r\n​' } })
  })

  it('a window is not shown for an expected main reads differently', async () => {
    const h = await ready()
    const r = title(h)
    h.gh.issue(1).title = 'Changed already'
    expect((await h.writer.prepare([r]))[0]).toMatchObject({ ok: false, reason: 'changed-since-approval' })
  })

  it('an approval binds the value shown, even when expected follows GitHub', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.issue(1).title = 'Teammate'
    expect(await h.writer.write({ ...r, expected: { title: 'Teammate' } })).toEqual({ kind: 'refused', reason: 'changed-since-approval', current: { title: 'Teammate' } })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it("a label or assignee approval binds only its own element's presence", async () => {
    const h = await ready()
    const r = await h.approve(addLabel(h))
    h.gh.issue(1).labels = ['something-else']
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', before: { labels: ['something-else'] } })
    const s = await h.approve(h.req('issue.assignees.remove', { number: 1, login: 'ada' }))
    h.gh.issue(1).assignees = []
    expect(await h.writer.write({ ...s, expected: { assignees: [] } })).toEqual({ kind: 'refused', reason: 'changed-since-approval', current: { assignees: [] } })
  })

  it('a refusal with no honest current value uses another reason', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    expect(await h.writer.write({ ...r, args: { ...r.args, title: 'Swapped' } } as WriteRequest)).toEqual(refused('no-approval'))
    const s = await h.approve(title(h, 'x', 2))
    h.gh.repo.visibility = 'public'
    expect(await h.writer.write(s)).toEqual(refused('no-approval'))
  })
})

describe('before and ack (5.5)', () => {
  it('sent carries before, through status too; null for a create', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', before: { title: 'Issue 1' } })
    expect(await h.makeWriter().status(r.key)).toMatchObject({ kind: 'sent', before: { title: 'Issue 1' } })
    const c = await h.approve(h.req('issue.create', { title: 'Made', body: '', labels: [], assignees: [], milestone: null }))
    expect(await h.writer.write(c)).toMatchObject({ kind: 'sent', before: null })
    expect(await h.writer.status(c.key)).toMatchObject({ kind: 'sent', before: null })
  })

  it('unknown carries before, after a restart too', async () => {
    const h = await ready()
    const r = await h.approve(h.req('issue.setState', { number: 1, state: 'closed', stateReason: 'completed' }))
    h.gh.onWrite(() => json({}, { status: 500 }))
    await h.writer.write(r)
    expect(await h.makeWriter().status(r.key)).toEqual({ kind: 'unknown', before: { state: 'open', stateReason: null } })
  })

  it('ack keeps the copy at least 7 days, and a second ack adds nothing', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    await h.writer.write(r)
    await h.writer.ack(r.key)
    h.advance(7 * DAY - 1000)
    await h.writer.ack(r.key)
    expect(await h.writer.status(r.key)).toMatchObject({ kind: 'sent', before: { title: 'Issue 1' } })
    h.advance(2000)
    const after = await h.writer.status(r.key)
    expect(after.kind).toBe('sent')
    expect(after).not.toHaveProperty('before')
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
  })

  it('without an ack the copy goes after 30 days, and is then removed from disk', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    await h.writer.write(r)
    h.advance(30 * DAY - 1000)
    expect(await h.writer.status(r.key)).toHaveProperty('before')
    h.advance(2000)
    expect(await h.writer.status(r.key)).not.toHaveProperty('before')
    h.writer.removeLinkedIssue(ID, REPO_ID, 2)
    expect(h.writeStore.read().recovery).toEqual({})
  })

  it('a late ack never brings a dropped copy back', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    await h.writer.write(r)
    h.advance(30 * DAY + 1000)
    await h.writer.ack(r.key)
    expect(await h.writer.status(r.key)).not.toHaveProperty('before')
  })

  it('ack for an unknown key does nothing', async () => {
    const h = await ready()
    const was = h.writeStore.read()
    await h.writer.ack('key-never-seen')
    await h.writer.ack('constructor')
    expect(h.writeStore.read()).toEqual(was)
    expect(await h.writer.status('key-never-seen')).toEqual({ kind: 'none' })
  })

  it('ack is a closed IPC op', async () => {
    const h = await ready()
    let toServer: (e: { data: unknown }) => void = () => undefined
    const port: ParentPort = {
      postMessage(m) {
        if (isBrokerMessage(m)) void handleBrokerMessage(h.broker, m, h.writer).then((reply) => toServer({ data: structuredClone(reply) }))
      },
      on: (_e, l) => (toServer = l),
    }
    const client = createIpcBroker(port)
    const r = await h.approve(title(h))
    await client.write(r)
    await client.ack(r.key)
    expect(h.writeStore.read().recovery[r.key]).toHaveProperty('ackedAt')
    expect(await handleBrokerMessage(h.broker, { channel: 'gamegrid', id: 1, op: 'github.write.ack', arg: r.key })).toMatchObject({ ok: true })
  })
})

describe('a key main has answered is spent', () => {
  it('after a proven not_sent the key and its approval are gone', async () => {
    const h = await ready()
    const r = await h.approve(title(h))
    h.gh.onWrite(refuseConnection)
    expect(await h.writer.write(r)).toEqual({ kind: 'not_sent', error: 'network' })
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
    expect(h.writeStore.read().approvals).toEqual([])
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
  })

  it.each([
    ['no approval', async (_h: WriteHarness): Promise<void> => undefined, refused('no-approval')],
    ['not linked', async (h: WriteHarness): Promise<void> => h.writer.removeLinkedIssue(ID, REPO_ID, 1), refused('not-linked')],
    ['no grant', async (h: WriteHarness): Promise<void> => h.writer.revoke(ID, REPO_ID), refused('no-grant')],
    ['stopped', async (h: WriteHarness): Promise<void> => h.writer.stopAll(), refused('stopped')],
    ['quitting', async (h: WriteHarness): Promise<void> => void (await h.writer.drain()), { kind: 'not_sent', error: 'network' }],
  ] as const)('a refused claim (%s) is recorded: never none, after a restart too', async (_n, arrange, outcome) => {
    const h = await ready()
    const r = title(h)
    await arrange(h)
    expect(await h.writer.write(r)).toEqual(outcome)
    expect(await h.writer.status(r.key)).toEqual({ kind: 'not_sent' })
    expect(await h.makeWriter().status(r.key)).toEqual({ kind: 'not_sent' })
    expect(await h.makeWriter().write(r)).toEqual(refused('key-seen'))
  })

  it('an op with no route is recorded too', async () => {
    const h = await ready()
    const r = h.req('issue.comment.create', { number: 1, body: 'hi' })
    expect(await h.writer.write(r)).toEqual(refused('invalid'))
    expect(await h.writer.status(r.key)).toEqual({ kind: 'not_sent' })
  })

  it('a refusal that cannot be saved is still not none in this run, and write does not throw', async () => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    const r = title(h)
    state.broken = 'all'
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    expect(await h.writer.status(r.key)).toEqual({ kind: 'not_sent' })
  })

  it('a key whose refusal could not be saved stays spent, its approval too', async () => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    const r = await h.approve(title(h))
    state.broken = 'all'
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    state.broken = undefined
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
    expect(await h.writer.status(r.key)).toEqual({ kind: 'not_sent' })
    expect(await h.makeWriter().write(r)).toEqual(refused('key-seen'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a refused repeat while the disk is broken never hides a sent result', async () => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    const r = await h.approve(title(h))
    await h.writer.write(r)
    state.broken = 'all'
    await h.writer.write(r)
    expect((await h.writer.status(r.key)).kind).toBe('sent')
  })

  it('a result that cannot be saved is still said, with before', async () => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    const r = await h.approve(title(h))
    h.gh.onWrite((q) => {
      state.broken = 'all'
      return h.gh.route(q)
    })
    expect(await h.writer.write(r)).toMatchObject({ kind: 'sent', before: { title: 'Issue 1' } })
    expect(await h.writer.status(r.key)).toMatchObject({ kind: 'sent', before: { title: 'Issue 1' } })
    expect(await h.makeWriter().status(r.key)).toEqual({ kind: 'unknown', before: { title: 'Issue 1' } })
  })

  it('a standing cap slot is freed when nothing was fetched', async () => {
    const h = await withStanding()
    h.gh.onWrite(refuseConnection)
    await h.writer.write(addLabel(h))
    h.gh.repo.labels = ['bug']
    expect(await h.writer.write(addLabel(h))).toEqual(refused('label-gone'))
    expect(h.writeStore.read().standingUses[ID]).toEqual([])
  })
})

describe('a cancelled or Held change is barred, whatever its key (7.2)', () => {
  async function cancelled(how: 'prepared' | 'offered' | 'request') {
    const h = await withStanding()
    h.gh.issue(1).labels = []
    const r = addLabel(h)
    if (how === 'prepared') expect((await h.writer.prepare([r]))[0]!.ok).toBe(true)
    if (how === 'offered') {
      // Offered for a window, which main could not show.
      h.gh.repo.labels = ['bug']
      expect((await h.writer.prepare([r]))[0]!.ok).toBe(false)
      h.gh.repo.labels = ['bug', 'art']
    }
    expect(h.writer.cancel(how === 'request' ? r : r.key)).toBe(true)
    return { h, r }
  }

  it.each(['prepared', 'offered', 'request'] as const)('cancel of a %s change bars it under a new key, other case and other expected, after a restart', async (how) => {
    const { h, r } = await cancelled(how)
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
    const upper = { ...h.again(r), args: { ...r.args, label: 'ART' }, expected: { labels: ['x'] } } as WriteRequest
    expect(await h.makeWriter().write(upper)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
    // Another issue is another change.
    expect((await h.writer.write(addLabel(h, 'art', 2))).kind).toBe('sent')
  })

  it('logins are case-folded', async () => {
    const h = await withStanding()
    const r = h.req('issue.assignees.add', { number: 1, login: 'bo' })
    h.writer.cancel(r)
    expect(await h.writer.write({ ...h.again(r), args: { ...r.args, login: 'BO' } } as WriteRequest)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('cancel says when it knows nothing of a key', async () => {
    const h = await withStanding()
    expect(h.writer.cancel('key-never-seen')).toBe(false)
  })

  it('only the person approving that change lifts the bar', async () => {
    const { h, r } = await cancelled('prepared')
    const retry = h.again(r)
    await h.approve(retry)
    expect((await h.writer.write(retry)).kind).toBe('sent')
    expect((await h.writer.write(h.again(r))).kind).toBe('sent')
  })

  it('add, cancelled; wanted later; removed; added again: not blocked for ever, one approval in main releases it', async () => {
    const h = await withStanding()
    h.gh.issue(1).labels = []
    h.writer.cancel(addLabel(h))
    // Later the person wants it: their own approval sends it.
    expect((await h.writer.write(await h.approve(addLabel(h)))).kind).toBe('sent')
    expect((await h.writer.write(await h.approve(h.req('issue.labels.remove', { number: 1, label: 'art' })))).kind).toBe('sent')
    // Added again: the bar is gone, so the standing approval covers it.
    expect((await h.writer.write(addLabel(h))).kind).toBe('sent')
    expect(h.gh.issue(1).labels).toEqual(['art'])
    // Cancelled again, it is barred again; nothing the server sends lifts that.
    h.gh.issue(1).labels = []
    h.writer.cancel(addLabel(h))
    for (let i = 0; i < 3; i++) expect(await h.writer.write(addLabel(h))).toEqual(refused('no-approval'))
    await h.writer.ack('key-never-seen')
    expect(await h.writer.write(addLabel(h))).toEqual(refused('no-approval'))
    expect(h.gh.issue(1).labels).toEqual([])
  })

  it('a newer approval of a change replaces an older one under another key', async () => {
    const h = await ready()
    const older = await h.approve(addLabel(h))
    const newer = await h.approve(h.again(older))
    expect(await h.writer.write(older)).toEqual(refused('no-approval'))
    expect((await h.writer.write(newer)).kind).toBe('sent')
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('a change no standing approval could send takes no place in the list', async () => {
    const h = await withStanding()
    expect(h.writer.cancel(title(h))).toBe(true)
    expect(h.writer.cancel(h.req('issue.labels.remove', { number: 1, label: 'bug' }))).toBe(true)
    expect(h.writeStore.read().barred).toEqual([])
  })

  it('other changes sent under the key after the window never replace the one the person cancels', async () => {
    const h = await withStanding()
    h.gh.issue(1).labels = []
    const shown = addLabel(h)
    await h.writer.prepare([shown])
    await h.writer.write({ ...shown, args: { ...shown.args, label: 'bug' } } as WriteRequest)
    h.writer.cancel(shown.key)
    expect(await h.writer.write(addLabel(h))).toEqual(refused('no-approval'))
  })

  it('an approval never used lifts nothing', async () => {
    const { h, r } = await cancelled('prepared')
    await h.approve(h.again(r))
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
  })

  it('cancelling a change drops an approval for it under another key', async () => {
    const h = await withStanding()
    h.gh.issue(1).labels = []
    const approved = await h.approve(addLabel(h))
    h.writer.cancel(h.again(approved))
    expect(await h.writer.write(approved)).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('stops a standing job for that change already running under another key', async () => {
    const h = await withStanding()
    h.gh.issue(1).labels = []
    const shown = addLabel(h)
    await h.writer.prepare([shown])
    let done = false
    h.gh.intercepts.push((q) => {
      if (!done && q.method === 'GET' && q.path.endsWith('/issues/1')) {
        done = true
        h.writer.cancel(shown.key)
      }
      return undefined
    })
    expect(await h.writer.write(h.again(shown))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('a Held change keeps its one exemption under a new key, once', async () => {
    const h = await withStanding({ writer: { maxWaitMs: 60_000 } })
    for (let i = 0; i < 10; i++) await h.writer.write(addLabel(h))
    const held = h.req('issue.setMilestone', { number: 1, milestone: 3 })
    expect(await h.writer.write(held)).toEqual(refused('no-approval'))
    h.advance(61_000)
    const retry = h.again(held)
    expect(await h.writer.write(retry)).toEqual(refused('no-approval'))
    expect(h.writer.held(ID)).toHaveLength(1)
    expect(h.writer.takeHeld(retry)).toBe(true)
    expect(h.writer.takeHeld(h.again(held))).toBe(false)
    // Held again by a caller's retry: no second exemption.
    await h.writer.write(h.again(held))
    expect(h.writer.takeHeld(held)).toBe(false)
    expect(h.gh.writes()).toHaveLength(10)
  })

  it('a full list stops standing approvals for that repo only, forgets nothing, and revoking clears it', async () => {
    const h = await withStanding()
    h.gh.issue(1).labels = []
    const first = addLabel(h)
    h.writer.cancel(first)
    for (let i = 0; i < MAX_BARRED_PER_REPO - 1; i++) h.writer.cancel(h.req('issue.setMilestone', { number: 1, milestone: i + 100 }))
    expect((await h.writer.write(addLabel(h, 'art', 2))).kind).toBe('sent')
    h.writer.cancel(h.req('issue.setMilestone', { number: 2, milestone: 3 }))
    const bo = () => h.req('issue.assignees.add', { number: 1, login: 'bo' })
    expect(await h.writer.write(bo())).toEqual(refused('no-approval'))
    expect(await h.writer.write(h.again(first))).toEqual(refused('no-approval'))
    expect(h.writeStore.read().barred).toMatchObject([{ repoId: REPO_ID, full: true }])
    // Revoking one kind keeps the list full while others are still covered.
    h.writer.revokeStanding(ID, REPO_ID, 'issue.setMilestone')
    expect(await h.writer.write(bo())).toEqual(refused('no-approval'))
    h.writer.revokeStanding(ID, REPO_ID, 'issue.assignees.add')
    h.writer.revokeStanding(ID, REPO_ID, 'issue.labels.add')
    expect(h.writeStore.read().barred).toEqual([])
    await h.standing('issue.labels.add')
    expect((await h.writer.write(h.again(first))).kind).toBe('sent')
  }, 120_000)

  it('revoking the grant clears the bars', async () => {
    const { h } = await cancelled('request')
    h.writer.revoke(ID, REPO_ID)
    expect(h.writeStore.read().barred).toEqual([])
  })

  it('a cancel that cannot be saved holds, and is saved later', async () => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    await h.standing('issue.labels.add')
    h.gh.issue(1).labels = []
    const r = addLabel(h)
    state.broken = 'all'
    expect(() => h.writer.cancel(r)).toThrow()
    state.broken = undefined
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
    expect(await h.makeWriter().write(h.again(r))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('removals that cannot be saved stay owed', () => {
  const acts = [
    ['unlinking', (h: WriteHarness): void => h.writer.removeLinkedIssue(ID, REPO_ID, 1), (h: WriteHarness): unknown => h.writeStore.read().linked.map((l) => l.number), [2]],
    ['revoking a standing approval', (h: WriteHarness): void => h.writer.revokeStanding(ID, REPO_ID, 'issue.labels.add'), (h: WriteHarness): unknown => h.writeStore.read().standing, []],
  ] as const

  it.each(acts)('%s holds in this run and is saved when the disk is back', async (_n, act, stored, after) => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    await h.standing('issue.labels.add')
    state.broken = 'all'
    expect(() => act(h)).toThrow()
    state.broken = undefined
    expect(await h.writer.drain()).toBe(true)
    expect(stored(h)).toEqual(after)
  })

  it.each(acts)('%s that never reaches disk stops everything after a restart', async (_n, act) => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    await h.standing('issue.labels.add')
    state.broken = 'store'
    expect(() => act(h)).toThrow()
    state.broken = undefined
    expect(await h.makeWriter().write(addLabel(h))).toEqual(refused('stopped'))
  })
})

describe('a standing approval is shown, then confirmed (7.2)', () => {
  it("names the repo from main's own reads, and is confirmed once by its prepared id", async () => {
    const h = await ready()
    const shown = await h.writer.prepareStanding(ID, REPO_ID, 'issue.labels.add')
    expect(shown).toMatchObject({ op: 'issue.labels.add', repo: { id: REPO_ID, fullName: h.gh.repo.fullName, visibility: 'private' }, accountUserId: 1 })
    expect(await h.writer.write(addLabel(h))).toEqual(refused('no-approval'))
    await h.writer.confirmStanding(shown.preparedId)
    expect((await h.writer.write(addLabel(h))).kind).toBe('sent')
    await expect(h.writer.confirmStanding(shown.preparedId)).rejects.toThrow()
    expect(Object.keys(h.writer)).not.toContain('addStanding')
  })

  it.each([
    ['made public', async (h: WriteHarness): Promise<void> => void (h.gh.repo.visibility = 'public')],
    ['renamed', async (h: WriteHarness): Promise<void> => void (h.gh.repo.fullName = `${h.gh.repo.fullName}-renamed`)],
    ['revoked and granted again', async (h: WriteHarness): Promise<void> => (h.writer.revoke(ID, REPO_ID), await h.setup())],
    ['granted again', async (h: WriteHarness): Promise<void> => await h.setup()],
    ['stopped and resumed', async (h: WriteHarness): Promise<void> => (h.writer.stopAll(), h.writer.resume())],
  ])('a repo %s after the window showed it gets no standing approval', async (_n, change) => {
    const h = await ready()
    const shown = await h.writer.prepareStanding(ID, REPO_ID, 'issue.labels.add')
    await change(h)
    await expect(h.writer.confirmStanding(shown.preparedId)).rejects.toThrow()
    expect(h.writeStore.read().standing).toEqual([])
  })
})

describe('a Held change stays barred when the save that Held it fails', () => {
  /** An approved label add that GitHub changed meanwhile, with the disk breaking as main reads it. */
  async function heldWhileBroken(broken: 'all' | 'store') {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    await h.standing('issue.labels.add')
    h.gh.issue(1).labels = []
    const r = await h.approve(addLabel(h))
    h.gh.issue(1).labels = ['art']
    let done = false
    h.gh.intercepts.push((q) => {
      if (!done && q.method === 'GET' && q.path.endsWith('/issues/1')) {
        done = true
        state.broken = broken
      }
      return undefined
    })
    expect(await h.writer.write(r)).toEqual(refused('stopped'))
    state.broken = undefined
    h.gh.issue(1).labels = []
    return { h, r }
  }

  it('Held at the send: no standing approval sends it once the disk is back', async () => {
    const { h, r } = await heldWhileBroken('all')
    expect(await h.writer.write(h.again(r))).toEqual(refused('no-approval'))
    expect(await h.makeWriter().write(h.again(r))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('Held at the send, never saved: a restart stops everything', async () => {
    const { h, r } = await heldWhileBroken('store')
    expect(await h.makeWriter().write(h.again(r))).toEqual(refused('stopped'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('Held at the cap: still Held and barred after the window passes', async () => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io, writer: { maxWaitMs: 60_000 } })
    for (const op of ['issue.labels.add', 'issue.setMilestone'] as const) await h.standing(op)
    for (let i = 0; i < 10; i++) await h.writer.write(addLabel(h))
    const over = h.req('issue.setMilestone', { number: 1, milestone: 3 })
    state.broken = 'all'
    expect(await h.writer.write(over)).toEqual(refused('stopped'))
    state.broken = undefined
    h.advance(61_000)
    expect(await h.writer.write(h.again(over))).toEqual(refused('no-approval'))
    expect(h.writer.held(ID)).toHaveLength(1)
    expect(h.gh.writes()).toHaveLength(10)
  })

  it('another change sent under an approved key is barred though the save fails', async () => {
    const { state, io } = disk()
    const h = await ready({ writeFs: io })
    await h.standing('issue.labels.add')
    h.gh.issue(1).labels = []
    const r = await h.approve(addLabel(h))
    state.broken = 'all'
    expect(await h.writer.write({ ...r, args: { ...r.args, label: 'bug' } } as WriteRequest)).toEqual(refused('stopped'))
    state.broken = undefined
    expect(await h.writer.write(addLabel(h, 'bug'))).toEqual(refused('no-approval'))
    expect(await h.writer.write(addLabel(h, 'art'))).toEqual(refused('no-approval'))
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('write() never says a key it has seen was not sent', () => {
  it.each([
    ['stopped', async (h: WriteHarness): Promise<void> => h.writer.stopAll()],
    ['quitting', async (h: WriteHarness): Promise<void> => void (await h.writer.drain())],
  ])('a repeat of a sent key while %s is key-seen', async (_n, arrange) => {
    const h = await ready()
    const r = await h.approve(title(h))
    expect((await h.writer.write(r)).kind).toBe('sent')
    await arrange(h)
    expect(await h.writer.write(r)).toEqual(refused('key-seen'))
    expect((await h.writer.status(r.key)).kind).toBe('sent')
  })

  it.each(['write', 'read'] as const)('a repeat of a key in flight while the store cannot %s is key-seen', async (what) => {
    const { state, io } = disk()
    let unreadable = false
    const h = await ready({
      writeFs: {
        ...io,
        readFileSync: (file: string) => {
          if (unreadable) throw Object.assign(new Error('disk'), { code: 'EIO' })
          return fs.readFileSync(file)
        },
      } as unknown as WriteFs,
    })
    const r = await h.approve(title(h))
    let repeat: unknown
    let again: Promise<unknown> | undefined
    h.gh.onWrite((q) => {
      if (what === 'write') state.broken = 'all'
      else unreadable = true
      again = h.writer.write(r).then((o) => (repeat = o))
      state.broken = undefined
      unreadable = false
      return h.gh.route(q)
    })
    await h.writer.write(r)
    await again
    expect(repeat).toEqual(refused('key-seen'))
    expect(h.gh.writes()).toHaveLength(1)
  })
})
