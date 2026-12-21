import type { FactsBlock } from '@/model/facts'
import type { ReviewStatusUi } from '@/components/app/ReviewBadge'
import type { EditableTag } from '@/components/app/TagEditor'
import type { EnginePathHint } from '@/lib/enginePaths'
import type { FileKind } from '@/lib/fileKind'
import { getAppPayload } from '@/lib/getAppPayload'
import { DatabaseBusyError, DatabaseClosingError } from '@/lib/singleWriter'
import { effectiveTags, versionsForFile } from '@/model'
import type { BudgetEvaluation } from '@/model/budgets'
import { loadFileInspection } from '@/model/fileInspection'
import type { FileSpecs } from '@/model/fileSpecs'
import type { VcsLockEntry } from '@/model/vcsLocks'
import { getLocksForFiles } from '@/model/vcsLocksService'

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
  engineHint: EnginePathHint | null
  tags: EditableTag[]
  hiddenTags: string[]
  latestVersion: InspectorVersionPayload | null
  specs: FileSpecs
  budgetEval: BudgetEvaluation | null
  facts: FactsBlock[]
  vcsLock: VcsLockEntry | null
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

    const [versions, tags, hiddenOverrides, inspection, vcsLocks] = await Promise.all([
      versionsForFile(payload, id),
      effectiveTags(payload, { relationTo: 'files', value: id }),
      payload.find({
        collection: 'tag-overrides',
        where: { and: [{ targetKey: { equals: `files:${id}` } }, { action: { equals: 'remove' } }] },
        limit: 0,
        pagination: false,
        depth: 1,
      }),
      loadFileInspection(
        payload,
        {
          id,
          sourceId: file.sourceId,
          relPath: String(file.relPath),
          ext: file.ext,
          assetType: file.assetType,
          class: file.class,
          size: file.size,
        },
        { respectCodeRefusal: true, fallbackDefaultBudgets: true },
      ),
      getLocksForFiles(payload, [{ id, sourceId: String(file.sourceId), relPath: String(file.relPath) }]).catch(
        () => new Map<number, VcsLockEntry>(),
      ),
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
      subtype: inspection.subtype,
      kindHint: inspection.kindHint,
      engineHint: inspection.engineHint,
      tags: editableTags,
      hiddenTags,
      latestVersion,
      specs: inspection.specs,
      budgetEval: inspection.budgetEval,
      facts: inspection.facts,
      vcsLock: vcsLocks.get(id) ?? null,
    }

    return json(body, 200)
  } catch (err) {
    if (err instanceof DatabaseBusyError || err instanceof DatabaseClosingError) {
      return json({ error: 'Database is busy. Try again shortly.' }, 503)
    }
    return json({ error: 'Could not load file details.' }, 500)
  }
}
