import { MAX_AUDIO_MW_BYTES, parseAudioMiddlewareBuffer } from '@/engine/audioMiddleware/parse'

import { resolveRelativeTargetPath } from './3dKinds'
import './audioMiddlewareKinds'
import { notApplicable } from './quakeRead'
import type { Analyzer, FileDoc, ReferenceOut } from './types'

const MW_EXTS = ['wwu', 'bnk', 'fspro', 'bank'] as const
const MW_EXT_SET = new Set<string>(MW_EXTS)
const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/** Clean-room Wwise (`.wwu`, `.bnk`) & FMOD (`.fspro`, `.bank`) metadata & source-ref analyzer. */
export const audioMiddlewareAnalyzer: Analyzer = {
  id: 'audio-middleware',
  version: 1,
  exts: MW_EXTS,
  accepts: (file) => MW_EXT_SET.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file)
    if (typeof file.size === 'number' && file.size > MAX_AUDIO_MW_BYTES) {
      return {
        tags: ['audio', ext === 'bnk' || ext === 'wwu' ? 'wwise' : 'fmod', 'oversized'],
        metadata: {
          middleware: ext === 'bnk' || ext === 'wwu' ? 'wwise' : 'fmod',
          kind: ext === 'wwu' ? 'work-unit' : ext === 'bnk' ? 'soundbank' : ext === 'fspro' ? 'project' : 'bank',
          truncated: true,
        },
      }
    }

    const bytes = await access.readBytes(file.id, MAX_AUDIO_MW_BYTES)
    const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512))
    if (ext === 'wwu' && !head.includes('<WwiseDocument')) return notApplicable()
    if (ext === 'fspro' && !/<objects\b/i.test(head) && !head.includes('<project')) return notApplicable()

    let meta
    try {
      meta = parseAudioMiddlewareBuffer(bytes, ext)
    } catch {
      return notApplicable()
    }

    const references: ReferenceOut[] = []
    const seen = new Set<string>()
    const audioFiles = 'audioFiles' in meta ? meta.audioFiles : []
    for (const raw of audioFiles) {
      const targetPath = resolveRelativeTargetPath(file.relPath, raw)
      if (targetPath && !seen.has(targetPath)) {
        seen.add(targetPath)
        references.push({ kind: 'audio-source', targetPath })
      }
    }

    const tags = ['audio', meta.middleware, meta.kind]
    return {
      tags,
      metadata: meta as unknown as Record<string, unknown>,
      references,
    }
  },
}
