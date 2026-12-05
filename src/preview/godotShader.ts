/**
 * Server-side preview source builder for Godot 4 shaders (`.gdshader`, `.gdshaderinc`) and
 * `ShaderMaterial` `.tres`/`.material` files. Resolves `#include` dependencies and `ShaderMaterial`
 * shader/texture references via `file-references` and `FileAccess`. Never imports three.js or fs.
 */
import type { Payload } from 'payload'

import type { GodotShaderMaterialData, MaterialTexRef } from '@/engine/godot/material'
import { parseGodotText } from '@/engine/godot/parse'
import { parseGodotShader, SHADER_LIMITS } from '@/engine/godot/shaderParse'
import { LIMITS } from '@/engine/limits'
import { usedBy, usesOf } from '@/model/references'
import type { FileAccess } from '@/storage/fileAccess'

import { resolveGodotTextureMap } from './godotMaterial'
import type { GodotShaderSource, PreviewSource } from './types'

type Id = string | number
interface FileRow {
  id: Id
  name: string
  ext?: string | null
  class: string
  status: string
}

const rawUrl = (id: Id) => `/files/${id}/raw`
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const MAX_LINKED_MATERIALS = 10
const MAX_INCLUDES_RESOLVED = 16

async function getAnalysisMeta(payload: Payload, id: Id, analyzer: string): Promise<Record<string, unknown> | null> {
  const res = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: analyzer } }] },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  const row = res.docs[0] as { data?: unknown; error?: string | null } | undefined
  if (!row || row.error || !isObj(row.data)) return null
  return row.data
}

/** Collects resolved `#include` URLs (one level + transitive up to cap) for a `.gdshader` file. */
async function collectShaderIncludes(
  payload: Payload,
  shaderFileId: Id,
  declaredIncludes: string[],
): Promise<{ includes: Record<string, string>; missingIncludes: string[] }> {
  const includes: Record<string, string> = {}
  const missingIncludes: string[] = []
  if (declaredIncludes.length === 0) return { includes, missingIncludes }

  const uses = await usesOf(payload, String(shaderFileId), { limit: 64 }).catch(() => [])
  const resolvedByTail = new Map<string, Id>()
  for (const u of uses) {
    if (u.kind !== 'include' || !u.target || u.target.status !== 'present') continue
    if (u.targetPath) resolvedByTail.set(u.targetPath, u.target.id)
  }

  for (const raw of declaredIncludes.slice(0, MAX_INCLUDES_RESOLVED)) {
    const clean = raw.replace(/^res:\/\//, '').replace(/^\.?\//, '')
    let matchedId: Id | undefined
    for (const [tp, tid] of resolvedByTail) {
      if (tp === clean || tp.endsWith(`/${clean}`)) {
        matchedId = tid
        break
      }
    }
    if (matchedId !== undefined) includes[raw] = rawUrl(matchedId)
    else missingIncludes.push(raw)
  }

  return { includes, missingIncludes }
}

/** Builds a `godot-shader` PreviewSource for a standalone `.gdshader` or `.gdshaderinc` file. */
export async function godotShaderFileSource(
  payload: Payload,
  file: FileRow,
): Promise<PreviewSource> {
  const ext = (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()
  if (ext === 'gdshaderinc') {
    return { kind: 'none', reason: 'Godot shader include (.gdshaderinc) files are previewed through the shaders that include them' }
  }
  const meta = await getAnalysisMeta(payload, file.id, 'godot-shader')
  if (!meta) return { kind: 'none', reason: 'not analyzed yet' }

  const shaderType = (typeof meta.shaderType === 'string' ? meta.shaderType : 'unknown') as GodotShaderSource['shaderType']
  const renderModes = Array.isArray(meta.renderModes) ? meta.renderModes.filter((x): x is string => typeof x === 'string') : []
  const declaredIncludes = Array.isArray(meta.includes) ? meta.includes.filter((x): x is string => typeof x === 'string') : []
  const usesTime = meta.usesTime === true
  const compatibility = (meta.compatibility === 'full' || meta.compatibility === 'partial' || meta.compatibility === 'unsupported'
    ? meta.compatibility
    : 'unsupported') as GodotShaderSource['compatibility']
  const compatibilityNotes = Array.isArray(meta.compatibilityNotes)
    ? meta.compatibilityNotes.filter((x): x is string => typeof x === 'string')
    : []

  const [{ includes, missingIncludes }, used] = await Promise.all([
    collectShaderIncludes(payload, file.id, declaredIncludes),
    usedBy(payload, String(file.id), { kinds: ['shader'], limit: MAX_LINKED_MATERIALS }).catch(() => null),
  ])

  const linkedMaterials = (used?.rows ?? [])
    .filter((r) => r.source.status === 'present')
    .slice(0, MAX_LINKED_MATERIALS)
    .map((r) => ({ id: r.source.id, name: r.source.name, relPath: r.source.relPath }))

  return {
    kind: 'godot-shader',
    fileRecordId: file.id,
    shaderUrl: rawUrl(file.id),
    shaderType,
    renderModes,
    usesTime,
    includes,
    missingIncludes,
    ...(linkedMaterials.length ? { linkedMaterials } : {}),
    compatibility,
    compatibilityNotes,
  }
}

/**
 * Builds a `godot-shader` PreviewSource for a `ShaderMaterial` `.tres`/`.material` file, binding
 * its external `.gdshader` (or embedded `[sub_resource type="Shader"]`) and `shader_parameter/*` overrides.
 */
export async function godotShaderMaterialSource(
  payload: Payload,
  file: FileRow,
  meta: Record<string, unknown>,
  access?: FileAccess,
): Promise<PreviewSource> {
  const mat = meta.material as GodotShaderMaterialData | undefined
  if (!isObj(mat) || mat.materialType !== 'ShaderMaterial') {
    return { kind: 'none', reason: 'not a ShaderMaterial' }
  }
  if (mat.unsupportedReason) {
    return { kind: 'none', reason: mat.unsupportedReason }
  }

  const extResources = Array.isArray(meta.extResources) ? meta.extResources.filter(isObj) : []
  const texSlots: { slot: string; ref: MaterialTexRef | undefined }[] = []
  for (const p of mat.params ?? []) {
    if (p.tex) texSlots.push({ slot: p.name, ref: p.tex })
  }
  const { textures: materialTextures, missingSlots: missingTextures } = await resolveGodotTextureMap(
    payload,
    file.id,
    extResources,
    texSlots,
  )

  // Case 1: External `.gdshader` referenced via `ext_resource` (resolved by path or uid://)
  if (mat.shaderExt) {
    let shaderFileId: Id | undefined
    for (const e of extResources) {
      if (e.path === mat.shaderExt.path && (typeof e.fileRecordId === 'string' || typeof e.fileRecordId === 'number')) {
        shaderFileId = e.fileRecordId
        break
      }
    }
    if (shaderFileId === undefined) {
      const uses = await usesOf(payload, String(file.id), { limit: 100 }).catch(() => [])
      for (const u of uses) {
        if (u.kind !== 'shader' || !u.target || u.target.status !== 'present') continue
        if (mat.shaderExt.uid && u.targetKey === mat.shaderExt.uid) {
          shaderFileId = u.target.id
          break
        }
        const clean = mat.shaderExt.path.replace(/^res:\/\//, '')
        if (u.targetPath && (u.targetPath === clean || u.targetPath.endsWith(`/${clean}`))) {
          shaderFileId = u.target.id
          break
        }
      }
    }
    if (shaderFileId === undefined) {
      return { kind: 'none', reason: `referenced shader (${mat.shaderExt.path}) was not found in the project` }
    }

    const shaderDocRes = await payload.find({
      collection: 'files',
      where: { id: { equals: shaderFileId } },
      depth: 0,
      limit: 1,
      overrideAccess: true,
    })
    const shaderDoc = shaderDocRes.docs[0] as unknown as FileRow | undefined
    if (!shaderDoc || shaderDoc.status !== 'present' || shaderDoc.class === 'code') {
      return { kind: 'none', reason: `referenced shader (${mat.shaderExt.path}) is unavailable` }
    }
    const base = await godotShaderFileSource(payload, shaderDoc)
    if (base.kind !== 'godot-shader') return base
    return {
      ...base,
      fileRecordId: file.id,
      materialParams: mat.params,
      materialTextures,
      missingTextures,
    }
  }

  // Case 2: Embedded `[sub_resource type="Shader"]` inside the `.tres`
  if (mat.hasEmbeddedShader && mat.shaderSubId) {
    if (!access) {
      return { kind: 'none', reason: 'embedded shader preview requires file access' }
    }
    let embeddedCode: string | undefined
    try {
      const bytes = await access.readBytes(file.id, LIMITS.textBytes + 1)
      if (bytes.byteLength <= LIMITS.textBytes) {
        const doc = parseGodotText(new TextDecoder('utf-8').decode(bytes), { keepEmbeddedShader: true })
        const sub = doc.subResources.find((s) => s.id === mat.shaderSubId && s.type === 'Shader')
        if (sub?.shaderCode && sub.shaderCode.length <= SHADER_LIMITS.maxBytes) {
          embeddedCode = sub.shaderCode
        }
      }
    } catch {
      return { kind: 'none', reason: 'could not read embedded shader' }
    }
    if (!embeddedCode) {
      return { kind: 'none', reason: 'embedded shader code was missing or over the size limit' }
    }
    const summary = parseGodotShader(embeddedCode)
    return {
      kind: 'godot-shader',
      fileRecordId: file.id,
      embeddedCode,
      shaderType: summary.shaderType,
      renderModes: summary.renderModes,
      usesTime: summary.usesTime,
      includes: {},
      missingIncludes: summary.includes,
      materialParams: mat.params,
      materialTextures,
      missingTextures,
      compatibility: summary.compatibility,
      compatibilityNotes: summary.compatibilityNotes,
    }
  }

  return { kind: 'none', reason: 'ShaderMaterial has no previewable shader' }
}
