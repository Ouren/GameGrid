/**
 * Pure, browser-safe production pipeline step schemas, default game studio presets,
 * dependency cycle detection (`detectDependencyCycle`), and warn-only blocked checks.
 */
import { z } from 'zod'

import { ASSET_TYPES } from './assetConstants'

export const STEP_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/

export const pipelineStepSchema = z.strictObject({
  id: z.string().regex(STEP_KEY_PATTERN),
  label: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
})

export const pipelinePresetSchema = z.strictObject({
  steps: z.array(pipelineStepSchema).min(1).max(16),
})

export const projectPipelineSchema = z.strictObject({
  schema: z.literal(1).optional().default(1),
  byAssetType: z.record(z.string().min(1).max(32), pipelinePresetSchema),
})

export type PipelineStep = z.infer<typeof pipelineStepSchema>
export type PipelinePreset = z.infer<typeof pipelinePresetSchema>
export type ProjectPipelineConfig = z.infer<typeof projectPipelineSchema>

const step = (id: string, label: string, color?: string): PipelineStep =>
  color ? { id, label, color } : { id, label }

export const DEFAULT_PIPELINE_CONFIG: ProjectPipelineConfig = {
  schema: 1,
  byAssetType: {
    character: {
      steps: [
        step('concept', 'Concept'),
        step('blockout', 'Blockout'),
        step('highpoly', 'High Poly'),
        step('retopo-uv', 'Retopo & UV'),
        step('texture', 'Texture'),
        step('rig', 'Rig'),
        step('engine', 'Engine'),
      ],
    },
    prop: {
      steps: [
        step('concept', 'Concept'),
        step('model', 'Model'),
        step('uv-texture', 'UV & Texture'),
        step('lods', 'LODs'),
        step('engine', 'Engine'),
      ],
    },
    environment: {
      steps: [
        step('greybox', 'Greybox'),
        step('kit-foliage', 'Kit & Foliage'),
        step('lighting', 'Lighting'),
        step('collision-nav', 'Collision & Nav'),
        step('polish', 'Polish'),
      ],
    },
    audio: {
      steps: [step('draft', 'Draft'), step('mix-master', 'Mix & Master'), step('implementation', 'Implementation')],
    },
    vfx: {
      steps: [
        step('concept', 'Concept'),
        step('sim-particles', 'Sim & Particles'),
        step('shader-perf', 'Shader & Perf'),
        step('engine', 'Engine'),
      ],
    },
    ui: {
      steps: [
        step('wireframe', 'Wireframe'),
        step('art-icons', 'Art & Icons'),
        step('layout-a11y', 'Layout & A11y'),
        step('engine', 'Engine'),
      ],
    },
    animation: {
      steps: [
        step('blocking', 'Blocking'),
        step('spline', 'Spline'),
        step('polish', 'Polish'),
        step('retarget-engine', 'Retarget & Engine'),
      ],
    },
    other: {
      steps: [step('draft', 'Draft'), step('review', 'Review'), step('engine', 'Engine')],
    },
  },
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Parses `projects.settings.pipeline`, merging cleanly over `DEFAULT_PIPELINE_CONFIG` with zero legacy shims. */
export function parseProjectPipeline(raw: unknown): ProjectPipelineConfig {
  const base: Record<string, PipelinePreset> = {}
  for (const type of ASSET_TYPES) {
    base[type] = { steps: [...(DEFAULT_PIPELINE_CONFIG.byAssetType[type]?.steps ?? [])] }
  }
  if (!raw || typeof raw !== 'object') return { schema: 1, byAssetType: base }
  const parsed = projectPipelineSchema.safeParse(raw)
  if (!parsed.success) return { schema: 1, byAssetType: base }
  for (const [k, preset] of Object.entries(parsed.data.byAssetType)) {
    if (FORBIDDEN_KEYS.has(k)) continue
    base[k] = { steps: [...preset.steps] }
  }
  return { schema: 1, byAssetType: base }
}

/** Pipeline steps configured for `assetType`, falling back to `other`. */
export function stepsForAssetType(config: ProjectPipelineConfig, assetType: string): PipelineStep[] {
  const preset =
    Object.prototype.hasOwnProperty.call(config.byAssetType, assetType)
      ? config.byAssetType[assetType]
      : config.byAssetType.other
  return preset ? [...preset.steps] : [...DEFAULT_PIPELINE_CONFIG.byAssetType.other!.steps]
}

/** Deduplicated ordered list of all pipeline steps across every configured asset type. */
export function allUniqueSteps(config: ProjectPipelineConfig): PipelineStep[] {
  const seen = new Set<string>()
  const out: PipelineStep[] = []
  for (const type of ASSET_TYPES) {
    const preset = config.byAssetType[type]
    if (!preset) continue
    for (const s of preset.steps) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
      out.push(s)
    }
  }
  for (const [k, preset] of Object.entries(config.byAssetType)) {
    if (FORBIDDEN_KEYS.has(k)) continue
    for (const s of preset.steps) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
      out.push(s)
    }
  }
  return out
}

/**
 * Checks whether setting `taskId`'s `blockedBy` list to `nextBlockedBy` creates a dependency cycle.
 * Returns the cycle path starting and ending at `taskId` if a cycle exists, else `null`.
 */
export function detectDependencyCycle(
  taskId: number | null,
  nextBlockedBy: readonly number[],
  graph: ReadonlyMap<number, readonly number[]>,
): number[] | null {
  if (taskId === null) return null
  if (nextBlockedBy.includes(taskId)) return [taskId, taskId]

  const visited = new Set<number>()
  const path: number[] = [taskId]

  const dfs = (cur: number): boolean => {
    if (cur === taskId && path.length > 1) return true
    if (visited.has(cur)) return false
    visited.add(cur)
    const deps = cur === taskId ? nextBlockedBy : (graph.get(cur) ?? [])
    for (const dep of deps) {
      path.push(dep)
      if (dep === taskId) return true
      if (!visited.has(dep) && dfs(dep)) return true
      path.pop()
    }
    return false
  }

  for (const dep of nextBlockedBy) {
    path.push(dep)
    if (dfs(dep)) return path
    path.pop()
  }
  return null
}

/** Warn-only dependency check: true if any upstream `blockedBy` task is neither `done` nor `cancelled`. */
export function isTaskBlocked(
  blockedByIds: readonly number[],
  statusById: ReadonlyMap<number, string>,
): { blocked: boolean; openBlockers: number[] } {
  const openBlockers: number[] = []
  for (const id of blockedByIds) {
    const st = statusById.get(id)
    if (st !== 'done' && st !== 'cancelled') openBlockers.push(id)
  }
  return { blocked: openBlockers.length > 0, openBlockers }
}
