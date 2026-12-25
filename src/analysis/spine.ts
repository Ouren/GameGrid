/** Clean-room Spine 2D skeleton (`.json`, `.skel`) bounded metadata analyzer. Never touches `fs`. */
import { MAX_SPINE_BYTES, parseSpineBinaryHeader, parseSpineJson, sniffSpineJsonHeader } from '@/engine/spine/parse'
import type { FileAccess } from '@/storage/fileAccess'

import { readRange } from './readRange'
import type { Analyzer, FileDoc, ReferenceOut } from './types'

const SPINE_EXTS = new Set(['skel', 'json'])
const SPINE_HEAD_BYTES = 4096
const extOf = (ext?: string | null) => (ext ?? '').toLowerCase().replace(/^\./, '')

function stemOf(relPath?: string | null, name?: string | null): string | null {
  const base = (name ?? relPath?.split('/').pop() ?? '').trim()
  if (!base) return null
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

async function readHead(access: FileAccess, file: FileDoc, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const cap = typeof file.size === 'number' && file.size > 0 ? Math.min(file.size, maxBytes) : maxBytes
  if (typeof access.openRead === 'function') return readRange(access, file.id, 0, cap, signal)
  return (await access.readBytes(file.id, MAX_SPINE_BYTES)).subarray(0, cap)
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
      // Fast head sniff via range read so arbitrary JSON files > 4 KiB never trigger FileTooLargeError.
      const head = await readHead(access, file, SPINE_HEAD_BYTES, signal)
      signal?.throwIfAborted()
      if (!sniffSpineJsonHeader(head)) {
        return { tags: [], metadata: {}, notApplicable: true }
      }
    }

    const bytes =
      ext === 'skel'
        ? await readHead(access, file, SPINE_HEAD_BYTES, signal)
        : await access.readBytes(file.id, MAX_SPINE_BYTES)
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
