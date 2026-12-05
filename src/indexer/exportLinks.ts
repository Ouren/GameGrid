/**
 * Export to authoring-file links (docs/contracts/integrations-top5.md §4). For each exported asset,
 * finds the files it was probably made from, by name and folder alone. It works on the index: it
 * never touches the disk, so no authoring file is ever opened.
 *
 * Results are derived metadata on the export (`file-metadata`, analyzer 'export-links', data
 * `ExportLinksData`) and the derived tag 'stale-export'. User tag overrides are stored apart and
 * are never touched.
 */
import type { Payload } from 'payload'

import { applyDerivedTags } from '../model/tags'
import { inTransaction } from '../model/tx'
import type { File as FileRecord } from '../payload-types'

export const EXPORT_LINKS_ANALYZER = 'export-links'
export const EXPORT_LINKS_VERSION = 1
export const STALE_TAG = 'stale-export'
/** An authoring file this much newer than its export (or more) makes the export stale. */
export const STALE_AFTER_MS = 60_000
/** Links kept per export, newest first: a folder of numbered saves must not grow without bound. */
export const MAX_LINKS = 20

export const EXPORT_EXTS: ReadonlySet<string> = new Set(['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae', 'png', 'tga', 'dds', 'webp'])
export const AUTHORING_EXTS: ReadonlySet<string> = new Set(['blend', 'ma', 'mb', 'max', 'c4d', 'ztl', 'spp', 'sbs', 'psd', 'kra', 'aseprite', 'xcf'])
const WORK_FOLDERS: ReadonlySet<string> = new Set(['source', 'src', 'work'])
const SUFFIX = /_(?:v\d+|final|export|low|high)$/

/**
 * 'same-folder': next to the export. 'parent-source': in the parent folder, which is named
 * source, src or work. 'sibling-source': in such a folder beside the export's own folder.
 */
export type LinkRule = 'same-folder' | 'parent-source' | 'sibling-source'
export interface AuthoringLink {
  fileId: number | string
  rule: LinkRule
}
export interface ExportLinksData {
  authoring: AuthoringLink[]
}

export interface LinkInput {
  id: number | string
  relPath: string
  mtimeMs: number
}
export interface ExportLink {
  authoring: AuthoringLink[]
  stale: boolean
}

/** The name two related files share: lower case, no extension, no version or variant suffixes. */
export function linkStem(name: string): string {
  const dot = name.lastIndexOf('.')
  let stem = (dot > 0 ? name.slice(0, dot) : name).toLowerCase()
  for (;;) {
    const m = SUFFIX.exec(stem)
    if (!m || m.index === 0) return stem
    stem = stem.slice(0, m.index)
  }
}

function split(relPath: string) {
  const slash = relPath.lastIndexOf('/')
  const dir = slash < 0 ? '' : relPath.slice(0, slash)
  const name = relPath.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  return { dir, name, ext: dot > 0 ? name.slice(dot + 1).toLowerCase() : '' }
}

const parentOf = (dir: string) => dir.slice(0, Math.max(0, dir.lastIndexOf('/')))
const baseOf = (dir: string) => dir.slice(dir.lastIndexOf('/') + 1).toLowerCase()

/**
 * Pure matching over one source's files. Returns an entry only for exports with at least one link.
 * A match in the export's own folder wins; the source/src/work folders are looked at only when
 * there is none. Folder and file names compare without regard to case.
 */
export function findExportLinks(files: readonly LinkInput[]): Map<number | string, ExportLink> {
  const exports: { file: LinkInput; dir: string; stem: string }[] = []
  /** lower-case folder -> stem -> authoring files in it */
  const authoring = new Map<string, Map<string, LinkInput[]>>()
  /** lower-case folder -> its source/src/work child folders that hold authoring files */
  const workChildren = new Map<string, Set<string>>()

  for (const file of files) {
    const { dir: rawDir, name, ext } = split(file.relPath)
    const isExport = EXPORT_EXTS.has(ext)
    if (!isExport && !AUTHORING_EXTS.has(ext)) continue
    const dir = rawDir.toLowerCase()
    const stem = linkStem(name)
    if (isExport) {
      exports.push({ file, dir, stem })
      continue
    }
    let stems = authoring.get(dir)
    if (!stems) authoring.set(dir, (stems = new Map()))
    const list = stems.get(stem)
    if (list) list.push(file)
    else stems.set(stem, [file])
    if (dir && WORK_FOLDERS.has(baseOf(dir))) {
      const parent = parentOf(dir)
      const set = workChildren.get(parent)
      if (set) set.add(dir)
      else workChildren.set(parent, new Set([dir]))
    }
  }

  // Newest first, once per list, so many exports sharing a name do not each sort it again.
  for (const stems of authoring.values()) {
    for (const list of stems.values()) list.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.relPath < b.relPath ? -1 : 1))
  }

  const out = new Map<number | string, ExportLink>()
  for (const { file, dir, stem } of exports) {
    const found: { file: LinkInput; rule: LinkRule }[] = []
    const take = (folder: string, rule: LinkRule) => {
      for (const f of authoring.get(folder)?.get(stem)?.slice(0, MAX_LINKS) ?? []) found.push({ file: f, rule })
    }
    take(dir, 'same-folder')
    if (!found.length && dir) {
      const parent = parentOf(dir)
      if (parent && WORK_FOLDERS.has(baseOf(parent))) take(parent, 'parent-source')
      for (const folder of workChildren.get(parent) ?? []) if (folder !== dir) take(folder, 'sibling-source')
      found.sort((a, b) => b.file.mtimeMs - a.file.mtimeMs || (a.file.relPath < b.file.relPath ? -1 : 1))
    }
    if (!found.length) continue
    const kept = found.slice(0, MAX_LINKS)
    out.set(file.id, {
      authoring: kept.map((l) => ({ fileId: l.file.id, rule: l.rule })),
      stale: kept[0].file.mtimeMs - file.mtimeMs > STALE_AFTER_MS,
    })
  }
  return out
}

export interface LinkReport {
  /** Exports with at least one authoring file. */
  linked: number
  stale: number
  /** Exports whose stored links or stale tag changed in this run. */
  updated: number
}

const CHUNK = 400
const chunks = <T>(items: T[]): T[][] => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK))
const signature = (links: AuthoringLink[] | undefined) => JSON.stringify(links?.map((l) => [String(l.fileId), l.rule]))

/**
 * Brings one source's stored links and stale tags in step with its index. Writes only what differs,
 * so a run that finds nothing new writes nothing. Missing files neither link nor get linked;
 * offline ones keep their links.
 */
export async function linkExports(payload: Payload, sourceId: string, opts: { signal?: AbortSignal } = {}): Promise<LinkReport> {
  const { signal } = opts
  const all = (
    await payload.find({
      collection: 'files',
      where: { sourceId: { equals: sourceId } },
      select: { relPath: true, mtimeMs: true, checksum: true, status: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
  ).docs as Pick<FileRecord, 'id' | 'relPath' | 'mtimeMs' | 'checksum' | 'status'>[]
  const byKey = new Map(all.map((f) => [String(f.id), f]))
  const links = findExportLinks(all.filter((f) => f.status !== 'missing'))

  // What is stored now, restricted to this source's files.
  const rows = new Map<string, { id: number | string; data: unknown }>()
  const stored = await payload.find({
    collection: 'file-metadata',
    where: { analyzer: { equals: EXPORT_LINKS_ANALYZER } },
    select: { fileRecordId: true, data: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  for (const r of stored.docs) if (byKey.has(r.fileRecordId!)) rows.set(r.fileRecordId!, { id: r.id, data: r.data })

  const tagged = new Set<string>()
  const assigned = await payload.find({
    collection: 'tag-assignments',
    where: { analyzer: { equals: EXPORT_LINKS_ANALYZER } },
    select: { targetKey: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  for (const a of assigned.docs) {
    const [relation, id] = (a.targetKey ?? '').split(':')
    if (relation === 'files' && byKey.has(id)) tagged.add(id)
  }

  const wanted = new Map([...links].map(([id, l]) => [String(id), l]))
  const updated = new Set<string>()
  const analyzedAt = new Date().toISOString()

  const toWrite: { key: string; link: ExportLink; row?: { id: number | string; data: unknown } }[] = []
  for (const [key, link] of wanted) {
    const row = rows.get(key)
    if (row && signature((row.data as ExportLinksData | null)?.authoring) === signature(link.authoring)) continue
    toWrite.push({ key, link, row })
  }
  for (const batch of chunks(toWrite)) {
    signal?.throwIfAborted()
    await inTransaction(payload, async (req) => {
      for (const { key, link, row } of batch) {
        const data = { authoring: link.authoring } as unknown as Record<string, unknown>
        const checksum = byKey.get(key)!.checksum || 'none'
        if (row) await payload.update({ collection: 'file-metadata', id: row.id, data: { data, checksum, analyzedAt }, req, depth: 0 })
        else {
          await payload.create({
            collection: 'file-metadata',
            data: { fileRecordId: key, analyzer: EXPORT_LINKS_ANALYZER, analyzerVersion: EXPORT_LINKS_VERSION, checksum, data, analyzedAt },
            req,
            depth: 0,
          })
        }
        updated.add(key)
      }
    })
  }

  const gone = [...rows].filter(([key]) => !wanted.has(key))
  for (const batch of chunks(gone)) {
    signal?.throwIfAborted()
    await payload.delete({ collection: 'file-metadata', where: { id: { in: batch.map(([, r]) => r.id) } }, depth: 0 })
    for (const [key] of batch) updated.add(key)
  }

  const stale = new Set([...wanted].filter(([, l]) => l.stale).map(([key]) => key))
  const tagDiffs = [...new Set([...stale, ...tagged])].filter((key) => stale.has(key) !== tagged.has(key))
  for (const batch of chunks(tagDiffs)) {
    signal?.throwIfAborted()
    await inTransaction(payload, async (req) => {
      for (const key of batch) {
        await applyDerivedTags(payload, { relationTo: 'files', value: byKey.get(key)!.id }, EXPORT_LINKS_ANALYZER, stale.has(key) ? [STALE_TAG] : [], req)
        updated.add(key)
      }
    })
  }

  return { linked: wanted.size, stale: stale.size, updated: updated.size }
}

/** For a file page: the authoring files this export was made from, newest first. */
export async function madeFrom(payload: Payload, exportFileId: number | string): Promise<AuthoringLink[]> {
  const rows = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(exportFileId) } }, { analyzer: { equals: EXPORT_LINKS_ANALYZER } }] },
    limit: 1,
    depth: 0,
  })
  return (rows.docs[0]?.data as ExportLinksData | null | undefined)?.authoring ?? []
}

/** The reverse list for a file page: the exports made from this authoring file. */
export async function exportsMadeFrom(payload: Payload, authoringFileId: number | string): Promise<{ fileId: number | string; rule: LinkRule }[]> {
  const key = String(authoringFileId)
  const rows = await payload.find({
    collection: 'file-metadata',
    where: { analyzer: { equals: EXPORT_LINKS_ANALYZER } },
    select: { fileRecordId: true, data: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const out: { fileId: number | string; rule: LinkRule }[] = []
  for (const r of rows.docs) {
    const hit = (r.data as ExportLinksData | null)?.authoring?.find((l) => String(l.fileId) === key)
    if (hit) out.push({ fileId: /^\d+$/.test(r.fileRecordId!) ? Number(r.fileRecordId) : r.fileRecordId!, rule: hit.rule })
  }
  return out
}
