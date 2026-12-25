/** Clean-room Spine 2D skeleton (`.json`, `.skel`) bounded metadata analyzer. Never touches `fs`. */
import { MAX_SPINE_BYTES, parseSpineBinaryHeader, parseSpineJson, sniffSpineJsonHeader } from '@/engine/spine/parse'

import { resolveRelativeTargetPath } from './relativePath'
import type { Analyzer, ReferenceOut } from './types'

const SPINE_EXTS = new Set(['skel', 'json'])
const extOf = (ext?: string | null) => (ext ?? '').toLowerCase().replace(/^\./, '')

function stemOf(relPath?: string | null, name?: string | null): string | null {
  const base = (name ?? relPath?.split('/').pop() ?? '').trim()
  if (!base) return null
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

export const spineAnalyzer: Analyzer = {
  id: 'spine',
  version: 1,
  exts: ['skel', 'json'],
  accepts: (file) => SPINE_EXTS.has(extOf(file.ext)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file.ext)
    if (ext === 'json') {
      if (typeof file.size === 'number' && file.size > MAX_SPINE_BYTES) {
        return { tags: [], metadata: {}, notApplicable: true }
      }
      // Fast head sniff so arbitrary JSON files never trigger a full read/parse.
      const head = await access.readBytes(file.id, 4096)
      signal?.throwIfAborted()
      if (!sniffSpineJsonHeader(head)) {
        return { tags: [], metadata: {}, notApplicable: true }
      }
    }

    const bytes = await access.readBytes(file.id, ext === 'skel' ? 4096 : MAX_SPINE_BYTES)
    signal?.throwIfAborted()
    const parsed = ext === 'skel' ? parseSpineBinaryHeader(bytes) : parseSpineJson(bytes)
    if (!parsed) return { tags: [], metadata: {}, notApplicable: true }

    const references: ReferenceOut[] = []
    const stem = stemOf(file.relPath, file.name)
    if (stem) {
      for (const candidate of [`${stem}.atlas`, `${stem}.atlas.txt`]) {
        signal?.throwIfAborted()
        const sibling = await access.resolveSibling(file.id, candidate).catch(() => null)
        if (sibling?.relPath) {
          references.push({ kind: 'atlas', targetPath: sibling.relPath })
          break
        }
      }
      if (references.length === 0) {
        // Keep no speculative broken ref when neither atlas exists beside the skeleton.
        void resolveRelativeTargetPath
      }
    }

    const tags = ['spine', 'skeletal']
    if (parsed.animationNames.length > 0) tags.push('animated')

    return {
      tags,
      metadata: {
        binary: parsed.binary,
        version: parsed.version,
        x: parsed.x,
        y: parsed.y,
        width: parsed.width,
        height: parsed.height,
        ...(parsed.fps !== undefined ? { fps: parsed.fps } : {}),
        boneCount: parsed.boneCount,
        slotCount: parsed.slotCount,
        skinCount: parsed.skinNames.length,
        skinNames: parsed.skinNames.slice(0, 64),
        animationCount: parsed.animationNames.length,
        animationNames: parsed.animationNames.slice(0, 128),
        ikConstraints: parsed.ikConstraints,
        transformConstraints: parsed.transformConstraints,
        pathConstraints: parsed.pathConstraints,
      },
      ...(references.length ? { references } : {}),
    }
  },
}
