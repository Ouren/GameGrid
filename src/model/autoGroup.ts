/**
 * Smart Auto-Asset & Version Grouping engine ("Zero-Data-Entry Producer").
 * Proposes assets, version chains, PBR texture sets, and authoring-source links strictly from
 * index metadata and the project's naming schema. Never reads or writes files on disk.
 */
import type { Payload } from 'payload'

import { AUTHORING_EXTS, EXPORT_EXTS, findExportLinks, linkExports, linkStem, type LinkRule } from '../indexer/exportLinks'
import { getActiveSchema } from '../naming/active'
import { ASSET_TYPES, type AssetType } from '../naming/assetFromFiles'
import { evaluateName } from '../naming/evaluate'
import { emptySchema, type NamingSchema } from '../naming/schema'
import { engineHiddenIds } from './engineFiles'
import { createAssetWithV1, recordNextVersion } from './entityLifecycle'
import { parsePbrTextureName, type PbrChannel } from './pbrSets'
import { chunked } from './tx'

export const DEFAULT_MAX_PROPOSALS = 150
export const MAX_APPLY_PROPOSALS = 100
export const MAX_FILES_PER_ASSET = 500

export interface AutoGroupInputFile {
  id: number
  sourceId: string
  name: string
  relPath: string
  ext: string
  assetType: string
  class: string
  mtimeMs: number
}

export interface ExistingAssetInfo {
  id: number
  name: string
  assetType: AssetType
  fileIds: number[]
}

export interface AutoGroupFileRef {
  fileId: number
  name: string
  relPath: string
  ext: string
  role: 'export' | 'pbr' | 'source' | 'other'
  channel?: PbrChannel
  versionTag?: string | null
  versionOrder?: number | null
}

export interface AutoGroupVersionPlan {
  label: string
  order: number
  fileIds: number[]
  files: AutoGroupFileRef[]
}

export interface AutoGroupSourceLink {
  sourceFileId: number
  sourceName: string
  exportFileId: number
  exportName: string
  rule: LinkRule | 'stem-family'
}

export interface AutoGroupProposal {
  key: string
  action: 'create-asset' | 'append-versions'
  existingAssetId: number | null
  name: string
  assetType: AssetType
  folder: string
  reasons: string[]
  versions: AutoGroupVersionPlan[]
  sharedFiles: AutoGroupFileRef[]
  sourceLinks: AutoGroupSourceLink[]
  allFileIds: number[]
}

export interface AutoGroupPlan {
  scannedFiles: number
  alreadyTrackedFiles: number
  proposals: AutoGroupProposal[]
  truncated: boolean
}

export interface ApplyProposalInput {
  name: string
  assetType: AssetType
  action: 'create-asset' | 'append-versions'
  existingAssetId?: number | null
  versions: { label: string; fileIds: number[] }[]
  sharedFileIds: number[]
}

export interface ApplyAutoGroupResult {
  createdAssets: number
  updatedAssets: number
  createdVersions: number
  linkedSources: number
  assetIds: number[]
  errors: string[]
}

const CHILD_BUCKET_FOLDERS = new Set([
  'textures',
  'texture',
  'tex',
  'materials',
  'material',
  'mats',
  'source',
  'src',
  'work',
  'exports',
  'export',
  'meshes',
  'mesh',
  'models',
  'fbx',
  'glb',
  'prefabs',
  'lod',
  'lods',
])

const ENGINE_PREFIX_RE = /^(?:SM|SKM|SK|T|MI|MT|M|SFX|S|ANIM|A|VFX|FX|UI|BP|PF)_/i
const TRAILING_VARIANT_RE = /(?:[_\-. ](?:final|export|low|high|lod\d+))+$/i
const VERSION_SUFFIX_RE = /^(.*?)[_\-. ]+(?:version|ver|v)(\d{1,4})$/i

const PREFIX_TYPE_MAP: readonly [RegExp, AssetType][] = [
  [/^(?:SKM|SK)_/i, 'character'],
  [/^SM_/i, 'prop'],
  [/^(?:ANIM|A)_/i, 'animation'],
  [/^(?:VFX|FX)_/i, 'vfx'],
  [/^UI_/i, 'ui'],
  [/^(?:SFX|S)_/i, 'audio'],
]

const FOLDER_TYPE_MAP: Readonly<Record<string, AssetType>> = {
  character: 'character',
  characters: 'character',
  enemy: 'character',
  enemies: 'character',
  npc: 'character',
  npcs: 'character',
  environment: 'environment',
  environments: 'environment',
  env: 'environment',
  level: 'environment',
  levels: 'environment',
  terrain: 'environment',
  prop: 'prop',
  props: 'prop',
  weapon: 'prop',
  weapons: 'prop',
  vfx: 'vfx',
  fx: 'vfx',
  particle: 'vfx',
  particles: 'vfx',
  ui: 'ui',
  hud: 'ui',
  icon: 'ui',
  icons: 'ui',
  audio: 'audio',
  sound: 'audio',
  sounds: 'audio',
  sfx: 'audio',
  music: 'audio',
  animation: 'animation',
  animations: 'animation',
  anim: 'animation',
  anims: 'animation',
}

const isValidAssetType = (v: string): v is AssetType => (ASSET_TYPES as readonly string[]).includes(v)

const normPath = (p: string): string => p.replace(/\\/g, '/')

function folderOf(relPath: string): string {
  const n = normPath(relPath)
  const idx = n.lastIndexOf('/')
  return idx >= 0 ? n.slice(0, idx) : ''
}

function parentDir(dir: string): string {
  const idx = dir.lastIndexOf('/')
  return idx >= 0 ? dir.slice(0, idx) : ''
}

function baseDir(dir: string): string {
  const idx = dir.lastIndexOf('/')
  return idx >= 0 ? dir.slice(idx + 1) : dir
}

function scopeDirOf(dir: string): string {
  if (!dir) return ''
  if (CHILD_BUCKET_FOLDERS.has(baseDir(dir).toLowerCase())) {
    return parentDir(dir)
  }
  return dir
}

function extOf(name: string, fallbackExt: string): string {
  const clean = fallbackExt.replace(/^\./, '').toLowerCase()
  if (clean) return clean
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

function baseNameOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

function tokenOf(parsed: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(parsed).find((k) => k.toLowerCase() === name)
  return key === undefined ? undefined : parsed[key]
}

function stripVariantAndPrefix(stem: string): { key: string; display: string; prefixMatch: string | null } {
  let clean = stem.replace(TRAILING_VARIANT_RE, '').replace(/[_\-. ]+$/, '')
  const prefixM = ENGINE_PREFIX_RE.exec(clean)
  const prefixMatch = prefixM ? prefixM[0] : null
  if (prefixMatch && clean.length > prefixMatch.length) {
    clean = clean.slice(prefixMatch.length)
  }
  clean = clean.replace(/^[_\-. ]+|[_\-. ]+$/g, '')
  const display = clean || stem
  return { key: display.toLowerCase(), display, prefixMatch }
}

function inferAssetType(
  schemaType: string | undefined,
  rawStems: readonly string[],
  folderPath: string,
  fileTypes: readonly string[],
): AssetType {
  if (schemaType) {
    const low = schemaType.toLowerCase()
    if (isValidAssetType(low)) return low
  }
  for (const stem of rawStems) {
    for (const [re, t] of PREFIX_TYPE_MAP) {
      if (re.test(stem)) return t
    }
  }
  const segs = normPath(folderPath).split('/').filter(Boolean).reverse()
  for (const seg of segs) {
    const mapped = FOLDER_TYPE_MAP[seg.toLowerCase()]
    if (mapped) return mapped
  }
  if (fileTypes.length > 0 && fileTypes.every((t) => t === 'audio')) return 'audio'
  return 'other'
}

interface ParsedFile {
  file: AutoGroupInputFile
  ref: AutoGroupFileRef
  scopeDir: string
  familyKey: string
  displayName: string
  rawStem: string
  schemaAsset: boolean
  schemaType?: string
}

function classifyFile(file: AutoGroupInputFile, schema: NamingSchema): ParsedFile {
  const ext = extOf(file.name, file.ext)
  const rawBase = baseNameOf(file.name)
  const dir = folderOf(file.relPath)
  const scopeDir = scopeDirOf(dir)

  const pbr = parsePbrTextureName(file.name)
  let role: AutoGroupFileRef['role'] = 'other'
  let channel: PbrChannel | undefined
  if (pbr) {
    role = 'pbr'
    channel = pbr.channel
  } else if (AUTHORING_EXTS.has(ext)) {
    role = 'source'
  } else if (EXPORT_EXTS.has(ext)) {
    role = 'export'
  }

  const evalRes = evaluateName(file.relPath, file.class, schema)
  const parsedTokens = evalRes.status === 'not-covered' ? {} : evalRes.parsed
  const schemaAssetToken = tokenOf(parsedTokens, 'asset')
  const schemaVersionToken = tokenOf(parsedTokens, 'version')
  const schemaTypeToken = tokenOf(parsedTokens, 'type')

  let stemForFamily = pbr ? pbr.stem : rawBase
  let versionOrder: number | null = null
  let versionTag: string | null = null

  if (schemaVersionToken && /^\d{1,4}$/.test(schemaVersionToken)) {
    versionOrder = Number(schemaVersionToken)
    versionTag = `v${schemaVersionToken}`
  }

  const verMatch = VERSION_SUFFIX_RE.exec(stemForFamily)
  if (verMatch && verMatch[1]) {
    if (versionOrder === null) {
      versionOrder = Number(verMatch[2])
      versionTag = `v${verMatch[2]}`
    }
    stemForFamily = verMatch[1]
  } else if (schemaVersionToken) {
    const idx = stemForFamily.lastIndexOf(schemaVersionToken)
    if (idx > 0) {
      stemForFamily = (
        stemForFamily.slice(0, idx).replace(/[_\-. ]+(?:version|ver|v)$/i, '').replace(/[_\-. ]+$/, '') +
        stemForFamily.slice(idx + schemaVersionToken.length)
      ).replace(/[_\-. ]+$/, '')
    }
  }

  let familyKey: string
  let displayName: string
  if (schemaAssetToken) {
    const norm = stripVariantAndPrefix(schemaAssetToken)
    familyKey = norm.key
    displayName = schemaAssetToken.trim()
  } else {
    const norm = stripVariantAndPrefix(stemForFamily)
    familyKey = norm.key
    displayName = norm.display
  }

  const ref: AutoGroupFileRef = {
    fileId: file.id,
    name: file.name,
    relPath: normPath(file.relPath),
    ext,
    role,
    ...(channel ? { channel } : {}),
    ...(versionTag ? { versionTag, versionOrder } : {}),
  }

  return {
    file,
    ref,
    scopeDir,
    familyKey,
    displayName: displayName || rawBase || file.name,
    rawStem: rawBase,
    schemaAsset: Boolean(schemaAssetToken),
    schemaType: schemaTypeToken,
  }
}

function chooseDisplayName(items: readonly ParsedFile[]): string {
  // Prefer schema-extracted asset name, then export/source display names, then shortest clean name.
  const schemaHit = items.find((i) => i.schemaAsset)
  if (schemaHit) return schemaHit.displayName
  const ranked = [...items].sort((a, b) => {
    const roleScore = (r: AutoGroupFileRef['role']) => (r === 'export' ? 0 : r === 'source' ? 1 : r === 'pbr' ? 2 : 3)
    const diff = roleScore(a.ref.role) - roleScore(b.ref.role)
    if (diff !== 0) return diff
    return a.displayName.length - b.displayName.length || a.displayName.localeCompare(b.displayName)
  })
  return ranked[0]?.displayName ?? 'Untitled'
}

/**
 * Pure proposal generator: groups untracked non-code files into candidate Assets, version chains,
 * PBR texture sets, and authoring-source links.
 */
export function proposeAssetGroups(
  files: readonly AutoGroupInputFile[],
  opts?: {
    schema?: NamingSchema
    trackedFileIds?: ReadonlySet<number>
    existingAssets?: readonly ExistingAssetInfo[]
    includeSingles?: boolean
    maxProposals?: number
  },
): AutoGroupPlan {
  const schema = opts?.schema ?? emptySchema()
  const tracked = opts?.trackedFileIds ?? new Set<number>()
  const existingByName = new Map<string, ExistingAssetInfo>()
  for (const a of opts?.existingAssets ?? []) {
    const k = a.name.trim().toLowerCase()
    if (k && !existingByName.has(k)) existingByName.set(k, a)
  }
  const maxProposals = opts?.maxProposals ?? DEFAULT_MAX_PROPOSALS

  const nonCode = files.filter((f) => f.class !== 'code')
  let alreadyTrackedFiles = 0
  const untracked: AutoGroupInputFile[] = []
  for (const f of nonCode) {
    if (tracked.has(f.id)) {
      alreadyTrackedFiles++
    } else {
      untracked.push(f)
    }
  }

  // Group files by (sourceId, scopeDir, familyKey).
  const groups = new Map<string, ParsedFile[]>()
  for (const file of untracked) {
    const parsed = classifyFile(file, schema)
    const key = `${file.sourceId}::${parsed.scopeDir.toLowerCase()}::${parsed.familyKey}`
    let list = groups.get(key)
    if (!list) {
      list = []
      groups.set(key, list)
    }
    list.push(parsed)
  }

  // Run export-link matcher per source so source->export rules match GameGrid's indexer.
  const exportLinksBySource = new Map<string, ReturnType<typeof findExportLinks>>()
  const filesBySource = new Map<string, AutoGroupInputFile[]>()
  for (const f of untracked) {
    let arr = filesBySource.get(f.sourceId)
    if (!arr) {
      arr = []
      filesBySource.set(f.sourceId, arr)
    }
    arr.push(f)
  }
  for (const [sid, list] of filesBySource) {
    exportLinksBySource.set(
      sid,
      findExportLinks(list.map((f) => ({ id: f.id, relPath: normPath(f.relPath), mtimeMs: f.mtimeMs }))),
    )
  }

  const proposals: AutoGroupProposal[] = []

  for (const [key, items] of groups) {
    const name = chooseDisplayName(items)
    const existing = existingByName.get(name.trim().toLowerCase()) ?? null
    const hasSchemaAsset = items.some((i) => i.schemaAsset)

    if (!opts?.includeSingles && items.length < 2 && !hasSchemaAsset && !existing) {
      continue
    }

    const exportsItems = items.filter((i) => i.ref.role === 'export')
    const otherItems = items.filter((i) => i.ref.role === 'other')
    const pbrItems = items.filter((i) => i.ref.role === 'pbr')
    const sourceItems = items.filter((i) => i.ref.role === 'source')

    const primaryItems =
      exportsItems.length > 0 || otherItems.length > 0 ? [...exportsItems, ...otherItems] : [...items]
    const sharedItems =
      exportsItems.length > 0 || otherItems.length > 0 ? [...pbrItems, ...sourceItems] : []

    const versionBuckets = new Map<number, { label: string; items: ParsedFile[] }>()
    const unversionedPrimary: ParsedFile[] = []
    for (const item of primaryItems) {
      if (item.ref.versionOrder != null) {
        const order = item.ref.versionOrder
        let bucket = versionBuckets.get(order)
        if (!bucket) {
          bucket = { label: item.ref.versionTag ?? `v${order}`, items: [] }
          versionBuckets.set(order, bucket)
        }
        bucket.items.push(item)
      } else {
        unversionedPrimary.push(item)
      }
    }

    let versions: AutoGroupVersionPlan[]
    const sharedFiles = sharedItems.map((i) => i.ref).sort((a, b) => a.name.localeCompare(b.name))
    const sharedFileIds = sharedFiles.map((f) => f.fileId)

    if (versionBuckets.size >= 2) {
      const sortedOrders = [...versionBuckets.keys()].sort((a, b) => a - b)
      versions = sortedOrders.map((order, idx) => {
        const bucket = versionBuckets.get(order)!
        const isLast = idx === sortedOrders.length - 1
        const filesHere = [...bucket.items.map((i) => i.ref)]
        if (isLast && unversionedPrimary.length > 0) {
          filesHere.push(...unversionedPrimary.map((i) => i.ref))
        }
        const sortedFiles = filesHere.sort((a, b) => a.name.localeCompare(b.name))
        return {
          label: bucket.label,
          order,
          fileIds: [...new Set(sortedFiles.map((f) => f.fileId))],
          files: sortedFiles,
        }
      })
    } else {
      const allSorted = items.map((i) => i.ref).sort((a, b) => a.name.localeCompare(b.name))
      versions = [
        {
          label: items.find((i) => i.ref.versionTag)?.ref.versionTag ?? 'v1',
          order: 1,
          fileIds: [...new Set(allSorted.map((f) => f.fileId))],
          files: allSorted,
        },
      ]
    }

    // Collect authoring source links within this group.
    const itemById = new Map(items.map((i) => [i.file.id, i]))
    const sourceLinks: AutoGroupSourceLink[] = []
    const linkSeen = new Set<string>()
    const sourceExportLinks = exportLinksBySource.get(items[0]!.file.sourceId)

    for (const exp of exportsItems) {
      const found = sourceExportLinks?.get(exp.file.id)
      if (!found) continue
      for (const l of found.authoring) {
        const srcId = Number(l.fileId)
        const srcItem = itemById.get(srcId)
        if (!srcItem) continue
        const pairKey = `${srcId}->${exp.file.id}`
        if (linkSeen.has(pairKey)) continue
        linkSeen.add(pairKey)
        sourceLinks.push({
          sourceFileId: srcId,
          sourceName: srcItem.file.name,
          exportFileId: exp.file.id,
          exportName: exp.file.name,
          rule: l.rule,
        })
      }
    }
    // Fallback pairing by stem family when files live in matching sibling/child buckets.
    for (const src of sourceItems) {
      const srcStem = linkStem(src.file.name)
      for (const exp of exportsItems) {
        const pairKey = `${src.file.id}->${exp.file.id}`
        if (linkSeen.has(pairKey)) continue
        if (srcStem === linkStem(exp.file.name) || src.familyKey === exp.familyKey) {
          linkSeen.add(pairKey)
          sourceLinks.push({
            sourceFileId: src.file.id,
            sourceName: src.file.name,
            exportFileId: exp.file.id,
            exportName: exp.file.name,
            rule: 'stem-family',
          })
        }
      }
    }

    const schemaType = items.find((i) => i.schemaType)?.schemaType
    const assetType = existing
      ? existing.assetType
      : inferAssetType(
          schemaType,
          items.map((i) => i.rawStem),
          items[0]!.scopeDir,
          items.map((i) => i.file.assetType),
        )

    const reasons: string[] = []
    if (versions.length >= 2) reasons.push(`${versions.length} version files`)
    if (pbrItems.length >= 2) reasons.push(`PBR texture set (${pbrItems.length} maps)`)
    else if (pbrItems.length === 1) reasons.push('PBR texture map')
    if (sourceLinks.length > 0) {
      reasons.push(
        sourceLinks.length === 1 ? 'Authoring source link' : `${sourceLinks.length} authoring source links`,
      )
    }
    if (hasSchemaAsset) reasons.push('Naming rule match')
    if (existing) reasons.push(`Matches existing asset "${existing.name}"`)
    if (!reasons.length && items.length >= 2) reasons.push(`${items.length} related files`)

    const allFileIds = [
      ...new Set([
        ...versions.flatMap((v) => v.fileIds),
        ...sharedFileIds,
      ]),
    ]

    proposals.push({
      key,
      action: existing ? 'append-versions' : 'create-asset',
      existingAssetId: existing ? existing.id : null,
      name,
      assetType,
      folder: items[0]!.scopeDir,
      reasons,
      versions,
      sharedFiles: versions.length >= 2 ? sharedFiles : [],
      sourceLinks,
      allFileIds,
    })
  }

  proposals.sort((a, b) => {
    const actionRank = (p: AutoGroupProposal) => (p.action === 'append-versions' ? 0 : 1)
    const ad = actionRank(a) - actionRank(b)
    if (ad !== 0) return ad
    if (b.allFileIds.length !== a.allFileIds.length) return b.allFileIds.length - a.allFileIds.length
    return a.name.localeCompare(b.name)
  })

  const truncated = proposals.length > maxProposals
  return {
    scannedFiles: nonCode.length,
    alreadyTrackedFiles,
    proposals: truncated ? proposals.slice(0, maxProposals) : proposals,
    truncated,
  }
}

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

/** Builds a dry-run auto-group plan from the project's indexed files and existing assets. */
export async function buildProjectAutoGroupPlan(
  payload: Payload,
  projectId: number | string,
  opts?: { sourceId?: string; folder?: string; includeSingles?: boolean; maxProposals?: number },
): Promise<AutoGroupPlan> {
  const pid = Number(projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return { scannedFiles: 0, alreadyTrackedFiles: 0, proposals: [], truncated: false }
  }

  const sourcesRes = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: pid } },
    select: { name: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  let sourceIds = sourcesRes.docs.map((s) => String(s.id))
  if (opts?.sourceId) {
    sourceIds = sourceIds.filter((id) => id === opts.sourceId)
  }
  if (!sourceIds.length) {
    return { scannedFiles: 0, alreadyTrackedFiles: 0, proposals: [], truncated: false }
  }

  const cleanFolder = opts?.folder ? normPath(opts.folder).replace(/^\/+|\/+$/g, '') : ''

  const [filesRes, assetsRes, versionsRes, schemaRes] = await Promise.all([
    payload.find({
      collection: 'files',
      where: {
        and: [
          { sourceId: { in: sourceIds } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
          ...(cleanFolder ? [{ relPath: { like: `${cleanFolder}/%` } }] : []),
        ],
      },
      select: { sourceId: true, name: true, relPath: true, ext: true, assetType: true, class: true, mtimeMs: true },
      limit: 0,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      collection: 'assets',
      where: { project: { equals: pid } },
      select: { name: true, assetType: true, files: true },
      limit: 0,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      collection: 'versions',
      where: { 'asset.project': { equals: pid } },
      select: { files: true },
      limit: 0,
      pagination: false,
      depth: 0,
    }),
    getActiveSchema(payload, pid)
      .then((r) => r.active)
      .catch(() => emptySchema()),
  ])

  const rawFiles: AutoGroupInputFile[] = filesRes.docs.map((d) => ({
    id: Number(d.id),
    sourceId: String(d.sourceId),
    name: String(d.name),
    relPath: String(d.relPath),
    ext: String(d.ext ?? ''),
    assetType: String(d.assetType ?? ''),
    class: String(d.class ?? ''),
    mtimeMs: Number(d.mtimeMs ?? 0),
  }))

  const hidden = await engineHiddenIds(payload, rawFiles)
  const visibleFiles = hidden.size > 0 ? rawFiles.filter((f) => !hidden.has(String(f.id))) : rawFiles

  const trackedFileIds = new Set<number>()
  const existingAssets: ExistingAssetInfo[] = assetsRes.docs.map((a) => {
    const fids = ((a.files ?? []) as unknown[]).map(idOf).filter((n) => Number.isSafeInteger(n) && n > 0)
    for (const fid of fids) trackedFileIds.add(fid)
    const rawType = String(a.assetType ?? 'other')
    return {
      id: Number(a.id),
      name: String(a.name),
      assetType: isValidAssetType(rawType) ? rawType : 'other',
      fileIds: fids,
    }
  })
  for (const v of versionsRes.docs) {
    const fids = ((v.files ?? []) as unknown[]).map(idOf).filter((n) => Number.isSafeInteger(n) && n > 0)
    for (const fid of fids) trackedFileIds.add(fid)
  }

  return proposeAssetGroups(visibleFiles, {
    schema: schemaRes,
    trackedFileIds,
    existingAssets,
    includeSingles: opts?.includeSingles,
    maxProposals: opts?.maxProposals,
  })
}

/** Applies user-selected auto-group proposals transactionally and refreshes export links. */
export async function applyAutoGroupProposals(
  payload: Payload,
  projectId: number | string,
  proposals: readonly ApplyProposalInput[],
): Promise<ApplyAutoGroupResult> {
  const pid = Number(projectId)
  const result: ApplyAutoGroupResult = {
    createdAssets: 0,
    updatedAssets: 0,
    createdVersions: 0,
    linkedSources: 0,
    assetIds: [],
    errors: [],
  }
  if (!Number.isSafeInteger(pid) || pid <= 0 || proposals.length === 0) return result

  const capped = proposals.slice(0, MAX_APPLY_PROPOSALS)
  const sourcesRes = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: pid } },
    select: { name: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const projectSourceIds = new Set(sourcesRes.docs.map((s) => String(s.id)))
  if (!projectSourceIds.size) {
    result.errors.push('Project has no folder sources.')
    return result
  }

  const allRequestedIds = [
    ...new Set(
      capped.flatMap((p) => [
        ...p.versions.flatMap((v) => v.fileIds),
        ...p.sharedFileIds,
      ]),
    ),
  ].filter((n) => Number.isSafeInteger(n) && n > 0)

  const validFileSource = new Map<number, string>()
  for (const part of chunked(allRequestedIds, 400)) {
    const found = await payload.find({
      collection: 'files',
      where: {
        and: [
          { id: { in: part } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
        ],
      },
      select: { sourceId: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const d of found.docs) {
      const sid = String(d.sourceId)
      if (projectSourceIds.has(sid)) {
        validFileSource.set(Number(d.id), sid)
      }
    }
  }

  const touchedSourceIds = new Set<string>()
  const sanitizeIds = (ids: readonly number[]) =>
    [...new Set(ids.filter((id) => validFileSource.has(id)))].slice(0, MAX_FILES_PER_ASSET)

  const existingAssetIds = [
    ...new Set(
      capped
        .filter((p) => p.action === 'append-versions' && p.existingAssetId)
        .map((p) => Number(p.existingAssetId)),
    ),
  ]
  const existingAssetById = new Map<number, { id: number | string; project: unknown; files?: unknown[] | null }>()
  for (const part of chunked(existingAssetIds, 400)) {
    const found = await payload.find({
      collection: 'assets',
      where: { id: { in: part } },
      depth: 0,
      limit: part.length,
      pagination: false,
    })
    for (const doc of found.docs) existingAssetById.set(Number(doc.id), doc)
  }

  for (const proposal of capped) {
    const cleanName = proposal.name.trim().slice(0, 120)
    if (!cleanName) {
      result.errors.push('Skipped group with empty asset name.')
      continue
    }
    const cleanType: AssetType = isValidAssetType(proposal.assetType) ? proposal.assetType : 'other'
    const sharedIds = sanitizeIds(proposal.sharedFileIds)
    const versionPlans = proposal.versions
      .map((v) => ({ label: v.label.trim().slice(0, 64), fileIds: sanitizeIds(v.fileIds) }))
      .filter((v) => v.fileIds.length > 0)

    if (!versionPlans.length) {
      result.errors.push(`Skipped "${cleanName}": no eligible indexed files found.`)
      continue
    }

    const unionAssetFiles = [...new Set([...versionPlans.flatMap((v) => v.fileIds), ...sharedIds])].slice(
      0,
      MAX_FILES_PER_ASSET,
    )
    for (const fid of unionAssetFiles) {
      const sid = validFileSource.get(fid)
      if (sid) touchedSourceIds.add(sid)
    }

    try {
      if (proposal.action === 'append-versions' && proposal.existingAssetId) {
        const existing = existingAssetById.get(Number(proposal.existingAssetId)) ?? null
        if (!existing || idOf(existing.project) !== pid) {
          result.errors.push(`Skipped "${cleanName}": target asset not found in this project.`)
          continue
        }
        const existingId = Number(existing.id)
        for (let i = 0; i < versionPlans.length; i++) {
          const vp = versionPlans[i]!
          const isLast = i === versionPlans.length - 1
          const vFileIds = isLast ? [...new Set([...vp.fileIds, ...sharedIds])].slice(0, MAX_FILES_PER_ASSET) : vp.fileIds
          const created = await recordNextVersion(payload, {
            assetId: existingId,
            fileIds: vFileIds,
            description: vp.label || undefined,
          })
          if (created.ok) result.createdVersions++
          else result.errors.push(`"${cleanName}" ${vp.label}: ${created.error}`)
        }
        const existingFileIds = ((existing.files ?? []) as unknown[]).map(idOf).filter((n) => n > 0)
        const nextFiles = [...new Set([...existingFileIds, ...unionAssetFiles])].slice(0, MAX_FILES_PER_ASSET)
        await payload.update({
          collection: 'assets',
          id: existingId,
          data: { files: nextFiles },
          depth: 0,
        })
        result.updatedAssets++
        result.assetIds.push(existingId)
      } else {
        const first = versionPlans[0]!
        const firstIds =
          versionPlans.length === 1
            ? [...new Set([...first.fileIds, ...sharedIds])].slice(0, MAX_FILES_PER_ASSET)
            : first.fileIds
        const created = await createAssetWithV1(payload, {
          projectId: pid,
          name: cleanName,
          assetType: cleanType,
          fileIds: firstIds,
        })
        result.createdAssets++
        result.createdVersions++
        result.assetIds.push(created.assetId)

        if (versionPlans.length === 1 && first.label && first.label !== 'v1') {
          await payload.update({
            collection: 'versions',
            id: created.versionId,
            data: { description: first.label },
            depth: 0,
          })
        }

        for (let i = 1; i < versionPlans.length; i++) {
          const vp = versionPlans[i]!
          const isLast = i === versionPlans.length - 1
          const vFileIds = isLast ? [...new Set([...vp.fileIds, ...sharedIds])].slice(0, MAX_FILES_PER_ASSET) : vp.fileIds
          const vRes = await recordNextVersion(payload, {
            assetId: created.assetId,
            fileIds: vFileIds,
            description: vp.label || undefined,
          })
          if (vRes.ok) result.createdVersions++
          else result.errors.push(`"${cleanName}" ${vp.label}: ${vRes.error}`)
        }

        if (unionAssetFiles.length > firstIds.length) {
          await payload.update({
            collection: 'assets',
            id: created.assetId,
            data: { files: unionAssetFiles },
            depth: 0,
          })
        }
      }
    } catch (err) {
      result.errors.push(`Could not save "${cleanName}": ${err instanceof Error ? err.message : 'unknown error'}`)
    }
  }

  for (const sid of touchedSourceIds) {
    try {
      const report = await linkExports(payload, sid)
      result.linkedSources += report.linked
    } catch {
      // Export link refresh is best-effort; assets and versions are already committed.
    }
  }

  return result
}
