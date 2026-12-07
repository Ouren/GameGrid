/**
 * Server-side pipeline helpers: reading `projects.settings.pipeline`, checking `tasks.blockedBy`
 * dependency cycles, and transactionally applying pipeline step task chains onto an asset.
 */
import type { Payload, PayloadRequest } from 'payload'

import {
  DEFAULT_PIPELINE_CONFIG,
  detectDependencyCycle,
  parseProjectPipeline,
  stepsForAssetType,
  type ProjectPipelineConfig,
} from './pipelineSchema'
import { inTransaction } from './tx'

export * from './pipelineSchema'

const idOf = (v: unknown): number | null => {
  const raw = v && typeof v === 'object' ? (v as { id?: unknown }).id : v
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

const idsOf = (v: unknown): number[] => {
  if (!Array.isArray(v)) return []
  const out: number[] = []
  for (const item of v) {
    const n = idOf(item)
    if (n !== null && !out.includes(n)) out.push(n)
  }
  return out
}

export async function getProjectPipeline(payload: Payload, projectId: number): Promise<ProjectPipelineConfig> {
  const doc = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 }).catch(() => null)
  const settings = doc?.settings && typeof doc.settings === 'object' && !Array.isArray(doc.settings)
    ? (doc.settings as Record<string, unknown>)
    : null
  return settings ? parseProjectPipeline(settings.pipeline) : DEFAULT_PIPELINE_CONFIG
}

/**
 * Checks if setting `blockedBy` on `taskId` within `projectId` creates a cycle in the project's task graph.
 */
export async function checkTaskBlockedByCycle(
  payload: Payload,
  req: PayloadRequest | undefined,
  taskId: number | null,
  projectId: number,
  blockedBy: readonly number[],
): Promise<number[] | null> {
  if (taskId === null || blockedBy.length === 0) return null
  if (blockedBy.includes(taskId)) return [taskId, taskId]

  const res = await payload.find({
    collection: 'tasks',
    where: { project: { equals: projectId } },
    select: { blockedBy: true },
    limit: 2000,
    pagination: false,
    depth: 0,
    req,
  })
  const graph = new Map<number, number[]>()
  for (const t of res.docs as { id: number | string; blockedBy?: unknown }[]) {
    const deps = idsOf(t.blockedBy)
    if (deps.length) graph.set(Number(t.id), deps)
  }
  return detectDependencyCycle(taskId, blockedBy, graph)
}

/**
 * Creates missing pipeline step tasks for `assetId` inside one transaction, linking each newly created
 * step to the previous step via `blockedBy`. Idempotent per `(asset, step)`.
 */
export async function applyPipelineTemplate(
  payload: Payload,
  input: { projectId: number; assetId: number; assetType?: string; milestoneId?: number | null },
): Promise<{ createdTaskIds: number[]; skippedSteps: string[] }> {
  return inTransaction(payload, async (req) => {
    const asset = await payload.findByID({ collection: 'assets', id: input.assetId, depth: 0, req })
    const projectId = idOf(asset.project) ?? input.projectId
    const pipeline = await getProjectPipeline(payload, projectId)
    const steps = stepsForAssetType(pipeline, input.assetType ?? asset.assetType ?? 'other')

    const existing = await payload.find({
      collection: 'tasks',
      where: { and: [{ project: { equals: projectId } }, { asset: { equals: asset.id } }] },
      select: { step: true },
      limit: 500,
      pagination: false,
      depth: 0,
      req,
    })

    const existingByStep = new Map<string, number>()
    for (const t of existing.docs as { id: number | string; step?: string | null }[]) {
      if (t.step && !existingByStep.has(t.step)) {
        existingByStep.set(t.step, Number(t.id))
      }
    }

    const createdTaskIds: number[] = []
    const skippedSteps: string[] = []
    let prevTaskId: number | null = null

    for (const s of steps) {
      const foundId = existingByStep.get(s.id)
      if (foundId !== undefined) {
        skippedSteps.push(s.id)
        prevTaskId = foundId
        continue
      }
      const created: { id: number | string } = await payload.create({
        collection: 'tasks',
        data: {
          project: projectId,
          title: `${asset.name} — ${s.label}`,
          asset: asset.id,
          step: s.id,
          status: 'todo',
          priority: 'none',
          ...(input.milestoneId ? { milestone: input.milestoneId } : {}),
          ...(prevTaskId ? { blockedBy: [prevTaskId] } : {}),
        } as never,
        depth: 0,
        req,
      })
      const cid: number = Number(created.id)
      createdTaskIds.push(cid)
      existingByStep.set(s.id, cid)
      prevTaskId = cid
    }

    return { createdTaskIds, skippedSteps }
  })
}
