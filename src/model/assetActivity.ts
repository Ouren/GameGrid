/**
 * Unified Asset Activity Timeline (Wave 4).
 *
 * Combines versions created, review status transitions, publishes, threaded notes on the asset
 * or its versions, and linked tasks into a single newest-first activity stream.
 */
import type { Payload } from 'payload'

import { chunked } from './tx'

export type AssetActivityKind = 'version' | 'review' | 'publish' | 'note' | 'task'

export interface AssetActivityEvent {
  id: string
  kind: AssetActivityKind
  at: string
  title: string
  detail?: string
  badge?: string
  href?: string
}

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number | string }).id : v)

function extractPlainText(node: unknown, depth = 0): string {
  if (depth > 8 || node == null) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map((c) => extractPlainText(c, depth + 1)).filter(Boolean).join(' ')
  if (typeof node === 'object') {
    const o = node as Record<string, unknown>
    if (typeof o.text === 'string') return o.text
    if (Array.isArray(o.content)) return extractPlainText(o.content, depth + 1)
    if (o.root) return extractPlainText(o.root, depth + 1)
    if (Array.isArray(o.children)) return extractPlainText(o.children, depth + 1)
  }
  return ''
}

function noteSummary(body: unknown): string | undefined {
  const txt = extractPlainText(body).replace(/\s+/g, ' ').trim()
  if (!txt) return undefined
  return txt.length > 140 ? `${txt.slice(0, 137)}…` : txt
}

/** Builds a merged chronological timeline for `assetId`, newest first. */
export async function loadAssetActivity(
  payload: Payload,
  assetId: number,
  opts: { limit?: number } = {},
): Promise<AssetActivityEvent[]> {
  const limit = Math.max(1, opts.limit ?? 100)

  const [versionsRes, assetNotesRes, assetTasksRes] = await Promise.all([
    payload.find({
      collection: 'versions',
      where: { asset: { equals: assetId } },
      sort: '-id',
      limit: 0,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      collection: 'notes',
      where: { and: [{ target: { equals: { relationTo: 'assets', value: assetId } } }, { deleted: { not_equals: true } }] },
      sort: '-id',
      limit: 100,
      depth: 0,
    }),
    payload.find({
      collection: 'tasks',
      where: { asset: { equals: assetId } },
      sort: '-updatedAt',
      limit: 100,
      depth: 0,
    }),
  ])

  const versionMap = new Map<number, { id: number; number: number; description?: string | null; createdAt: string }>()
  for (const v of versionsRes.docs) {
    versionMap.set(Number(v.id), {
      id: Number(v.id),
      number: Number(v.number ?? 0),
      description: v.description,
      createdAt: String(v.createdAt),
    })
  }
  const versionIds = [...versionMap.keys()]

  const events: AssetActivityEvent[] = []

  for (const v of versionMap.values()) {
    events.push({
      id: `version:${v.id}`,
      kind: 'version',
      at: v.createdAt,
      title: `Created v${v.number}`,
      detail: v.description ? String(v.description) : undefined,
      badge: `v${v.number}`,
      href: `/versions/${v.id}`,
    })
  }

  for (const n of assetNotesRes.docs) {
    events.push({
      id: `note:${n.id}`,
      kind: 'note',
      at: String(n.createdAt),
      title: 'Added asset note',
      detail: noteSummary(n.body),
    })
  }

  const seenTaskIds = new Set<number>()
  for (const t of assetTasksRes.docs) {
    const tid = Number(t.id)
    seenTaskIds.add(tid)
    events.push({
      id: `task:${tid}`,
      kind: 'task',
      at: String(t.updatedAt ?? t.createdAt),
      title: String(t.title),
      badge: String(t.status),
      href: `/tasks/${tid}`,
    })
  }

  if (versionIds.length > 0) {
    const fileIdsToLookup = new Set<number>()
    const publishRows: { id: number; versionId: number; fileId: number; at: string; note?: string | null; status: string }[] = []

    for (const part of chunked(versionIds)) {
      const [reviewsRes, pubsRes, verTasksRes, verNotesRes] = await Promise.all([
        payload.find({
          collection: 'version-reviews',
          where: { version: { in: part } },
          sort: '-at',
          limit: 0,
          pagination: false,
          depth: 0,
        }),
        payload.find({
          collection: 'publishes',
          where: { version: { in: part } },
          sort: '-publishedAt',
          limit: 0,
          pagination: false,
          depth: 0,
        }),
        payload.find({
          collection: 'tasks',
          where: { version: { in: part } },
          sort: '-updatedAt',
          limit: 0,
          pagination: false,
          depth: 0,
        }),
        payload.find({
          collection: 'notes',
          where: {
            and: [
              { or: part.map((vid) => ({ target: { equals: { relationTo: 'versions', value: vid } } })) },
              { deleted: { not_equals: true } },
            ],
          },
          sort: '-id',
          limit: 200,
          depth: 0,
        }),
      ])

      for (const r of reviewsRes.docs) {
        const vid = idOf(r.version)
        const vNum = versionMap.get(vid)?.number
        events.push({
          id: `review:${r.id}`,
          kind: 'review',
          at: String(r.at ?? r.createdAt),
          title: `Review set to ${r.status}${vNum !== undefined ? ` on v${vNum}` : ''}`,
          detail: r.note ? String(r.note) : undefined,
          badge: String(r.status),
          href: `/versions/${vid}`,
        })
      }

      for (const p of pubsRes.docs) {
        const fid = idOf(p.file)
        if (Number.isInteger(fid) && fid > 0) fileIdsToLookup.add(fid)
        publishRows.push({
          id: Number(p.id),
          versionId: idOf(p.version),
          fileId: fid,
          at: String(p.publishedAt ?? p.createdAt),
          note: p.note,
          status: String(p.status ?? 'current'),
        })
      }

      for (const t of verTasksRes.docs) {
        const tid = Number(t.id)
        if (seenTaskIds.has(tid)) continue
        seenTaskIds.add(tid)
        events.push({
          id: `task:${tid}`,
          kind: 'task',
          at: String(t.updatedAt ?? t.createdAt),
          title: String(t.title),
          badge: String(t.status),
          href: `/tasks/${tid}`,
        })
      }

      for (const n of verNotesRes.docs) {
        const targetVal = n.target && typeof n.target === 'object' ? idOf((n.target as { value?: unknown }).value) : undefined
        const vNum = targetVal !== undefined ? versionMap.get(targetVal)?.number : undefined
        events.push({
          id: `note:${n.id}`,
          kind: 'note',
          at: String(n.createdAt),
          title: vNum !== undefined ? `Added note on v${vNum}` : 'Added version note',
          detail: noteSummary(n.body),
          href: targetVal !== undefined ? `/versions/${targetVal}` : undefined,
        })
      }
    }

    const fileNameMap = new Map<number, string>()
    for (const part of chunked([...fileIdsToLookup])) {
      const files = await payload.find({
        collection: 'files',
        where: { id: { in: part } },
        select: { name: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
      for (const f of files.docs) fileNameMap.set(Number(f.id), String(f.name))
    }

    for (const p of publishRows) {
      const vNum = versionMap.get(p.versionId)?.number
      const fname = fileNameMap.get(p.fileId) ?? `File #${p.fileId}`
      events.push({
        id: `publish:${p.id}`,
        kind: 'publish',
        at: p.at,
        title: `Published ${fname}${vNum !== undefined ? ` (v${vNum})` : ''}`,
        detail: p.note ? String(p.note) : undefined,
        badge: p.status === 'superseded' ? 'superseded' : 'published',
        href: `/versions/${p.versionId}`,
      })
    }
  }

  events.sort((a, b) => (a.at === b.at ? b.id.localeCompare(a.id) : b.at.localeCompare(a.at)))
  return events.slice(0, limit)
}
