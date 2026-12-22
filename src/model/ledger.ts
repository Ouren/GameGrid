/**
 * Deterministic, portable team production ledger (`src/model/ledger.ts`).
 * Serializes project production state (assets, versions, review history, notes,
 * audit waivers, tag overrides) using stable content/path/name keys — never raw SQLite row IDs.
 * Never imports `node:fs`.
 */
import { createHash } from 'node:crypto'

import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'
import { z } from 'zod'

import { REVIEW_STATUSES, type ReviewStatus } from '../collections/Review'
import { rowReader } from '../lib/pagedRows'
import { annotationStrokeSchema, noteAnnotationSchema } from './noteAnnotation'
import { setReviewStatus } from './review'
import { noteDocToPlainText, plainTextToNoteDoc } from './reviewPack'
import { CHUNK } from './tx'

export const LEDGER_SCHEMA = 1

const idNum = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)
const assetKeyOf = (name: string) => name.trim().toLowerCase()
const versionKeyOf = (assetKey: string, num: number) => `${assetKey}#v${num}`
const stableKey = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24)

const ASSET_TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other'] as const
const ASSET_STATUSES = ['todo', 'in-progress', 'review', 'approved', 'final'] as const

export const ledgerReviewSchema = z.strictObject({
  status: z.enum(REVIEW_STATUSES),
  note: z.string().max(4000).optional(),
  at: z.string().max(64),
  author: z.string().max(120).optional(),
})

export const ledgerAssetSchema = z.strictObject({
  key: z.string().min(1).max(240),
  name: z.string().min(1).max(240),
  assetType: z.enum(ASSET_TYPES),
  status: z.enum(ASSET_STATUSES),
  customFields: z.record(z.string(), z.unknown()).optional(),
})

export const ledgerVersionSchema = z.strictObject({
  key: z.string().min(1).max(260),
  assetKey: z.string().min(1).max(240),
  assetName: z.string().min(1).max(240),
  number: z.number().int().positive(),
  description: z.string().max(4000).optional(),
  reviewStatus: z.enum(REVIEW_STATUSES),
  filePaths: z.array(z.string().max(512)),
  reviews: z.array(ledgerReviewSchema),
})

export const ledgerNoteSchema = z.strictObject({
  key: z.string().min(1).max(64),
  targetKind: z.enum(['asset', 'version']),
  targetKey: z.string().min(1).max(260),
  author: z.string().max(120),
  createdAt: z.string().max(64),
  plainText: z.string().max(20_000),
  annotation: noteAnnotationSchema.optional(),
})

export const ledgerWaiverSchema = z.strictObject({
  key: z.string().min(1).max(600),
  auditId: z.string().min(1).max(64),
  code: z.string().min(1).max(120),
  fileRelPath: z.string().min(1).max(512),
  checksum: z.string().min(1).max(128),
  reason: z.string().min(1).max(200),
  at: z.string().max(64),
})

export const ledgerTagOverrideSchema = z.strictObject({
  key: z.string().min(1).max(600),
  tagName: z.string().min(1).max(120),
  targetKind: z.enum(['asset', 'version', 'file']),
  targetKey: z.string().min(1).max(512),
  action: z.enum(['add', 'remove']),
  reason: z.string().max(400).optional(),
  at: z.string().max(64).optional(),
})

export const gameGridLedgerSchema = z.strictObject({
  schema: z.literal(1),
  projectName: z.string().max(240),
  exportedAt: z.string().max(64),
  assets: z.array(ledgerAssetSchema),
  versions: z.array(ledgerVersionSchema),
  notes: z.array(ledgerNoteSchema),
  waivers: z.array(ledgerWaiverSchema),
  tagOverrides: z.array(ledgerTagOverrideSchema),
})

export type LedgerAsset = z.infer<typeof ledgerAssetSchema>
export type LedgerVersion = z.infer<typeof ledgerVersionSchema>
export type LedgerReview = z.infer<typeof ledgerReviewSchema>
export type LedgerNote = z.infer<typeof ledgerNoteSchema>
export type LedgerWaiver = z.infer<typeof ledgerWaiverSchema>
export type LedgerTagOverride = z.infer<typeof ledgerTagOverrideSchema>
export type GameGridLedger = z.infer<typeof gameGridLedgerSchema>

/** Canonical deep key-sorted JSON stringify for byte-identical deterministic diffs. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort)
    if (v && typeof v === 'object') {
      const rec = v as Record<string, unknown>
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(rec).sort()) {
        if (rec[k] !== undefined) out[k] = sort(rec[k])
      }
      return out
    }
    return v
  }
  return JSON.stringify(sort(value))
}

/** Exports all portable team production state for a project in deterministic order. */
export async function exportProjectLedger(payload: Payload, projectId: number): Promise<GameGridLedger> {
  const project = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 })
  const projectName = String(project.name ?? `Project ${projectId}`)

  const [assetsRes, sourcesRes, tagsRes] = await Promise.all([
    payload.find({ collection: 'assets', where: { project: { equals: projectId } }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'folder-sources', where: { project: { equals: projectId } }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'tags', limit: 0, pagination: false, depth: 0 }),
  ])

  const assetById = new Map<number, { key: string; name: string; assetType: LedgerAsset['assetType']; status: LedgerAsset['status']; customFields?: Record<string, unknown> }>()
  const assets: LedgerAsset[] = []
  for (const a of assetsRes.docs) {
    const key = assetKeyOf(String(a.name ?? `asset-${a.id}`))
    const rec: LedgerAsset = {
      key,
      name: String(a.name ?? ''),
      assetType: (ASSET_TYPES as readonly string[]).includes(String(a.assetType)) ? (a.assetType as LedgerAsset['assetType']) : 'other',
      status: (ASSET_STATUSES as readonly string[]).includes(String(a.status)) ? (a.status as LedgerAsset['status']) : 'todo',
      ...(a.customFields && typeof a.customFields === 'object' && !Array.isArray(a.customFields) && Object.keys(a.customFields).length > 0
        ? { customFields: a.customFields as Record<string, unknown> }
        : {}),
    }
    assetById.set(Number(a.id), rec)
    assets.push(rec)
  }
  assets.sort((a, b) => a.key.localeCompare(b.key))

  const sourceIds = sourcesRes.docs.map((s) => Number(s.id))
  const filesRes = sourceIds.length
    ? await payload.find({
        collection: 'files',
        where: { sourceId: { in: sourceIds.map(String) } },
        select: { relPath: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
    : { docs: [] }
  const filePathById = new Map<number, string>()
  for (const f of filesRes.docs) {
    if (f.relPath) filePathById.set(Number(f.id), String(f.relPath))
  }

  const versions: LedgerVersion[] = []
  const versionById = new Map<number, LedgerVersion>()
  const assetIds = [...assetById.keys()]
  for (let i = 0; i < assetIds.length; i += CHUNK) {
    const res = await payload.find({
      collection: 'versions',
      where: { asset: { in: assetIds.slice(i, i + CHUNK) } },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const v of res.docs) {
      const asset = assetById.get(idNum(v.asset))
      if (!asset) continue
      const num = Number(v.number ?? 1)
      const vKey = versionKeyOf(asset.key, num)
      const filePaths = [...new Set((v.files ?? []).map((f) => filePathById.get(idNum(f))).filter((p): p is string => Boolean(p)))].sort()
      const lv: LedgerVersion = {
        key: vKey,
        assetKey: asset.key,
        assetName: asset.name,
        number: num,
        ...(typeof v.description === 'string' && v.description ? { description: v.description } : {}),
        reviewStatus: (REVIEW_STATUSES as readonly string[]).includes(String(v.reviewStatus)) ? (v.reviewStatus as ReviewStatus) : 'pending',
        filePaths,
        reviews: [],
      }
      versionById.set(Number(v.id), lv)
      versions.push(lv)
    }
  }
  versions.sort((a, b) => a.key.localeCompare(b.key))

  // Version reviews (depth: 0 + single batched profiles lookup)
  const versionIds = [...versionById.keys()]
  const rawReviews: { versionId: number; status: ReviewStatus; note?: string; at: string; profileId: number }[] = []
  const profileIds = new Set<number>()
  for (let i = 0; i < versionIds.length; i += CHUNK) {
    const revRes = await payload.find({
      collection: 'version-reviews',
      where: { version: { in: versionIds.slice(i, i + CHUNK) } },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const r of revRes.docs) {
      const pid = idNum(r.profile)
      if (pid > 0) profileIds.add(pid)
      rawReviews.push({
        versionId: idNum(r.version),
        status: (REVIEW_STATUSES as readonly string[]).includes(String(r.status)) ? (r.status as ReviewStatus) : 'pending',
        ...(typeof r.note === 'string' && r.note ? { note: r.note } : {}),
        at: String(r.at ?? ''),
        profileId: pid,
      })
    }
  }

  // Notes scoped to project assets & versions (depth: 0)
  const rawNotes: Record<string, unknown>[] = []
  for (const [relTo, ids] of [
    ['assets', assetIds] as const,
    ['versions', versionIds] as const,
  ]) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const slice = ids.slice(i, i + CHUNK)
      const notesRes = await payload.find({
        collection: 'notes',
        where: {
          and: [
            { deleted: { not_equals: true } },
            { 'target.relationTo': { equals: relTo } },
            { 'target.value': { in: slice } },
          ],
        },
        limit: 0,
        pagination: false,
        depth: 0,
      })
      for (const n of notesRes.docs) {
        const pid = idNum(n.profile)
        if (pid > 0) profileIds.add(pid)
        rawNotes.push(n as unknown as Record<string, unknown>)
      }
    }
  }

  const profileNameById = new Map<number, string>()
  const profileIdList = [...profileIds]
  for (let i = 0; i < profileIdList.length; i += CHUNK) {
    const pRes = await payload.find({
      collection: 'profiles',
      where: { id: { in: profileIdList.slice(i, i + CHUNK) } },
      select: { name: true },
      limit: CHUNK,
      pagination: false,
      depth: 0,
    })
    for (const p of pRes.docs) {
      const name = String((p as { name?: unknown }).name ?? '')
      if (name) profileNameById.set(Number(p.id), name)
    }
  }

  for (const r of rawReviews) {
    const lv = versionById.get(r.versionId)
    if (!lv) continue
    const author = r.profileId > 0 ? profileNameById.get(r.profileId) : undefined
    lv.reviews.push({
      status: r.status,
      ...(r.note ? { note: r.note } : {}),
      at: r.at,
      ...(author ? { author } : {}),
    })
  }
  for (const lv of versions) {
    lv.reviews.sort((a, b) => a.at.localeCompare(b.at) || a.status.localeCompare(b.status))
  }

  const notes: LedgerNote[] = []
  for (const n of rawNotes) {
    const t = n.target as { relationTo?: string; value?: unknown } | undefined
    if (!t || (t.relationTo !== 'assets' && t.relationTo !== 'versions')) continue
    const tid = idNum(t.value)
    const targetKey = t.relationTo === 'assets' ? assetById.get(tid)?.key : versionById.get(tid)?.key
    if (!targetKey) continue
    const targetKind = t.relationTo === 'assets' ? 'asset' : 'version'
    const plainText = noteDocToPlainText(n.body)
    const annParsed = n.annotation ? noteAnnotationSchema.safeParse(n.annotation) : null
    const pid = idNum(n.profile)
    const author = (pid > 0 ? profileNameById.get(pid) : undefined) ?? 'Team'
    const createdAt = String(n.createdAt ?? '')
    const key = stableKey(`${targetKind}|${targetKey}|${plainText}`)
    const portableAnn = annParsed?.success
      ? {
          ...annParsed.data,
          ...(annParsed.data.strokes ? { strokes: annParsed.data.strokes.map((s) => annotationStrokeSchema.parse(s)) } : {}),
        }
      : undefined
    if (portableAnn) delete portableAnn.fileId
    notes.push({
      key,
      targetKind,
      targetKey,
      author,
      createdAt,
      plainText,
      ...(portableAnn ? { annotation: portableAnn } : {}),
    })
  }
  notes.sort((a, b) => a.key.localeCompare(b.key))

  // Audit waivers for this project
  const waiversRes = await payload.find({
    collection: 'audit-waivers',
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const waivers: LedgerWaiver[] = []
  for (const w of waiversRes.docs) {
    const relPath = filePathById.get(Number(w.fileId))
    if (!relPath) continue
    const auditId = String(w.auditId ?? '')
    const code = String(w.code ?? '')
    const checksum = String(w.checksum ?? '')
    waivers.push({
      key: `${auditId}::${code}::${relPath}::${checksum}`,
      auditId,
      code,
      fileRelPath: relPath,
      checksum,
      reason: String(w.reason ?? '').slice(0, 200) || 'Waived',
      at: String(w.at ?? ''),
    })
  }
  waivers.sort((a, b) => a.key.localeCompare(b.key))

  // Tag overrides on project assets, versions, or files
  const tagNameById = new Map<number, string>()
  for (const t of tagsRes.docs) tagNameById.set(Number(t.id), String(t.name ?? ''))
  const overridesRes = await payload.find({
    collection: 'tag-overrides',
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const tagOverrides: LedgerTagOverride[] = []
  for (const o of overridesRes.docs) {
    const tagName = tagNameById.get(idNum(o.tag))
    const t = o.target as { relationTo?: string; value?: unknown } | undefined
    if (!tagName || !t) continue
    const tid = idNum(t.value)
    let targetKind: LedgerTagOverride['targetKind'] | null = null
    let targetKey: string | undefined
    if (t.relationTo === 'assets') {
      targetKind = 'asset'
      targetKey = assetById.get(tid)?.key
    } else if (t.relationTo === 'versions') {
      targetKind = 'version'
      targetKey = versionById.get(tid)?.key
    } else if (t.relationTo === 'files') {
      targetKind = 'file'
      targetKey = filePathById.get(tid)
    }
    if (!targetKind || !targetKey) continue
    tagOverrides.push({
      key: `${targetKind}::${targetKey}::${tagName}`,
      tagName,
      targetKind,
      targetKey,
      action: o.action === 'remove' ? 'remove' : 'add',
      ...(typeof o.reason === 'string' && o.reason ? { reason: o.reason } : {}),
      ...(typeof o.at === 'string' && o.at ? { at: o.at } : {}),
    })
  }
  tagOverrides.sort((a, b) => a.key.localeCompare(b.key))

  return {
    schema: 1,
    projectName,
    exportedAt: new Date().toISOString(),
    assets,
    versions,
    notes,
    waivers,
    tagOverrides,
  }
}

/** Fast project ledger item counts for `teamLedger.inspectStatus` without full export/hashing. */
export async function countProjectLedger(
  payload: Payload,
  projectId: number,
): Promise<{ assets: number; versions: number; reviews: number; notes: number; waivers: number; tagOverrides: number }> {
  try {
    const [row] = await rowReader(payload).all<Record<string, number | string | null>>(
      sql`SELECT
        (SELECT count(*) FROM assets WHERE project_id = ${projectId}) AS assets,
        (SELECT count(*) FROM versions v JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ${projectId}) AS versions,
        (SELECT count(*) FROM version_reviews vr JOIN versions v ON v.id = vr.version_id JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ${projectId}) AS reviews,
        (SELECT count(DISTINCT n.id) FROM notes n JOIN notes_rels r ON r.parent_id = n.id
          WHERE coalesce(n.deleted, 0) != 1
            AND (
              r.assets_id IN (SELECT id FROM assets WHERE project_id = ${projectId})
              OR r.versions_id IN (SELECT v.id FROM versions v JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ${projectId})
            )) AS notes,
        (SELECT count(*) FROM audit_waivers w
          JOIN files f ON CAST(f.id AS TEXT) = CAST(w.file_id AS TEXT)
          JOIN folder_sources s ON CAST(s.id AS TEXT) = f.source_id
          WHERE s.project_id = ${projectId}) AS waivers,
        (SELECT count(DISTINCT o.id) FROM tag_overrides o JOIN tag_overrides_rels r ON r.parent_id = o.id
          WHERE (
            r.assets_id IN (SELECT id FROM assets WHERE project_id = ${projectId})
            OR r.versions_id IN (SELECT v.id FROM versions v JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ${projectId})
            OR r.files_id IN (SELECT f.id FROM files f JOIN folder_sources s ON CAST(s.id AS TEXT) = f.source_id WHERE s.project_id = ${projectId})
          )) AS tagOverrides`,
    )
    if (row) {
      return {
        assets: Number(row.assets ?? 0),
        versions: Number(row.versions ?? 0),
        reviews: Number(row.reviews ?? 0),
        notes: Number(row.notes ?? 0),
        waivers: Number(row.waivers ?? 0),
        tagOverrides: Number(row.tagOverrides ?? 0),
      }
    }
  } catch {
    // Fall back to Payload ORM if client/schema shape differs (e.g. mocks).
  }

  const [assetsRes, sourcesRes] = await Promise.all([
    payload.find({ collection: 'assets', where: { project: { equals: projectId } }, select: { project: true }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'folder-sources', where: { project: { equals: projectId } }, select: { project: true }, limit: 0, pagination: false, depth: 0 }),
  ])
  const assetIds = assetsRes.docs.map((a) => Number(a.id))
  const sourceIds = sourcesRes.docs.map((s) => String(s.id))
  const versionIds: number[] = []
  for (let i = 0; i < assetIds.length; i += CHUNK) {
    const res = await payload.find({
      collection: 'versions',
      where: { asset: { in: assetIds.slice(i, i + CHUNK) } },
      select: { number: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const v of res.docs) versionIds.push(Number(v.id))
  }
  const fileIds: number[] = []
  for (let i = 0; i < sourceIds.length; i += CHUNK) {
    const res = await payload.find({
      collection: 'files',
      where: { sourceId: { in: sourceIds.slice(i, i + CHUNK) } },
      select: { sourceId: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const f of res.docs) fileIds.push(Number(f.id))
  }

  let reviews = 0
  for (let i = 0; i < versionIds.length; i += CHUNK) {
    const c = await payload.count({ collection: 'version-reviews', where: { version: { in: versionIds.slice(i, i + CHUNK) } } })
    reviews += c.totalDocs
  }
  let notes = 0
  for (const [relTo, ids] of [['assets', assetIds] as const, ['versions', versionIds] as const]) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const c = await payload.count({
        collection: 'notes',
        where: { and: [{ deleted: { not_equals: true } }, { 'target.relationTo': { equals: relTo } }, { 'target.value': { in: ids.slice(i, i + CHUNK) } }] },
      })
      notes += c.totalDocs
    }
  }
  let waivers = 0
  for (let i = 0; i < fileIds.length; i += CHUNK) {
    const c = await payload.count({ collection: 'audit-waivers', where: { fileId: { in: fileIds.slice(i, i + CHUNK) } } })
    waivers += c.totalDocs
  }
  let tagOverrides = 0
  for (const [relTo, ids] of [['assets', assetIds] as const, ['versions', versionIds] as const, ['files', fileIds] as const]) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const c = await payload.count({
        collection: 'tag-overrides',
        where: { and: [{ 'target.relationTo': { equals: relTo } }, { 'target.value': { in: ids.slice(i, i + CHUNK) } }] },
      })
      tagOverrides += c.totalDocs
    }
  }

  return { assets: assetIds.length, versions: versionIds.length, reviews, notes, waivers, tagOverrides }
}

/** Splits a ledger into deterministic Git-friendly JSON + JSONL files. */
export function ledgerToFileTree(ledger: GameGridLedger): Record<string, string> {
  const jsonl = (rows: unknown[]) => (rows.length ? `${rows.map((r) => canonicalJson(r)).join('\n')}\n` : '')
  const reviews = ledger.versions.flatMap((v) =>
    v.reviews.map((r) => ({ versionKey: v.key, ...r })),
  )
  return {
    'ledger.json': `${canonicalJson({ schema: ledger.schema, projectName: ledger.projectName, exportedAt: ledger.exportedAt })}\n`,
    'assets.jsonl': jsonl(ledger.assets),
    'versions.jsonl': jsonl(ledger.versions.map((v) => ({ ...v, reviews: [] }))),
    'reviews.jsonl': jsonl(reviews),
    'notes.jsonl': jsonl(ledger.notes),
    'waivers.jsonl': jsonl(ledger.waivers),
    'tag-overrides.jsonl': jsonl(ledger.tagOverrides),
  }
}

/** Parses and validates a ledger back from its multi-file Git tree representation. */
export function parseLedgerFromFileTree(files: Record<string, string>): GameGridLedger {
  const manifest = JSON.parse(files['ledger.json'] ?? '{}') as { schema?: unknown; projectName?: unknown; exportedAt?: unknown }
  const parseLines = <T>(raw: string | undefined): T[] =>
    String(raw ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as T)

  const assets = parseLines<LedgerAsset>(files['assets.jsonl'])
  const versions = parseLines<LedgerVersion>(files['versions.jsonl'])
  const reviewRows = parseLines<LedgerReview & { versionKey: string }>(files['reviews.jsonl'])
  const revMap = new Map<string, LedgerReview[]>()
  for (const r of reviewRows) {
    const list = revMap.get(r.versionKey) ?? []
    list.push({
      status: r.status,
      ...(r.note ? { note: r.note } : {}),
      at: r.at,
      ...(r.author ? { author: r.author } : {}),
    })
    revMap.set(r.versionKey, list)
  }
  for (const v of versions) v.reviews = revMap.get(v.key) ?? v.reviews ?? []

  return gameGridLedgerSchema.parse({
    schema: manifest.schema ?? 1,
    projectName: manifest.projectName ?? 'Project',
    exportedAt: manifest.exportedAt ?? new Date(0).toISOString(),
    assets,
    versions,
    notes: parseLines(files['notes.jsonl']),
    waivers: parseLines(files['waivers.jsonl']),
    tagOverrides: parseLines(files['tag-overrides.jsonl']),
  })
}

export interface LedgerDiff {
  additions: { assets: number; versions: number; notes: number; waivers: number; tagOverrides: number }
  updates: { assets: number; versions: number; tagOverrides: number }
  conflicts: { kind: 'asset-status' | 'version-review' | 'tag-override'; key: string; localValue: string; incomingValue: string }[]
  unchangedCount: number
}

/** Computes additions, updates, and status conflicts between local and incoming ledgers. */
export function diffLedgers(local: GameGridLedger, incoming: GameGridLedger): LedgerDiff {
  const localAssets = new Map(local.assets.map((a) => [a.key, a]))
  const localVersions = new Map(local.versions.map((v) => [v.key, v]))
  const localNotes = new Set(local.notes.map((n) => n.key))
  const localWaivers = new Set(local.waivers.map((w) => w.key))
  const localOverrides = new Map(local.tagOverrides.map((o) => [o.key, o]))

  const additions = { assets: 0, versions: 0, notes: 0, waivers: 0, tagOverrides: 0 }
  const updates = { assets: 0, versions: 0, tagOverrides: 0 }
  const conflicts: LedgerDiff['conflicts'] = []
  let unchangedCount = 0

  for (const a of incoming.assets) {
    const cur = localAssets.get(a.key)
    if (!cur) additions.assets++
    else if (cur.status !== a.status || cur.assetType !== a.assetType) {
      updates.assets++
      if (cur.status !== a.status) {
        conflicts.push({ kind: 'asset-status', key: a.name, localValue: cur.status, incomingValue: a.status })
      }
    } else unchangedCount++
  }

  for (const v of incoming.versions) {
    const cur = localVersions.get(v.key)
    if (!cur) additions.versions++
    else if (cur.reviewStatus !== v.reviewStatus) {
      updates.versions++
      conflicts.push({ kind: 'version-review', key: `${v.assetName} v${v.number}`, localValue: cur.reviewStatus, incomingValue: v.reviewStatus })
    } else unchangedCount++
  }

  for (const n of incoming.notes) {
    if (!localNotes.has(n.key)) additions.notes++
    else unchangedCount++
  }
  for (const w of incoming.waivers) {
    if (!localWaivers.has(w.key)) additions.waivers++
    else unchangedCount++
  }
  for (const o of incoming.tagOverrides) {
    const cur = localOverrides.get(o.key)
    if (!cur) additions.tagOverrides++
    else if (cur.action !== o.action) {
      updates.tagOverrides++
      conflicts.push({ kind: 'tag-override', key: `${o.tagName} (${o.targetKey})`, localValue: cur.action, incomingValue: o.action })
    } else unchangedCount++
  }

  return { additions, updates, conflicts, unchangedCount }
}

export interface LedgerApplyResult {
  createdAssets: number
  updatedAssets: number
  createdVersions: number
  updatedReviews: number
  createdNotes: number
  createdWaivers: number
  appliedTagOverrides: number
  conflictsSkipped: number
}

/** Merges a validated incoming `GameGridLedger` into a local Payload project. */
export async function applyLedgerImport(
  payload: Payload,
  projectId: number,
  rawIncoming: unknown,
  opts: { strategy?: 'keep-local' | 'prefer-incoming'; profileId?: number | null } = {},
): Promise<LedgerApplyResult> {
  const incoming = gameGridLedgerSchema.parse(rawIncoming)
  const strategy = opts.strategy ?? 'keep-local'

  const result: LedgerApplyResult = {
    createdAssets: 0,
    updatedAssets: 0,
    createdVersions: 0,
    updatedReviews: 0,
    createdNotes: 0,
    createdWaivers: 0,
    appliedTagOverrides: 0,
    conflictsSkipped: 0,
  }

  const localLedger = await exportProjectLedger(payload, projectId)
  const existingNoteKeys = new Set(localLedger.notes.map((n) => n.key))
  const existingWaiverKeys = new Set(localLedger.waivers.map((w) => w.key))

  const [assetsRes, sourcesRes, tagsRes] = await Promise.all([
    payload.find({ collection: 'assets', where: { project: { equals: projectId } }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'folder-sources', where: { project: { equals: projectId } }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'tags', limit: 0, pagination: false, depth: 0 }),
  ])

  const assetIdByKey = new Map<string, number>()
  const assetStatusByKey = new Map<string, LedgerAsset['status']>()
  for (const a of assetsRes.docs) {
    const key = assetKeyOf(String(a.name ?? ''))
    assetIdByKey.set(key, Number(a.id))
    assetStatusByKey.set(key, a.status as LedgerAsset['status'])
  }

  const sourceIds = sourcesRes.docs.map((s) => String(s.id))
  const filesRes = sourceIds.length
    ? await payload.find({ collection: 'files', where: { sourceId: { in: sourceIds } }, limit: 0, pagination: false, depth: 0 })
    : { docs: [] }
  const fileIdByRelPath = new Map<string, number>()
  for (const f of filesRes.docs) {
    if (f.relPath) fileIdByRelPath.set(String(f.relPath), Number(f.id))
  }

  // 1. Assets
  for (const a of incoming.assets) {
    const existingId = assetIdByKey.get(a.key)
    if (!existingId) {
      const created = await payload.create({
        collection: 'assets',
        data: {
          project: projectId,
          name: a.name,
          assetType: a.assetType,
          status: a.status,
          ...(a.customFields ? { customFields: a.customFields } : {}),
        },
        depth: 0,
      })
      assetIdByKey.set(a.key, Number(created.id))
      assetStatusByKey.set(a.key, a.status)
      result.createdAssets++
    } else if (assetStatusByKey.get(a.key) !== a.status) {
      if (strategy === 'prefer-incoming') {
        await payload.update({
          collection: 'assets',
          id: existingId,
          data: { status: a.status, assetType: a.assetType },
          depth: 0,
        })
        result.updatedAssets++
      } else {
        result.conflictsSkipped++
      }
    }
  }

  // 2. Versions & reviews (chunked)
  const existingVersionsDocs: Record<string, unknown>[] = []
  const allAssetIdsForImport = [...assetIdByKey.values()]
  for (let i = 0; i < allAssetIdsForImport.length; i += CHUNK) {
    const vRes = await payload.find({
      collection: 'versions',
      where: { asset: { in: allAssetIdsForImport.slice(i, i + CHUNK) } },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    existingVersionsDocs.push(...(vRes.docs as unknown as Record<string, unknown>[]))
  }
  const existingVersionsRes = { docs: existingVersionsDocs }

  const versionIdByKey = new Map<string, number>()
  const versionReviewByKey = new Map<string, ReviewStatus>()
  const assetKeyById = new Map([...assetIdByKey.entries()].map(([k, id]) => [id, k]))
  for (const v of existingVersionsRes.docs) {
    const ak = assetKeyById.get(idNum(v.asset))
    if (!ak) continue
    const vk = versionKeyOf(ak, Number(v.number ?? 1))
    versionIdByKey.set(vk, Number(v.id))
    versionReviewByKey.set(vk, (v.reviewStatus ?? 'pending') as ReviewStatus)
  }

  const sortedVersions = [...incoming.versions].sort((a, b) => a.assetKey.localeCompare(b.assetKey) || a.number - b.number)
  for (const v of sortedVersions) {
    const assetId = assetIdByKey.get(v.assetKey)
    if (!assetId) continue
    let vid = versionIdByKey.get(v.key)
    const fileIds = v.filePaths.map((p) => fileIdByRelPath.get(p)).filter((fid): fid is number => Boolean(fid))

    if (!vid) {
      const created = await payload.create({
        collection: 'versions',
        data: {
          asset: assetId,
          number: v.number,
          reviewStatus: 'pending',
          files: fileIds,
          ...(v.description ? { description: v.description } : {}),
        },
        depth: 0,
      })
      vid = Number(created.id)
      versionIdByKey.set(v.key, vid)
      versionReviewByKey.set(v.key, 'pending')
      result.createdVersions++

      if (v.reviewStatus !== 'pending') {
        const latestNote = v.reviews[v.reviews.length - 1]?.note
        const sr = await setReviewStatus(payload, vid, v.reviewStatus, { note: latestNote, profileId: opts.profileId })
        if (sr.changed) result.updatedReviews++
      }
    } else {
      const curStatus = versionReviewByKey.get(v.key) ?? 'pending'
      if (curStatus !== v.reviewStatus) {
        if (strategy === 'prefer-incoming' || curStatus === 'pending') {
          const latestNote = v.reviews[v.reviews.length - 1]?.note
          const sr = await setReviewStatus(payload, vid, v.reviewStatus, { note: latestNote, profileId: opts.profileId })
          if (sr.changed) result.updatedReviews++
        } else {
          result.conflictsSkipped++
        }
      }
    }
  }

  // 3. Notes
  for (const n of incoming.notes) {
    if (existingNoteKeys.has(n.key)) continue
    const targetId = n.targetKind === 'asset' ? assetIdByKey.get(n.targetKey) : versionIdByKey.get(n.targetKey)
    if (!targetId) continue
    await payload.create({
      collection: 'notes',
      data: {
        target: { relationTo: n.targetKind === 'asset' ? 'assets' : 'versions', value: targetId },
        body: plainTextToNoteDoc(n.plainText || '(imported note)'),
        ...(n.annotation ? { annotation: n.annotation } : {}),
        ...(opts.profileId ? { profile: opts.profileId } : {}),
      },
      depth: 0,
    })
    existingNoteKeys.add(n.key)
    result.createdNotes++
  }

  // 4. Audit waivers
  for (const w of incoming.waivers) {
    if (existingWaiverKeys.has(w.key)) continue
    const fid = fileIdByRelPath.get(w.fileRelPath)
    if (!fid) continue
    await payload.create({
      collection: 'audit-waivers',
      data: {
        auditId: w.auditId,
        code: w.code,
        fileId: String(fid),
        checksum: w.checksum,
        reason: w.reason,
        at: w.at || new Date().toISOString(),
      },
      depth: 0,
      overrideAccess: true,
    })
    existingWaiverKeys.add(w.key)
    result.createdWaivers++
  }

  // 5. Tag overrides (pre-indexed to avoid N+1 lookups inside the loop)
  const tagIdByName = new Map<string, number>()
  for (const t of tagsRes.docs) tagIdByName.set(String(t.name), Number(t.id))
  const existingOverrideByKey = new Map<string, { id: number | string; action?: unknown }>()
  if (incoming.tagOverrides.length > 0) {
    const neededTargetKeys = [
      ...new Set(
        incoming.tagOverrides
          .map((o) => {
            const relationTo = o.targetKind === 'asset' ? 'assets' : o.targetKind === 'version' ? 'versions' : 'files'
            const targetId =
              o.targetKind === 'asset'
                ? assetIdByKey.get(o.targetKey)
                : o.targetKind === 'version'
                  ? versionIdByKey.get(o.targetKey)
                  : fileIdByRelPath.get(o.targetKey)
            return targetId ? `${relationTo}:${targetId}` : ''
          })
          .filter(Boolean),
      ),
    ]
    for (let i = 0; i < neededTargetKeys.length; i += CHUNK) {
      const oRes = await payload.find({
        collection: 'tag-overrides',
        where: { targetKey: { in: neededTargetKeys.slice(i, i + CHUNK) } },
        select: { tag: true, targetKey: true, action: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
      for (const row of oRes.docs) {
        const tid = idNum(row.tag)
        const tk = String((row as { targetKey?: unknown }).targetKey ?? '')
        if (tid && tk) existingOverrideByKey.set(`${tid}:${tk}`, row)
      }
    }
  }
  for (const o of incoming.tagOverrides) {
    const relationTo = o.targetKind === 'asset' ? 'assets' : o.targetKind === 'version' ? 'versions' : 'files'
    const targetId =
      o.targetKind === 'asset'
        ? assetIdByKey.get(o.targetKey)
        : o.targetKind === 'version'
          ? versionIdByKey.get(o.targetKey)
          : fileIdByRelPath.get(o.targetKey)
    if (!targetId) continue
    let tagId = tagIdByName.get(o.tagName)
    if (!tagId) {
      const createdTag = await payload.create({
        collection: 'tags',
        data: { name: o.tagName, scope: 'global' },
        depth: 0,
      })
      tagId = Number(createdTag.id)
      tagIdByName.set(o.tagName, tagId)
    }
    const targetKey = `${relationTo}:${targetId}`
    const lookupKey = `${tagId}:${targetKey}`
    const cur = existingOverrideByKey.get(lookupKey)
    if (!cur) {
      const created = await payload.create({
        collection: 'tag-overrides',
        data: {
          tag: tagId,
          target: { relationTo, value: targetId },
          targetKey,
          action: o.action,
          ...(o.reason ? { reason: o.reason } : {}),
          at: o.at || new Date().toISOString(),
        },
        depth: 0,
      })
      existingOverrideByKey.set(lookupKey, created)
      result.appliedTagOverrides++
    } else {
      if (cur.action !== o.action) {
        if (strategy === 'prefer-incoming') {
          await payload.update({
            collection: 'tag-overrides',
            id: cur.id,
            data: {
              action: o.action,
              ...(o.reason ? { reason: o.reason } : {}),
              at: o.at || new Date().toISOString(),
            },
            depth: 0,
          })
          result.appliedTagOverrides++
        } else {
          result.conflictsSkipped++
        }
      }
    }
  }

  return result
}
