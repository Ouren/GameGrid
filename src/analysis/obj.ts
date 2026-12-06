// OBJ analyzer: our own line parser plus the MTL it references (Tier 1 mesh formats).
// All bytes come through FileAccess (readBytes / resolveSiblings); no fs. Texture and MTL references
// are untrusted: they are resolved only through resolveSiblings, which refuses anything outside the
// source root, and an unresolvable reference is recorded as null, never fatal.

import { scanMtl, scanObj } from '@/engine/mesh'

import './3dKinds'
import { resolveRelativeTargetPath } from './3dKinds'
import type { AnalysisResult, Analyzer, ReferenceOut } from './types'

export const MESH_MAX_BYTES = 512 * 1024 * 1024
export const MTL_MAX_BYTES = 32 * 1024 * 1024
export const MESH_HIGH_POLY_TRIANGLES = 100_000
const MAX_MTLLIBS = 8
const MAX_MTLLIB_TOKENS = 16
const MAX_TEXTURE_RESOLVES = 200

type Ref = { ref: string; fileRecordId: string | number | null; viaBasename?: true }

/**
 * Where to look for a texture whose path as written does not resolve (typically an absolute path from
 * the exporter's machine, such as C:/Users/me/Textures/a.png). Only the basename is used, and only
 * through resolveSiblings, so nothing outside the source root or the index is ever read.
 */
export const FALLBACK_DIRS = ['', 'Textures/', 'textures/', '../', '../Textures/', '../textures/', '../glTF/', '../gltf/']
const SCHEME = /^[a-z][a-z0-9+.-]+:/i // http:, file:, data: ... (a single letter is a Windows drive)

function basename(ref: string): string {
  const parts = ref.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

export const objAnalyzer: Analyzer = {
  id: 'obj',
  version: 2,
  exts: ['obj'],
  companionExts: ['mtl'],

  accepts(file) {
    return (file.ext ?? '').toLowerCase().replace(/^\./, '') === 'obj'
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    const bytes = await access.readBytes(file.id, MESH_MAX_BYTES)
    if (signal?.aborted) throw new Error('OBJ analysis aborted')
    if (bytes.byteLength > MESH_MAX_BYTES) throw new Error('OBJ file exceeds the 512 MiB analysis cap')
    const scan = scanObj(bytes)

    type Id = string | number
    /** One batched lookup. A failed lookup is not "missing": it throws, so old data and tags are kept. */
    const lookup = async (refs: string[]): Promise<({ id: Id; relPath?: string } | null)[]> => {
      if (!refs.length) return []
      const docs = await access.resolveSiblings(file.id, refs.map((ref) => ref.replace(/\\/g, '/')))
      return docs.map((d) => (d ? { id: d.id, relPath: d.relPath } : null))
    }

    // mtllib: the whole rest of the line first (names may contain spaces); if that does not resolve,
    // each whitespace-separated name on its own ("mtllib a.mtl b.mtl").
    // A trailing "# comment" is cut first: a reference containing '#' can never resolve anyway.
    const libLines = scan.mtllibs.map((line) => line.replace(/(^|\s)#.*$/, '').trim()).filter(Boolean)
    const tokensOf = libLines.map((line) => {
      const tokens = line.split(/\s+/)
      return tokens.length > 1 ? tokens.slice(0, MAX_MTLLIB_TOKENS) : []
    })
    const libDocs = await lookup([...libLines, ...tokensOf.flat()])
    const libDocPathById = new Map<Id, string>()
    for (const d of libDocs) if (d?.relPath) libDocPathById.set(d.id, d.relPath)
    let next = libLines.length
    const found: Ref[] = []
    libLines.forEach((line, i) => {
      const tokens = tokensOf[i]
      const tokenDocs = libDocs.slice(next, next + tokens.length)
      next += tokens.length
      // when no token resolves either, keep the line as one unresolved reference
      if (libDocs[i] !== null || tokenDocs.every((t) => t === null)) found.push({ ref: line, fileRecordId: libDocs[i]?.id ?? null })
      else tokens.forEach((t, k) => found.push({ ref: t, fileRecordId: tokenDocs[k]?.id ?? null }))
    })
    // Cap the list without letting repeats or unresolved names push out a library that does exist:
    // one entry per reference, resolved ones take the slots first, file order is kept.
    // "a.mtl" and "./a.mtl" are one library: entries are the same when they resolve to the same file.
    const same = (a: Ref, b: Ref) => (a.fileRecordId === null ? a.ref === b.ref : a.fileRecordId === b.fileRecordId)
    const distinct = found.filter((r, i) => found.findIndex((o) => same(o, r)) === i)
    const kept = new Set([...distinct.filter((r) => r.fileRecordId !== null), ...distinct.filter((r) => r.fileRecordId === null)].slice(0, MAX_MTLLIBS))
    const mtlLibs = distinct.filter((r) => kept.has(r))

    const textureRefs: string[] = []
    const seenTex = new Set<string>()
    const readMtl = new Set<Id>()
    let mtlMaterials = 0
    for (const { fileRecordId } of mtlLibs) {
      if (signal?.aborted) throw new Error('OBJ analysis aborted')
      if (fileRecordId === null || readMtl.has(fileRecordId)) continue
      readMtl.add(fileRecordId)
      try {
        const mtl = scanMtl(await access.readBytes(fileRecordId, MTL_MAX_BYTES))
        mtlMaterials += mtl.materials
        for (const t of mtl.textures) {
          if (!seenTex.has(t) && seenTex.size < MAX_TEXTURE_RESOLVES) {
            seenTex.add(t)
            textureRefs.push(t)
          }
        }
      } catch {
        // an unreadable or malformed MTL leaves the OBJ analysis intact
      }
    }

    // Every candidate of every texture is looked up together; then each texture takes its first hit in
    // order: the path as written, then its basename in each fallback folder.
    const candidates = textureRefs.map((t) => {
      const base = SCHEME.test(t) ? '' : basename(t)
      return [t, ...(base ? FALLBACK_DIRS.map((dir) => dir + base) : [])]
    })
    const texDocs = await lookup(candidates.flat())
    let at = 0
    const references: ReferenceOut[] = []
    const seenRefKeys = new Set<string>()
    const addRef = (kind: string, targetPath: string | null) => {
      if (!targetPath) return
      const key = `${kind}\0${targetPath}`
      if (seenRefKeys.has(key)) return
      seenRefKeys.add(key)
      references.push({ kind, targetPath })
    }
    for (const lib of mtlLibs) {
      const targetPath = (lib.fileRecordId !== null ? libDocPathById.get(lib.fileRecordId) : undefined) ?? resolveRelativeTargetPath(file.relPath, lib.ref)
      addRef('material-lib', targetPath)
    }
    const textures: Ref[] = textureRefs.map((t, i) => {
      const mine = texDocs.slice(at, at + candidates[i].length)
      at += candidates[i].length
      const hit = mine.findIndex((x) => x !== null)
      if (hit < 0) {
        addRef('texture', resolveRelativeTargetPath(file.relPath, t))
        return { ref: t, fileRecordId: null }
      }
      const matchedDoc = mine[hit]!
      const targetPath = matchedDoc.relPath ?? resolveRelativeTargetPath(file.relPath, candidates[i]![hit]!)
      addRef('texture', targetPath)
      return hit === 0 ? { ref: t, fileRecordId: matchedDoc.id } : { ref: t, fileRecordId: matchedDoc.id, viaBasename: true }
    })

    const tags = ['obj']
    if (textures.some((t) => t.fileRecordId !== null)) tags.push('textured')
    if (scan.triangles > MESH_HIGH_POLY_TRIANGLES) tags.push('high-poly')
    if (textures.some((t) => t.fileRecordId === null)) tags.push('missing-textures')

    return {
      tags,
      metadata: {
        vertices: scan.vertices,
        faces: scan.faces,
        triangles: scan.triangles,
        objects: scan.objects,
        groups: scan.groups,
        materials: scan.usedMaterialCount,
        usedMaterials: scan.usedMaterials,
        mtlMaterials,
        mtlLibs,
        textures,
        // Min/max of every `v` line (referenced or not), in the file's own units.
        bounds: scan.bounds,
      },
      references,
    }
  },
}
