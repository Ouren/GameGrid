/**
 * Godot 4 shader analyzer (.gdshader, .gdshaderinc).
 * Reads bounded bytes through FileAccess, extracts structured metadata (shaderType, renderModes,
 * uniforms, compatibility notes) with our clean-room parser, and emits `include` references into
 * the engine-neutral reference store. Never stores raw source code in file-metadata.
 */
import { EngineParseError } from '@/engine/errors'
import { parseGodotShader, SHADER_LIMITS } from '@/engine/godot/shaderParse'
import { hasUnsafeChars, REFERENCE_LIMITS } from '@/model/references'

import { projectDepth, projectScope } from './godot'
import type { Analyzer, FileDoc, ReferenceOut } from './types'

const EXTS = new Set(['gdshader', 'gdshaderinc'])
const BAD_IN_PATH = /[\u0000-\u001f\u007f-\u009f\\:]/
const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

function resolveIncludePath(file: FileDoc, up: number | null, raw: string): string | null {
  if (raw.startsWith('res://')) {
    if (up === null) return null
    const out: string[] = []
    for (const seg of raw.slice(6).split('/')) {
      if (seg === '' || seg === '.') continue
      if (seg === '..') {
        if (out.pop() === undefined) return null
      } else out.push(seg)
    }
    if (out.length === 0) return null
    const folders = file.relPath.split('/').slice(0, -1)
    const base = folders.slice(0, Math.max(0, folders.length - up))
    const full = [...base, ...out].join('/')
    const rest = out.join('/')
    return BAD_IN_PATH.test(rest) || hasUnsafeChars(full) || full.length > REFERENCE_LIMITS.path ? null : full
  }
  // Relative include next to the shader file
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith('/')) return null
  const out = file.relPath.split('/').slice(0, -1)
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.pop() === undefined) return null
    } else out.push(seg)
  }
  if (out.length === 0) return null
  const full = out.join('/')
  return BAD_IN_PATH.test(full) || hasUnsafeChars(full) || full.length > REFERENCE_LIMITS.path ? null : full
}

export const godotShaderAnalyzer: Analyzer = {
  id: 'godot-shader',
  version: 1,
  exts: [...EXTS],
  projectScoped: 'godot',
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const bytes = await access.readBytes(file.id, SHADER_LIMITS.maxBytes + 1)
    if (bytes.byteLength > SHADER_LIMITS.maxBytes) throw new EngineParseError('godot', 'shader file is too large')
    const text = new TextDecoder('utf-8').decode(bytes)
    const isInclude = extOf(file) === 'gdshaderinc'
    const summary = parseGodotShader(text, { isInclude })

    signal?.throwIfAborted()
    const up = await projectDepth(access, file)
    const scope = up === null ? '' : projectScope(file, up)
    const references: ReferenceOut[] = []
    const seen = new Set<string>()
    for (const inc of summary.includes) {
      const targetPath = resolveIncludePath(file, up, inc)
      if (!targetPath || seen.has(targetPath)) continue
      seen.add(targetPath)
      references.push({ kind: 'include', targetPath, ...(scope ? { scope } : {}) })
    }

    const tags = ['godot', 'godot-shader']
    if (isInclude) tags.push('shader:include')
    else if (summary.shaderType !== 'unknown') tags.push(`shader:${summary.shaderType.replace(/_/g, '-')}`)
    if (summary.usesTime) tags.push('shader:animated')
    if (summary.renderModes.includes('unshaded')) tags.push('shader:unshaded')
    if (summary.usesScreenTexture) tags.push('shader:screen-reading')

    const metadata: Record<string, unknown> = {
      isInclude: summary.isInclude,
      shaderType: summary.shaderType,
      renderModes: summary.renderModes,
      includes: summary.includes,
      uniforms: summary.uniforms,
      entryPoints: summary.entryPoints,
      usesTime: summary.usesTime,
      usesScreenTexture: summary.usesScreenTexture,
      compatibility: summary.compatibility,
      compatibilityNotes: summary.compatibilityNotes,
      ...(summary.truncated ? { truncated: true } : {}),
    }

    return { tags, metadata, references, keys: [] }
  },
}
