/**
 * Game budgets audit: checks indexed assets against active triangle, LOD, material, bone, texture,
 * VRAM, audio, video, and GameMaker texture-group page-spill budgets. Soft-warn & waiveable.
 */
import { z } from 'zod'

import { evaluateFileBudget, evaluateGmTextureGroups, type GmSpriteEntry } from '../model/budgets'
import { getActiveBudgets } from '../model/budgetsActive'
import { extractFileSpecs } from '../model/fileSpecs'
import type { Audit } from './types'
import { eachMetadataBatch } from './util'

export const budgetsAudit: Audit<Record<string, never>> = {
  id: 'budgets',
  title: 'Game budgets',
  question: 'Which assets exceed triangle, texture, VRAM, audio, or GameMaker texture-group budgets?',
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const [budgets, files] = await Promise.all([getActiveBudgets(ctx.payload, ctx.projectId), ctx.files()])
    if (!files.length) return

    const gmSprites: GmSpriteEntry[] = []
    for await (const { batch, byFile } of eachMetadataBatch(ctx.payload, files, ctx.signal)) {
      for (const file of batch) {
        const rows = byFile.get(String(file.id)) ?? []
        if (!rows.length) continue
        const specs = extractFileSpecs({ ext: file.relPath.split('.').pop() ?? '', size: file.size }, rows)
        if (specs.sourceScope === 'composed') continue
        const gmRow = rows.find((r) => !r.error && r.analyzer === 'gamemaker' && r.data && typeof r.data === 'object')?.data as
          | Record<string, unknown>
          | undefined
        const isGmSprite = gmRow?.resourceType === 'sprite'
        if (isGmSprite && specs.width && specs.height) {
          gmSprites.push({
            fileId: file.id,
            sourceId: file.sourceId,
            relPath: file.relPath,
            width: specs.width,
            height: specs.height,
            frames: specs.frames ?? 1,
            textureGroup: specs.textureGroup,
          })
        }

        const evalRes = evaluateFileBudget(specs, budgets.active, {
          isGameMakerSprite: isGmSprite,
          assetType: file.assetType,
        })
        for (const v of evalRes.violations) {
          yield {
            fileId: file.id,
            sourceId: file.sourceId,
            path: file.relPath,
            severity: 'warning',
            code: v.code,
            message: v.message,
            suggestion: v.suggestion,
            data: { actual: v.actual, limit: v.limit },
          }
        }
      }
    }

    for (const spill of evaluateGmTextureGroups(gmSprites, budgets.active.texture.gmTexturePageSize)) {
      yield {
        fileId: spill.representative.fileId,
        sourceId: spill.representative.sourceId,
        path: spill.representative.relPath,
        severity: 'warning',
        code: 'budget-gm-texgroup-spill',
        message: `GameMaker Texture Group "${spill.group}" spills across ~${spill.estimatedPages} pages (${spill.spriteCount} sprites)`,
        suggestion: 'Split sprites across dedicated texture groups or shrink large sprites.',
        data: { group: spill.group, estimatedPages: spill.estimatedPages, spriteCount: spill.spriteCount },
      }
    }
  },
}
