/**
 * What points at a task (docs/contracts/tasks-t2.md §5), computed from stored data each time so it
 * never goes stale: commits that say `GGT-<ref>`, commits in connected repos that mention the
 * linked issue (`#n`, `owner/repo#n`, its URL), and polled PRs whose title or body mentions it.
 * Closing keywords are reported as "will close"; GameGrid never changes status itself. Server only.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { SQL } from 'drizzle-orm'
import type { Payload } from 'payload'

import { pause, rowReader } from '../../lib/pagedRows'
import type { PullChecksState, PullLifecycleState, PullReviewState, PullStateCacheEntry, TaskProvider } from '../providers/types'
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
  state: PullLifecycleState | string
  url: string
  closes: boolean
  /** Live review status from TaskProvider.pullState (Plan 3, Task 1). */
  review?: PullReviewState
  /** Live check-runs summary from TaskProvider.pullState (Plan 3, Task 1). */
  checks?: PullChecksState
  /** True when the PR was deleted or its repository became unreadable (never throws). */
  unavailable?: boolean
  /** ISO timestamp until which polling is paused due to rate budget exhaustion. */
  waitingUntil?: string
}

function parsePullCache(raw: unknown): PullStateCacheEntry | undefined {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (!obj || typeof obj !== 'object') return undefined
  const o = obj as Record<string, unknown>
  if (typeof o.updatedAt !== 'string' || typeof o.state !== 'string' || typeof o.review !== 'string' || typeof o.checks !== 'string') return undefined
  return {
    updatedAt: o.updatedAt,
    ...(typeof o.etag === 'string' ? { etag: o.etag } : {}),
    state: o.state as PullLifecycleState,
    review: o.review as PullReviewState,
    checks: o.checks as PullChecksState,
  }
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

/**
 * A SQL test that `col` mentions `prefix` + `n` as a whole number: "#1" matches "#1" and "#1)", never
 * "#12" (review 9). GLOB is case-sensitive and treats only *, ? and [ ] specially; the parts here are
 * digits and fixed prefixes.
 */
const mentionsNumber = (col: SQL, prefix: string, n: number): SQL => sql`(${col} GLOB ${`*${prefix}${n}[^0-9]*`} OR ${col} GLOB ${`*${prefix}${n}`})`

/** A character that cannot be part of an owner or repo name, nor the "/" between them (GLOB class). */
const NOT_NAME = '[^a-z0-9_./-]'

/**
 * Like mentionsNumber, but `text` + `n` must also start the text or follow a NOT_NAME character, so
 * "bob/repo#1" never matches inside "superbob/repo#1" and a bare "#1" never inside "other/repo#1"
 * (lead S2 item F). `col` is already lower case.
 */
const mentionsBounded = (col: SQL, text: string, n: number): SQL =>
  sql`(${col} GLOB ${`${text}${n}[^0-9]*`} OR ${col} GLOB ${`${text}${n}`} OR ${col} GLOB ${`*${NOT_NAME}${text}${n}[^0-9]*`} OR ${col} GLOB ${`*${NOT_NAME}${text}${n}`})`

/**
 * Text that can point at issue `repo`#`n` (review 9, scoped by repo before any LIMIT), matched in
 * lower case (repo names compare case-insensitively; isRepoName keeps GLOB's * ? [ out of them):
 *  - anywhere: an explicit owner/repo#n with a name boundary, or the issue's or pull's full URL;
 *  - in the issue's own repo (`home` true) also a bare #n, which no name may come right before.
 */
function pointsAtIssue(col: SQL, repo: string, n: number, home: boolean): SQL {
  const lower = repo.toLowerCase()
  const lc = sql`lower(${col})`
  const explicit = sql`(${mentionsBounded(lc, `${lower}#`, n)} OR ${mentionsNumber(lc, `github.com/${lower}/issues/`, n)} OR ${mentionsNumber(lc, `github.com/${lower}/pull/`, n)})`
  if (!home) return explicit
  return sql`(${mentionsBounded(lc, '#', n)} OR ${explicit})`
}

/** Commits that reference the task, newest first. Issue mentions count only in commits of connected repos (§5). */
export async function commitsForTask(payload: Payload, taskId: number): Promise<TaskCommit[]> {
  const task = (await payload.findByID({ collection: 'tasks', id: taskId, depth: 0 }).catch(() => null)) as unknown as Doc | null
  if (!task) return []
  const db = rowReader(payload)
  const out = new Map<string, TaskCommit>()
  const ref = idOf(task.ref)
  type Row = { oid: string; message: string | null; author_name: string | null; authored_at: string | null; github_repo: string | null }
  if (ref !== null) {
    const token = `GGT-${ref}`
    // The stored refs, or the message itself (whole numbers only) for commits stored before the recompute.
    const rows = await db.all<Row>(
      sql`SELECT c.oid, c.message, c.author_name, c.authored_at, r.github_repo FROM git_commits c LEFT JOIN git_repos r ON r.id = c.repo_id
          WHERE EXISTS (SELECT 1 FROM json_each(c.explicit_refs) WHERE value = ${token}) OR ${mentionsNumber(sql`c.message`, 'GGT-', ref)}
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
    const connected = sql.join(repos.map((x) => sql`${x.toLowerCase()}`), sql`, `)
    const rows = repos.length
      ? await db.all<Row>(
          sql`SELECT c.oid, c.message, c.author_name, c.authored_at, r.github_repo FROM git_commits c JOIN git_repos r ON r.id = c.repo_id
              WHERE (lower(r.github_repo) = ${repo.toLowerCase()} AND ${pointsAtIssue(sql`c.message`, repo, number, true)})
                 OR (lower(r.github_repo) IN (${connected}) AND lower(r.github_repo) != ${repo.toLowerCase()} AND ${pointsAtIssue(sql`c.message`, repo, number, false)})
              ORDER BY c.authored_at DESC LIMIT ${LINKED_LIST_MAX}`,
        )
      : []
    for (const r of rows) {
      const home = repos.find((x) => x.toLowerCase() === String(r.github_repo ?? '').toLowerCase()) ?? null
      if (!home) continue // a commit outside the connected repos never links (review 8)
      const hit = mentionsIn(String(r.message ?? ''), home, repos).find((m) => m.repo.toLowerCase() === repo.toLowerCase() && m.number === number)
      if (!hit) continue
      const prev = out.get(r.oid)
      out.set(r.oid, { oid: r.oid, subject: subjectOf(String(r.message ?? '')), authorName: String(r.author_name ?? ''), authoredAt: String(r.authored_at ?? ''), via: prev?.via ?? 'issue', closes: (prev?.closes ?? false) || hit.closes })
    }
  }
  return [...out.values()].sort((a, b) => b.authoredAt.localeCompare(a.authoredAt)).slice(0, LINKED_LIST_MAX)
}

/** Polled PRs whose title or body mentions the task's linked issue, optionally enriched with live pullState. */
export async function pullsWithStatusForTask(
  payload: Payload,
  taskId: number,
  opts?: { provider?: TaskProvider },
): Promise<{ pulls: TaskPull[]; waitingUntil?: string }> {
  const linked = await linkOf(payload, taskId)
  if (!linked) return { pulls: [] }
  const repos = reposOf(linked.conn).map((r) => r.fullName)
  const number = Number(linked.item.number)
  const repo = String(linked.item.repo)
  const t = sql`title`
  const b = sql`body_markdown`
  const rows = await rowReader(payload).all<{
    id: number
    repo: string
    number: number
    title: string
    state: string
    url: string
    body_markdown: string | null
    remote_updated_at: string | null
    pull_state_cache: unknown
  }>(
    sql`SELECT id, repo, number, title, state, url, body_markdown, remote_updated_at, pull_state_cache FROM remote_items
        WHERE connection_id = ${linked.conn.id} AND kind = 'pull'
          AND ((lower(repo) = ${repo.toLowerCase()} AND (${pointsAtIssue(t, repo, number, true)} OR ${pointsAtIssue(b, repo, number, true)}))
            OR (lower(repo) != ${repo.toLowerCase()} AND (${pointsAtIssue(t, repo, number, false)} OR ${pointsAtIssue(b, repo, number, false)})))
        ORDER BY number DESC LIMIT ${LINKED_LIST_MAX}`,
  )
  const out: TaskPull[] = []
  const provider = opts?.provider
  const accountId = String(linked.conn.accountId ?? '')
  let waitingUntil: string | undefined

  for (const r of rows) {
    const hit = mentionsIn(`${r.title}\n${r.body_markdown ?? ''}`, r.repo, repos).find(
      (m) => m.repo.toLowerCase() === repo.toLowerCase() && m.number === number,
    )
    if (!hit) continue
    const pull: TaskPull = { repo: r.repo, number: Number(r.number), title: r.title, state: r.state, url: r.url, closes: hit.closes }
    const cached = parsePullCache(r.pull_state_cache)

    if (provider?.pullState && accountId) {
      if (waitingUntil) {
        if (cached) {
          pull.state = cached.state
          pull.review = cached.review
          pull.checks = cached.checks
        }
        pull.waitingUntil = waitingUntil
      } else {
        const res = await provider.pullState(accountId, r.repo, Number(r.number), cached ? { etag: cached.etag, cached } : undefined)
        if ('waitingUntil' in res) {
          waitingUntil = res.waitingUntil
          if (cached) {
            pull.state = cached.state
            pull.review = cached.review
            pull.checks = cached.checks
          }
          pull.waitingUntil = res.waitingUntil
        } else if ('unavailable' in res) {
          pull.unavailable = true
        } else {
          pull.state = res.state
          pull.review = res.review
          pull.checks = res.checks
          if (!res.notModified) {
            const nextCache: PullStateCacheEntry = {
              updatedAt: res.updatedAt ?? r.remote_updated_at ?? '',
              ...(res.etag ? { etag: res.etag } : {}),
              state: res.state,
              review: res.review,
              checks: res.checks,
            }
            await payload
              .update({
                collection: COLLECTIONS.items as never,
                id: Number(r.id),
                data: { pullStateCache: nextCache } as never,
                depth: 0,
                overrideAccess: true,
              } as never)
              .catch(() => undefined)
          }
        }
      }
    }
    out.push(pull)
  }
  return { pulls: out, ...(waitingUntil ? { waitingUntil } : {}) }
}

/** Polled PRs whose title or body mentions the task's linked issue. */
export async function pullsForTask(payload: Payload, taskId: number, opts?: { provider?: TaskProvider }): Promise<TaskPull[]> {
  return (await pullsWithStatusForTask(payload, taskId, opts)).pulls
}
