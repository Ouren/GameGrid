/**
 * The real sender over the real main writer, across a restart (design §5.3, §7.6 B11). GitHub is
 * faked twice, for the server's reads and for main's writes, holding the same issue. No network.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { GitHubWriterLike } from '@/github/writeOps'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { createWriteGithub, createWriteHarness, FULL, ID, REPO_ID } from '../helpers/githubWriteMock'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-writes-sender-')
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
const find = async (collection: string, where: Record<string, unknown>) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id' } as never)).docs as unknown as Doc[]

describe('a title sent just before the server stopped', () => {
  it("settles as sent at start-up, with GitHub's old title kept", async () => {
    const h = createWriteHarness(createWriteGithub())
    try {
      await h.setup()
      const broker = new FakeGithubBroker()
      broker.addRepo(FULL, REPO_ID, [{ number: 1, title: 'Issue 1', body: 'old body', labels: ['bug'], assignees: ['ada'], updated_at: '2026-11-01T00:00:00Z' }])
      const project = await create('projects', { name: `writes-sender-${Date.now()}` })
      const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: ID, mode: 'two-way', repos: [{ fullName: FULL, repoId: REPO_ID }] })
      const item = await create('remote-items', { connection: conn.id, remoteId: 'I_writes_sender', repo: FULL, number: 1, kind: 'issue', state: 'open', title: 'Issue 1', bodyMarkdown: 'old body' })
      const task = await create('tasks', { project: project.id, title: 'Issue 1' })
      const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
      const args = { repoId: REPO_ID, number: 1, title: 'Run' }
      const row = await create('task-outbox', { connection: conn.id, task: task.id, link: link.id, target: 'title', op: 'issue.setTitle', args, key: O.newOutboxKey(), base: { value: 'Issue 1' } })
      await create('task-sync-targets', { link: link.id, target: 'title', state: 'local-pending', editSeq: row.id, base: { value: 'Issue 1' }, mirror: { value: 'Issue 1' } })
      await h.approve({ accountId: ID, key: String(row.key), op: 'issue.setTitle', args, expected: { title: 'Issue 1' } })

      // Main sends; the server stops before it hears the answer, leaving the row 'sending'.
      const provider = P.createGithubProvider({ broker })
      let sent!: () => void
      const gone = new Promise<void>((r) => (sent = r))
      const stopping: GitHubWriterLike = {
        status: (key) => h.writer.status(key),
        ack: (key) => h.writer.ack(key),
        write: async (req) => {
          await h.writer.write(req)
          sent()
          return new Promise<never>(() => undefined)
        },
      }
      // If the sender stops before writing, say what it answered instead of waiting for ever.
      const early = S.sendNext({ payload, provider, writer: stopping }, conn.id).then((step) => {
        throw new Error(`the sender never wrote: ${JSON.stringify(step)}`)
      })
      await Promise.race([gone, early])

      // A restarted server: a fresh copy of the sender. The old one still holds its in-memory
      // per-connection lock, which a real restart drops.
      vi.resetModules()
      const restarted = await import('@/tasks/sync/sender')
      const steps = await restarted.settleInFlight({ payload, provider, writer: h.makeWriter() }, conn.id)
      expect(steps).toEqual([{ kind: 'settled', row: row.id, state: 'sent' }])
      const copies = await find('task-events', { and: [{ source: { equals: 'sent' } }, { field: { equals: 'github:title' } }] })
      expect(copies.at(-1)).toMatchObject({ from: { value: { title: 'Issue 1' } }, to: { value: 'Run' } })
    } finally {
      h.cleanup()
    }
  }, 120_000)
})
