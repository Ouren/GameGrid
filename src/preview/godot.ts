/**
 * Server-side Godot preview dispatcher (`src/preview/godot.ts`).
 * Creates one per-request `GodotRefResolver` and threads it through shader, material,
 * 3D scene, 2D scene, SpriteFrames, and FuncGodot map lookups.
 */
import type { Payload } from 'payload'

import { godotMaterialSource } from './godotMaterial'
import { createGodotRefResolver } from './godotRefs'
import { godotSceneSource } from './godotScene'
import { godotScene2dSource } from './godotScene2d'
import { godotShaderMaterialSource } from './godotShader'
import { quakeMapSource, type QuakePreviewDeps } from './quake'
import {
  imagePreviewUrl,
  isPreviewableImageExt,
  isSceneObj as isObj,
  sceneExtOf as extOf,
  sceneRawUrl as rawUrl,
  type PreviewId as Id,
  type SceneFileRow as FileRow,
} from './scene3d'
import type { PreviewSource } from './types'

const GODOT_SPRITE_EXTS = { has: (ext: string) => isPreviewableImageExt(ext) }
const MESH_EXTS = new Set(['glb', 'gltf'])
const DEFAULT_GODOT_FPS = 5
const MAX_FRAMES = 1024

const none = (reason: string): PreviewSource => ({ kind: 'none', reason })
const usable = (f: FileRow | null): f is FileRow => !!f && f.status === 'present' && f.class !== 'code'

function meshSource(f: FileRow): PreviewSource {
  return { kind: 'mesh', glbUrl: rawUrl(f.id), resolveBase: extOf(f) === 'gltf' ? `/files/${f.id}/sibling?ref=` : '', fileRecordId: f.id }
}

/** Builds a preview source for any Godot `.tscn`, `.escn`, `.tres`, or `.material` resource. */
export async function godotPreviewSource(
  payload: Payload,
  file: FileRow,
  deps: QuakePreviewDeps,
): Promise<PreviewSource> {
  const refs = createGodotRefResolver(payload)
  const meta = await refs.getMeta(file.id, 'godot')
  if (!meta) return none('not analyzed yet')
  const ext = Array.isArray(meta.extResources) ? meta.extResources.filter(isObj) : []

  const usableRefCached = async (id: unknown, exts: { has: (e: string) => boolean }): Promise<FileRow | null> => {
    if (typeof id !== 'string' && typeof id !== 'number') return null
    const f = await refs.getFile(id)
    return usable(f) && exts.has(extOf(f)) ? f : null
  }

  // Godot material resource (.tres / .material): StandardMaterial3D, ORMMaterial3D, CanvasItemMaterial, Sky, or ShaderMaterial.
  if (isObj(meta.material)) {
    if (meta.material.materialType === 'ShaderMaterial') {
      return await godotShaderMaterialSource(payload, file, meta, deps.access, refs)
    }
    const matSrc = await godotMaterialSource(payload, file, meta, refs)
    if (matSrc) return matSrc
  }

  // Scene composition: 3D (instanced .glb/.tscn/.escn, primitives, sprites, lights, colliders) or 2D/UI/TileMap.
  const fileExt = extOf(file)
  if (fileExt === 'tscn' || fileExt === 'escn') {
    if (isObj(meta.scene3d)) {
      const sceneSrc = await godotSceneSource(payload, file, meta, refs)
      if (sceneSrc) return sceneSrc
    }
    if (isObj(meta.scene2d)) {
      const scene2dSrc = await godotScene2dSource(payload, file, meta, refs)
      if (scene2dSrc) return scene2dSrc
    }
    if (isObj(meta.scene3d)) {
      return none('Godot scene composition has no resolvable 3D meshes')
    }
    // FuncGodot wrapper scene: delegate to the referenced Quake .map when no 3D/2D scene geometry exists.
    if (Array.isArray(meta.mapNodes) && meta.mapNodes.length > 0 && deps.access && typeof file.relPath === 'string') {
      let mapFile: FileRow | null = null
      const mapPathExt = ext.find((e) => typeof e.path === 'string' && /\.map$/i.test(e.path))
      if (mapPathExt) {
        mapFile = await usableRefCached(mapPathExt.fileRecordId, new Set(['map']))
      }
      if (!mapFile) {
        const firstNode = meta.mapNodes.find((m): m is Record<string, unknown> => isObj(m) && typeof m.localMapFile === 'string')
        const rawMap = firstNode?.localMapFile as string | undefined
        if (rawMap && rawMap.startsWith('res://') && !rawMap.includes('%') && !rawMap.includes('..')) {
          const rest = rawMap.slice(6).replace(/^\/+/, '')
          const folders = file.relPath.split('/').length - 1
          for (let k = 0; k <= Math.min(folders, 32); k++) {
            try {
              const hasProj = await deps.access.resolveSibling(file.id, '../'.repeat(k) + 'project.godot')
              if (!hasProj) continue
              const resolved = await deps.access.resolveSibling(file.id, '../'.repeat(k) + rest)
              if (resolved && extOf(resolved) === 'map') {
                mapFile = await usableRefCached(resolved.id, new Set(['map']))
              }
              break
            } catch {
              break
            }
          }
        }
      }
      if (mapFile && typeof mapFile.relPath === 'string') {
        const delegated = await quakeMapSource(payload, mapFile as FileRow & { relPath: string; sourceId: string }, deps)
        if (delegated.kind === 'quake-map') return delegated
      }
    }
    // Pre-v7 metadata fallback: the first resolved .glb/.gltf resource.
    for (const e of ext) {
      if (typeof e.path !== 'string' || !/\.(glb|gltf)$/i.test(e.path)) continue
      const f = await usableRefCached(e.fileRecordId, MESH_EXTS)
      if (f) return meshSource(f)
    }
  }

  // SpriteFrames (real animation order, speed, loop, durations, AtlasTexture regions) or a sprite scene.
  const isSpriteFrames = meta.resourceType === 'SpriteFrames'
  const nodeTypes = isObj(meta.nodeTypes) ? Object.keys(meta.nodeTypes) : []
  const hasSpriteNode = nodeTypes.some((t) => t === 'Sprite2D' || t === 'Sprite3D' || t === 'AnimatedSprite2D' || t === 'AnimatedSprite3D')
  if (isSpriteFrames && Array.isArray(meta.spriteFrames)) {
    const clampFps = (n: number) => Math.min(60, Math.max(1, n))
    type SfAnimOut = {
      name: string
      frames: string[]
      fps: number
      playback?: 'loop' | 'once'
      frameDurations?: number[]
      frameRegions?: ({ x: number; y: number; w: number; h: number } | null)[]
    }
    const resolvedAnims: SfAnimOut[] = []
    for (const rawAnim of meta.spriteFrames) {
      if (!isObj(rawAnim) || !Array.isArray(rawAnim.frames)) continue
      const urls: string[] = []
      const durations: number[] = []
      const regions: ({ x: number; y: number; w: number; h: number } | null)[] = []
      for (const rawFrame of rawAnim.frames.slice(0, MAX_FRAMES)) {
        if (!isObj(rawFrame)) continue
        let f = await usableRefCached(rawFrame.fileRecordId, GODOT_SPRITE_EXTS)
        if (!f && typeof rawFrame.path === 'string') {
          const hit = await refs.resolveRefFile(
            file.id,
            ext,
            rawFrame.path,
            typeof rawFrame.uid === 'string' ? rawFrame.uid : undefined,
          )
          if (hit && GODOT_SPRITE_EXTS.has(extOf(hit))) f = hit
        }
        if (!f) continue
        urls.push(imagePreviewUrl(f))
        const dur = typeof rawFrame.duration === 'number' && Number.isFinite(rawFrame.duration) && rawFrame.duration > 0 ? rawFrame.duration : 1
        durations.push(dur)
        const reg =
          isObj(rawFrame.region) &&
          typeof rawFrame.region.x === 'number' &&
          typeof rawFrame.region.y === 'number' &&
          typeof rawFrame.region.w === 'number' &&
          typeof rawFrame.region.h === 'number'
            ? { x: rawFrame.region.x, y: rawFrame.region.y, w: rawFrame.region.w, h: rawFrame.region.h }
            : null
        regions.push(reg)
      }
      if (!urls.length) continue
      const spd = typeof rawAnim.speed === 'number' && Number.isFinite(rawAnim.speed) && rawAnim.speed > 0 ? clampFps(rawAnim.speed) : DEFAULT_GODOT_FPS
      const animOut: SfAnimOut = {
        name: typeof rawAnim.name === 'string' && rawAnim.name ? rawAnim.name : `anim_${resolvedAnims.length}`,
        frames: urls,
        fps: spd,
        playback: rawAnim.loop === false ? 'once' : 'loop',
      }
      if (durations.some((d) => Math.abs(d - 1) > 1e-4)) animOut.frameDurations = durations
      if (regions.some((r) => r !== null)) animOut.frameRegions = regions
      resolvedAnims.push(animOut)
    }
    if (resolvedAnims.length > 0) {
      const primary = resolvedAnims[0]!
      const out: Extract<PreviewSource, { kind: 'sprite' }> = {
        kind: 'sprite',
        frames: primary.frames,
        fps: primary.fps,
        ...(primary.playback ? { playback: primary.playback } : {}),
        ...(primary.frameDurations ? { frameDurations: primary.frameDurations } : {}),
        ...(primary.frameRegions ? { frameRegions: primary.frameRegions } : {}),
        ...(resolvedAnims.length > 1 ? { animations: resolvedAnims } : {}),
      }
      return out
    }
  }
  if (isSpriteFrames || hasSpriteNode) {
    const urls: string[] = []
    for (const e of ext) {
      if (e.type !== 'Texture2D' || urls.length >= MAX_FRAMES) continue
      const f = await usableRefCached(e.fileRecordId, GODOT_SPRITE_EXTS)
      if (f) urls.push(imagePreviewUrl(f))
    }
    if (urls.length > 1 && (isSpriteFrames || nodeTypes.some((t) => t.startsWith('AnimatedSprite')))) {
      return { kind: 'sprite', frames: urls, fps: DEFAULT_GODOT_FPS }
    }
    if (urls.length >= 1) return { kind: 'image', url: urls[0]! }
    return none('no resolvable texture')
  }
  if (extOf(file) === 'tscn' || extOf(file) === 'escn') return none('Godot scene composition has no 3D meshes or instanced scenes')
  return none('no preview for this Godot resource')
}

export type { Id }
