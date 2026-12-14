/**
 * Automatic PBR texture set detector & channel health checker.
 * Pure metadata + DB sibling queries only: never reads files from disk, never imports `fs`.
 */
import type { Payload } from 'payload'

import { BROWSER_IMAGE_EXTS, DECODED_IMAGE_EXTS } from '@/engine/image/exts'

export type PbrChannel =
  | 'albedo'
  | 'normal'
  | 'roughness'
  | 'metallic'
  | 'ao'
  | 'orm'
  | 'emissive'
  | 'height'
  | 'opacity'

export interface PbrSetMember {
  fileId: number
  name: string
  relPath: string
  channel: PbrChannel
  width?: number
  height?: number
  size: number
  url: string
  loadable: boolean
}

export interface PbrSetIssue {
  code: 'resolution-mismatch' | 'missing-normal' | 'missing-roughness' | 'missing-albedo'
  severity: 'warning' | 'info'
  message: string
}

export interface PbrTextureSet {
  stem: string
  folder: string
  members: PbrSetMember[]
  issues: PbrSetIssue[]
  hasOrmPacked: boolean
  complete: boolean
}

export const PBR_CHANNEL_LABELS: Readonly<Record<PbrChannel, string>> = {
  albedo: 'Albedo / Base Color',
  normal: 'Normal',
  orm: 'ORM (AO / Rough / Metal)',
  roughness: 'Roughness',
  metallic: 'Metallic',
  ao: 'Ambient Occlusion',
  emissive: 'Emissive',
  height: 'Height / Disp',
  opacity: 'Opacity',
}

export const PBR_IMAGE_EXTS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'tga',
  'tif',
  'tiff',
  'bmp',
  'exr',
  'hdr',
  'ktx2',
  'dds',
])

const CHANNEL_ORDER: readonly PbrChannel[] = [
  'albedo',
  'normal',
  'orm',
  'roughness',
  'metallic',
  'ao',
  'emissive',
  'height',
  'opacity',
]

const CHANNEL_RANK = new Map<PbrChannel, number>(CHANNEL_ORDER.map((c, idx) => [c, idx]))

const SINGLE_TOKEN_CHANNEL = new Map<string, PbrChannel>([
  ['albedo', 'albedo'],
  ['basecolor', 'albedo'],
  ['basecolour', 'albedo'],
  ['diffuse', 'albedo'],
  ['diff', 'albedo'],
  ['color', 'albedo'],
  ['colour', 'albedo'],
  ['col', 'albedo'],
  ['bc', 'albedo'],
  ['normal', 'normal'],
  ['normalgl', 'normal'],
  ['normaldx', 'normal'],
  ['nrm', 'normal'],
  ['norm', 'normal'],
  ['nor', 'normal'],
  ['nmap', 'normal'],
  ['roughness', 'roughness'],
  ['rough', 'roughness'],
  ['rgh', 'roughness'],
  ['gloss', 'roughness'],
  ['glossiness', 'roughness'],
  ['metallic', 'metallic'],
  ['metalness', 'metallic'],
  ['metal', 'metallic'],
  ['met', 'metallic'],
  ['ao', 'ao'],
  ['ambientocclusion', 'ao'],
  ['occlusion', 'ao'],
  ['occ', 'ao'],
  ['orm', 'orm'],
  ['arm', 'orm'],
  ['rma', 'orm'],
  ['mrao', 'orm'],
  ['aorm', 'orm'],
  ['emissive', 'emissive'],
  ['emission', 'emissive'],
  ['emit', 'emissive'],
  ['glow', 'emissive'],
  ['height', 'height'],
  ['displacement', 'height'],
  ['disp', 'height'],
  ['bump', 'height'],
  ['opacity', 'opacity'],
  ['alpha', 'opacity'],
  ['mask', 'opacity'],
  ['transparency', 'opacity'],
])

const COMPOUND_CHANNEL_RE: readonly [string, string, PbrChannel][] = [
  ['base', 'color', 'albedo'],
  ['base', 'colour', 'albedo'],
  ['ambient', 'occlusion', 'ao'],
]

const TRAILING_MODIFIER_RE = /^(?:(?:[1-8]k)|512|1024|2048|4096|8192|8bit|16bit|32bit|srgb|linear|lin|raw|dx|gl|opengl|directx|ue|unity|godot)$/i

export interface ParsedPbrName {
  stem: string
  channel: PbrChannel
  token: string
}

/**
 * Extracts a material stem and normalized PBR channel from texture filenames such as
 * `BrickWall_BaseColor_2K.png`, `BrickWall_NormalGL.png`, `BrickWall_ORM.tga`, or `T_Rock_nrm.png`.
 */
export function parsePbrTextureName(filename: string): ParsedPbrName | null {
  const dotIdx = filename.lastIndexOf('.')
  if (dotIdx <= 0) return null
  const ext = filename.slice(dotIdx + 1).toLowerCase()
  if (!PBR_IMAGE_EXTS.has(ext)) return null

  const base = filename.slice(0, dotIdx)
  // Tokenize keeping separators so the original stem formatting can be recovered cleanly.
  const parts = base.split(/([_.\-\s]+)/)
  // Expect alternating [word, sep, word, ...] with at least 3 segments (stem + sep + channel).
  const words: { word: string; startIdx: number }[] = []
  let offset = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? ''
    if (i % 2 === 0 && part.length > 0) {
      words.push({ word: part, startIdx: offset })
    }
    offset += part.length
  }
  if (words.length < 2) return null

  let endWordIdx = words.length - 1
  while (endWordIdx >= 1 && TRAILING_MODIFIER_RE.test(words[endWordIdx]!.word)) {
    endWordIdx--
  }
  if (endWordIdx < 1) return null

  // Match compound two-word channels like `_base_color` or `_ambient_occlusion`.
  if (endWordIdx >= 2) {
    const prev = words[endWordIdx - 1]!.word.toLowerCase()
    const curr = words[endWordIdx]!.word.toLowerCase()
    for (const [w1, w2, ch] of COMPOUND_CHANNEL_RE) {
      if (prev === w1 && curr === w2) {
        const stemEnd = words[endWordIdx - 1]!.startIdx
        const stem = base.slice(0, stemEnd).replace(/[_.\-\s]+$/, '')
        if (!stem) return null
        return { stem, channel: ch, token: `${prev}_${curr}` }
      }
    }
  }

  const lastWord = words[endWordIdx]!.word.toLowerCase()
  const channel = SINGLE_TOKEN_CHANNEL.get(lastWord)
  if (!channel) return null

  const stem = base.slice(0, words[endWordIdx]!.startIdx).replace(/[_.\-\s]+$/, '')
  if (!stem) return null
  return { stem, channel, token: lastWord }
}

/** Evaluates resolution mismatches and missing core PBR channels within a texture set. */
export function evaluatePbrSetIssues(members: readonly PbrSetMember[]): PbrSetIssue[] {
  const issues: PbrSetIssue[] = []
  const byDims = new Map<string, string[]>()
  for (const m of members) {
    if (m.width && m.height && m.width > 0 && m.height > 0) {
      const key = `${m.width}x${m.height}`
      const list = byDims.get(key) ?? []
      list.push(PBR_CHANNEL_LABELS[m.channel])
      byDims.set(key, list)
    }
  }
  if (byDims.size > 1) {
    const summary = [...byDims.entries()].map(([dim, labels]) => `${dim} (${labels.join(', ')})`).join(' vs ')
    issues.push({
      code: 'resolution-mismatch',
      severity: 'warning',
      message: `Texture resolution mismatch across material maps: ${summary}.`,
    })
  }

  const present = new Set(members.map((m) => m.channel))
  const hasAlbedo = present.has('albedo')
  const hasNormal = present.has('normal')
  const hasRough = present.has('roughness') || present.has('orm')

  if (hasAlbedo && members.length >= 2 && !hasNormal) {
    issues.push({
      code: 'missing-normal',
      severity: 'info',
      message: 'Normal map is missing from this material set.',
    })
  }
  if (hasAlbedo && hasNormal && !hasRough) {
    issues.push({
      code: 'missing-roughness',
      severity: 'info',
      message: 'Roughness (or packed ORM) map is missing from this material set.',
    })
  }
  if (!hasAlbedo && hasNormal && hasRough) {
    issues.push({
      code: 'missing-albedo',
      severity: 'info',
      message: 'Albedo / Base Color map is missing from this material set.',
    })
  }
  return issues
}

function folderOf(relPath: string): string {
  const norm = relPath.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(0, idx) : ''
}

function previewUrlFor(id: number, extRaw: string): { url: string; loadable: boolean } {
  const ext = extRaw.replace(/^\./, '').toLowerCase()
  if (DECODED_IMAGE_EXTS.has(ext)) return { url: `/files/${id}/image`, loadable: true }
  if (BROWSER_IMAGE_EXTS.has(ext)) return { url: `/files/${id}/raw`, loadable: true }
  return { url: `/files/${id}/raw`, loadable: false }
}

/**
 * Finds sibling PBR textures in the exact same folder that share the target file's parsed
 * material stem. Returns `null` when fewer than 2 matching maps exist.
 */
export async function detectPbrTextureSet(
  payload: Payload,
  file: { id: number; sourceId: string; relPath: string; name: string },
): Promise<PbrTextureSet | null> {
  const parsed = parsePbrTextureName(file.name)
  if (!parsed) return null

  const folder = folderOf(file.relPath)
  const prefix = folder ? `${folder}/` : ''
  const targetStem = parsed.stem.toLowerCase()

  const candidates = await payload.find({
    collection: 'files',
    where: {
      and: [
        { sourceId: { equals: String(file.sourceId) } },
        { status: { equals: 'present' } },
        { class: { not_equals: 'code' } },
        ...(prefix ? [{ relPath: { like: `${prefix}%` } }] : []),
      ],
    },
    limit: 400,
    pagination: false,
    depth: 0,
  })

  const matched: { doc: (typeof candidates.docs)[number]; channel: PbrChannel }[] = []
  for (const doc of candidates.docs) {
    const rel = String(doc.relPath ?? '').replace(/\\/g, '/')
    if (folderOf(rel) !== folder) continue
    const siblingParsed = parsePbrTextureName(String(doc.name ?? ''))
    if (!siblingParsed) continue
    if (siblingParsed.stem.toLowerCase() !== targetStem) continue
    matched.push({ doc, channel: siblingParsed.channel })
  }

  if (matched.length < 2) return null

  const memberIds = matched.map((m) => String(m.doc.id))
  const metaRes = await payload.find({
    collection: 'file-metadata',
    where: {
      and: [{ fileRecordId: { in: memberIds } }, { analyzer: { equals: 'image' } }],
    },
    limit: 0,
    pagination: false,
    depth: 0,
  })

  const dimsByFile = new Map<string, { width?: number; height?: number }>()
  for (const row of metaRes.docs) {
    if (row.error || !row.data || typeof row.data !== 'object' || Array.isArray(row.data)) continue
    const d = row.data as Record<string, unknown>
    const w = typeof d.width === 'number' && Number.isFinite(d.width) && d.width > 0 ? d.width : undefined
    const h = typeof d.height === 'number' && Number.isFinite(d.height) && d.height > 0 ? d.height : undefined
    if (w && h) dimsByFile.set(String(row.fileRecordId), { width: w, height: h })
  }

  const members: PbrSetMember[] = matched
    .map(({ doc, channel }) => {
      const id = Number(doc.id)
      const ext = String(doc.ext ?? String(doc.name ?? '').split('.').pop() ?? '')
      const dims = dimsByFile.get(String(doc.id))
      const { url, loadable } = previewUrlFor(id, ext)
      return {
        fileId: id,
        name: String(doc.name),
        relPath: String(doc.relPath),
        channel,
        width: dims?.width,
        height: dims?.height,
        size: Number(doc.size ?? 0),
        url,
        loadable,
      }
    })
    .sort((a, b) => {
      const rankDiff = (CHANNEL_RANK.get(a.channel) ?? 99) - (CHANNEL_RANK.get(b.channel) ?? 99)
      return rankDiff !== 0 ? rankDiff : a.name.localeCompare(b.name)
    })

  const issues = evaluatePbrSetIssues(members)
  const channels = new Set(members.map((m) => m.channel))
  const hasOrmPacked = channels.has('orm')
  const hasMismatch = issues.some((i) => i.code === 'resolution-mismatch')
  const complete = channels.has('albedo') && channels.has('normal') && (channels.has('roughness') || hasOrmPacked) && !hasMismatch

  return {
    stem: parsed.stem,
    folder,
    members,
    issues,
    hasOrmPacked,
    complete,
  }
}
