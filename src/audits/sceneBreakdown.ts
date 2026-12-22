/**
 * Scene breakdown audit: flags scenes, prefabs, materials, levels, and models that reference
 * outdated asset versions, rejected versions, modified publishes, or stale exports. Missing targets
 * remain reported by `missing-references` to avoid duplicate findings.
 */
import { z } from 'zod'

import { createSceneBreakdownCache, evaluateSceneBreakdownsBatch } from '../model/breakdown'
import { chunked } from '../model/tx'
import type { Audit } from './types'
import { yieldNow } from './util'

const SCENE_EXTS = new Set(['tscn', 'tres', 'unity', 'prefab', 'mat', 'umap', 'map', 'gltf', 'glb'])
const SCENE_BATCH_SIZE = 100

export const sceneBreakdownAudit: Audit<Record<string, never>> = {
  id: 'scene-breakdown',
  title: 'Scene breakdown',
  question: 'Which scenes or prefabs reference outdated versions, stale exports, changed publishes, or rejected assets?',
  cheap: false,
  params: z.strictObject({}),
  async *run(ctx) {
    const files = await ctx.files()
    const scenes = files.filter((f) => SCENE_EXTS.has((f.relPath.split('.').pop() ?? '').trim().toLowerCase()))
    const shared = createSceneBreakdownCache()
    for (const part of chunked(scenes, SCENE_BATCH_SIZE)) {
      await yieldNow(ctx.signal)
      const breakdowns = await evaluateSceneBreakdownsBatch(ctx.payload, part.map((f) => f.id), shared)
      for (const f of part) {
        await yieldNow(ctx.signal)
        const breakdown = breakdowns.get(Number(f.id))
        if (!breakdown) continue
        for (const item of breakdown.items) {
          if (item.status === 'ok' || item.status === 'missing') continue
          yield {
            fileId: f.id,
            sourceId: f.sourceId,
            path: f.relPath,
            severity: item.status === 'needs-changes' ? 'error' : 'warning',
            code: `breakdown-${item.status}`,
            message: `${item.targetPath}: ${item.reason}`,
            suggestion:
              item.status === 'older-version' && item.latestVersionNumber
                ? `Update reference to v${item.latestVersionNumber} or re-export from ${item.assetName ?? 'asset'}.`
                : item.status === 'needs-changes'
                  ? 'Fix or swap out the rejected asset dependency before approving this scene.'
                  : 'Re-export or publish the dependency so this scene picks up current assets.',
            data: {
              breakdownStatus: item.status,
              targetPath: item.targetPath,
              targetFileId: item.fileId,
              assetId: item.assetId ?? null,
              currentVersionNumber: item.currentVersionNumber ?? null,
              latestVersionNumber: item.latestVersionNumber ?? null,
            },
          }
        }
      }
    }
  },
}
