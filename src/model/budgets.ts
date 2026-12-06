/**
 * Pure, browser-safe game asset budget schemas and evaluators.
 *
 * Budgets are strictly **soft-warn** (`severity: 'warning'`): they inform Review and Publish panels
 * and feed the `budgets` audit (where findings are waiveable), and never hard-block Approve or Publish.
 */
import { z } from 'zod'

import { formatBytesCompact, formatCountCompact, type FileSpecs } from './fileSpecs'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const posInt = z.number().int().positive().max(1_000_000_000)
const posNum = z.number().positive().max(1_000_000_000)

export const meshBudgetRuleSchema = z.strictObject({
  maxTriangles: posInt.optional(),
  maxMaterials: posInt.optional(),
  maxBones: posInt.optional(),
  requireLodsAboveTriangles: posInt.optional(),
  exemptNanite: z.boolean().optional(),
})

export const textureBudgetRuleSchema = z.strictObject({
  maxWidth: posInt.optional(),
  maxHeight: posInt.optional(),
  maxVramBytes: posInt.optional(),
  requirePowerOfTwo: z.boolean().optional(),
  gmTexturePageSize: posInt.optional(),
})

export const audioBudgetRuleSchema = z.strictObject({
  maxDurationS: posNum.optional(),
  maxFileBytes: posInt.optional(),
})

export const videoBudgetRuleSchema = z.strictObject({
  maxFileBytes: posInt.optional(),
})

const categoryOverrideSchema = z.strictObject({
  mesh: meshBudgetRuleSchema.optional(),
  texture: textureBudgetRuleSchema.optional(),
  audio: audioBudgetRuleSchema.optional(),
  video: videoBudgetRuleSchema.optional(),
})

export const budgetsSchema = z.strictObject({
  schema: z.literal(1).optional(),
  mesh: meshBudgetRuleSchema.optional(),
  texture: textureBudgetRuleSchema.optional(),
  audio: audioBudgetRuleSchema.optional(),
  video: videoBudgetRuleSchema.optional(),
  byAssetType: z
    .record(z.string().min(1).max(64), categoryOverrideSchema)
    .refine((r) => Object.keys(r).every((k) => !FORBIDDEN_KEYS.has(k)), { message: 'disallowed assetType key' })
    .optional(),
})

export type BudgetsConfig = {
  schema: 1
  mesh: Required<z.infer<typeof meshBudgetRuleSchema>>
  texture: Required<z.infer<typeof textureBudgetRuleSchema>>
  audio: Required<z.infer<typeof audioBudgetRuleSchema>>
  video: Required<z.infer<typeof videoBudgetRuleSchema>>
  byAssetType: Record<string, z.infer<typeof categoryOverrideSchema>>
}

export type PartialBudgets = z.infer<typeof budgetsSchema>

export const DEFAULT_BUDGETS: BudgetsConfig = {
  schema: 1,
  mesh: {
    maxTriangles: 50_000,
    maxMaterials: 8,
    maxBones: 128,
    requireLodsAboveTriangles: 10_000,
    exemptNanite: true,
  },
  texture: {
    maxWidth: 4096,
    maxHeight: 4096,
    maxVramBytes: 32 * 1024 * 1024,
    requirePowerOfTwo: false,
    gmTexturePageSize: 2048,
  },
  audio: {
    maxDurationS: 600,
    maxFileBytes: 50 * 1024 * 1024,
  },
  video: {
    maxFileBytes: 200 * 1024 * 1024,
  },
  byAssetType: {},
}

export function mergeBudgets(base: BudgetsConfig, override?: PartialBudgets | null): BudgetsConfig {
  if (!override) return base
  const byAssetType: BudgetsConfig['byAssetType'] = { ...base.byAssetType }
  if (override.byAssetType) {
    for (const [k, v] of Object.entries(override.byAssetType)) {
      if (FORBIDDEN_KEYS.has(k)) continue
      const prev = byAssetType[k] ?? {}
      byAssetType[k] = {
        mesh: { ...(prev.mesh ?? {}), ...(v.mesh ?? {}) },
        texture: { ...(prev.texture ?? {}), ...(v.texture ?? {}) },
        audio: { ...(prev.audio ?? {}), ...(v.audio ?? {}) },
        video: { ...(prev.video ?? {}), ...(v.video ?? {}) },
      }
    }
  }
  return {
    schema: 1,
    mesh: { ...base.mesh, ...(override.mesh ?? {}) },
    texture: { ...base.texture, ...(override.texture ?? {}) },
    audio: { ...base.audio, ...(override.audio ?? {}) },
    video: { ...base.video, ...(override.video ?? {}) },
    byAssetType,
  }
}

export interface BudgetViolation {
  code: string
  message: string
  suggestion: string
  actual: string
  limit: string
}

export interface BudgetEvaluation {
  status: 'within' | 'warn' | 'nanite-exempt'
  naniteExempt: boolean
  violations: BudgetViolation[]
}

const isPow2 = (n: number) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0

function effectiveRules(config: BudgetsConfig, assetType?: string | null) {
  const custom =
    assetType && !FORBIDDEN_KEYS.has(assetType) && Object.prototype.hasOwnProperty.call(config.byAssetType, assetType)
      ? config.byAssetType[assetType]
      : undefined
  return {
    mesh: { ...config.mesh, ...(custom?.mesh ?? {}) },
    texture: { ...config.texture, ...(custom?.texture ?? {}) },
    audio: { ...config.audio, ...(custom?.audio ?? {}) },
    video: { ...config.video, ...(custom?.video ?? {}) },
  }
}

/** Evaluates normalized `FileSpecs` against `BudgetsConfig`. Always soft-warn (`violations`), never hard-blocking. */
export function evaluateFileBudget(
  specs: FileSpecs,
  config: BudgetsConfig = DEFAULT_BUDGETS,
  ctx?: { assetType?: string | null; isGameMakerSprite?: boolean },
): BudgetEvaluation {
  const rules = effectiveRules(config, ctx?.assetType)
  const violations: BudgetViolation[] = []
  let naniteExempt = false

  if (specs.category === 'mesh') {
    const exempt = specs.naniteEnabled === true && rules.mesh.exemptNanite !== false
    if (exempt) naniteExempt = true

    if (!exempt && specs.triangles !== undefined && specs.triangles > rules.mesh.maxTriangles) {
      violations.push({
        code: 'budget-triangles',
        message: `${formatCountCompact(specs.triangles)} triangles exceeds budget of ${formatCountCompact(rules.mesh.maxTriangles)}`,
        suggestion: 'Decimate the mesh, add LODs, or raise the project mesh triangle budget.',
        actual: formatCountCompact(specs.triangles),
        limit: formatCountCompact(rules.mesh.maxTriangles),
      })
    }
    if (!exempt && specs.lods !== undefined && specs.triangles !== undefined && specs.triangles > rules.mesh.requireLodsAboveTriangles && specs.lods < 2) {
      violations.push({
        code: 'budget-missing-lods',
        message: `${formatCountCompact(specs.triangles)} triangles has only ${specs.lods} LOD (recommended >= 2 above ${formatCountCompact(rules.mesh.requireLodsAboveTriangles)})`,
        suggestion: 'Generate LOD meshes or adjust requireLodsAboveTriangles.',
        actual: `${specs.lods} LOD`,
        limit: '>= 2 LODs',
      })
    }
    if (specs.materials !== undefined && specs.materials > rules.mesh.maxMaterials) {
      violations.push({
        code: 'budget-materials',
        message: `${specs.materials} material slots exceeds budget of ${rules.mesh.maxMaterials}`,
        suggestion: 'Merge draw calls/material slots or raise maxMaterials.',
        actual: String(specs.materials),
        limit: String(rules.mesh.maxMaterials),
      })
    }
    if (specs.bones !== undefined && specs.bones > rules.mesh.maxBones) {
      violations.push({
        code: 'budget-bones',
        message: `${specs.bones} bones exceeds budget of ${rules.mesh.maxBones}`,
        suggestion: 'Trim unused skinning bones or raise maxBones.',
        actual: String(specs.bones),
        limit: String(rules.mesh.maxBones),
      })
    }
  } else if (specs.category === 'texture') {
    if (specs.width !== undefined && specs.height !== undefined) {
      if (specs.width > rules.texture.maxWidth || specs.height > rules.texture.maxHeight) {
        violations.push({
          code: 'budget-texture-dimensions',
          message: `${specs.width}×${specs.height} exceeds texture budget ${rules.texture.maxWidth}×${rules.texture.maxHeight}`,
          suggestion: 'Downscale source dimensions or adjust maxWidth/maxHeight.',
          actual: `${specs.width}×${specs.height}`,
          limit: `${rules.texture.maxWidth}×${rules.texture.maxHeight}`,
        })
      }
      if (rules.texture.requirePowerOfTwo && (!isPow2(specs.width) || !isPow2(specs.height))) {
        violations.push({
          code: 'budget-non-pot',
          message: `${specs.width}×${specs.height} is not power-of-two`,
          suggestion: 'Pad or resize texture dimensions to power-of-two.',
          actual: `${specs.width}×${specs.height}`,
          limit: 'power-of-two',
        })
      }
      const gmPage = rules.texture.gmTexturePageSize
      if ((ctx?.isGameMakerSprite || specs.textureGroup !== undefined) && (specs.width > gmPage || specs.height > gmPage)) {
        violations.push({
          code: 'budget-gm-sprite-page',
          message: `sprite frame ${specs.width}×${specs.height} exceeds GameMaker ${gmPage}×${gmPage} texture page`,
          suggestion: `Split or downscale sprite frames below ${gmPage}×${gmPage}.`,
          actual: `${specs.width}×${specs.height}`,
          limit: `${gmPage}×${gmPage}`,
        })
      }
    }
    if (specs.estimatedVramBytes !== undefined && specs.estimatedVramBytes > rules.texture.maxVramBytes) {
      violations.push({
        code: 'budget-vram',
        message: `estimated VRAM ${formatBytesCompact(specs.estimatedVramBytes)} exceeds budget of ${formatBytesCompact(rules.texture.maxVramBytes)}`,
        suggestion: 'Use block compression (BC1/BC7) or lower resolution.',
        actual: formatBytesCompact(specs.estimatedVramBytes),
        limit: formatBytesCompact(rules.texture.maxVramBytes),
      })
    }
  } else if (specs.category === 'audio') {
    if (specs.durationS !== undefined && specs.durationS > rules.audio.maxDurationS) {
      violations.push({
        code: 'budget-audio-duration',
        message: `audio duration ${specs.durationS.toFixed(1)}s exceeds budget of ${rules.audio.maxDurationS}s`,
        suggestion: 'Trim or stream long audio tracks, or raise maxDurationS.',
        actual: `${specs.durationS.toFixed(1)}s`,
        limit: `${rules.audio.maxDurationS}s`,
      })
    }
    if (specs.sizeBytes !== undefined && specs.sizeBytes > rules.audio.maxFileBytes) {
      violations.push({
        code: 'budget-audio-size',
        message: `audio file ${formatBytesCompact(specs.sizeBytes)} exceeds budget of ${formatBytesCompact(rules.audio.maxFileBytes)}`,
        suggestion: 'Compress audio or raise maxFileBytes.',
        actual: formatBytesCompact(specs.sizeBytes),
        limit: formatBytesCompact(rules.audio.maxFileBytes),
      })
    }
  } else if (specs.category === 'video') {
    if (specs.sizeBytes !== undefined && specs.sizeBytes > rules.video.maxFileBytes) {
      violations.push({
        code: 'budget-video-size',
        message: `video file ${formatBytesCompact(specs.sizeBytes)} exceeds budget of ${formatBytesCompact(rules.video.maxFileBytes)}`,
        suggestion: 'Transcode video at lower bitrate or raise maxFileBytes.',
        actual: formatBytesCompact(specs.sizeBytes),
        limit: formatBytesCompact(rules.video.maxFileBytes),
      })
    }
  }

  return {
    status: violations.length > 0 ? 'warn' : naniteExempt ? 'nanite-exempt' : 'within',
    naniteExempt,
    violations,
  }
}

export interface GmSpriteEntry {
  fileId: number
  sourceId: string
  relPath: string
  width: number
  height: number
  frames: number
  textureGroup?: string
}

export interface GmTextureGroupSpill {
  group: string
  estimatedPages: number
  totalAreaPx: number
  pageCapacityPx: number
  spriteCount: number
  representative: GmSpriteEntry
}

/**
 * Computes approximate packed page utilization per GameMaker Texture Group (assuming 2px border
 * padding around every frame) and reports groups spilling past a single `pageSize`×`pageSize` page.
 */
export function evaluateGmTextureGroups(sprites: readonly GmSpriteEntry[], pageSize = 2048): GmTextureGroupSpill[] {
  const cap = Math.max(1, pageSize) * Math.max(1, pageSize)
  const groups = new Map<string, { area: number; count: number; largest: GmSpriteEntry; largestArea: number }>()
  for (const sp of sprites) {
    if (sp.width <= 0 || sp.height <= 0) continue
    const group = (sp.textureGroup || 'Default').trim() || 'Default'
    const frames = Math.max(1, sp.frames || 1)
    const entryArea = (sp.width + 2) * (sp.height + 2) * frames
    const cur = groups.get(group)
    if (!cur) {
      groups.set(group, { area: entryArea, count: 1, largest: sp, largestArea: entryArea })
    } else {
      cur.area += entryArea
      cur.count++
      if (entryArea > cur.largestArea) {
        cur.largest = sp
        cur.largestArea = entryArea
      }
    }
  }
  const spills: GmTextureGroupSpill[] = []
  for (const [group, info] of groups) {
    const estimatedPages = Math.ceil(info.area / cap)
    if (estimatedPages > 1) {
      spills.push({
        group,
        estimatedPages,
        totalAreaPx: info.area,
        pageCapacityPx: cap,
        spriteCount: info.count,
        representative: info.largest,
      })
    }
  }
  return spills.sort((a, b) => b.totalAreaPx - a.totalAreaPx)
}
