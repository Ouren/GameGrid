/**
 * Unreal Engine `.uproject` and `.uplugin` JSON metadata analyzer.
 * Reads at most 256 KiB through FileAccess, extracts engine association, enabled plugins, and
 * module names/types. Never reads `Source/` or code files.
 */
import { EngineParseError } from '@/engine/errors'
import { parseUnrealProject, UNREAL_PROJECT_MAX_BYTES } from '@/engine/unreal'

import type { AnalysisResult, Analyzer, FileDoc } from './types'

const EXTS = new Set(['uproject', 'uplugin'])
const extOf = (file: FileDoc): string => (file.ext ?? file.name?.split('.').pop() ?? '').toLowerCase().replace(/^\./, '')

export const unrealProjectAnalyzer: Analyzer = {
  id: 'unreal-project',
  version: 1,

  accepts(file) {
    return EXTS.has(extOf(file))
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    if (signal?.aborted) throw new Error('Unreal project analysis aborted')
    const ext = extOf(file) as 'uproject' | 'uplugin'
    const bytes = await access.readBytes(file.id, UNREAL_PROJECT_MAX_BYTES + 1)
    if (bytes.byteLength > UNREAL_PROJECT_MAX_BYTES) {
      throw new EngineParseError('unreal', 'project descriptor is too large')
    }
    if (signal?.aborted) throw new Error('Unreal project analysis aborted')
    const text = new TextDecoder('utf-8').decode(bytes)
    const parsed = parseUnrealProject(text, ext)
    return {
      tags: ['unreal', ext === 'uproject' ? 'ue-project' : 'ue-plugin'],
      metadata: parsed as unknown as Record<string, unknown>,
    }
  },
}
