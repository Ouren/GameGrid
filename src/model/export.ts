/**
 * Review summary export (contract §7): a Markdown report of versions, their review status, notes,
 * history and published outputs, for sharing outside the app. The server writes no file; the page
 * downloads the returned string.
 *
 * Everything a user typed (asset and file names, notes, descriptions, profile names) is escaped so
 * it cannot become HTML or Markdown structure: no raw HTML, `|` and backticks are escaped, and a
 * leading `#`, `-` or similar cannot start a heading or a list. Only root-relative paths appear.
 */
import type { Payload } from 'payload'

import { noteDocToPlainText } from './reviewPack'
import { chunked } from './tx'

export const MAX_EXPORT_VERSIONS = 2000

/** More versions were asked for than one report may hold. Nothing is dropped silently: it is refused. */
export class ExportLimitError extends Error {
  readonly code = 'too-many-versions'
  constructor(readonly count: number) {
    super(`A summary can cover at most ${MAX_EXPORT_VERSIONS} versions (${count} were asked for). Narrow the filter and try again.`)
    this.name = 'ExportLimitError'
  }
}

/**
 * Makes user text safe to put in a line of Markdown: one line, no control characters, no HTML
 * (`<`, `>` and `&` become entities), and the characters Markdown acts on are backslash-escaped.
 * A line that would start a heading, list, quote or rule has its first character escaped too.
 */
export function escapeMarkdown(input: unknown): string {
  let s = String(input ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  s = s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]|~]/g, (c) => `\\${c}`)
  // Line-leading markers: headings, bullets, rules, ordered lists.
  s = s.replace(/^([#\-+=])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2')
  return s
}

const STATUS_WORD: Record<string, string> = { pending: 'Pending', 'needs-changes': 'Needs changes', approved: 'Approved' }
const statusWord = (s: unknown) => STATUS_WORD[String(s)] ?? 'Pending'
const when = (iso: unknown) => String(iso ?? '').slice(0, 16).replace('T', ' ') + ' UTC'
/** A root-relative path, or just the name if something looks absolute. */
const relative = (relPath: unknown, name: unknown): string => {
  const p = String(relPath ?? '')
  return !p || p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:/.test(p) ? String(name ?? '') : p
}

const idStr = (v: unknown) => String(v && typeof v === 'object' ? (v as { id: string | number }).id : v)

export interface SummaryOptions {
  includeHistory?: boolean
  includeNotes?: boolean
  /** For tests: the "generated" time. */
  now?: Date
}

/**
 * Builds the Markdown for these versions (at most 2,000, else ExportLimitError). Versions are
 * grouped by asset (A to Z); within an asset, newest version first. Queries are batched: a fixed
 * number per 400 versions, never per version.
 */
export async function buildReviewSummary(payload: Payload, versionIds: readonly (string | number)[], opts: SummaryOptions = {}): Promise<string> {
  const ids = [...new Set(versionIds.map(String).filter((x) => /^\d{1,15}$/.test(x)))]
  if (ids.length > MAX_EXPORT_VERSIONS) throw new ExportLimitError(ids.length)
  const withHistory = Boolean(opts.includeHistory)
  const withNotes = Boolean(opts.includeNotes)

  const versions = []
  for (const part of chunked(ids)) {
    versions.push(...(await payload.find({ collection: 'versions', where: { id: { in: part } }, limit: 0, pagination: false, depth: 0 })).docs)
  }
  const assetIds = [...new Set(versions.map((v) => idStr(v.asset)))]
  const assets = new Map<string, { name: string; assetType: string }>()
  for (const part of chunked(assetIds)) {
    for (const a of (await payload.find({ collection: 'assets', where: { id: { in: part } }, select: { name: true, assetType: true }, limit: 0, pagination: false, depth: 0 })).docs) {
      assets.set(String(a.id), { name: a.name, assetType: a.assetType })
    }
  }

  // Review history (also gives the latest note).
  type Review = { version: unknown; status: string; note?: string | null; profile?: unknown; at: string }
  const reviews = new Map<string, Review[]>()
  const latestNoteByVersion = new Map<string, string>()
  if (withHistory || withNotes) {
    for (const part of chunked(versions.map((v) => String(v.id)))) {
      const rows = (await payload.find({ collection: 'version-reviews', where: { version: { in: part } }, sort: '-id', limit: 0, pagination: false, depth: 0 })).docs
      for (const r of rows) {
        const k = idStr(r.version)
        ;(reviews.get(k) ?? reviews.set(k, []).get(k)!).push(r)
      }
    }
  }
  if (withNotes) {
    const versionNotes = new Map<string, { text: string; createdAt: string }>()
    for (const part of chunked(versions.map((v) => Number(v.id)))) {
      const noteRows = (
        await payload.find({
          collection: 'notes',
          where: {
            and: [
              { deleted: { not_equals: true } },
              { 'target.relationTo': { equals: 'versions' } },
              { 'target.value': { in: part } },
            ],
          },
          sort: '-id',
          limit: 0,
          pagination: false,
          depth: 0,
        })
      ).docs
      for (const n of noteRows) {
        const target = n.target as { value?: unknown } | undefined
        const k = idStr(target?.value)
        if (!k || versionNotes.has(k)) continue
        const txt = noteDocToPlainText(n.body).trim()
        if (txt) versionNotes.set(k, { text: txt, createdAt: String(n.createdAt ?? '') })
      }
    }
    for (const v of versions) {
      const k = String(v.id)
      const vr = (reviews.get(k) ?? []).find((r) => (r.note ?? '').trim())
      const nt = versionNotes.get(k)
      if (vr && nt) {
        latestNoteByVersion.set(k, nt.createdAt >= vr.at ? nt.text : String(vr.note).trim())
      } else if (nt) {
        latestNoteByVersion.set(k, nt.text)
      } else if (vr) {
        latestNoteByVersion.set(k, String(vr.note).trim())
      }
    }
  }
  const profileNames = new Map<string, string>()
  if (withHistory) {
    const profileIds = [...new Set([...reviews.values()].flat().map((r) => (r.profile ? idStr(r.profile) : '')).filter(Boolean))]
    for (const part of chunked(profileIds)) {
      for (const p of (await payload.find({ collection: 'profiles', where: { id: { in: part } }, select: { name: true }, limit: 0, pagination: false, depth: 0 })).docs) {
        profileNames.set(String(p.id), p.name)
      }
    }
  }

  // Published outputs: the current publishes of these versions, with whether their file changed since.
  const published = new Map<string, { name: string; relPath: string; changed: boolean }[]>()
  for (const part of chunked(versions.map((v) => String(v.id)))) {
    const pubs = (await payload.find({ collection: 'publishes', where: { and: [{ version: { in: part } }, { status: { equals: 'current' } }] }, sort: 'id', limit: 0, pagination: false, depth: 0 })).docs
    const fileIds = [...new Set(pubs.map((p) => idStr(p.file)))]
    const files = new Map<string, { name: string; relPath: string; checksum?: string | null; status: string }>()
    for (const fpart of chunked(fileIds)) {
      for (const f of (await payload.find({ collection: 'files', where: { id: { in: fpart } }, select: { name: true, relPath: true, checksum: true, status: true }, limit: 0, pagination: false, depth: 0 })).docs) {
        files.set(String(f.id), f)
      }
    }
    for (const p of pubs) {
      const f = files.get(idStr(p.file))
      const k = idStr(p.version)
      ;(published.get(k) ?? published.set(k, []).get(k)!).push({
        name: f?.name ?? 'a deleted file',
        relPath: f ? relative(f.relPath, f.name) : '',
        changed: !f || f.status !== 'present' || f.checksum !== p.checksumAtPublish,
      })
    }
  }

  // Group by asset, A to Z, newest version first.
  const byAsset = new Map<string, typeof versions>()
  for (const v of versions) (byAsset.get(idStr(v.asset)) ?? byAsset.set(idStr(v.asset), []).get(idStr(v.asset))!).push(v)
  const assetOrder = [...byAsset.keys()].sort((a, b) => {
    const an = (assets.get(a)?.name ?? '').toLowerCase()
    const bn = (assets.get(b)?.name ?? '').toLowerCase()
    return an < bn ? -1 : an > bn ? 1 : Number(a) - Number(b)
  })

  const now = (opts.now ?? new Date()).toISOString()
  const out: string[] = ['# Review summary', '', `Generated ${when(now)} for ${versions.length} version${versions.length === 1 ? '' : 's'}.`]
  const missing = ids.length - versions.length
  if (missing > 0) out.push('', `${missing} requested version${missing === 1 ? ' was' : 's were'} not found.`)

  for (const assetId of assetOrder) {
    const a = assets.get(assetId)
    out.push('', `## ${escapeMarkdown(a?.name ?? 'Unnamed asset')}${a?.assetType ? ` (${escapeMarkdown(a.assetType)})` : ''}`)
    for (const v of byAsset.get(assetId)!.sort((x, y) => (y.number ?? 0) - (x.number ?? 0) || Number(y.id) - Number(x.id))) {
      const rows = reviews.get(String(v.id)) ?? []
      out.push('', `### Version ${v.number ?? '?'}: ${statusWord(v.reviewStatus)}`)
      if (v.description) out.push('', `Description: ${escapeMarkdown(v.description)}`)
      const latestNoteText = latestNoteByVersion.get(String(v.id))
      if (withNotes && latestNoteText) out.push('', `Latest note: ${escapeMarkdown(latestNoteText)}`)
      const pubs = published.get(String(v.id)) ?? []
      if (pubs.length) {
        out.push('', 'Published outputs:')
        for (const p of pubs) {
          out.push(`- ${escapeMarkdown(p.name)}${p.relPath && p.relPath !== p.name ? ` (${escapeMarkdown(p.relPath)})` : ''}${p.changed ? ' **changed since publish**' : ''}`)
        }
      }
      if (withHistory && rows.length) {
        out.push('', 'History (newest first):')
        for (const r of rows) {
          const who = r.profile ? profileNames.get(idStr(r.profile)) : undefined
          const note = withNotes && r.note ? `: ${escapeMarkdown(r.note)}` : ''
          out.push(`- ${when(r.at)}, ${statusWord(r.status)}${who ? ` by ${escapeMarkdown(who)}` : ''}${note}`)
        }
      }
    }
  }
  return out.join('\n') + '\n'
}
