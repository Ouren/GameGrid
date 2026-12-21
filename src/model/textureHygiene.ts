/**
 * Pure per-file texture & VRAM hygiene evaluator shared by the desktop `texture-hygiene` audit
 * and headless `gamegrid-cli` (zero `payload`, `tx`, `drizzle-orm`, or `fs`).
 */
import type { Finding } from '@/audits/types'

import { extractFileSpecs, formatBytesCompact } from './fileSpecs'

export const OVERSIZE_SIDE = 4096
export const NPOT_MIN_SIDE = 64
export const HIGH_VRAM_BYTES = 16 * 1024 * 1024
export const UI_PATH_RE = /(?:^|\/)(?:ui|hud|icons?|sprites?|screenshots?|thumbnails?|fonts?)\//i

const isPowerOfTwo = (n: number): boolean => Number.isSafeInteger(n) && n > 0 && (BigInt(n) & (BigInt(n) - 1n)) === 0n

/** Smallest power of two greater than or equal to `n` (clamped at 1). */
export function nextPowerOfTwo(n: number): number {
  if (!Number.isFinite(n) || n <= 1) return 1
  const safe = Math.ceil(n)
  let p = 1
  while (p < safe && p <= Number.MAX_SAFE_INTEGER / 2) p *= 2
  return p < safe ? p * 2 : p
}

/** Pure per-file texture & VRAM evaluator shared by the audit runner, CLI, and tests. */
export function evaluateTextureHygiene(
  file: { id: number; sourceId: string; relPath: string; assetType?: string; size?: number },
  rows: readonly { analyzer: string; data?: unknown; error?: string | null }[],
): Finding[] {
  const findings: Finding[] = []
  const gmRow = rows.find((r) => !r.error && r.analyzer === 'gamemaker' && r.data && typeof r.data === 'object')?.data as
    | Record<string, unknown>
    | undefined
  if (gmRow?.resourceType === 'sprite') return findings

  const ext = file.relPath.split('.').pop() ?? ''
  const specs = extractFileSpecs({ ext, assetType: file.assetType, size: file.size }, rows)

  if (specs.category === 'texture' && specs.width && specs.height) {
    const w = specs.width
    const h = specs.height

    if ((w > NPOT_MIN_SIDE || h > NPOT_MIN_SIDE) && (!isPowerOfTwo(w) || !isPowerOfTwo(h))) {
      const targetW = nextPowerOfTwo(w)
      const targetH = nextPowerOfTwo(h)
      findings.push({
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: UI_PATH_RE.test(file.relPath) ? 'info' : 'warning',
        code: 'npot-texture',
        message: `Non-power-of-two texture (${w}x${h})`,
        suggestion: `Resize to power-of-two dimensions (${targetW}x${targetH}) for GPU mipmaps and block compression.`,
        data: { width: w, height: h, suggestedWidth: targetW, suggestedHeight: targetH },
      })
    }

    if (w > OVERSIZE_SIDE || h > OVERSIZE_SIDE) {
      findings.push({
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'oversize-texture',
        message: `Oversize texture (${w}x${h}, over ${OVERSIZE_SIDE} px)`,
        suggestion: 'Downscale source artwork or set a Max Texture Size cap in engine import settings.',
        data: { width: w, height: h, limitPx: OVERSIZE_SIDE },
      })
    }

    if (specs.estimatedVramBytes !== undefined && specs.estimatedVramBytes >= HIGH_VRAM_BYTES) {
      findings.push({
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'high-vram-texture',
        message: `Estimated GPU memory ${formatBytesCompact(specs.estimatedVramBytes)} (16 MB or larger for one texture)`,
        suggestion: 'Enable GPU block compression (BC/DXT/ASTC) or lower max texture resolution.',
        data: { estimatedVramBytes: specs.estimatedVramBytes, width: w, height: h },
      })
    }
  }

  const unityMeta = rows.find((r) => !r.error && r.analyzer === 'unity-meta' && r.data && typeof r.data === 'object')?.data as
    | Record<string, unknown>
    | undefined
  if (unityMeta && unityMeta.importer === 'TextureImporter' && unityMeta.isReadable === true) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'unity-readable-texture',
      message: 'Unity TextureImporter has Read/Write enabled (doubles runtime texture memory)',
      suggestion: 'Disable Read/Write in Unity Import Settings unless runtime CPU pixel reads are required.',
      data: { importer: 'TextureImporter', isReadable: true },
    })
  }

  return findings
}
