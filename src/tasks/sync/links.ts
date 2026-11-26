/**
 * What points at a task (docs/contracts/tasks-t2.md §5), computed from stored data each time so it
 * never goes stale: commits that say `GGT-<ref>`, commits in connected repos that mention the
 * linked issue (`#n`, `owner/repo#n`, its URL), and polled PRs whose title or body mentions it.
 * Closing keywords are reported as "will close"; GameGrid never changes status itself. Server only.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

import { pause, rowReader } from '../../lib/pagedRows'
import { mentionsIn, taskRefsIn } from '../refs'
import { idOf } from '../validate'
import { COLLECTIONS, reposOf } from './engine'

type Doc = Record<string, unknown> & { id: number }

export const LINKED_LIST_MAX = 200

export interface TaskCommit {
  oid: string
  subject: string
  authorName: string
  authoredAt: string
  via: 'task-ref' | 'issue'
  closes: boolean
}

export interface TaskPull {
  repo: string
  number: number
  title: string
  state: string
  url: string
  closes: boolean
}

/** The task's link, its mirror item and its connection, when it has one. */
async function linkOf(payload: Payload, taskId: number) {
  const link = (await payload.find({ collection: COLLECTIONS.links as never, where: { task: { equals: taskId } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined
  if (!link) return null
  const [item, conn] = await Promise.all([
    payload.findByID({ collection: COLLECTIONS.items as never, id: idOf(link.remoteItem) as number, depth: 0 }).catch(() => null),
    payload.findByID({ collection: COLLECTIONS.connections as never, id: idOf(link.connection) as number, depth: 0 }).catch(() => null),
  ])
  if (!item || !conn) return null
  return { link, item: item as unknown as Doc, conn: conn as unknown as Doc }
}

const subjectOf = (message: string) => message.split('\n', 1)[0].slice(0, 200)

/** Commits that reference the task, newest first. */
export async function commitsForTask(payload: Payload, taskId: number): Promise<TaskCommit[]> {
  const task = (await payload.findByID({ collection: 'tasks', id: taskId, depth: 0 }).catch(() => null)) as unknown as Doc | null
  if (!task) return []
  const db = rowReader(payload)
  const out = new Map<string, TaskCommit>()
  const ref = idOf(task.ref)
  type Row = { oid: string; message: string | null; author_name: string | null; authored_at: string | null; github_repo: string | null }
  if (ref !== null) {
    const token = `GGT-${ref}`
    // The stored refs, or the message itself for commits stored before the recompute migration.
    const rows = await db.all<Row>(
      sql`SELECT c.oid, c.message, c.author_name, c.authored_at, r.github_repo FROM git_commits c LEFT JOIN git_repos r ON r.id = c.repo_id
          WHERE EXISTS (SELECT 1 FROM json_each(c.explicit_refs) WHERE value = ${token}) OR c.message LIKE ${`%${token}%`}
          ORDER BY c.authored_at DESC LIMIT ${LINKED_LIST_MAX}`,
    )
    for (const r of rows) {
      if (!taskRefsIn(String(r.message ?? '')).includes(ref)) continue
      out.set(r.oid, { oid: r.oid, subject: subjectOf(String(r.message ?? '')), authorName: String(r.author_name ?? ''), authoredAt: String(r.authored_at ?? ''), via: 'task-ref', closes: false })
    }
    await pause()
  }
  const linked = await linkOf(payload, taskId)
  if (linked) {
    const repos = reposOf(linked.conn).map((r) => r.fullName)
    const number = Number(linked.item.number)
    const repo = String(linked.item.repo)
    const rows = await db.all<Row>(
      sql`SELECT c.oid, c.message, c.author_name, c.authored_at, r.github_repo FROM git_commits c JOIN git_repos r ON r.id = c.repo_id
          WHERE r.github_repo IS NOT NULL AND (c.message LIKE ${`%#${number}%`} OR c.message LIKE ${`%/issues/${number}%`})
          ORDER BY c.authored_at DESC LIMIT ${LINKED_LIST_MAX}`,
    )
    for (const r of rows) {
      const home = repos.find((x) => x.toLowerCase() === String(r.github_repo ?? '').toLowerCase()) ?? null
      const hit = mentionsIn(String(r.message ?? ''), home, repos).find((m) => m.repo.toLowerCase() === repo.toLowerCase() && m.number === number)
      if (!hit) continue
      const prev = out.get(r.oid)
      out.set(r.oid, { oid: r.oid, subject: subjectOf(String(r.message ?? '')), authorName: String(r.author_name ?? ''), authoredAt: String(r.authored_at ?? ''), via: prev?.via ?? 'issue', closes: (prev?.closes ?? false) || hit.closes })
    }
  }
  return [...out.values()].sort((a, b) => b.authoredAt.localeCompare(a.authoredAt)).slice(0, LINKED_LIST_MAX)
}

/** Polled PRs whose title or body mentions the task's linked issue. */
export async function pullsForTask(payload: Payload, taskId: number): Promise<TaskPull[]> {
  const linked = await linkOf(payload, taskId)
  if (!linked) return []
  const repos = reposOf(linked.conn).map((r) => r.fullName)
  const number = Number(linked.item.number)
  const repo = String(linked.item.repo)
  const rows = await rowReader(payload).all<{ repo: string; number: number; title: string; state: string; url: string; body_markdown: string | null }>(
    sql`SELECT repo, number, title, state, url, body_markdown FROM remote_items
        WHERE connection_id = ${linked.conn.id} AND kind = 'pull' AND (title LIKE ${`%#${number}%`} OR body_markdown LIKE ${`%#${number}%`} OR body_markdown LIKE ${`%/issues/${number}%`})
        ORDER BY number DESC LIMIT ${LINKED_LIST_MAX}`,
  )
  const out: TaskPull[] = []
  for (const r of rows) {
    const hit = mentionsIn(`${r.title}\n${r.body_markdown ?? ''}`, r.repo, repos).find((m) => m.repo.toLowerCase() === repo.toLowerCase() && m.number === number)
    if (hit) out.push({ repo: r.repo, number: Number(r.number), title: r.title, state: r.state, url: r.url, closes: hit.closes })
  }
  return out
}
