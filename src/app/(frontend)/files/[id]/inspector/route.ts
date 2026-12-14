import { godotFacts, type GodotFacts } from '@/components/app/godotFactsView'
import { quakeFacts, type QuakeFacts } from '@/components/app/quakeFactsView'
import type { ReviewStatusUi } from '@/components/app/ReviewBadge'
import type { EditableTag } from '@/components/app/TagEditor'
import '@/analysis/unityKinds'
import { unityFacts, type UnityFacts } from '@/components/app/unityFactsView'
import { unrealFacts, type UnrealFacts } from '@/components/app/unrealFactsView'
import { EXPORT_LINKS_ANALYZER } from '@/indexer/exportLinks'
import type { FileKind } from '@/lib/fileKind'
import { getAppPayload } from '@/lib/getAppPayload'
import { DatabaseBusyError, DatabaseClosingError } from '@/lib/singleWriter'
import { effectiveTags, versionsForFile } from '@/model'
import { usedBy } from '@/model/references'
import { DEFAULT_BUDGETS, evaluateFileBudget, type BudgetEvaluation } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import { deriveEngineSubtype, extractFileSpecs, type FileSpecs } from '@/model/fileSpecs'
import { describeGameMakerView, type GmView } from '@/model/gamemakerView'

export const dynamic = 'force-dynamic'

interface InspectorVersionPayload {
  id: number
  number: number
  label: string
  reviewStatus: ReviewStatusUi
  assetId: number
  assetName: string
}

interface InspectorPayload {
  id: number
  sourceId: string
  name: string
  relPath: string
  ext: string
  assetType: string
  class: string
  status: string
  size: number
  mtimeMs: number
  isCode: boolean
  thumbnailUrl: string | null
  subtype: string | null
  kindHint: FileKind | null
  tags: EditableTag[]
  hiddenTags: string[]
  latestVersion: InspectorVersionPayload | null
  specs: FileSpecs
  budgetEval: BudgetEvaluation | null
  godotFacts: GodotFacts | null
  gamemakerView: GmView | null
  unrealFacts: UnrealFacts | null
  unityFacts: UnityFacts | null
  quakeFacts: QuakeFacts | null
}

const NO_STORE = { 'Cache-Control': 'no-store' } as const

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE })

const toPositiveInt = (value: unknown): number | null => {
  const n = typeof value === 'object' && value !== null && 'id' in value ? Number((value as { id: unknown }).id) : Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * GET /files/:id/inspector — DB-only metadata payload for the /files split inspector.
 * Never opens or reads asset files from disk and never returns preview/thumbnail URLs for code files.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await ctx.params
  if (!/^\d+$/.test(rawId)) return json({ error: 'Invalid file id.' }, 400)
  const id = Number(rawId)
  if (!Number.isSafeInteger(id) || id < 1) return json({ error: 'Invalid file id.' }, 400)

  try {
    const payload = await getAppPayload()
    const file = await payload.findByID({ collection: 'files', id, depth: 0, disableErrors: true }).catch(() => null)
    if (!file) return json({ error: 'File not found.' }, 404)

    const isCode = file.class === 'code'

    const [versions, tags, hiddenOverrides, metadata, unityMetaOf] = await Promise.all([
      versionsForFile(payload, id),
      effectiveTags(payload, { relationTo: 'files', value: id }),
      payload.find({
        collection: 'tag-overrides',
        where: { and: [{ targetKey: { equals: `files:${id}` } }, { action: { equals: 'remove' } }] },
        limit: 0,
        pagination: false,
        depth: 1,
      }),
      isCode
        ? Promise.resolve({ docs: [] })
        : payload.find({
            collection: 'file-metadata',
            where: { fileRecordId: { equals: String(id) } },
            limit: 0,
            pagination: false,
            depth: 0,
          }),
      isCode ? Promise.resolve({ rows: [], total: 0 }) : usedBy(payload, String(id), { kinds: ['meta-of'], limit: 1 }),
    ])

    let latestVersion: InspectorVersionPayload | null = null
    const latest = versions[0]
    if (latest) {
      const assetId = toPositiveInt(latest.asset)
      const assetDoc = assetId
        ? await payload.findByID({ collection: 'assets', id: assetId, depth: 0, select: { name: true }, disableErrors: true }).catch(() => null)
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

    const analysis = metadata.docs.filter((m) => m.analyzer !== EXPORT_LINKS_ANALYZER && m.analyzer !== 'naming')
    const metaMap = new Map<string, Record<string, unknown>>()
    for (const m of analysis) {
      if (!m.error && m.data && typeof m.data === 'object' && !Array.isArray(m.data)) {
        metaMap.set(m.analyzer, m.data as Record<string, unknown>)
      }
    }

    const { subtypeLabel, kindHint } = isCode ? { subtypeLabel: undefined, kindHint: undefined } : deriveEngineSubtype(metaMap)
    const specs = extractFileSpecs(
      { ext: String(file.ext ?? ''), assetType: String(file.assetType ?? ''), size: Number(file.size ?? 0) },
      isCode ? [] : analysis,
    )

    let godot: GodotFacts | null = null
    let gamemakerView: GmView | null = null
    let unreal: UnrealFacts | null = null
    let unity: UnityFacts | null = null
    let quake: QuakeFacts | null = null

    if (!isCode) {
      for (const m of analysis) {
        if (m.error) continue
        if (!quake) quake = quakeFacts(m.analyzer, m.data)
        if (!godot) godot = godotFacts(m.analyzer, m.data)
        if (!unreal) unreal = unrealFacts(m.analyzer, m.data)
        if (!unity) unity = unityFacts(m.analyzer, m.data)
        if (!gamemakerView && m.analyzer === 'gamemaker') {
          gamemakerView = describeGameMakerView(String(file.relPath), m.data)
        }
      }
      if (!unity) {
        const unitySidecarId = unityMetaOf.rows[0]?.source.id
        const unityMetaRow = unitySidecarId
          ? (
              await payload.find({
                collection: 'file-metadata',
                where: { and: [{ fileRecordId: { equals: unitySidecarId } }, { analyzer: { equals: 'unity-meta' } }] },
                limit: 1,
                pagination: false,
                depth: 0,
              })
            ).docs[0]
          : undefined
        if (unityMetaRow && !unityMetaRow.error) unity = unityFacts('unity-meta', unityMetaRow.data)
      }
    }

    let budgetEval: BudgetEvaluation | null = null
    if (!isCode && specs.sourceScope !== 'composed' && specs.category !== 'other' && specs.category !== 'engine') {
      let projectId: number | null = null
      const sourceIdNum = toPositiveInt(file.sourceId)
      if (sourceIdNum !== null) {
        const srcDoc = await payload.findByID({ collection: 'folder-sources', id: sourceIdNum, depth: 0, disableErrors: true }).catch(() => null)
        projectId = toPositiveInt(srcDoc?.project)
      }
      if (projectId === null) {
        const firstProj = (await payload.find({ collection: 'projects', limit: 1, sort: 'id', depth: 0, select: { name: true } }).catch(() => ({ docs: [] }))).docs[0]
        if (firstProj) projectId = toPositiveInt(firstProj.id)
      }
      const activeBudgets = projectId !== null ? await getActiveBudgets(payload, projectId).catch(() => null) : null
      budgetEval = evaluateFileBudget(specs, activeBudgets?.active ?? DEFAULT_BUDGETS, {
        assetType: String(file.assetType ?? ''),
        isGameMakerSprite: metaMap.get('gamemaker')?.resourceType === 'sprite',
      })
    }

    const editableTags: EditableTag[] = tags.map((t) => ({
      name: t.name,
      source: t.source,
      overridden: t.overridden,
    }))
    const hiddenTags = hiddenOverrides.docs
      .map((o) => (typeof o.tag === 'object' && o.tag ? o.tag.name : ''))
      .filter(Boolean)

    const body: InspectorPayload = {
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
      thumbnailUrl: isCode ? null : `/files/${id}/thumbnail`,
      subtype: subtypeLabel ?? null,
      kindHint: kindHint ?? null,
      tags: editableTags,
      hiddenTags,
      latestVersion,
      specs,
      budgetEval,
      godotFacts: godot,
      gamemakerView,
      unrealFacts: unreal,
      unityFacts: unity,
      quakeFacts: quake,
    }

    return json(body, 200)
  } catch (err) {
    if (err instanceof DatabaseBusyError || err instanceof DatabaseClosingError) {
      return json({ error: 'Database is busy. Try again shortly.' }, 503)
    }
    return json({ error: 'Could not load file details.' }, 500)
  }
}
