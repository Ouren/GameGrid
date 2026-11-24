/**
 * Godot analyzer (.tscn, .tres). Reads the text through FileAccess, parses it with our own reader,
 * and resolves `res://` references to file records. Every path from the file is untrusted and is
 * resolved only through FileAccess.resolveSibling. Contract: docs/contracts/step-6-engine.md §2.
 */
import { EngineParseError } from '@/engine/errors'
import { parseGodotText } from '@/engine/godot/parse'
import { capText, LIMITS } from '@/engine/limits'
import { CodeFileExcludedError, OffLimitsRefError, type FileAccess } from '@/storage/fileAccess'

import type { Analyzer, FileDoc } from './types'

const EXTS = new Set(['tscn', 'tres'])
const MAX_RESOLVED = 500 // distinct paths resolved per file (each is an index lookup)
const MAX_LISTED = 1000 // ext resources listed in metadata
const MAX_PROJECT_CLIMB = 32

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/** How many folders above the file the nearest project.godot sits, or null when there is none. */
async function projectDepth(access: FileAccess, file: FileDoc): Promise<number | null> {
  const folders = file.relPath.split('/').length - 1
  for (let k = 0; k <= Math.min(folders, MAX_PROJECT_CLIMB); k++) {
    try {
      if (await access.resolveSibling(file.id, '../'.repeat(k) + 'project.godot')) return k
    } catch (e) {
      if (e instanceof OffLimitsRefError) return null // the ref cannot name a file: no project here
      throw e // a database or storage failure is not "no project"
    }
  }
  return null
}

/** `res://a/b.glb` -> `a/b.glb`; null when it is not res://, leaves the project, or looks encoded. */
function resRemainder(path: string): string | null {
  if (!path.startsWith('res://') || path.includes('%')) return null
  const out: string[] = []
  for (const seg of path.slice(6).split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.pop() === undefined) return null
    } else out.push(seg)
  }
  return out.length ? out.join('/') : null
}

const MESH_PATH = /\.(glb|gltf|mesh|res)$/i
const SPRITE_NODES = ['Sprite2D', 'Sprite3D', 'AnimatedSprite2D', 'AnimatedSprite3D']

export const godotAnalyzer: Analyzer = {
  id: 'godot',
  version: 1,
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const bytes = await access.readBytes(file.id, LIMITS.textBytes + 1)
    if (bytes.byteLength > LIMITS.textBytes) throw new EngineParseError('godot', 'file is too large')
    const doc = parseGodotText(new TextDecoder('utf-8').decode(bytes))

    signal?.throwIfAborted()
    const up = await projectDepth(access, file)
    const resolved = new Map<string, string | number | null>()
    let truncated = false
    const extResources: { type: string; path: string; fileRecordId: string | number | null }[] = []
    for (const e of doc.extResources.slice(0, MAX_LISTED)) {
      let id: string | number | null = null
      const rest = up === null ? null : resRemainder(e.path)
      if (up !== null && rest !== null) {
        const ref = '../'.repeat(up) + rest
        if (resolved.has(ref)) id = resolved.get(ref) ?? null
        else if (resolved.size < MAX_RESOLVED) {
          signal?.throwIfAborted()
          try {
            id = (await access.resolveSibling(file.id, ref))?.id ?? null
          } catch (e) {
            if (!(e instanceof OffLimitsRefError || e instanceof CodeFileExcludedError)) throw e
            id = null // escaping, code or malformed references are simply unresolved
          }
          resolved.set(ref, id)
        }
      }
      if (e.type.length > LIMITS.storedString || e.path.length > LIMITS.storedString) truncated = true
      extResources.push({ type: capText(e.type), path: capText(e.path), fileRecordId: id })
    }

    // A Map: node types are untrusted keys (`constructor`, `__proto__`, ...).
    const counts = new Map<string, number>()
    for (const n of doc.nodes) if (n.type) counts.set(n.type, (counts.get(n.type) ?? 0) + 1)
    const types = new Set(counts.keys())
    const typeEntries = [...counts].slice(0, LIMITS.storedKeys).map(([k, v]) => [capText(k), v] as const)
    if (counts.size > LIMITS.storedKeys || [...counts.keys()].some((k) => k.length > LIMITS.storedString)) truncated = true
    const nodeTypes = Object.fromEntries(typeEntries)
    const resType = doc.resourceType ?? ''
    const allSubTypes = [...new Set(doc.subResources.map((s) => s.type).filter(Boolean))]
    if (allSubTypes.length > LIMITS.storedKeys || allSubTypes.some((s) => s.length > LIMITS.storedString)) truncated = true
    const subTypes = allSubTypes.slice(0, LIMITS.storedKeys).map(capText)

    const metadata: Record<string, unknown> = {
      kind: doc.kind,
      nodeCount: doc.nodes.length,
      rootType: doc.nodes[0]?.type ? capText(doc.nodes[0].type) : null,
      nodeTypes,
      extResources,
      subResourceTypes: subTypes,
      embeddedCodeSkipped: doc.embeddedCodeSkipped,
    }
    if (doc.extResources.length > MAX_LISTED) metadata.extResourcesTotal = doc.extResources.length
    if (doc.format !== undefined) metadata.format = doc.format
    if (doc.uid) metadata.uid = capText(doc.uid)
    if (doc.resourceType) metadata.resourceType = capText(doc.resourceType)
    if (truncated || doc.extResources.length > MAX_LISTED || (doc.uid ?? '').length > LIMITS.storedString || (doc.resourceType ?? '').length > LIMITS.storedString) metadata.truncated = true

    const tags = ['godot', doc.kind === 'scene' ? 'godot-scene' : 'godot-resource']
    const hasMesh =
      types.has('MeshInstance3D') ||
      doc.extResources.some((e) => (e.type === 'PackedScene' || e.type === 'Mesh') && MESH_PATH.test(e.path))
    if (hasMesh) tags.push('has-mesh')
    if (SPRITE_NODES.some((t) => types.has(t)) || resType === 'SpriteFrames') tags.push('has-sprite')
    if (types.has('AnimationPlayer') || types.has('AnimatedSprite2D') || types.has('AnimatedSprite3D') || resType === 'Animation' || resType === 'SpriteFrames') {
      tags.push('animated')
    }
    if (/Material(2D|3D)?$/.test(resType)) tags.push('material')
    return { tags, metadata }
  },
}
