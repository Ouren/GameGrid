/**
 * Pure, tracker-neutral view helpers for two-way task comment sync and read-only tracker issue history
 * (docs/integrations/comments-sync.md). Client- and Node-safe; renders nothing as HTML.
 */
import type { ChangeEntry } from '@/components/app/taskDetailView'
import type {
  CommentHeldWhy,
  CommentSendSummary,
  TaskCommentSyncItem,
  TaskHistoryEvent,
} from '@/tasks/sync/screenTypes'

export type CommentChipTone = 'ok' | 'info' | 'warn' | 'bad' | 'muted'

export interface CommentSyncBadgeView {
  tone: CommentChipTone
  glyph: string
  label: string
  detail?: string
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Human-readable reason why an opted-in or remote comment is held back or read-only. */
export function commentHeldReason(why: CommentHeldWhy | undefined, trackerName: string): string {
  switch (why) {
    case 'too-long':
      return `Over ${trackerName}’s 65,536-character comment limit.`
    case 'other-author':
      return `Written under another profile not matched to the signed-in ${trackerName} account.`
    case 'over-send-cap':
      return 'More than 10 comment changes are waiting; this one goes in the next Send.'
    case 'unmappable':
      return 'Contains formatting GameGrid would lose; kept local.'
    case 'truncated':
      return 'Too long to edit safely here (>65,536 characters).'
    case 'cannot-send':
    default:
      return 'Cannot be sent with an empty or unsupported body.'
  }
}

/** Badge label, non-colour glyph, and optional detail sentence for a linked task comment's sync state. */
export function commentBadgeOf(item: TaskCommentSyncItem, trackerName: string): CommentSyncBadgeView | null {
  switch (item.state) {
    case 'local':
      return null
    case 'in-step':
      return { tone: 'ok', glyph: '●', label: `Synced with ${trackerName}` }
    case 'unsent-create':
    case 'unsent-edit':
      return { tone: 'info', glyph: '↑', label: 'Unsent · goes with next Send' }
    case 'unsent-delete':
      return { tone: 'warn', glyph: '▲', label: `Delete queued for ${trackerName} on next Send` }
    case 'gone-on-remote':
      return {
        tone: 'warn',
        glyph: '▲',
        label: `Deleted on ${trackerName}`,
        detail: 'Local text is kept here until you delete it.',
      }
    case 'conflict':
      return { tone: 'bad', glyph: '!', label: `Conflict with ${trackerName}` }
    case 'unsure-create':
      return { tone: 'warn', glyph: '▲', label: `May already be on ${trackerName}` }
    case 'held':
      return {
        tone: 'warn',
        glyph: '▲',
        label: 'Not sent',
        detail: commentHeldReason(item.heldWhy, trackerName),
      }
    case 'read-only': {
      const detail =
        item.heldWhy === 'truncated'
          ? 'Too long to edit here (>65,536 characters); shown as plain text.'
          : item.heldWhy === 'unmappable'
            ? 'Contains formatting GameGrid would lose; shown as plain text.'
            : undefined
      return {
        tone: item.heldWhy === 'truncated' ? 'warn' : 'muted',
        glyph: item.heldWhy === 'truncated' ? '▲' : '●',
        label: `From ${trackerName} · read-only`,
        ...(detail ? { detail } : {}),
      }
    }
  }
}

/**
 * Author label for a note on a linked task:
 *  - Remote comment matched via loginMap -> "<profileName> (@<remoteAuthor>)"
 *  - Remote comment not matched -> "@<remoteAuthor>" (plain text; never attributed to an arbitrary profile)
 *  - Local note -> local authorName
 */
export function commentAuthorLabel(
  note: { authorId: number | null; authorName: string },
  item: TaskCommentSyncItem | undefined,
  profiles: readonly { id: number; name: string }[] = [],
): string {
  if (item?.remoteAuthor) {
    if (item.matchedProfileId !== null) {
      const matched =
        profiles.find((p) => p.id === item.matchedProfileId)?.name ??
        (note.authorId === item.matchedProfileId ? note.authorName : null)
      if (matched) return `${matched} (@${item.remoteAuthor})`
    }
    return `@${item.remoteAuthor}`
  }
  if (item?.remoteId && !item.remoteAuthor && note.authorId === null) {
    return 'Former user'
  }
  return note.authorName
}

const MENTION_RE = /(^|[^\w`@])(@[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\/[A-Za-z0-9._-]+)?)/g

/** Escapes `@mentions` in quoted plain text with inline backticks so quoting never triggers tracker notifications. */
export function escapeQuotedMentions(text: string): string {
  return String(text ?? '').replace(MENTION_RE, (_all, prefix: string, mention: string) => `${prefix}\`${mention}\``)
}

/** Extracts plain text from a ProseMirror NoteDoc (or string) for safe quoting. */
export function notePlainText(doc: unknown): string {
  if (typeof doc === 'string') return doc
  if (!doc || typeof doc !== 'object') return ''
  const blocks: string[] = []
  const walkInline = (node: unknown): string => {
    if (!node || typeof node !== 'object') return ''
    const n = node as { type?: string; text?: string; content?: unknown[] }
    if (n.type === 'text') return typeof n.text === 'string' ? n.text : ''
    if (n.type === 'hardBreak') return '\n'
    if (Array.isArray(n.content)) return n.content.map(walkInline).join('')
    return ''
  }
  const root = doc as { content?: unknown[] }
  if (Array.isArray(root.content)) {
    for (const child of root.content) {
      const line = walkInline(child).trim()
      if (line) blocks.push(line)
    }
  }
  return blocks.join('\n')
}

function inlineSegmentsWithEscapedMentions(line: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const tokenRe = /(^|[^\w`@])(@[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\/[A-Za-z0-9._-]+)?)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(line)) !== null) {
    const prefix = m[1] ?? ''
    const mention = m[2] ?? ''
    const beforeEnd = m.index + prefix.length
    if (beforeEnd > last) {
      out.push({ type: 'text', text: line.slice(last, beforeEnd) })
    }
    out.push({ type: 'text', text: mention, marks: [{ type: 'code' }] })
    last = beforeEnd + mention.length
  }
  if (last < line.length) {
    out.push({ type: 'text', text: line.slice(last) })
  }
  return out
}

/**
 * Builds a valid ProseMirror NoteDoc quoting `source` inside a blockquote, with every `@mention`
 * turned into an inline `code` mark (no invisible characters, no accidental notifications) followed
 * by an empty paragraph ready for the user's reply.
 */
export function buildQuotedReplyDoc(source: unknown): Record<string, unknown> {
  const raw = notePlainText(source).replace(/\r\n?/g, '\n').trim().slice(0, 4000)
  if (!raw) return { type: 'doc', content: [{ type: 'paragraph' }] }
  const lines = raw.split('\n').slice(0, 20)
  const quoteParagraphs = lines.map((line) => {
    const trimmed = line.trim()
    const content = trimmed ? inlineSegmentsWithEscapedMentions(trimmed) : []
    return content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
  })
  return {
    type: 'doc',
    content: [{ type: 'blockquote', content: quoteParagraphs }, { type: 'paragraph' }],
  }
}

/** Formats SendAnswer.comments into plain status feedback without echoing untrusted remote text. */
export function commentSendSummaryText(summary: CommentSendSummary | undefined, trackerName: string): string | null {
  if (!summary) return null
  const sentParts: string[] = []
  if (summary.created > 0) sentParts.push(`${summary.created} posted`)
  if (summary.updated > 0) sentParts.push(`${summary.updated} edited`)
  if (summary.deleted > 0) sentParts.push(`${summary.deleted} deleted`)

  const sentences: string[] = []
  if (sentParts.length > 0) {
    sentences.push(`Comments on ${trackerName}: ${sentParts.join(', ')}.`)
  }
  if (summary.conflicts > 0) {
    sentences.push(`${plural(summary.conflicts, 'comment conflict')} ${summary.conflicts === 1 ? 'needs' : 'need'} your choice.`)
  }
  if (summary.unsure > 0) {
    sentences.push(`${plural(summary.unsure, 'comment')} got no answer from ${trackerName}; check before sending again.`)
  }
  if (summary.held > 0) {
    sentences.push(`${plural(summary.held, 'comment')} stayed in GameGrid.`)
  }
  return sentences.length ? sentences.join(' ') : null
}

/** Human-readable plain text for one read-only tracker issue history event. */
export function historyEventText(ev: TaskHistoryEvent): string {
  const d = ev.detail?.trim() || null
  switch (ev.event) {
    case 'labeled':
      return d ? `Added label “${d}”` : 'Added a label'
    case 'unlabeled':
      return d ? `Removed label “${d}”` : 'Removed a label'
    case 'assigned':
      return d ? `Assigned @${d}` : 'Assigned someone'
    case 'unassigned':
      return d ? `Unassigned @${d}` : 'Unassigned someone'
    case 'milestoned':
      return d ? `Added to milestone “${d}”` : 'Added to a milestone'
    case 'demilestoned':
      return d ? `Removed from milestone “${d}”` : 'Removed from milestone'
    case 'closed':
      return d === 'not_planned' ? 'Closed as not planned' : d === 'duplicate' ? 'Closed as duplicate' : 'Closed'
    case 'reopened':
      return 'Reopened'
    case 'renamed':
      return d ? `Renamed (${d})` : 'Renamed'
    case 'locked':
      return d ? `Locked conversation (${d})` : 'Locked conversation'
    case 'unlocked':
      return 'Unlocked conversation'
    case 'pinned':
      return 'Pinned'
    case 'unpinned':
      return 'Unpinned'
    case 'transferred':
      return 'Transferred'
    case 'referenced':
    case 'cross-referenced':
      return d ? `Referenced in ${d}` : 'Referenced'
    default: {
      const clean = ev.event.replace(/_/g, ' ').trim()
      const word = clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Updated'
      return d ? `${word} (${d})` : word
    }
  }
}

const DEDUPE_WINDOW_MS = 5 * 60_000

function matchesSentEntry(ev: TaskHistoryEvent, entry: ChangeEntry): boolean {
  const f = entry.field
  if (!f.startsWith('remote:') && !f.startsWith('github:')) return false
  if (f.endsWith(':unsure') || f.endsWith(':mine-kept')) return false

  const evMs = Date.parse(ev.at)
  const localMs = Date.parse(entry.at)
  if (Number.isFinite(evMs) && Number.isFinite(localMs) && Math.abs(evMs - localMs) > DEDUPE_WINDOW_MS) {
    return false
  }

  const parts = f.split(':').slice(1)
  const kind = parts[0] ?? ''
  const element = parts.slice(1).join(':').toLowerCase()
  const detail = (ev.detail ?? '').toLowerCase()

  switch (ev.event) {
    case 'renamed':
      return kind === 'title'
    case 'closed':
    case 'reopened':
      return kind === 'state'
    case 'labeled':
    case 'unlabeled':
      return kind === 'labels' && (!element || !detail || element === detail)
    case 'assigned':
    case 'unassigned':
      return kind === 'assignees' && (!element || !detail || element === detail)
    case 'milestoned':
    case 'demilestoned':
      return kind === 'milestone'
    default:
      return false
  }
}

/**
 * Filters out tracker history events that duplicate changes GameGrid itself sent in `localLog`,
 * returning newest-first read-only events so each GameGrid-sent change appears once.
 */
export function dedupeTrackerHistory(
  history: readonly TaskHistoryEvent[],
  localLog: readonly ChangeEntry[],
): TaskHistoryEvent[] {
  if (!history.length) return []
  const usedLocalIds = new Set<number>()
  const kept: TaskHistoryEvent[] = []

  for (const ev of history) {
    const match = localLog.find((entry) => !usedLocalIds.has(entry.id) && matchesSentEntry(ev, entry))
    if (match) {
      usedLocalIds.add(match.id)
      continue
    }
    kept.push(ev)
  }

  return kept.reverse()
}
