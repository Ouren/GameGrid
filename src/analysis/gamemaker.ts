/**
 * GameMaker analyzer (.yy, .yyp). Reads the JSON-like text through FileAccess and resolves sibling
 * assets (sprite frames/layers, sound audio files, font atlas PNGs) through resolveSibling. Code
 * and shader source files are never read. Contract: docs/contracts/step-6-engine.md §3.
 */
import { EngineParseError } from '@/engine/errors'
import { describeYy } from '@/engine/gamemaker/model'
import { parseYy } from '@/engine/gamemaker/yy'
import { capText, LIMITS } from '@/engine/limits'
import { isCodeFile } from '@/lib/codeFiles'
import { gmResolveFromProjectRoot, gmResolveProjectPath } from '@/lib/gamemakerView'
import { windowsNameIssues } from '@/storage/paths'

import type { FileAccess } from '@/storage/fileAccess'

import './gamemakerKinds'
import { notApplicable } from './quakeRead'
import { readRange } from './readRange'
import type { Analyzer, FileDoc } from './types'

const EXTS = new Set(['yy', 'yyp'])
const MAX_FRAMES_LISTED = 1024
const MAX_LAYER_RESOLVES = 2048

/** A plain file/folder segment: no separators, drive letters, encodings or dot names. */
const PLAIN_NAME = /^[^/\\:*?"<>|%\u0000-\u001f]+$/

function isSafeSegment(n: string): boolean {
  return n.length > 0 && PLAIN_NAME.test(n) && n !== '.' && n !== '..' && windowsNameIssues(n).length === 0
}

/** Whether the first non-blank byte (after an optional BOM) is `{`: otherwise the .yy is not GameMaker JSON (e.g. a Bison grammar, which is code). */
function startsLikeJson(head: Uint8Array): boolean {
  let i = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d)) i++
  return head[i] === 0x7b
}

async function resolveSafeSibling(access: FileAccess, fileId: string | number, ref: string): Promise<string | number | null> {
  try {
    const doc = await access.resolveSibling(fileId, ref)
    if (!doc || isCodeFile(doc.name)) return null
    return doc.id
  } catch {
    return null
  }
}

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

export const gamemakerAnalyzer: Analyzer = {
  id: 'gamemaker',
  // 2: a .yy that is not GameMaker JSON stores nothing. The new version removes the rows version 1 stored.
  // 3: IDE folder, object references and events, room layer kinds and objects used, IDE version.
  // 4: references (an object's sprite, mask, parent and collisions; a room's objects, backgrounds and tilesets).
  // 5: an object also stores its mask's path, so the page can tell a mask it could not link from one it did.
  // 6: modern $GMR* room layers, sprite layers/fallback/bbox/nineSlice/durations/type, full GM resource types
  //    (tilesets, sounds, fonts, paths, animcurves, sequences, particles, shaders, timelines, scripts, notes, extensions).
  // 7: terminal media references (sprite-frame, sprite-layer-frame, font-atlas, sound-file).
  version: 7,
  exts: ['yy', 'yyp'],
  projectScoped: 'gamemaker',
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    if (extOf(file) === 'yy' && !startsLikeJson(await readRange(access, file.id, 0, 64, signal))) {
      return notApplicable()
    }
    const bytes = await access.readBytes(file.id, LIMITS.textBytes + 1)
    if (bytes.byteLength > LIMITS.textBytes) throw new EngineParseError('gamemaker', 'file is too large')
    const res = describeYy(parseYy(new TextDecoder('utf-8').decode(bytes)), extOf(file))

    const tags = ['gamemaker']
    const references: { kind: string; targetPath: string }[] = []
    const seenMediaRefs = new Set<string>()
    const gmDir = (() => {
      const norm = (file.relPath ?? '').replace(/\\/g, '/')
      const slash = norm.lastIndexOf('/')
      return slash >= 0 ? norm.slice(0, slash) : ''
    })()
    const siblingTargetPath = (rel: string): string => (gmDir ? `${gmDir}/${rel}` : rel)
    const addMediaRef = (kind: string, rel: string) => {
      const targetPath = siblingTargetPath(rel)
      const key = `${kind}\0${targetPath}`
      if (seenMediaRefs.has(key)) return
      seenMediaRefs.add(key)
      references.push({ kind, targetPath })
    }
    const refsOf = (list: { kind: string; path: string }[], fromRoot = false) => {
      for (const r of list) {
        const targetPath = fromRoot ? gmResolveFromProjectRoot(file.relPath, r.path) : gmResolveProjectPath(file.relPath, r.path)
        if (targetPath !== null) references.push({ kind: r.kind, targetPath })
      }
    }
    let truncated = false
    const cap = (s: string | null): string | null => {
      if (s !== null && s.length > LIMITS.storedString) truncated = true
      return s === null ? null : capText(s)
    }
    const metadata: Record<string, unknown> = { name: cap(res.name) }
    if ('folder' in res && res.folder !== undefined) metadata.folder = cap(res.folder)
    switch (res.type) {
      case 'sprite': {
        metadata.resourceType = 'sprite'
        metadata.frames = res.frameCount
        const safeLayers = (res.layers ?? []).filter((l) => isSafeSegment(l.name))
        const preferredLayers = [...safeLayers.filter((l) => l.visible), ...safeLayers.filter((l) => !l.visible)]
        const listedFrames = res.frameNames.slice(0, MAX_FRAMES_LISTED)
        const frameFiles: { ref: string; fileRecordId: string | number | null; fromLayer?: true }[] = []
        for (const n of listedFrames) {
          signal?.throwIfAborted()
          const ref = `${n}.png`
          if (ref.length > LIMITS.storedString) truncated = true
          let id: string | number | null = null
          let fromLayer = false
          if (isSafeSegment(n) && windowsNameIssues(ref).length === 0) {
            addMediaRef('sprite-frame', ref)
            id = await resolveSafeSibling(access, file.id, ref)
            if (id === null && preferredLayers.length > 0) {
              for (const layer of preferredLayers) {
                const layerRef = `layers/${n}/${layer.name}.png`
                const lid = await resolveSafeSibling(access, file.id, layerRef)
                if (lid !== null) {
                  id = lid
                  fromLayer = true
                  addMediaRef('sprite-layer-frame', layerRef)
                  break
                }
              }
            }
          }
          frameFiles.push(fromLayer ? { ref: capText(ref), fileRecordId: id, fromLayer: true } : { ref: capText(ref), fileRecordId: id })
        }
        metadata.frameFiles = frameFiles
        const anyFromLayer = frameFiles.some((f) => f.fromLayer === true)
        if (res.layers?.length) {
          metadata.layers = res.layers.map((l) => ({
            name: capText(l.name),
            ...(l.displayName ? { displayName: capText(l.displayName) } : {}),
            visible: l.visible,
            opacity: l.opacity,
            ...(l.blendMode !== undefined ? { blendMode: l.blendMode } : {}),
          }))
          if ((safeLayers.length > 1 || anyFromLayer) && safeLayers.length > 0 && listedFrames.length > 0 && safeLayers.length * listedFrames.length <= MAX_LAYER_RESOLVES) {
            const layerFiles: { name: string; displayName?: string; visible: boolean; opacity: number; frames: (string | number | null)[] }[] = []
            let anyLayerFound = false
            for (const layer of safeLayers) {
              const frames: (string | number | null)[] = []
              for (const n of listedFrames) {
                signal?.throwIfAborted()
                const layerRef = `layers/${n}/${layer.name}.png`
                const lid = isSafeSegment(n) ? await resolveSafeSibling(access, file.id, layerRef) : null
                if (lid !== null) {
                  anyLayerFound = true
                  addMediaRef('sprite-layer-frame', layerRef)
                }
                frames.push(lid)
              }
              layerFiles.push({
                name: capText(layer.name),
                ...(layer.displayName ? { displayName: capText(layer.displayName) } : {}),
                visible: layer.visible,
                opacity: layer.opacity,
                frames,
              })
            }
            if (anyLayerFound) metadata.layerFiles = layerFiles
          }
        }
        if (res.frameNames.length > MAX_FRAMES_LISTED) truncated = true
        if (res.framesSkipped > 0) metadata.framesSkipped = res.framesSkipped
        if (res.frameDurations) metadata.frameDurations = res.frameDurations.slice(0, MAX_FRAMES_LISTED)
        if (res.playback !== undefined) metadata.playback = res.playback
        if (res.playbackSpeedType !== undefined) metadata.playbackSpeedType = typeof res.playbackSpeedType === 'string' ? cap(res.playbackSpeedType) : res.playbackSpeedType
        if (res.spriteType !== undefined) metadata.spriteType = res.spriteType
        if (res.bboxMode !== undefined) metadata.bboxMode = res.bboxMode
        if (res.collisionKind !== undefined) metadata.collisionKind = res.collisionKind
        if (res.bbox) metadata.bbox = res.bbox
        if (res.nineSlice) metadata.nineSlice = res.nineSlice
        if (res.textureGroup) metadata.textureGroup = cap(res.textureGroup)
        for (const k of ['width', 'height', 'playbackSpeed', 'origin', 'xorigin', 'yorigin'] as const) {
          if (res[k] !== undefined) metadata[k] = res[k]
        }
        tags.push('gm-sprite')
        if (res.frameCount > 1) tags.push('animated')
        if (res.spriteType === 1) tags.push('gm-swf')
        if (res.spriteType === 2) tags.push('gm-spine')
        break
      }
      case 'room':
        metadata.resourceType = 'room'
        if (res.width !== undefined) metadata.width = res.width
        if (res.height !== undefined) metadata.height = res.height
        if (res.persistent !== undefined) metadata.persistent = res.persistent
        if (res.parentRoom) metadata.parentRoom = cap(res.parentRoom)
        if (res.parentRoomPath) metadata.parentRoomPath = cap(res.parentRoomPath)
        if (res.enableViews !== undefined) metadata.enableViews = res.enableViews
        if (res.views) metadata.views = res.views
        if (res.hasCreationCode) metadata.hasCreationCode = true
        metadata.layers = res.layers
        metadata.instances = res.instances
        metadata.layerKinds = Object.fromEntries(Object.entries(res.layerKinds).slice(0, LIMITS.storedKeys))
        metadata.objectsUsed = res.objectsUsed.map((o) => ({ name: capText(o.name), path: cap(o.path), count: o.count }))
        if (res.objectsTruncated) {
          metadata.objectsTruncated = true
          truncated = true
        }
        refsOf(res.refs)
        tags.push('gm-room')
        break
      case 'object':
        metadata.resourceType = 'object'
        metadata.sprite = cap(res.sprite)
        metadata.spritePath = cap(res.spritePath)
        metadata.parent = cap(res.parent)
        metadata.parentPath = cap(res.parentPath)
        metadata.mask = cap(res.mask)
        metadata.maskPath = cap(res.maskPath)
        if (res.visible !== undefined) metadata.visible = res.visible
        if (res.solid !== undefined) metadata.solid = res.solid
        if (res.persistent !== undefined) metadata.persistent = res.persistent
        if (res.physicsObject !== undefined) metadata.physicsObject = res.physicsObject
        if (res.managed !== undefined) metadata.managed = res.managed
        if (res.properties) {
          metadata.properties = res.properties.map((p) => ({
            name: capText(p.name),
            varType: p.varType,
            ...(p.value !== undefined ? { value: capText(p.value) } : {}),
          }))
        }
        metadata.events = res.events
        metadata.eventList = res.eventList.map((e) => (e.collision === undefined ? { type: e.type, num: e.num } : { type: e.type, num: e.num, collision: capText(e.collision) }))
        if (res.events > res.eventList.length) truncated = true
        refsOf(res.refs)
        tags.push('gm-object')
        break
      case 'project':
        metadata.resourceType = 'project'
        {
          const entries = Object.entries(res.resources)
          if (entries.length > LIMITS.storedKeys) truncated = true
          metadata.resources = Object.fromEntries(entries.slice(0, LIMITS.storedKeys))
        }
        if (res.ideVersion !== undefined) metadata.ideVersion = res.ideVersion
        if (res.roomOrder) metadata.roomOrder = res.roomOrder.map((r) => ({ name: capText(r.name), path: cap(r.path) }))
        if (res.textureGroups) metadata.textureGroups = res.textureGroups.map(capText)
        if (res.audioGroups) metadata.audioGroups = res.audioGroups.map(capText)
        if (res.includedFiles !== undefined) metadata.includedFiles = res.includedFiles
        if (res.configs) metadata.configs = res.configs.map(capText)
        refsOf(res.refs, true)
        tags.push('gm-project')
        break
      case 'tileset':
        metadata.resourceType = 'tileset'
        metadata.sprite = cap(res.sprite)
        metadata.spritePath = cap(res.spritePath)
        for (const k of ['tileWidth', 'tileHeight', 'tilexoff', 'tileyoff', 'tilehsep', 'tilevsep', 'tileCount', 'outColumns', 'animationSpeed', 'autoTileSets'] as const) {
          if (res[k] !== undefined) metadata[k] = res[k]
        }
        if (res.animations) metadata.animations = res.animations.map((a) => ({ name: capText(a.name), frames: a.frames }))
        refsOf(res.refs)
        tags.push('gm-tileset')
        break
      case 'sound': {
        metadata.resourceType = 'sound'
        metadata.soundFile = cap(res.soundFile)
        if (res.soundFile && isSafeSegment(res.soundFile) && !isCodeFile(res.soundFile)) {
          metadata.soundFileRecordId = await resolveSafeSibling(access, file.id, res.soundFile)
          addMediaRef('sound-file', res.soundFile)
        } else {
          metadata.soundFileRecordId = null
        }
        if (res.audioGroup) metadata.audioGroup = cap(res.audioGroup)
        for (const k of ['sampleRate', 'bitRate', 'bitDepth', 'channelType', 'compression', 'volume', 'preload', 'duration'] as const) {
          if (res[k] !== undefined) metadata[k] = res[k]
        }
        tags.push('gm-sound')
        break
      }
      case 'font': {
        metadata.resourceType = 'font'
        metadata.fontName = cap(res.fontName)
        for (const k of ['size', 'bold', 'italic', 'antiAlias', 'usesSDF', 'sdfSpread'] as const) {
          if (res[k] !== undefined) metadata[k] = res[k]
        }
        if (res.textureGroup) metadata.textureGroup = cap(res.textureGroup)
        metadata.glyphCount = res.glyphCount
        if (res.glyphs.length) metadata.glyphs = res.glyphs
        if (res.glyphsTruncated) {
          metadata.glyphsTruncated = true
          truncated = true
        }
        const candidates: string[] = []
        if (res.name && isSafeSegment(res.name)) candidates.push(`${res.name}.png`)
        const stem = file.name.replace(/\.yy$/i, '')
        if (stem && isSafeSegment(stem) && !candidates.includes(`${stem}.png`)) candidates.push(`${stem}.png`)
        let atlasId: string | number | null = null
        let atlasRef: string | null = null
        for (const cand of candidates) {
          if (windowsNameIssues(cand).length === 0) {
            atlasId = await resolveSafeSibling(access, file.id, cand)
            if (atlasId !== null) {
              atlasRef = cand
              break
            }
          }
        }
        if (atlasRef ?? candidates[0]) addMediaRef('font-atlas', atlasRef ?? candidates[0]!)
        metadata.atlasFileRecordId = atlasId
        tags.push('gm-font')
        break
      }
      case 'path':
        metadata.resourceType = 'path'
        metadata.closed = res.closed
        metadata.kind = res.kind
        metadata.precision = res.precision
        metadata.pointCount = res.pointCount
        metadata.points = res.points
        if (res.pointsTruncated) {
          metadata.pointsTruncated = true
          truncated = true
        }
        tags.push('gm-path')
        break
      case 'animcurve':
        metadata.resourceType = 'animcurve'
        metadata.curveFunction = res.curveFunction
        metadata.channels = res.channels.map((ch) => ({ name: capText(ch.name), colour: ch.colour, points: ch.points }))
        if (res.channelsTruncated) {
          metadata.channelsTruncated = true
          truncated = true
        }
        tags.push('gm-animcurve')
        break
      case 'sequence':
        metadata.resourceType = 'sequence'
        for (const k of ['length', 'playback', 'playbackSpeed', 'xorigin', 'yorigin'] as const) {
          if (res[k] !== undefined) metadata[k] = res[k]
        }
        if (res.playbackSpeedType !== undefined) metadata.playbackSpeedType = typeof res.playbackSpeedType === 'string' ? cap(res.playbackSpeedType) : res.playbackSpeedType
        metadata.trackCount = res.trackCount
        metadata.trackKinds = Object.fromEntries(Object.entries(res.trackKinds).slice(0, LIMITS.storedKeys))
        if (res.tracks?.length) metadata.tracks = res.tracks.map((t) => ({ name: capText(t.name), trackType: capText(t.trackType), keyframes: t.keyframes }))
        refsOf(res.refs)
        tags.push('gm-sequence')
        break
      case 'particles':
        metadata.resourceType = 'particles'
        metadata.emitterCount = res.emitterCount
        if (res.emitters.length) metadata.emitters = res.emitters.map(capText)
        if (res.drawOrder !== undefined) metadata.drawOrder = res.drawOrder
        refsOf(res.refs)
        tags.push('gm-particles')
        break
      case 'shader':
        metadata.resourceType = 'shader'
        if (res.shaderType !== undefined) metadata.shaderType = res.shaderType
        tags.push('gm-shader')
        break
      case 'timeline':
        metadata.resourceType = 'timeline'
        metadata.momentCount = res.momentCount
        if (res.moments.length) metadata.moments = res.moments
        tags.push('gm-timeline')
        break
      case 'script':
        metadata.resourceType = 'script'
        if (res.isCompatibility !== undefined) metadata.isCompatibility = res.isCompatibility
        if (res.isDnD !== undefined) metadata.isDnD = res.isDnD
        tags.push('gm-script')
        break
      case 'note':
        metadata.resourceType = 'note'
        tags.push('gm-note')
        break
      case 'extension':
        metadata.resourceType = 'extension'
        if (res.extensionVersion) metadata.extensionVersion = cap(res.extensionVersion)
        metadata.fileCount = res.fileCount
        tags.push('gm-extension')
        break
      default:
        metadata.resourceType = res.resourceType
    }
    if (truncated) metadata.truncated = true
    // Always a list (empty for other resources) so that rows of an older version are retired.
    return { tags, metadata, references }
  },
}
