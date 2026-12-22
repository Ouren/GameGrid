/**
 * Two-way issue comments sync and read-only issue history (docs/integrations/comments-sync.md).
 * Tracker-neutral: speaks only to TaskProvider / TaskWriter and Payload collections. Server only.
 *
 * Rules:
 *  - Incoming comments on linked issues become local task notes (PR comments excluded).
 *  - Unmappable or truncated remote Markdown is shown as read-only plain text; never overwritten.
 *  - Author matched via loginMap -> profile; unmatched logins stay plain text on TaskLinkComments.
 *  - Comments from other people are read-only locally; notes written under another local profile are held.
 *  - Outgoing comments are opt-in per comment (optIn: false by default) and sent via Send, up to 10 per Send.
 *  - Replies are sent as plain comments in chronological order.
 *  - Deleting a linked note asks first: local-only vs also-remote (deleteOnGithub flag, sent on next Send).
 *  - 404/410 on single-comment reconcile marks goneOnRemote: true; local note stays intact.
 *  - Issue history is read-only, capped at newest 200 events per issue, and cleared on unlink.
 */
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Payload, PayloadRequest } from 'payload'

import { hidesCharacters } from '../../github/invisibleText'
import { rowReader } from '../../lib/pagedRows'
import { EMPTY_NOTE_DOC, NOTE_LIMITS, validateNoteBody, type NoteDoc } from '../../model/noteBody'
import { chunked, inTransaction } from '../../model/tx'
import { bodyToDocSafe } from '../markdownBody'
import { docToMarkdown, normaliseMarkdown } from '../markdownOut'
import { MIRROR_BODY_MAX, ProviderError } from '../providers/types'
import type {
  RemoteCommentData,
  RemoteIssueEvent,
  TaskProvider,
  TaskWriter,
  TrackerNotSentReason,
  WriteTarget,
} from '../providers/types'
import { bodyToDoc, cleanOneLine } from '../remoteText'
import { idOf } from '../validate'
import type { CommentSendSummary, TaskCommentSyncItem, TaskHistoryEvent } from './screenTypes'

export const MAX_COMMENTS_PER_SEND = 10
export const MAX_ISSUE_HISTORY_EVENTS = 200
export const COMMENT_BODY_MAX = MIRROR_BODY_MAX

const COMMENTS_COLLECTION = 'task-link-comments'
const LINKS_COLLECTION = 'task-links'
const ITEMS_COLLECTION = 'remote-items'
const CONNECTIONS_COLLECTION = 'task-connections'

type Doc = Record<string, unknown> & { id: number }

const fold = (s: string) => s.toLowerCase()

const find = async (payload: Payload, collection: string, where: Record<string, unknown>, req?: PayloadRequest, sort?: string, limit = 0) =>
  (
    await payload.find({
      collection: collection as never,
      where: where as never,
      ...(sort ? { sort } : {}),
      limit,
      pagination: false,
      depth: 0,
      req,
      overrideAccess: true,
    } as never)
  ).docs as unknown as Doc[]

const one = async (payload: Payload, collection: string, where: Record<string, unknown>, req?: PayloadRequest) =>
  (await find(payload, collection, where, req, undefined, 1))[0] as Doc | undefined

/** Canonical SHA-256 equality key of normalised Markdown for comment bodies (always 64 hex chars). */
export function commentMarkdownKey(markdown: string): string {
  return createHash('sha256').update(normaliseMarkdown(String(markdown ?? ''))).digest('hex')
}

/** Converts a note's JSON body into Markdown. */
export function noteBodyToMarkdown(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  try {
    return docToMarkdown(validateNoteBody(body))
  } catch {
    return ''
  }
}

/** Returns true when a remote comment body cannot safely round-trip through the note editor. */
export function isRemoteCommentUnmappable(markdown: string, doc: NoteDoc | null, truncated: boolean): boolean {
  if (truncated || markdown.length > COMMENT_BODY_MAX) return true
  if (hidesCharacters(markdown)) return true
  // Raw HTML tags, Markdown images, or GFM tables cannot be authored in NoteDoc without loss.
  if (/<[a-zA-Z!/][^>]*>/.test(markdown)) return true
  if (/!\[[^\]]*\]\(/.test(markdown)) return true
  if (/^\|.+\|\s*$/m.test(markdown)) return true
  if (markdown.trim() && !doc) return true
  if (doc) {
    const out = docToMarkdown(doc)
    if (normaliseMarkdown(out) !== normaliseMarkdown(markdown)) return true
  }
  return false
}

function safeNoteBodyFromRemote(markdown: string, doc: NoteDoc | null): NoteDoc {
  if (doc) {
    try {
      return validateNoteBody(doc)
    } catch {
      // fall through to plain text
    }
  }
  const plain = bodyToDoc(markdown)
  if (plain) {
    try {
      return validateNoteBody(plain)
    } catch {
      // Single long line or huge body: chunk into valid plain-text paragraphs within NOTE_LIMITS.
    }
  }
  const trimmed = String(markdown ?? '').replace(/\r\n?/g, '\n')
  if (!trimmed.trim()) return EMPTY_NOTE_DOC
  const chunkSize = Math.min(NOTE_LIMITS.maxTextChars, 16_000)
  const content: { type: 'paragraph'; content: { type: 'text'; text: string }[] }[] = []
  for (let i = 0; i < trimmed.length && content.length < 4; i += chunkSize) {
    const piece = trimmed.slice(i, i + chunkSize)
    if (piece) content.push({ type: 'paragraph', content: [{ type: 'text', text: piece }] })
  }
  try {
    return validateNoteBody({ type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] })
  } catch {
    return EMPTY_NOTE_DOC
  }
}

interface LoginMapEntry {
  login: string
  profile: number
}

function loginMapOf(conn: Doc): LoginMapEntry[] {
  return Array.isArray(conn.loginMap) ? (conn.loginMap as LoginMapEntry[]) : []
}

async function activeLoginProfiles(payload: Payload, loginMap: LoginMapEntry[], req?: PayloadRequest): Promise<Map<string, number>> {
  const ids = [...new Set(loginMap.map((e) => Number(e.profile)).filter((n) => Number.isInteger(n) && n > 0))]
  if (!ids.length) return new Map()
  const active = new Set(
    (await find(payload, 'profiles', { and: [{ id: { in: ids } }, { deletedAt: { exists: false } }] }, req)).map((p) => p.id),
  )
  const byLogin = new Map<string, number>()
  for (const e of loginMap) {
    const pid = Number(e.profile)
    if (active.has(pid)) byLogin.set(fold(String(e.login)), pid)
  }
  return byLogin
}

/** Extracts sanitized read-only issue history events stored on a remote-items row. */
export function historyEventsOf(item: Record<string, unknown> | null | undefined): TaskHistoryEvent[] {
  if (!item || !Array.isArray(item.events)) return []
  const out: TaskHistoryEvent[] = []
  for (const raw of item.events as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const e = raw as Partial<RemoteIssueEvent>
    if (typeof e.id !== 'string' || typeof e.event !== 'string' || typeof e.at !== 'string') continue
    out.push({
      id: cleanOneLine(e.id, 100),
      event: cleanOneLine(e.event, 60),
      actor: typeof e.actor === 'string' && e.actor ? cleanOneLine(e.actor, 39) || null : null,
      at: e.at,
      detail: typeof e.detail === 'string' && e.detail ? cleanOneLine(e.detail, 250) || null : null,
    })
  }
  return out.slice(-MAX_ISSUE_HISTORY_EVENTS)
}

// ---- incoming sync ---------------------------------------------------------------------------------

interface PreparedComment {
  comment: RemoteCommentData
  doc: NoteDoc | null
  unmappable: boolean
}

async function prepareComments(comments: RemoteCommentData[], priority: 'user' | 'background' = 'background'): Promise<PreparedComment[]> {
  const out: PreparedComment[] = []
  for (const comment of comments) {
    if (comment.isPullRequest) continue
    const doc = await bodyToDocSafe(comment.bodyMarkdown, { priority })
    const unmappable = isRemoteCommentUnmappable(comment.bodyMarkdown, doc, comment.bodyTruncated)
    out.push({ comment, doc, unmappable })
    await new Promise((r) => setImmediate(r))
  }
  return out
}

/**
 * Applies incoming remote comments for one connection + repo onto linked issue tasks.
 * Pull requests and unlinked issues are ignored. Unmatched logins stay plain text on
 * TaskLinkComments (never attributed to an arbitrary local profile).
 */
export async function applyIncomingComments(
  payload: Payload,
  conn: Doc,
  repo: string,
  comments: RemoteCommentData[],
  opts: { priority?: 'user' | 'background' } = {},
): Promise<{ created: number; updated: number; conflicts: number }> {
  const filtered = comments.filter((c) => !c.isPullRequest)
  if (!filtered.length) return { created: 0, updated: 0, conflicts: 0 }

  // Find linked issues in this connection + repo.
  const issueNumbers = [...new Set(filtered.map((c) => c.issueNumber))]
  const items: Doc[] = []
  for (const part of chunked(issueNumbers, 400)) {
    items.push(
      ...(await find(payload, ITEMS_COLLECTION, {
        and: [{ connection: { equals: conn.id } }, { repo: { equals: repo } }, { kind: { equals: 'issue' } }, { number: { in: part } }],
      })),
    )
  }
  if (!items.length) return { created: 0, updated: 0, conflicts: 0 }

  const links = await find(payload, LINKS_COLLECTION, { remoteItem: { in: items.map((i) => i.id) } })
  if (!links.length) return { created: 0, updated: 0, conflicts: 0 }

  const itemById = new Map(items.map((i) => [i.id, i]))
  const linkByIssueNum = new Map<number, Doc>()
  for (const link of links) {
    const item = itemById.get(idOf(link.remoteItem) as number)
    if (item && item.kind === 'issue') linkByIssueNum.set(Number(item.number), link)
  }

  const relevant = filtered.filter((c) => linkByIssueNum.has(c.issueNumber))
  if (!relevant.length) return { created: 0, updated: 0, conflicts: 0 }

  const prepared = await prepareComments(relevant, opts.priority)
  const loginProfiles = await activeLoginProfiles(payload, loginMapOf(conn))
  let created = 0
  let updated = 0
  let conflicts = 0

  for (const { comment, doc, unmappable } of prepared) {
    const link = linkByIssueNum.get(comment.issueNumber)
    if (!link) continue
    const taskId = idOf(link.task)
    if (taskId === null) continue

    await inTransaction(payload, async (req) => {
      const liveLink = await one(payload, LINKS_COLLECTION, { id: { equals: link.id } }, req)
      if (!liveLink) return
      const existing = await one(
        payload,
        COMMENTS_COLLECTION,
        { and: [{ link: { equals: liveLink.id } }, { remoteId: { equals: comment.remoteId } }] },
        req,
      )
      const remoteKey = commentMarkdownKey(comment.bodyMarkdown)
      const safeBody = safeNoteBodyFromRemote(comment.bodyMarkdown, doc)

      if (!existing) {
        const matchedProfile = comment.author ? loginProfiles.get(fold(comment.author)) : undefined
        const note = (await payload.create({
          collection: 'notes',
          data: {
            body: safeBody,
            target: { relationTo: 'tasks', value: taskId },
            ...(matchedProfile !== undefined ? { profile: matchedProfile } : {}),
          } as never,
          req,
          depth: 0,
          overrideAccess: true,
        })) as unknown as Doc
        await payload.create({
          collection: COMMENTS_COLLECTION as never,
          data: {
            link: liveLink.id,
            note: note.id,
            remoteId: comment.remoteId,
            agreedKey: remoteKey,
            remoteAuthor: comment.author,
            remoteCreatedAt: comment.createdAt,
            remoteUpdatedAt: comment.updatedAt,
            remoteBodyMarkdown: comment.bodyMarkdown,
            remoteBodyDoc: unmappable ? null : doc,
            remoteBodyTruncated: comment.bodyTruncated,
            remoteBodyUnmappable: unmappable,
            optIn: true,
            goneOnRemote: false,
            deleteOnGithub: false,
            unsureCreate: false,
          } as never,
          req,
          depth: 0,
          overrideAccess: true,
        })
        created++
        return
      }

      // Existing tracked comment: preserve deleteOnGithub without reviving a deleted note.
      if (existing.deleteOnGithub === true) {
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: existing.id,
          data: {
            remoteAuthor: comment.author,
            remoteCreatedAt: comment.createdAt,
            remoteUpdatedAt: comment.updatedAt,
            remoteBodyMarkdown: comment.bodyMarkdown,
            remoteBodyDoc: unmappable ? null : doc,
            remoteBodyTruncated: comment.bodyTruncated,
            remoteBodyUnmappable: unmappable,
            goneOnRemote: false,
          } as never,
          req,
          depth: 0,
          overrideAccess: true,
        })
        return
      }

      const noteId = idOf(existing.note)
      const note = noteId !== null ? await one(payload, 'notes', { id: { equals: noteId } }, req) : undefined
      const agreedKey = String(existing.agreedKey ?? '')
      const localKey = note && !note.deleted ? commentMarkdownKey(noteBodyToMarkdown(note.body)) : null
      const localChanged = localKey !== null && localKey !== agreedKey
      const remoteChanged = remoteKey !== agreedKey

      let nextAgreedKey = agreedKey
      if (remoteChanged && !localChanged) {
        if (note && !note.deleted) {
          await payload.update({
            collection: 'notes',
            id: note.id,
            data: { body: safeBody } as never,
            req,
            depth: 0,
            overrideAccess: true,
          })
        }
        nextAgreedKey = remoteKey
        updated++
      } else if (remoteChanged && localChanged) {
        conflicts++
      }

      await payload.update({
        collection: COMMENTS_COLLECTION as never,
        id: existing.id,
        data: {
          agreedKey: nextAgreedKey,
          remoteAuthor: comment.author,
          remoteCreatedAt: comment.createdAt,
          remoteUpdatedAt: comment.updatedAt,
          remoteBodyMarkdown: comment.bodyMarkdown,
          remoteBodyDoc: unmappable ? null : doc,
          remoteBodyTruncated: comment.bodyTruncated,
          remoteBodyUnmappable: unmappable,
          goneOnRemote: false,
          unsureCreate: false,
        } as never,
        req,
        depth: 0,
        overrideAccess: true,
      })
    })
  }

  return { created, updated, conflicts }
}

const COMMENT_ACCOUNT_LEVEL = new Set(['unauthorized', 'not_configured', 'rate_limited', 'refused', 'store_unavailable'])

/** Runs async work over `items` with bounded concurrency, stopping new claims once `shouldStop()` is true. */
async function mapConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  const limit = Math.max(1, Math.min(concurrency, items.length))
  let next = 0
  const workers = Array.from({ length: limit }, async () => {
    while (!shouldStop()) {
      const i = next++
      if (i >= items.length) return
      await fn(items[i]!)
    }
  })
  await Promise.all(workers)
}

async function hasLinkedIssueForRepo(payload: Payload, connId: number, repo: string): Promise<boolean> {
  try {
    const rows = await rowReader(payload).all<{ ok: number }>(
      sql`SELECT 1 AS ok FROM task_links l JOIN remote_items r ON r.id = l.remote_item_id WHERE l.connection_id = ${connId} AND r.repo = ${repo} AND r.kind = 'issue' LIMIT 1`,
    )
    return rows.length > 0
  } catch {
    const items = (
      await payload.find({
        collection: ITEMS_COLLECTION as never,
        where: { and: [{ connection: { equals: connId } }, { repo: { equals: repo } }, { kind: { equals: 'issue' } }] } as never,
        select: { id: true } as never,
        limit: 0,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs as unknown as Doc[]
    if (!items.length) return false
    const links = (
      await payload.find({
        collection: LINKS_COLLECTION as never,
        where: { remoteItem: { in: items.map((i) => i.id) } } as never,
        select: { id: true } as never,
        limit: 1,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs as unknown as Doc[]
    return links.length > 0
  }
}

/**
 * Polls one repo's issue comments feed (if the repo has any linked issues) and applies updates.
 * Returns the next comments cursor so the engine can persist it alongside the repo's issue cursor.
 */
export async function syncRepoComments(
  deps: { payload: Payload; provider: TaskProvider },
  conn: Doc,
  repo: string,
  cursor: { etag?: string; since?: string },
): Promise<{ cursor: { etag?: string; since?: string }; changed: number }> {
  if (!deps.provider.comments) return { cursor, changed: 0 }
  if (!(await hasLinkedIssueForRepo(deps.payload, conn.id, repo))) return { cursor, changed: 0 }

  const page = await deps.provider.comments(String(conn.accountId), repo, cursor)
  if (page.notModified) return { cursor, changed: 0 }
  const applied = await applyIncomingComments(deps.payload, conn, repo, page.comments)
  return { cursor: page.cursor, changed: applied.created + applied.updated }
}

export const ISSUE_COMMENTS_COOLDOWN_MS = 60_000
const issueCommentsFetchedAt = new Map<string, number>()

const issueCommentFetchKey = (connId: unknown, repo: string, number: number) =>
  `${String(connId)}\0${repo.toLowerCase()}\0${number}`

/** Clears process-local per-issue comment refresh timestamps (used in tests). */
export function clearIssueCommentsCooldown(): void {
  issueCommentsFetchedAt.clear()
}

/**
 * Syncs comments for one specific linked issue (e.g. just before Send, after link/import, or on view).
 */
export async function syncIssueComments(
  deps: { payload: Payload; provider: TaskProvider },
  conn: Doc,
  repo: string,
  number: number,
  priority: 'user' | 'background' = 'user',
): Promise<{ created: number; updated: number; conflicts: number }> {
  if (!deps.provider.issueComments) return { created: 0, updated: 0, conflicts: 0 }
  const list = await deps.provider.issueComments(String(conn.accountId), repo, number)
  const applied = await applyIncomingComments(deps.payload, conn, repo, list, { priority })
  issueCommentsFetchedAt.set(issueCommentFetchKey(conn.id, repo, number), Date.now())
  return applied
}

/**
 * Refreshes an issue's comments on demand when opening a linked task, throttled by `cooldownMs` so
 * fast reloads/polls don't hammer GitHub. Failures leave the cooldown unset so the next load retries.
 */
export async function ensureIssueCommentsFresh(
  deps: { payload: Payload; provider: TaskProvider },
  conn: Doc,
  repo: string,
  number: number,
  opts: { now?: () => number; cooldownMs?: number } = {},
): Promise<{ created: number; updated: number; conflicts: number }> {
  if (!deps.provider.issueComments) return { created: 0, updated: 0, conflicts: 0 }
  const nowMs = (opts.now ?? (() => Date.now()))()
  const cooldownMs = opts.cooldownMs ?? ISSUE_COMMENTS_COOLDOWN_MS
  const key = issueCommentFetchKey(conn.id, repo, number)
  const last = issueCommentsFetchedAt.get(key)
  if (last !== undefined && nowMs - last < cooldownMs) {
    return { created: 0, updated: 0, conflicts: 0 }
  }
  const res = await syncIssueComments(deps, conn, repo, number, 'user')
  issueCommentsFetchedAt.set(key, nowMs)
  return res
}

/**
 * Reconciles tracked comments on a connection via single-comment GETs:
 * a 404 or 410 marks `goneOnRemote: true` while leaving the local note intact.
 */
export async function reconcileCommentsForConnection(
  deps: { payload: Payload; provider: TaskProvider },
  connectionId: number,
  max = 100,
): Promise<{ checked: number; gone: number }> {
  const { payload, provider } = deps
  if (!provider.comment) return { checked: 0, gone: 0 }
  const conn = await one(payload, CONNECTIONS_COLLECTION, { id: { equals: connectionId } })
  if (!conn) return { checked: 0, gone: 0 }
  const links = await find(payload, LINKS_COLLECTION, { connection: { equals: connectionId } })
  if (!links.length) return { checked: 0, gone: 0 }

  const items = await find(payload, ITEMS_COLLECTION, { id: { in: links.map((l) => idOf(l.remoteItem)) } })
  const itemById = new Map(items.map((i) => [i.id, i]))
  const linkById = new Map(links.map((l) => [l.id, l]))

  const rows = await find(payload, COMMENTS_COLLECTION, {
    and: [{ link: { in: links.map((l) => l.id) } }, { goneOnRemote: { not_equals: true } }],
  })
  const tracked = rows.filter((r) => typeof r.remoteId === 'string' && r.remoteId.length > 0).slice(0, max)
  const eligible: { row: Doc; repo: string; remoteId: string }[] = []
  for (const row of tracked) {
    const link = linkById.get(idOf(row.link) as number)
    const item = link ? itemById.get(idOf(link.remoteItem) as number) : undefined
    if (!item || item.kind !== 'issue') continue
    eligible.push({ row, repo: String(item.repo), remoteId: String(row.remoteId) })
  }

  let checked = 0
  let gone = 0
  let fatal: unknown = null

  for (const part of chunked(eligible, 5)) {
    if (fatal) break
    const fetched = await Promise.all(
      part.map(async (entry) => {
        checked++
        try {
          const got = await provider.comment!(String(conn.accountId), entry.repo, entry.remoteId)
          return { entry, got }
        } catch (e) {
          if (e instanceof ProviderError && COMMENT_ACCOUNT_LEVEL.has(e.kind)) {
            fatal ??= e
          }
          return null
        }
      }),
    )
    for (const res of fetched) {
      if (!res) continue
      if ('missing' in res.got) {
        gone++
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: res.entry.row.id,
          data: { goneOnRemote: true } as never,
          depth: 0,
          overrideAccess: true,
        })
      } else {
        await applyIncomingComments(payload, conn, res.entry.repo, [res.got.comment])
      }
    }
    if (fatal) throw fatal
  }
  return { checked, gone }
}

/**
 * Polls read-only issue history for linked issues of a connection, capped at newest 200 events
 * per issue. When `opts.changedItemIds` is provided, only changed issues plus a bounded backfill
 * of issues without history are fetched (making 0 HTTP requests on steady-state 304 passes).
 * Never fails the sync pass.
 */
export const STALE_EVENTS_ETAG_PREFIX = 'stale:'

/** Marks a cached issue history ETag as stale so bounded backfill retries it on later 304 passes. */
export function markEventsEtagStale(etag: unknown, hasEvents: boolean): string | undefined {
  const raw = typeof etag === 'string' ? etag : ''
  if (raw.startsWith(STALE_EVENTS_ETAG_PREFIX)) return undefined
  if (!raw && !hasEvents) return undefined
  return `${STALE_EVENTS_ETAG_PREFIX}${raw}`
}

function isHistoryStaleOrMissing(item: Doc): boolean {
  const etag = typeof item.eventsEtag === 'string' ? item.eventsEtag : ''
  if (etag.startsWith(STALE_EVENTS_ETAG_PREFIX)) return true
  return !etag && !Array.isArray(item.events)
}

export async function syncIssueHistoryForConnection(
  deps: { payload: Payload; provider: TaskProvider },
  connectionId: number,
  max = 50,
  opts?: { changedItemIds?: ReadonlySet<number>; backfillMax?: number; concurrency?: number },
): Promise<{ updated: number }> {
  const { payload, provider } = deps
  if (!provider.history) return { updated: 0 }
  const conn = await one(payload, CONNECTIONS_COLLECTION, { id: { equals: connectionId } })
  if (!conn) return { updated: 0 }
  const links = (
    await payload.find({
      collection: LINKS_COLLECTION as never,
      where: { connection: { equals: connectionId } } as never,
      select: { remoteItem: true } as never,
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as unknown as Doc[]
  if (!links.length) return { updated: 0 }
  const rawItems = (
    await payload.find({
      collection: ITEMS_COLLECTION as never,
      where: {
        and: [{ id: { in: links.map((l) => idOf(l.remoteItem)) } }, { kind: { equals: 'issue' } }, { missing: { not_equals: true } }],
      } as never,
      select: { id: true, repo: true, number: true, eventsEtag: true, events: true } as never,
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as unknown as Doc[]

  let items: Doc[]
  if (opts?.changedItemIds) {
    const changed = rawItems.filter((i) => opts.changedItemIds!.has(i.id))
    const backfillCap = opts.backfillMax ?? 15
    const missingHistory = backfillCap > 0
      ? rawItems.filter((i) => !opts.changedItemIds!.has(i.id) && isHistoryStaleOrMissing(i)).slice(0, backfillCap)
      : []
    items = [...changed, ...missingHistory].slice(0, max)
  } else {
    items = rawItems.slice(0, max)
  }
  if (!items.length) return { updated: 0 }

  let updated = 0
  let stop = false
  await mapConcurrent(
    items,
    opts?.concurrency ?? 4,
    async (item) => {
      try {
        const rawEtag = typeof item.eventsEtag === 'string' ? item.eventsEtag : ''
        const wasStale = rawEtag.startsWith(STALE_EVENTS_ETAG_PREFIX)
        const cleanEtag = wasStale ? rawEtag.slice(STALE_EVENTS_ETAG_PREFIX.length) : rawEtag
        const res = await provider.history!(String(conn.accountId), String(item.repo), Number(item.number), {
          etag: cleanEtag || undefined,
        })
        if (res.notModified) {
          const nextEtag = (res.etag ?? cleanEtag) || null
          if (wasStale || (res.etag && res.etag !== cleanEtag)) {
            await payload.update({
              collection: ITEMS_COLLECTION as never,
              id: item.id,
              data: { eventsEtag: nextEtag } as never,
              depth: 0,
              overrideAccess: true,
            })
          }
          return
        }
        await payload.update({
          collection: ITEMS_COLLECTION as never,
          id: item.id,
          data: {
            events: res.events.slice(-MAX_ISSUE_HISTORY_EVENTS),
            eventsEtag: res.etag ?? null,
          } as never,
          depth: 0,
          overrideAccess: true,
        })
        updated++
      } catch (e) {
        if (e instanceof ProviderError && COMMENT_ACCOUNT_LEVEL.has(e.kind)) stop = true
        // History is best-effort read-only cache; never break sync.
      }
    },
    () => stop,
  )
  return { updated }
}

// ---- planning & view -------------------------------------------------------------------------------

interface PlannedCommentAction {
  kind: 'create' | 'update' | 'delete'
  row: Doc
  note: Doc | null
  body: string
  expectedBody: string
  sortKey: string
}

export interface CommentSyncPlan {
  items: TaskCommentSyncItem[]
  sendable: PlannedCommentAction[]
  pendingCount: number
  heldCount: number
}

/**
 * Computes per-note comment sync state and the exact chronological Send queue (capped at 10)
 * for one linked task.
 */
export async function planCommentsForTask(
  payload: Payload,
  conn: Doc,
  link: Doc,
  taskId: number,
  opts: { signedInLogin?: string | null; actingProfileId?: number | null } = {},
): Promise<CommentSyncPlan> {
  const [notes, rows, loginProfiles] = await Promise.all([
    find(
      payload,
      'notes',
      { and: [{ 'target.relationTo': { equals: 'tasks' } }, { 'target.value': { equals: taskId } }] },
      undefined,
      'createdAt',
    ),
    find(payload, COMMENTS_COLLECTION, { link: { equals: link.id } }, undefined, 'createdAt'),
    activeLoginProfiles(payload, loginMapOf(conn)),
  ])

  const signedInLogin = typeof opts.signedInLogin === 'string' && opts.signedInLogin.trim() ? opts.signedInLogin.trim() : null
  const signedInProfileId = signedInLogin ? (loginProfiles.get(fold(signedInLogin)) ?? null) : null
  const actingProfileId = opts.actingProfileId ?? null

  const rowByNoteId = new Map<number, Doc>()
  const orphanDeleteRows: Doc[] = []
  for (const r of rows) {
    const nid = idOf(r.note)
    if (nid !== null) rowByNoteId.set(nid, r)
    else if (r.deleteOnGithub === true && r.remoteId && r.goneOnRemote !== true) orphanDeleteRows.push(r)
  }

  const noteSortKey = (n: Doc) => `${String(n.createdAt ?? '')}:${String(n.id).padStart(12, '0')}`
  const rowSortKey = (r: Doc) => `${String(r.remoteCreatedAt ?? r.createdAt ?? '')}:${String(r.id).padStart(12, '0')}`

  const items: TaskCommentSyncItem[] = []
  const candidates: { index: number; action: PlannedCommentAction }[] = []

  const isOtherLocalProfile = (note: Doc): boolean => {
    const noteProfile = idOf(note.profile)
    if (noteProfile === null) return false
    if (signedInProfileId !== null && noteProfile !== signedInProfileId) return true
    if (actingProfileId !== null && noteProfile !== actingProfileId) return true
    return false
  }

  const isOtherRemoteAuthor = (row: Doc): boolean => {
    const author = typeof row.remoteAuthor === 'string' ? row.remoteAuthor.trim() : ''
    if (!author) return true // ghost/deleted author on remote cannot be edited
    if (!signedInLogin) return false
    return fold(author) !== fold(signedInLogin)
  }

  // Sort notes chronologically so replies follow their parent / creation order as plain comments.
  const sortedNotes = [...notes].sort((a, b) => noteSortKey(a).localeCompare(noteSortKey(b)))

  for (const note of sortedNotes) {
    const row = rowByNoteId.get(note.id)
    if (!row) {
      // Purely local note (not opted in).
      if (note.deleted === true) continue
      items.push({
        noteId: note.id,
        remoteId: null,
        state: 'local',
        optIn: false,
        remoteAuthor: null,
        matchedProfileId: idOf(note.profile),
        remoteCreatedAt: null,
        remoteUpdatedAt: null,
        readOnly: false,
      })
      continue
    }

    const remoteId = typeof row.remoteId === 'string' && row.remoteId ? row.remoteId : null
    const remoteAuthor = typeof row.remoteAuthor === 'string' && row.remoteAuthor ? row.remoteAuthor : null
    const matchedProfileId = remoteAuthor ? (loginProfiles.get(fold(remoteAuthor)) ?? null) : idOf(note.profile)
    const remoteCreatedAt = typeof row.remoteCreatedAt === 'string' ? row.remoteCreatedAt : null
    const remoteUpdatedAt = typeof row.remoteUpdatedAt === 'string' ? row.remoteUpdatedAt : null
    const remoteBody = typeof row.remoteBodyMarkdown === 'string' ? row.remoteBodyMarkdown : ''
    const gone = row.goneOnRemote === true
    const delRemote = row.deleteOnGithub === true
    const unsure = row.unsureCreate === true
    const truncated = row.remoteBodyTruncated === true
    const unmappable = row.remoteBodyUnmappable === true

    const base: Omit<TaskCommentSyncItem, 'state' | 'readOnly'> = {
      noteId: note.id,
      remoteId,
      optIn: row.optIn === true || remoteId !== null,
      remoteAuthor,
      matchedProfileId,
      remoteCreatedAt,
      remoteUpdatedAt,
    }

    // 1. Marked gone on remote (404/410)
    if (gone) {
      items.push({ ...base, state: 'gone-on-remote', readOnly: false, goneOnRemote: true })
      continue
    }

    // 2. Queued delete on remote (note tombstoned because it had replies)
    if (delRemote && remoteId) {
      if (isOtherRemoteAuthor(row)) {
        items.push({ ...base, state: 'held', readOnly: true, heldWhy: 'other-author', deleteOnRemote: true })
      } else {
        const idx = items.length
        items.push({ ...base, state: 'unsent-delete', readOnly: true, deleteOnRemote: true })
        candidates.push({
          index: idx,
          action: { kind: 'delete', row, note, body: '', expectedBody: remoteBody, sortKey: noteSortKey(note) },
        })
      }
      continue
    }

    // 3. Unsure create (never auto-resent until user resolves)
    if (!remoteId && unsure) {
      items.push({ ...base, state: 'unsure-create', readOnly: false, unsureCreate: true })
      continue
    }

    // 4. Not yet created on remote (opted-in local note)
    if (!remoteId) {
      if (note.deleted === true || row.optIn !== true) {
        if (note.deleted !== true) items.push({ ...base, state: 'local', optIn: false, readOnly: false })
        continue
      }
      const md = noteBodyToMarkdown(note.body)
      if (isOtherLocalProfile(note)) {
        items.push({ ...base, state: 'held', readOnly: false, heldWhy: 'other-author' })
      } else if (md.length > COMMENT_BODY_MAX) {
        items.push({ ...base, state: 'held', readOnly: false, heldWhy: 'too-long' })
      } else if (!md.trim()) {
        items.push({ ...base, state: 'held', readOnly: false, heldWhy: 'cannot-send' })
      } else {
        const idx = items.length
        items.push({ ...base, state: 'unsent-create', readOnly: false })
        candidates.push({
          index: idx,
          action: { kind: 'create', row, note, body: md, expectedBody: '', sortKey: noteSortKey(note) },
        })
      }
      continue
    }

    // 5. Linked remote comment: check read-only guards first.
    if (isOtherRemoteAuthor(row)) {
      items.push({
        ...base,
        state: 'read-only',
        readOnly: true,
        heldWhy: 'other-author',
        ...(unmappable || truncated ? { remoteBodyText: remoteBody } : {}),
      })
      continue
    }
    if (truncated) {
      items.push({ ...base, state: 'read-only', readOnly: true, heldWhy: 'truncated', remoteBodyText: remoteBody })
      continue
    }
    if (unmappable) {
      items.push({ ...base, state: 'read-only', readOnly: true, heldWhy: 'unmappable', remoteBodyText: remoteBody })
      continue
    }

    // 6. Editable linked comment: compare local vs agreed vs remote.
    if (note.deleted === true) {
      // Tombstoned locally without deleteOnGithub -> keep as local tombstone (not sent).
      items.push({ ...base, state: 'in-step', readOnly: true })
      continue
    }

    const md = noteBodyToMarkdown(note.body)
    const agreedKey = String(row.agreedKey ?? '')
    const localKey = commentMarkdownKey(md)
    const remoteKey = commentMarkdownKey(remoteBody)
    const localChanged = localKey !== agreedKey
    const remoteChanged = remoteKey !== agreedKey

    if (localChanged && remoteChanged) {
      items.push({ ...base, state: 'conflict', readOnly: false, remoteBodyText: remoteBody })
      continue
    }

    if (localChanged) {
      if (isOtherLocalProfile(note)) {
        items.push({ ...base, state: 'held', readOnly: false, heldWhy: 'other-author' })
      } else if (md.length > COMMENT_BODY_MAX) {
        items.push({ ...base, state: 'held', readOnly: false, heldWhy: 'too-long' })
      } else if (!md.trim()) {
        items.push({ ...base, state: 'held', readOnly: false, heldWhy: 'cannot-send' })
      } else {
        const idx = items.length
        items.push({ ...base, state: 'unsent-edit', readOnly: false })
        candidates.push({
          index: idx,
          action: { kind: 'update', row, note, body: md, expectedBody: remoteBody, sortKey: noteSortKey(note) },
        })
      }
      continue
    }

    items.push({ ...base, state: 'in-step', readOnly: false })
  }

  // Hard-deleted notes that are still queued for remote deletion (note_id SET NULL).
  for (const row of orphanDeleteRows.sort((a, b) => rowSortKey(a).localeCompare(rowSortKey(b)))) {
    const remoteAuthor = typeof row.remoteAuthor === 'string' && row.remoteAuthor ? row.remoteAuthor : null
    const remoteBody = typeof row.remoteBodyMarkdown === 'string' ? row.remoteBodyMarkdown : ''
    const base: Omit<TaskCommentSyncItem, 'state' | 'readOnly'> = {
      noteId: null,
      remoteId: String(row.remoteId),
      optIn: true,
      remoteAuthor,
      matchedProfileId: remoteAuthor ? (loginProfiles.get(fold(remoteAuthor)) ?? null) : null,
      remoteCreatedAt: typeof row.remoteCreatedAt === 'string' ? row.remoteCreatedAt : null,
      remoteUpdatedAt: typeof row.remoteUpdatedAt === 'string' ? row.remoteUpdatedAt : null,
      deleteOnRemote: true,
    }
    if (isOtherRemoteAuthor(row)) {
      items.push({ ...base, state: 'held', readOnly: true, heldWhy: 'other-author' })
    } else {
      const idx = items.length
      items.push({ ...base, state: 'unsent-delete', readOnly: true })
      candidates.push({
        index: idx,
        action: { kind: 'delete', row, note: null, body: '', expectedBody: remoteBody, sortKey: rowSortKey(row) },
      })
    }
  }

  // Enforce chronological order and MAX_COMMENTS_PER_SEND = 10 cap.
  candidates.sort((a, b) => a.action.sortKey.localeCompare(b.action.sortKey))
  const sendable: PlannedCommentAction[] = []
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!
    if (i < MAX_COMMENTS_PER_SEND) {
      sendable.push(c.action)
    } else {
      items[c.index] = { ...items[c.index]!, state: 'held', heldWhy: 'over-send-cap' }
    }
  }

  const heldCount = items.filter((it) => it.state === 'held').length
  return { items, sendable, pendingCount: sendable.length, heldCount }
}

// ---- outgoing send ---------------------------------------------------------------------------------

const STOP_BATCH_REASONS: ReadonlySet<TrackerNotSentReason> = new Set([
  'cancelled',
  'offline',
  'signed-out',
  'stopped',
  'no-grant',
  'rate-limited',
  'cooling-down',
  'locked',
  'expired',
  'busy',
  'no-input',
])

/**
 * Sends up to MAX_COMMENTS_PER_SEND (10) pending comment operations for a linked task, in
 * chronological order, each confirmed in Electron main's window through TaskWriter.
 */
export async function sendCommentsForTask(
  deps: { payload: Payload; writer: TaskWriter },
  conn: Doc,
  link: Doc,
  target: WriteTarget,
  taskId: number,
  opts: { signedInLogin?: string | null; actingProfileId?: number | null } = {},
): Promise<CommentSendSummary> {
  const { payload, writer } = deps
  const plan = await planCommentsForTask(payload, conn, link, taskId, opts)
  const summary: CommentSendSummary = {
    created: 0,
    updated: 0,
    deleted: 0,
    conflicts: 0,
    unsure: 0,
    held: plan.heldCount,
  }
  if (!plan.sendable.length) return summary

  for (const action of plan.sendable) {
    if (action.kind === 'create') {
      if (!writer.createComment) {
        summary.held++
        continue
      }
      const outcome = await writer.createComment(target, action.body)
      if (outcome.kind === 'saved') {
        const remoteBody = outcome.body ?? action.body
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: action.row.id,
          data: {
            remoteId: outcome.commentId || null,
            agreedKey: commentMarkdownKey(remoteBody),
            remoteAuthor: outcome.author ?? opts.signedInLogin ?? '',
            remoteCreatedAt: outcome.createdAt ?? new Date().toISOString(),
            remoteUpdatedAt: outcome.updatedAt ?? new Date().toISOString(),
            remoteBodyMarkdown: remoteBody,
            remoteBodyDoc: action.note?.body ?? null,
            remoteBodyTruncated: false,
            remoteBodyUnmappable: false,
            optIn: true,
            goneOnRemote: false,
            unsureCreate: false,
          } as never,
          depth: 0,
          overrideAccess: true,
        })
        summary.created++
      } else if (outcome.kind === 'unknown') {
        // Never auto-resend an uncertain create: mark unsureCreate so the user can check and decide.
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: action.row.id,
          data: { unsureCreate: true } as never,
          depth: 0,
          overrideAccess: true,
        })
        summary.unsure++
      } else if (outcome.kind === 'not_sent') {
        if (STOP_BATCH_REASONS.has(outcome.reason)) {
          summary.stoppedReason = outcome.reason
          if (outcome.retryAt) summary.retryAt = outcome.retryAt
          break
        }
        summary.held++
      }
    } else if (action.kind === 'update') {
      if (!writer.updateComment || !action.row.remoteId) {
        summary.held++
        continue
      }
      const outcome = await writer.updateComment(target, String(action.row.remoteId), action.body, action.expectedBody)
      if (outcome.kind === 'saved') {
        const remoteBody = outcome.body ?? action.body
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: action.row.id,
          data: {
            agreedKey: commentMarkdownKey(remoteBody),
            remoteUpdatedAt: outcome.updatedAt ?? new Date().toISOString(),
            remoteBodyMarkdown: remoteBody,
            remoteBodyDoc: action.note?.body ?? null,
            remoteBodyTruncated: false,
            remoteBodyUnmappable: false,
            goneOnRemote: false,
          } as never,
          depth: 0,
          overrideAccess: true,
        })
        summary.updated++
      } else if (outcome.kind === 'conflict') {
        const doc = await bodyToDocSafe(outcome.currentBody, { priority: 'user' })
        const unmappable = isRemoteCommentUnmappable(outcome.currentBody, doc, outcome.currentBody.length > COMMENT_BODY_MAX)
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: action.row.id,
          data: {
            remoteBodyMarkdown: outcome.currentBody.slice(0, COMMENT_BODY_MAX),
            remoteBodyDoc: unmappable ? null : doc,
            remoteBodyTruncated: outcome.currentBody.length > COMMENT_BODY_MAX,
            remoteBodyUnmappable: unmappable,
          } as never,
          depth: 0,
          overrideAccess: true,
        })
        summary.conflicts++
      } else if (outcome.kind === 'unknown') {
        if (outcome.currentBody !== undefined) {
          await payload.update({
            collection: COMMENTS_COLLECTION as never,
            id: action.row.id,
            data: { remoteBodyMarkdown: outcome.currentBody.slice(0, COMMENT_BODY_MAX) } as never,
            depth: 0,
            overrideAccess: true,
          })
        }
        summary.unsure++
      } else if (outcome.kind === 'not_sent') {
        if (outcome.reason === 'not-found') {
          await payload.update({
            collection: COMMENTS_COLLECTION as never,
            id: action.row.id,
            data: { goneOnRemote: true } as never,
            depth: 0,
            overrideAccess: true,
          })
        } else if (STOP_BATCH_REASONS.has(outcome.reason)) {
          summary.stoppedReason = outcome.reason
          if (outcome.retryAt) summary.retryAt = outcome.retryAt
          break
        } else {
          summary.held++
        }
      }
    } else if (action.kind === 'delete') {
      if (!writer.deleteComment || !action.row.remoteId) {
        summary.held++
        continue
      }
      const outcome = await writer.deleteComment(target, String(action.row.remoteId), action.expectedBody)
      if (outcome.kind === 'saved') {
        await payload.delete({
          collection: COMMENTS_COLLECTION as never,
          id: action.row.id,
          depth: 0,
          overrideAccess: true,
        })
        summary.deleted++
      } else if (outcome.kind === 'conflict') {
        const doc = await bodyToDocSafe(outcome.currentBody, { priority: 'user' })
        const unmappable = isRemoteCommentUnmappable(outcome.currentBody, doc, outcome.currentBody.length > COMMENT_BODY_MAX)
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: action.row.id,
          data: {
            remoteBodyMarkdown: outcome.currentBody.slice(0, COMMENT_BODY_MAX),
            remoteBodyDoc: unmappable ? null : doc,
            remoteBodyTruncated: outcome.currentBody.length > COMMENT_BODY_MAX,
            remoteBodyUnmappable: unmappable,
          } as never,
          depth: 0,
          overrideAccess: true,
        })
        summary.conflicts++
      } else if (outcome.kind === 'unknown') {
        summary.unsure++
      } else if (outcome.kind === 'not_sent') {
        if (outcome.reason === 'not-found') {
          // Already deleted on the tracker: clean up the pending delete row.
          await payload.delete({
            collection: COMMENTS_COLLECTION as never,
            id: action.row.id,
            depth: 0,
            overrideAccess: true,
          })
          summary.deleted++
        } else if (STOP_BATCH_REASONS.has(outcome.reason)) {
          summary.stoppedReason = outcome.reason
          if (outcome.retryAt) summary.retryAt = outcome.retryAt
          break
        } else {
          summary.held++
        }
      }
    }
  }

  return summary
}

// ---- user actions (opt-in, delete choice, conflict & unsure resolution) -----------------------------

async function verifyTaskNote(payload: Payload, taskId: number, noteId: number, req?: PayloadRequest): Promise<{ link: Doc; note: Doc } | null> {
  const link = await one(payload, LINKS_COLLECTION, { task: { equals: taskId } }, req)
  if (!link) return null
  const note = await one(payload, 'notes', { id: { equals: noteId } }, req)
  if (!note) return null
  const t = note.target as { relationTo?: string; value?: unknown } | null | undefined
  if (!t || t.relationTo !== 'tasks' || idOf(t.value) !== taskId) return null
  return { link, note }
}

/**
 * Sets explicit per-comment opt-in to send a local note to the linked issue.
 * Already-synced comments cannot be opted out (only deleted locally or remotely).
 */
export async function setCommentOptIn(
  payload: Payload,
  taskId: number,
  noteId: number,
  optIn: boolean,
): Promise<{ ok: true; optIn: boolean } | { ok: false; why: 'not-found' | 'already-synced' | 'deleted' }> {
  return inTransaction(payload, async (req) => {
    const found = await verifyTaskNote(payload, taskId, noteId, req)
    if (!found) return { ok: false as const, why: 'not-found' as const }
    if (found.note.deleted === true) return { ok: false as const, why: 'deleted' as const }
    const existing = await one(
      payload,
      COMMENTS_COLLECTION,
      { and: [{ link: { equals: found.link.id } }, { note: { equals: noteId } }] },
      req,
    )
    if (!optIn) {
      if (existing?.remoteId) return { ok: false as const, why: 'already-synced' as const }
      if (existing) {
        await payload.delete({ collection: COMMENTS_COLLECTION as never, id: existing.id, req, depth: 0, overrideAccess: true })
      }
      return { ok: true as const, optIn: false }
    }
    if (existing) {
      await payload.update({
        collection: COMMENTS_COLLECTION as never,
        id: existing.id,
        data: { optIn: true } as never,
        req,
        depth: 0,
        overrideAccess: true,
      })
    } else {
      await payload.create({
        collection: COMMENTS_COLLECTION as never,
        data: {
          link: found.link.id,
          note: noteId,
          optIn: true,
          goneOnRemote: false,
          deleteOnGithub: false,
          unsureCreate: false,
        } as never,
        req,
        depth: 0,
        overrideAccess: true,
      })
    }
    return { ok: true as const, optIn: true }
  })
}

/**
 * Deletes a linked task's note with the user's explicit choice:
 *  - 'local-only': removes any TaskLinkComments row and deletes/tombstones the local note (remote untouched).
 *  - 'also-remote': marks deleteOnGithub: true on TaskLinkComments (if remoteId exists) so the next Send
 *    deletes the comment on the tracker, then deletes/tombstones the local note.
 */
export async function deleteLinkedComment(
  payload: Payload,
  taskId: number,
  noteId: number,
  choice: 'local-only' | 'also-remote',
): Promise<{ ok: true; tombstoned: boolean; deleteOnRemote: boolean } | { ok: false; why: 'not-found' }> {
  return inTransaction(payload, async (req) => {
    const found = await verifyTaskNote(payload, taskId, noteId, req)
    if (!found) return { ok: false as const, why: 'not-found' as const }
    const existing = await one(
      payload,
      COMMENTS_COLLECTION,
      { and: [{ link: { equals: found.link.id } }, { note: { equals: noteId } }] },
      req,
    )
    const replies = await payload.count({ collection: 'notes', where: { parent: { equals: noteId } }, req })
    const hasReplies = replies.totalDocs > 0
    let deleteOnRemote = false

    if (existing) {
      if (choice === 'also-remote' && existing.remoteId && existing.goneOnRemote !== true) {
        await payload.update({
          collection: COMMENTS_COLLECTION as never,
          id: existing.id,
          data: { deleteOnGithub: true } as never,
          req,
          depth: 0,
          overrideAccess: true,
        })
        deleteOnRemote = true
      } else {
        await payload.delete({ collection: COMMENTS_COLLECTION as never, id: existing.id, req, depth: 0, overrideAccess: true })
      }
    }

    if (hasReplies) {
      await payload.update({
        collection: 'notes',
        id: noteId,
        data: { deleted: true, body: EMPTY_NOTE_DOC } as never,
        req,
        depth: 0,
        overrideAccess: true,
      })
    } else {
      await payload.delete({
        collection: 'notes',
        id: noteId,
        req,
        depth: 0,
        overrideAccess: true,
      })
    }

    return { ok: true as const, tombstoned: hasReplies, deleteOnRemote }
  })
}

/**
 * Resolves a comment edit conflict ('mine' | 'theirs') or an uncertain create ('retry' | 'already-sent').
 */
export async function resolveCommentChoice(
  payload: Payload,
  taskId: number,
  noteId: number,
  choice: 'mine' | 'theirs' | 'retry' | 'already-sent',
  opts: { remoteId?: string } = {},
): Promise<{ ok: true } | { ok: false; why: 'not-found' | 'invalid-state' }> {
  return inTransaction(payload, async (req) => {
    const found = await verifyTaskNote(payload, taskId, noteId, req)
    if (!found) return { ok: false as const, why: 'not-found' as const }
    const existing = await one(
      payload,
      COMMENTS_COLLECTION,
      { and: [{ link: { equals: found.link.id } }, { note: { equals: noteId } }] },
      req,
    )
    if (!existing) return { ok: false as const, why: 'not-found' as const }

    if (choice === 'retry') {
      if (existing.unsureCreate !== true) return { ok: false as const, why: 'invalid-state' as const }
      await payload.update({
        collection: COMMENTS_COLLECTION as never,
        id: existing.id,
        data: { unsureCreate: false } as never,
        req,
        depth: 0,
        overrideAccess: true,
      })
      return { ok: true as const }
    }

    if (choice === 'already-sent') {
      if (existing.unsureCreate !== true) return { ok: false as const, why: 'invalid-state' as const }
      const localMd = noteBodyToMarkdown(found.note.body)
      await payload.update({
        collection: COMMENTS_COLLECTION as never,
        id: existing.id,
        data: {
          unsureCreate: false,
          ...(opts.remoteId ? { remoteId: opts.remoteId, agreedKey: commentMarkdownKey(localMd), remoteBodyMarkdown: localMd } : { optIn: false }),
        } as never,
        req,
        depth: 0,
        overrideAccess: true,
      })
      return { ok: true as const }
    }

    if (!existing.remoteId) return { ok: false as const, why: 'invalid-state' as const }
    const remoteBody = typeof existing.remoteBodyMarkdown === 'string' ? existing.remoteBodyMarkdown : ''
    const remoteKey = commentMarkdownKey(remoteBody)

    if (choice === 'mine') {
      // Advance agreedKey to the remote body so the local edit becomes cleanly unsent for the next Send.
      await payload.update({
        collection: COMMENTS_COLLECTION as never,
        id: existing.id,
        data: { agreedKey: remoteKey } as never,
        req,
        depth: 0,
        overrideAccess: true,
      })
      return { ok: true as const }
    }

    // 'theirs': overwrite local note with remote body and advance agreedKey.
    const doc = existing.remoteBodyDoc && typeof existing.remoteBodyDoc === 'object' ? (existing.remoteBodyDoc as NoteDoc) : null
    const safeBody = safeNoteBodyFromRemote(remoteBody, doc)
    await payload.update({
      collection: 'notes',
      id: found.note.id,
      data: { body: safeBody } as never,
      req,
      depth: 0,
      overrideAccess: true,
    })
    await payload.update({
      collection: COMMENTS_COLLECTION as never,
      id: existing.id,
      data: { agreedKey: remoteKey } as never,
      req,
      depth: 0,
      overrideAccess: true,
    })
    return { ok: true as const }
  })
}
