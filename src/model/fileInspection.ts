/**
 * Deep, strictly database-only File Inspection module (`src/model/fileInspection.ts`).
 * Aggregates indexed `file-metadata`, engine sidecar records (`import-of` / `meta-of`),
 * normalized `FileSpecs`, budget evaluation, formatted `FactsBlock` entries, GameMaker views,
 * and `engineHint` for both `/files/[id]` and `/files/[id]/inspector`.
 * Never imports `node:fs`, `FileAccess`, or disk-reading preview loaders.
 */
import type { Payload } from 'payload'

import type { FactsBlock } from '@/components/app/FactsCard'
import { deriveEnginePathHint, formatFactsBlock } from '@/components/app/factsRegistry'
import { EXPORT_LINKS_ANALYZER } from '@/indexer/exportLinks'
import type { EnginePathHint } from '@/lib/enginePaths'
import type { FileKind } from '@/lib/fileKind'
import { DEFAULT_BUDGETS, evaluateFileBudget, type BudgetEvaluation } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import { deriveEngineSubtype, extractFileSpecs, type FileSpecs } from '@/model/fileSpecs'
import { describeGameMakerView, type GmView } from '@/model/gamemakerView'
import { usedBy } from '@/model/references'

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
  gamemakerRowId: number | string | null
  gamemakerView: GmView | null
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

  let gamemakerRowId: number | string | null = null
  let gamemakerView: GmView | null = null
  const rows: AnalyzedRowView[] = []
  const facts: FactsBlock[] = []

  if (!skipData) {
    for (const m of analysis) {
      const f = m.error ? null : formatFactsBlock(m.analyzer, m.data)
      rows.push({ doc: m, facts: f })
      if (f) facts.push(f)
      if (!m.error && !gamemakerView && m.analyzer === 'gamemaker') {
        gamemakerView = describeGameMakerView(String(file.relPath), m.data)
        if (gamemakerView) gamemakerRowId = m.id
      }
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
        hasGameMakerView: Boolean(gamemakerView),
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
    gamemakerRowId,
    gamemakerView,
    godotImportFacts,
    unityMetaFacts,
    rows,
    facts,
    engineHint,
    emitsReferences,
  }
}
