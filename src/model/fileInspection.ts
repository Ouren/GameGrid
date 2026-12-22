/**
 * Deep, strictly database-only File Inspection module (`src/model/fileInspection.ts`).
 * Aggregates indexed `file-metadata`, engine sidecar records (`import-of` / `meta-of`),
 * normalized `FileSpecs`, budget evaluation, formatted `FactsBlock` entries, GameMaker views,
 * and `engineHint` for both `/files/[id]` and `/files/[id]/inspector`.
 * Never imports `node:fs`, `FileAccess`, or disk-reading preview loaders.
 */
import type { Payload } from 'payload'

import { deriveEnginePathHint, formatFactsBlock, type FactsBlock } from '@/model/facts'
import { EXPORT_LINKS_ANALYZER } from '@/indexer/exportLinks'
import type { EnginePathHint } from '@/lib/enginePaths'
import type { FileKind } from '@/lib/fileKind'
import { DEFAULT_BUDGETS, evaluateFileBudget, type BudgetEvaluation } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import type { EditableTag, FileInspectorPayload, FileInspectorVersion, ReviewStatusUi } from '@/model/fileInspectionTypes'
import { deriveEngineSubtype, extractFileSpecs, type FileSpecs } from '@/model/fileSpecs'
import { usedBy } from '@/model/references'
import { versionsForFile } from '@/model/review'
import { effectiveTagsWithHidden } from '@/model/tags'
import { getLocksForFiles, type VcsLockEntry } from '@/model/vcsLocks'
import { sharedCache } from '@/runtime/shared'

import { isVisualGmResourceType, thumbnailKeyFor } from '@/lib/thumbnailKeys'

const REFERENCE_EMITTING_ANALYZERS = new Set([
  'godot',
  'godot-shader',
  'godot-sidecar',
  'gamemaker',
  'unreal',
  'unity',
  'unity-meta',
  'unity-project',
  'blender',
  'usd',
  'audio-middleware',
])

const toPositiveInt = (value: unknown): number | null => {
  const n = typeof value === 'object' && value !== null && 'id' in value ? Number((value as { id: unknown }).id) : Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

export interface FileMetadataDoc {
  id: number | string
  analyzer: string
  data?: unknown
  error?: string | null
}

export interface FileInspectionInput {
  id: number
  sourceId: string | number
  relPath: string
  ext?: string | null
  assetType?: string | null
  class?: string | null
  size?: number | null
}

export interface LoadFileInspectionOptions {
  /** When true (Split Inspector / code-file privacy), skips all `file-metadata` & sidecar queries when `file.class === 'code'`. */
  respectCodeRefusal?: boolean
  /** Optional pre-resolved project ID; when omitted, resolves from `folder-sources` -> first project. */
  projectId?: number | null
  /** Whether to fall back to `DEFAULT_BUDGETS` if no active project budgets exist (`inspector` = true, `/files/[id]` = false). */
  fallbackDefaultBudgets?: boolean
  /** Reuse already-loaded metadata/sidecar docs if the caller fetched them alongside other queries. */
  preloadedMetadata?: FileMetadataDoc[]
  preloadedGodotImportId?: string
  preloadedUnityMetaId?: string
}

export interface AnalyzedRowView {
  doc: FileMetadataDoc
  facts: FactsBlock | null
}

export interface FileInspectionResult {
  isCode: boolean
  linksRow?: FileMetadataDoc
  namingRow?: FileMetadataDoc
  metaMap: Map<string, Record<string, unknown>>
  subtype: string | null
  kindHint: FileKind | null
  specs: FileSpecs
  budgetEval: BudgetEvaluation | null
  godotImportFacts: FactsBlock | null
  unityMetaFacts: FactsBlock | null
  rows: AnalyzedRowView[]
  facts: FactsBlock[]
  engineHint: EnginePathHint | null
  emitsReferences: boolean
}

async function resolveProjectIdForFile(payload: Payload, sourceIdRaw: string | number): Promise<number | null> {
  const sourceIdNum = toPositiveInt(sourceIdRaw)
  if (sourceIdNum !== null) {
    const srcDoc = await payload
      .findByID({ collection: 'folder-sources', id: sourceIdNum, depth: 0, disableErrors: true })
      .catch(() => null)
    const pid = toPositiveInt(srcDoc?.project)
    if (pid !== null) return pid
  }
  const firstProj = (
    await payload
      .find({ collection: 'projects', limit: 1, sort: 'id', depth: 0, select: { name: true } })
      .catch(() => ({ docs: [] }))
  ).docs[0]
  return firstProj ? toPositiveInt(firstProj.id) : null
}

/** Runs DB-only inspection assembly across analyzer outputs, sidecar import records, specs, and budgets. */
export async function loadFileInspection(
  payload: Payload,
  file: FileInspectionInput,
  opts: LoadFileInspectionOptions = {},
): Promise<FileInspectionResult> {
  const isCode = file.class === 'code'
  const skipData = opts.respectCodeRefusal === true && isCode

  let allMeta: FileMetadataDoc[] = []
  let importSidecarId = opts.preloadedGodotImportId
  let unitySidecarId = opts.preloadedUnityMetaId

  if (!skipData) {
    if (opts.preloadedMetadata) {
      allMeta = opts.preloadedMetadata
    } else {
      const [metaRes, importOf, unityMetaOf] = await Promise.all([
        payload.find({
          collection: 'file-metadata',
          where: { fileRecordId: { equals: String(file.id) } },
          limit: 0,
          pagination: false,
          depth: 0,
        }),
        importSidecarId !== undefined
          ? Promise.resolve(null)
          : usedBy(payload, String(file.id), { kinds: ['import-of'], limit: 1 }),
        unitySidecarId !== undefined
          ? Promise.resolve(null)
          : usedBy(payload, String(file.id), { kinds: ['meta-of'], limit: 1 }),
      ])
      allMeta = metaRes.docs as FileMetadataDoc[]
      if (importSidecarId === undefined) importSidecarId = importOf?.rows[0]?.source.id
      if (unitySidecarId === undefined) unitySidecarId = unityMetaOf?.rows[0]?.source.id
    }
  }

  const linksRow = allMeta.find((m) => m.analyzer === EXPORT_LINKS_ANALYZER)
  const namingRow = allMeta.find((m) => m.analyzer === 'naming')
  const analysis = allMeta.filter((m) => m !== linksRow && m !== namingRow)

  const metaMap = new Map<string, Record<string, unknown>>()
  for (const m of analysis) {
    if (!m.error && m.data && typeof m.data === 'object' && !Array.isArray(m.data)) {
      metaMap.set(m.analyzer, m.data as Record<string, unknown>)
    }
  }

  const [importRow, unityMetaRow] = await Promise.all([
    !skipData && importSidecarId
      ? payload
          .find({
            collection: 'file-metadata',
            where: { and: [{ fileRecordId: { equals: importSidecarId } }, { analyzer: { equals: 'godot-sidecar' } }] },
            limit: 1,
            pagination: false,
            depth: 0,
          })
          .then((r) => r.docs[0] as FileMetadataDoc | undefined)
          .catch(() => undefined)
      : Promise.resolve(undefined),
    !skipData && unitySidecarId
      ? payload
          .find({
            collection: 'file-metadata',
            where: { and: [{ fileRecordId: { equals: unitySidecarId } }, { analyzer: { equals: 'unity-meta' } }] },
            limit: 1,
            pagination: false,
            depth: 0,
          })
          .then((r) => r.docs[0] as FileMetadataDoc | undefined)
          .catch(() => undefined)
      : Promise.resolve(undefined),
  ])

  const godotImportFacts = importRow && !importRow.error ? formatFactsBlock('godot-sidecar', importRow.data) : null
  const unityMetaFacts = unityMetaRow && !unityMetaRow.error ? formatFactsBlock('unity-meta', unityMetaRow.data) : null

  const { subtypeLabel, kindHint } = skipData ? { subtypeLabel: undefined, kindHint: undefined } : deriveEngineSubtype(metaMap)
  const specs = extractFileSpecs(
    { ext: String(file.ext ?? ''), assetType: String(file.assetType ?? ''), size: Number(file.size ?? 0) },
    skipData ? [] : analysis,
  )

  const rows: AnalyzedRowView[] = []
  const facts: FactsBlock[] = []

  if (!skipData) {
    const relPath = String(file.relPath)
    for (const m of analysis) {
      const f = m.error ? null : formatFactsBlock(m.analyzer, m.data, { relPath })
      rows.push({ doc: m, facts: f })
      if (f) facts.push(f)
    }
    if (godotImportFacts && !facts.some((f) => f.testId === 'godot-facts' && f.title === godotImportFacts.title)) {
      facts.push(godotImportFacts)
    }
    if (unityMetaFacts && !facts.some((f) => f.testId === 'unity-facts' && f.title === unityMetaFacts.title)) {
      facts.push(unityMetaFacts)
    }
  }

  let budgetEval: BudgetEvaluation | null = null
  if (!isCode && specs.sourceScope !== 'composed' && specs.category !== 'other' && specs.category !== 'engine') {
    const pid = opts.projectId !== undefined ? opts.projectId : await resolveProjectIdForFile(payload, file.sourceId)
    const activeBudgets = pid != null ? await getActiveBudgets(payload, pid).catch(() => null) : null
    const policy = opts.fallbackDefaultBudgets ? (activeBudgets?.active ?? DEFAULT_BUDGETS) : activeBudgets?.active
    if (policy) {
      budgetEval = evaluateFileBudget(specs, policy, {
        assetType: String(file.assetType ?? ''),
        isGameMakerSprite: metaMap.get('gamemaker')?.resourceType === 'sprite',
      })
    }
  }

  const engineHint = skipData
    ? null
    : deriveEnginePathHint(metaMap, {
        hasGodotImport: Boolean(godotImportFacts),
        hasUnityMeta: Boolean(unityMetaFacts),
        hasGameMakerView: facts.some((f) => f.testId === 'gm-card'),
      })

  const emitsReferences = allMeta.some((m) => REFERENCE_EMITTING_ANALYZERS.has(m.analyzer))

  return {
    isCode,
    linksRow,
    namingRow,
    metaMap,
    subtype: subtypeLabel ?? null,
    kindHint: kindHint ?? null,
    specs,
    budgetEval,
    godotImportFacts,
    unityMetaFacts,
    rows,
    facts,
    engineHint,
    emitsReferences,
  }
}

/**
 * Loads the complete DB-only payload for `GET /files/:id/inspector`, enforcing code-file
 * refusal (`respectCodeRefusal: true`, `thumbnailUrl: null`) and single-pass `depth: 0` tags.
 */
export async function loadFileInspectorPayload(
  payload: Payload,
  fileId: number,
): Promise<FileInspectorPayload | null> {
  const file = await payload.findByID({ collection: 'files', id: fileId, depth: 0, disableErrors: true }).catch(() => null)
  if (!file) return null

  const isCode = file.class === 'code'
  const [versions, tagData, inspection, vcsLocks] = await Promise.all([
    versionsForFile(payload, fileId),
    effectiveTagsWithHidden(payload, { relationTo: 'files', value: fileId }),
    loadFileInspection(
      payload,
      {
        id: fileId,
        sourceId: file.sourceId,
        relPath: String(file.relPath),
        ext: file.ext,
        assetType: file.assetType,
        class: file.class,
        size: file.size,
      },
      { respectCodeRefusal: true, fallbackDefaultBudgets: true },
    ),
    getLocksForFiles(payload, [{ id: fileId, sourceId: String(file.sourceId), relPath: String(file.relPath) }]).catch(
      () => new Map<number, VcsLockEntry>(),
    ),
  ])

  let latestVersion: FileInspectorVersion | null = null
  const latest = versions[0]
  if (latest) {
    const assetId = toPositiveInt(latest.asset)
    const assetDoc = assetId
      ? await payload
          .findByID({ collection: 'assets', id: assetId, depth: 0, select: { name: true }, disableErrors: true })
          .catch(() => null)
      : null
    const assetName = String(assetDoc?.name ?? 'Asset')
    const num = Number(latest.number)
    const rawStatus = latest.reviewStatus
    const reviewStatus: ReviewStatusUi = rawStatus === 'approved' || rawStatus === 'needs-changes' ? rawStatus : 'pending'
    latestVersion = {
      id: Number(latest.id),
      number: num,
      label: `${assetName} v${num}`,
      reviewStatus,
      assetId: assetId ?? 0,
      assetName,
    }
  }

  const tags: EditableTag[] = tagData.tags.map((t) => ({
    name: t.name,
    source: t.source,
    overridden: t.overridden,
  }))

  let hasThumb = !isCode
  if (!isCode) {
    const cache = sharedCache()
    if (cache) {
      const key = typeof file.checksum === 'string' ? thumbnailKeyFor(file.checksum) : null
      const extClean = String(file.ext ?? '').replace(/^\./, '').toLowerCase()
      const gmResourceType = inspection.metaMap.get('gamemaker')?.resourceType
      const isSpriteFrames = inspection.subtype === 'SpriteFrames' || Array.isArray(inspection.metaMap.get('godot')?.spriteFrames)
      hasThumb = Boolean(
        (key && (await cache.has(key).catch(() => false))) ||
          (extClean === 'yy' && isVisualGmResourceType(gmResourceType)) ||
          (extClean === 'tres' && isSpriteFrames),
      )
    }
  }

  return {
    id: Number(file.id),
    sourceId: String(file.sourceId),
    name: String(file.name),
    relPath: String(file.relPath),
    ext: String(file.ext ?? ''),
    assetType: String(file.assetType ?? ''),
    class: String(file.class ?? ''),
    status: String(file.status ?? ''),
    size: Number(file.size ?? 0),
    mtimeMs: Number(file.mtimeMs ?? 0),
    isCode,
    thumbnailUrl: hasThumb ? `/files/${fileId}/thumbnail` : null,
    subtype: inspection.subtype,
    kindHint: inspection.kindHint,
    engineHint: inspection.engineHint,
    tags,
    hiddenTags: tagData.hidden,
    latestVersion,
    specs: inspection.specs,
    budgetEval: inspection.budgetEval,
    facts: inspection.facts,
    vcsLock: vcsLocks.get(fileId) ?? null,
  }
}
