/**
 * The outbox sender (src/tasks/sync/sender.ts; docs/integrations/github-two-way-sync.md §5.1–§5.5,
 * §7.6) against the fake GitHub (reads) and the fake of main's writer. No network, no real GitHub.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker, type MockIssue, type MockRepo } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-sender-')
let payload: Payload
let S: typeof import('@/tasks/sync/sender')
let O: typeof import('@/tasks/sync/outbox')
let P: typeof import('@/tasks/providers/github')
beforeAll(async () => {
  payload = await boot()
  S = await import('@/tasks/sync/sender')
  O = await import('@/tasks/sync/outbox')
  P = await import('@/tasks/providers/github')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const find = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id' } as never)).docs as unknown as Doc[]
const get = async (collection: string, id: number) => (await find(collection, { id: { equals: id } }))[0]!
const NOW = new Date('2026-12-01T10:00:00Z')
let n = 0

async function world(issue: Partial<MockIssue> = {}, mode: 'two-way' | 'read' = 'two-way') {
  const k = ++n
  const repoName = `fake-org/send${k}`
  const repoId = 9000 + k
  const broker = new FakeGithubBroker()
  const repo: MockRepo = broker.addRepo(repoName, repoId, [{ number: 1, title: 'Walk', body: 'one', labels: ['bug'], assignees: [], updated_at: '2026-11-01T00:00:00Z', ...issue }])
  repo.labels = ['bug', 'art']
  const writer = new FakeGithubWriter(broker)
  const project = await create('projects', { name: `send-${k}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', mode, repos: [{ fullName: repoName, repoId }] })
  const item = await create('remote-items', { connection: conn.id, remoteId: `I_send_${k}`, repo: repoName, number: 1, kind: 'issue', state: 'open', title: 'Walk', bodyMarkdown: 'one' })
  const task = await create('tasks', { project: project.id, title: 'Walk' })
  const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
  const deps = { payload, provider: P.createGithubProvider({ broker }), writer, now: () => NOW }
  /** A local edit: the target goes local-pending and a row waits, as the save path will do it. */
  const edit = async (target: string, op: string, args: Record<string, unknown>, base: unknown) => {
    const row = await create('task-outbox', { connection: conn.id, task: task.id, link: link.id, target, op, args: { repoId, number: 1, ...args }, key: O.newOutboxKey(), base: { value: base } })
    const existing = await find('task-sync-targets', { and: [{ link: { equals: link.id } }, { target: { equals: target } }] })
    const data = { link: link.id, target, state: 'local-pending', editSeq: row.id, base: { value: base }, mirror: { value: base } }
    if (existing[0]) await payload.update({ collection: 'task-sync-targets', id: existing[0].id, data, depth: 0 } as never)
    else await create('task-sync-targets', data)
    return row
  }
  const target = async (t: string) => (await find('task-sync-targets', { and: [{ link: { equals: link.id } }, { target: { equals: t } }] }))[0]!
  return { k, repo, writer, conn, task, link, deps, edit, target }
}

describe('the sender against the fake GitHub', () => {
  it('sends a title: the row is sent, the target in step, main told, and GitHub’s old value kept', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'settled', row: row.id, state: 'sent' })
    expect(w.repo.issues[0]!.title).toBe('Run')
    expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent', attempts: 1 })
    expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' }, mirror: { value: 'Run' } })
    expect(w.writer.acked.has(String(row.key))).toBe(true)
    const copies = await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: 'github:title' } }] })
    expect(copies.at(-1)).toMatchObject({ from: { value: { title: 'Walk' } }, to: { value: 'Run' } })
  })

  it('GitHub changed since the base: a conflict, the row held, nothing written', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    w.repo.issues[0]!.title = 'Sprint'
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'conflict', row: row.id })
    expect(await get('task-outbox', row.id)).toMatchObject({ state: 'held', holdReason: 'changed-since-approval' })
    expect(await w.target('title')).toMatchObject({ state: 'conflict', base: { value: 'Walk' }, mirror: { value: 'Sprint' } })
    expect(w.writer.log).toHaveLength(0)
  })

  it('GitHub already has the person’s value: in step, nothing written', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    w.repo.issues[0]!.title = 'Run'
    await S.sendNext(w.deps, w.conn.id)
    expect(await get('task-outbox', row.id)).toMatchObject({ state: 'superseded' })
    expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' } })
    expect(w.writer.log).toHaveLength(0)
  })

  it('B2: a change between GameGrid’s read and main’s is refused by main; the row ends Held, nothing written', async () => {
    const w = await world()
    await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    const write = w.writer.write.bind(w.writer)
    w.writer.write = async (req) => {
      w.repo.issues[0]!.title = 'Sprint' // a teammate, just after GameGrid read
      return write(req)
    }
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ kind: 'settled', state: 'held', holdReason: 'changed-since-approval' })
    expect(w.repo.issues[0]!.title).toBe('Sprint')
    expect(await w.target('title')).toMatchObject({ state: 'local-pending' }) // the next pass shows the change
  })

  it('the race (§5.4): a change after main’s read is replaced, and the copy kept is main’s read', async () => {
    const w = await world()
    await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    w.writer.afterMainRead = () => {
      w.repo.issues[0]!.title = 'Sprint'
    }
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'sent' })
    expect(w.repo.issues[0]!.title).toBe('Run')
    const copies = await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: 'github:title' } }] })
    expect(copies.at(-1)).toMatchObject({ from: { value: { title: 'Walk' } } })
  })

  it('a label add GitHub drops (no push access) is not applied: the person is asked', async () => {
    const w = await world()
    w.repo.noPush = true
    const row = await w.edit('labels:art', 'issue.labels.add', { label: 'art' }, false)
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ row: row.id, state: 'not-applied' })
    expect(await w.target('labels:art')).toMatchObject({ state: 'choice-pending', reason: 'not-applied', base: { value: false } })
  })

  it('a label add compares only its own element: another label changing on GitHub doesn’t hold it', async () => {
    const w = await world()
    await w.edit('labels:art', 'issue.labels.add', { label: 'Art' }, false)
    const write = w.writer.write.bind(w.writer)
    w.writer.write = async (req) => {
      w.repo.issues[0]!.labels = [] // a teammate removes "bug" in between
      return write(req)
    }
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'sent' })
    expect(w.repo.issues[0]!.labels).toEqual(['art'])
    expect(await w.target('labels:art')).toMatchObject({ state: 'clean', base: { value: true } })
  })

  it('state: close as not planned', async () => {
    const w = await world()
    await w.edit('state', 'issue.setState', { state: 'closed', stateReason: 'not_planned' }, { state: 'open', stateReason: null })
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'sent' })
    expect(w.repo.issues[0]).toMatchObject({ state: 'closed', state_reason: 'not_planned' })
  })

  it('a network failure backs off; a rejection waits for the person', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    w.writer.forced.push('not-sent-network')
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'failed', error: 'network' })
    const failed = await get('task-outbox', row.id)
    expect(Date.parse(String(failed.nextAttemptAt))).toBe(NOW.getTime() + 60_000)
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'idle' }) // not due yet
    const later = { ...w.deps, now: () => new Date(NOW.getTime() + 61_000) }
    w.writer.forced.push('rejected')
    expect(await S.sendNext(later, w.conn.id)).toMatchObject({ state: 'failed', error: 'rejected' })
    const after = await get('task-outbox', row.id)
    expect(after.nextAttemptAt).toBeNull()
    expect(after.key).not.toBe(row.key) // it went again under a new key: main keeps every key it was given
    expect(await w.target('title')).toMatchObject({ state: 'local-pending' })
  })

  it('an unknown outcome is never sent again by itself', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    w.writer.forced.push('unknown-landed')
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'unknown' })
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'idle' })
    expect(w.writer.log).toHaveLength(1)
    expect(await get('task-outbox', row.id)).toMatchObject({ state: 'unknown' })
  })

  it('start-up: a row left sending is settled by main’s status, with GitHub’s old value kept', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    // The send reached main, then GameGrid stopped before it settled.
    await w.writer.write({ accountId: 'github-app:default', key: String(row.key), op: 'issue.setTitle', args: row.args as never, expected: { title: 'Walk' } })
    await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'sending' }, depth: 0 } as never)
    const lost = await w.edit('body', 'issue.setBody', { body: 'two' }, 'one')
    await payload.update({ collection: 'task-outbox', id: lost.id, data: { state: 'sending' }, depth: 0 } as never)
    const steps = await S.settleInFlight(w.deps, w.conn.id)
    expect(steps).toEqual([
      { kind: 'settled', row: row.id, state: 'sent' },
      { kind: 'settled', row: lost.id, state: 'waiting' }, // main never saw its key: it may go again
    ])
    expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' } })
    const copies = await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: 'github:title' } }] })
    expect(copies.at(-1)).toMatchObject({ from: { value: { title: 'Walk' } } })
    expect(w.writer.acked.has(String(row.key))).toBe(true)
  })

  it('start-up: a row main never saw, with a newer edit queued behind it, is superseded, never sent after it', async () => {
    const w = await world()
    const old = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    await payload.update({ collection: 'task-outbox', id: old.id, data: { state: 'sending' }, depth: 0 } as never)
    const newer = await w.edit('title', 'issue.setTitle', { title: 'Sprint' }, 'Walk')
    expect(await S.settleInFlight(w.deps, w.conn.id)).toEqual([{ kind: 'settled', row: old.id, state: 'superseded' }])
    expect(await S.drain(w.deps, w.conn.id)).toEqual([{ kind: 'settled', row: newer.id, state: 'sent' }])
    expect(w.repo.issues[0]!.title).toBe('Sprint')
    expect(w.writer.log).toHaveLength(1)
  })

  it('start-up: a row main never saw, whose target became a conflict meanwhile, is closed, not sent', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'sending' }, depth: 0 } as never)
    const t = await w.target('title')
    await payload.update({ collection: 'task-sync-targets', id: t.id, data: { state: 'conflict', mirror: { value: 'Sprint' } }, depth: 0 } as never)
    expect(await S.settleInFlight(w.deps, w.conn.id)).toEqual([{ kind: 'settled', row: row.id, state: 'superseded' }])
    expect(await S.drain(w.deps, w.conn.id)).toEqual([])
    expect(w.writer.log).toHaveLength(0)
  })

  it('start-up: when main doesn’t answer status, the row stays sending and nothing is sent', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'sending' }, depth: 0 } as never)
    w.writer.status = async () => {
      throw new Error('main did not answer')
    }
    expect(await S.settleInFlight(w.deps, w.conn.id)).toEqual([])
    expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sending' })
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'busy', row: row.id }) // one write at a time
    expect(w.writer.log).toHaveLength(0)
  })

  it('a row whose repo was removed from the connection is never sent (sendRefusal)', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    await payload.update({ collection: 'task-connections', id: w.conn.id, data: { repos: [] }, depth: 0 } as never)
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'refused', row: row.id, why: 'repo-removed' })
    expect(await get('task-outbox', row.id)).toMatchObject({ state: 'discarded' })
    expect(w.writer.log).toHaveLength(0)
  })

  it('a refused row takes the rows waiting for it with it: none waits forever', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    const waiting = await create('task-outbox', { connection: w.conn.id, task: w.task.id, link: w.link.id, target: 'body', op: 'issue.setBody', args: { repoId: w.repo.id, number: 1, body: 'two' }, key: O.newOutboxKey(), dependsOn: row.id })
    await payload.update({ collection: 'task-connections', id: w.conn.id, data: { repos: [] }, depth: 0 } as never)
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'refused', row: row.id, why: 'repo-removed' })
    expect(await get('task-outbox', waiting.id)).toMatchObject({ state: 'discarded' })
  })

  it('nothing is sent while two-way is off', async () => {
    const w = await world({}, 'read')
    await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'idle' })
    expect(w.writer.log).toHaveLength(0)
  })

  describe('the lead’s review of 68fde9f', () => {
    it('2: a row whose target isn’t pending any more is never sent: held while the person decides, closed otherwise', async () => {
      const w = await world()
      const a = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      const t = await w.target('title')
      await payload.update({ collection: 'task-sync-targets', id: t.id, data: { state: 'conflict' }, depth: 0 } as never)
      expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'settled', row: a.id, state: 'held', holdReason: 'changed-since-approval' })
      const b = await w.edit('body', 'issue.setBody', { body: 'two' }, 'one')
      const tb = await w.target('body')
      await payload.update({ collection: 'task-sync-targets', id: tb.id, data: { state: 'kept', reason: 'kept-local' }, depth: 0 } as never)
      expect(await S.drain(w.deps, w.conn.id)).toEqual([{ kind: 'settled', row: b.id, state: 'superseded' }]) // once, not 50 times
      expect(w.writer.log).toHaveLength(0)
    })

    it('3: a sent write main couldn’t read back is sent (a 2xx is sent), with main’s read kept before main is acked', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      const write = w.writer.write.bind(w.writer)
      w.writer.write = async (req) => {
        const out = await write(req)
        return out.kind === 'sent' ? { ...out, applied: { unverified: true } } : out
      }
      expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'settled', row: row.id, state: 'sent' })
      const copies = await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: 'github:title' } }] })
      expect(copies.at(-1)).toMatchObject({ from: { value: { title: 'Walk' } } })
      expect(w.writer.acked.has(String(row.key))).toBe(true)
    })

    it('4 and 5: a drain first settles rows left sending, and unknown rows, through main’s status', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      w.writer.forced.push('unknown-landed')
      expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'unknown' })
      const other = await w.edit('body', 'issue.setBody', { body: 'two' }, 'one')
      await w.writer.write({ accountId: 'github-app:default', key: String(other.key), op: 'issue.setBody', args: other.args as never, expected: { body: 'one' } })
      await payload.update({ collection: 'task-outbox', id: other.id, data: { state: 'sending' }, depth: 0 } as never) // a send that never settled
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent' })
      expect(await get('task-outbox', other.id)).toMatchObject({ state: 'sent' })
      expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' } })
      expect(w.writer.log).toHaveLength(2) // nothing sent twice
    })

    it('6: an unknown outcome with a newer row waiting stays unknown until main settles it; the newer row waits', async () => {
      const w = await world()
      const old = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      w.writer.forced.push('unknown-lost')
      expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'unknown' })
      const newer = await create('task-outbox', { connection: w.conn.id, task: w.task.id, link: w.link.id, target: 'title', op: 'issue.setTitle', args: { repoId: w.repo.id, number: 1, title: 'Sprint' }, key: O.newOutboxKey() })
      expect(await get('task-outbox', old.id)).toMatchObject({ state: 'unknown' })
      expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'idle' }) // the newer row waits behind it
      // Main can't tell either; GitHub doesn't have it, and a newer row carries the edit on (T11):
      // the old one is superseded, never sent after the newer one, which then goes.
      expect(await S.drain(w.deps, w.conn.id)).toEqual([{ kind: 'settled', row: newer.id, state: 'sent' }])
      expect(await get('task-outbox', old.id)).toMatchObject({ state: 'superseded' })
      expect(w.repo.issues[0]!.title).toBe('Sprint')
    })

    it('7: expected is GitHub’s raw value, so main’s B2 check matches a title the mirror cleans', async () => {
      const raw = 'Walk ‮back'
      const w = await world({ title: raw })
      await w.edit('title', 'issue.setTitle', { title: 'Run' }, raw)
      expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'sent' })
      expect(w.repo.issues[0]!.title).toBe('Run')
    })

    it('8: the copy kept for a label or assignee change is the whole list main read', async () => {
      const w = await world({ labels: ['bug', 'ui'] })
      w.repo.labels = ['bug', 'ui', 'art']
      await w.edit('labels:art', 'issue.labels.add', { label: 'art' }, false)
      expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'sent' })
      const copies = await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: 'github:labels:art' } }] })
      expect(copies.at(-1)).toMatchObject({ from: { value: { labels: ['bug', 'ui'] } }, to: { value: true } })
    })
  })

  it('an expired approval is held for the person to confirm again, never retried by itself', async () => {
    const w = await world()
    const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    w.writer.write = async () => ({ kind: 'refused', reason: 'approval-expired' })
    expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'held', holdReason: 'approval-expired' })
    expect(await S.drain(w.deps, w.conn.id)).toEqual([])
    expect(await get('task-outbox', row.id)).toMatchObject({ state: 'held', holdReason: 'approval-expired' })
  })

  describe('the Czar’s red team', () => {
    it('3: a late sent whose `before` main has pruned records that GitHub’s previous value is unknown', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      await w.writer.write({ accountId: 'github-app:default', key: String(row.key), op: 'issue.setTitle', args: row.args as never, expected: { title: 'Walk' } })
      await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'sending' }, depth: 0 } as never)
      w.writer.dropBefore(String(row.key))
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent' })
      const copies = await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: 'github:title' } }] })
      expect(copies.at(-1)).toMatchObject({ from: { unknown: true }, to: { value: 'Run' } })
    })

    it('1: main is acked only after a settle that ran', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      const write = w.writer.write.bind(w.writer)
      w.writer.write = async (req) => {
        const out = await write(req)
        await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'discarded' }, depth: 0 } as never) // the row is gone meanwhile
        return out
      }
      expect(await S.sendNext(w.deps, w.conn.id)).toEqual({ kind: 'idle' })
      expect(w.writer.acked.has(String(row.key))).toBe(false)
    })
  })

  describe('the lead’s re-review of cc8946c', () => {
    const unverified = (w: Awaited<ReturnType<typeof world>>) => {
      const write = w.writer.write.bind(w.writer)
      w.writer.write = async (req) => {
        const out = await write(req)
        return out.kind === 'sent' ? { ...out, applied: { unverified: true } } : out
      }
    }
    const copies = async (field: string) => (await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: field } }] })).length

    it('must-fix: an unverified sent is settled once, as sent, and never again: one copy, one ack', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      unverified(w)
      const acks: string[] = []
      const ack = w.writer.ack.bind(w.writer)
      w.writer.ack = async (key) => (acks.push(key), ack(key))
      const before = await copies('github:title')
      expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'sent' })
      await S.drain(w.deps, w.conn.id)
      await S.drain(w.deps, w.conn.id) // nothing happens again
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent' })
      expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' } })
      expect((await copies('github:title')) - before).toBe(1)
      expect(acks).toEqual([String(row.key)])
      expect(w.writer.log).toHaveLength(1)
    })

    it('third review: main says sent but couldn’t read back, then a teammate reverts it on GitHub: sent, base moved, never resent', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      unverified(w)
      const write = w.writer.write.bind(w.writer)
      w.writer.write = async (req) => {
        const out = await write(req)
        w.repo.issues[0]!.title = 'Walk' // a teammate reverts it on github.com
        return out
      }
      expect(await S.sendNext(w.deps, w.conn.id)).toMatchObject({ state: 'sent' })
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent' })
      // The base is the sent value: the teammate's revert is GitHub's newer value for the next pass
      // (T13), never a reason to send B again over it.
      expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' } })
      expect(w.writer.log).toHaveLength(1)
      expect(w.repo.issues[0]!.title).toBe('Walk')
    })

    it('third review: a bare start-up status sent, then a teammate changes it to C between drains: sent, never resent', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      await w.writer.write({ accountId: 'github-app:default', key: String(row.key), op: 'issue.setTitle', args: row.args as never, expected: { title: 'Walk' } })
      await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'sending' }, depth: 0 } as never)
      w.writer.bareStatus = true
      w.repo.issues[0]!.title = 'Sprint'
      await S.drain(w.deps, w.conn.id)
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent' })
      expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' } })
      expect(w.writer.log).toHaveLength(1)
    })

    it('partial 2: an unknown row whose issue is gone is held, never left unknown for good', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      w.writer.forced.push('unknown-lost')
      await S.sendNext(w.deps, w.conn.id)
      w.repo.issues[0]!.fate = 'gone'
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'held', holdReason: 'missing' })
    })

    it('8b: a start-up status sent without the values main read back settles as sent', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      await w.writer.write({ accountId: 'github-app:default', key: String(row.key), op: 'issue.setTitle', args: row.args as never, expected: { title: 'Walk' } })
      await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'sending' }, depth: 0 } as never)
      w.writer.bareStatus = true
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent' })
      expect(await w.target('title')).toMatchObject({ state: 'clean', base: { value: 'Run' } })
      expect(w.writer.log).toHaveLength(1)
    })

    it('3/7: status unknown: settled by value; it landed, so main’s read is kept as the copy', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      w.writer.forced.push('unknown-landed')
      await S.sendNext(w.deps, w.conn.id)
      w.writer.status = async () => ({ kind: 'unknown', before: { title: 'Walk' } })
      const before = await copies('github:title')
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'sent' })
      expect((await copies('github:title')) - before).toBe(1)
    })

    it('partial 1: main can’t say, it landed, then a teammate changed it: held for review, and main’s read still kept', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      w.writer.forced.push('unknown-landed')
      await S.sendNext(w.deps, w.conn.id)
      w.repo.issues[0]!.title = 'Sprint' // a teammate, after the write landed
      w.writer.status = async () => ({ kind: 'unknown', before: { title: 'Walk' } })
      const before = await copies('github:title')
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'held', holdReason: 'review-to-send' })
      expect((await copies('github:title')) - before).toBe(1)
      expect(w.writer.log).toHaveLength(1)
    })

    it('3/7: status unknown and it didn’t land: held for review, never resent by itself', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      w.writer.forced.push('unknown-lost')
      await S.sendNext(w.deps, w.conn.id)
      await S.drain(w.deps, w.conn.id)
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'held', holdReason: 'review-to-send' })
      expect(w.writer.log).toHaveLength(0)
    })

    it('9b: status not_sent after an attempt waits for Retry: never resent by itself', async () => {
      const w = await world()
      const row = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
      await payload.update({ collection: 'task-outbox', id: row.id, data: { state: 'sending', attempts: 1 }, depth: 0 } as never)
      w.writer.status = async () => ({ kind: 'not_sent' })
      expect(await S.drain(w.deps, w.conn.id)).toEqual([])
      expect(await get('task-outbox', row.id)).toMatchObject({ state: 'failed', nextAttemptAt: null })
      expect(w.writer.log).toHaveLength(0)
    })
  })

  it('drain sends one at a time, oldest first, across targets', async () => {
    const w = await world()
    const a = await w.edit('title', 'issue.setTitle', { title: 'Run' }, 'Walk')
    // GameGrid sends LF: outbound text bans \r (§7.2); a CRLF body from GitHub is only ever read.
    const b = await w.edit('body', 'issue.setBody', { body: 'two\nlines' }, 'one')
    const c = await w.edit('assignees:ada', 'issue.assignees.add', { login: 'ada' }, false)
    const steps = await S.drain(w.deps, w.conn.id)
    expect(steps.map((s) => (s as { row: number }).row)).toEqual([a.id, b.id, c.id])
    expect(w.writer.log.map((l) => l.op)).toEqual(['issue.setTitle', 'issue.setBody', 'issue.assignees.add'])
    expect(w.repo.issues[0]).toMatchObject({ title: 'Run', body: 'two\nlines', assignees: ['ada'] })
  })
})
