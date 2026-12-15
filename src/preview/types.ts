import type {
  GodotCanvasMaterialData,
  GodotPbrMaterialData,
  GodotShaderParam,
  GodotSkyMaterialData,
  ProceduralTextureDef,
} from '@/engine/godot/material'
import type { GodotNodeTransform, GodotPrimitiveMesh, GodotSceneEnvironment, GodotSceneLight } from '@/engine/godot/scene3d'
import type { AudioFacts } from './audio'

/** Most files the palette list holds (GET /quake/palette), beside a saved choice from past it. */
export const QUAKE_PALETTE_CANDIDATES = 200

/** Why the palette chosen for a project cannot be used. */
export type QuakePaletteProblem = 'invalid' | 'missing' | 'offline' | 'changed' | 'wrong-size' | 'not-in-project' | 'unknown'

/** The palette fields of a 'quake-map' and a 'quake-wad' source. A map that lists no WAD has none. */
export interface QuakePaletteFields {
  /** The project that owns the previewed file's folder; null: it belongs to no project. Absent: not known. */
  paletteProject?: { id: string | number; name: string } | null
  /**
   * Absent: the project has no chosen palette, or that could not be told. 'used': `paletteUrl` is it,
   * and `relPath` (inside its folder source) and `sourceName` are for display: never a folder of
   * this machine.
   */
  paletteChoice?: { state: 'used'; relPath: string; sourceName: string } | { state: 'unusable'; reason: QuakePaletteProblem }
  /** The automatic search met a palette.lmp it would otherwise take, of another size, and found no good one. */
  paletteWrongSize?: { relPath: string; size: number }
}

/** Resolved Godot material preview source (StandardMaterial3D, ORMMaterial3D, CanvasItemMaterial, Sky). */
export interface GodotMaterialSource {
  kind: 'godot-material'
  fileRecordId: string | number
  material: GodotPbrMaterialData | GodotCanvasMaterialData | GodotSkyMaterialData
  textures: Record<string, { url?: string; procedural?: ProceduralTextureDef; rawPath?: string }>
  missingSlots: { slot: string; rawPath: string; reason: string }[]
}

/** Resolved Godot 4 shader or ShaderMaterial preview source. */
export interface GodotShaderSource {
  kind: 'godot-shader'
  fileRecordId: string | number
  /** App route `/files/<id>/raw` for a `.gdshader` file; absent when using `embeddedCode`. */
  shaderUrl?: string
  /** Bounded embedded `[sub_resource type="Shader"]` source when previewing a `ShaderMaterial`. */
  embeddedCode?: string
  shaderType: 'spatial' | 'canvas_item' | 'sky' | 'particles' | 'fog' | 'unknown'
  renderModes: string[]
  usesTime: boolean
  /** Pre-resolved `res://...` `#include` map -> `/files/<id>/raw`. */
  includes: Record<string, string>
  /** Missing `#include` paths that could not be resolved inside the Godot project. */
  missingIncludes: string[]
  /** When previewing a `ShaderMaterial`, its overridden `shader_parameter/*` values. */
  materialParams?: GodotShaderParam[]
  /** Resolved textures for `ShaderMaterial` texture parameters (keyed by uniform name). */
  materialTextures?: Record<string, { url?: string; procedural?: ProceduralTextureDef; rawPath?: string }>
  /** Missing texture parameters on a `ShaderMaterial`. */
  missingTextures?: { slot: string; rawPath: string; reason: string }[]
  /** For standalone `.gdshader` files: up to 10 `ShaderMaterial` files that use this shader. */
  linkedMaterials?: { id: string | number; name: string; relPath: string }[]
  /** Static compatibility classification from the analyzer. */
  compatibility: 'full' | 'partial' | 'unsupported'
  compatibilityNotes: string[]
}

export interface GodotSceneResolvedMaterial {
  material: GodotPbrMaterialData
  textures: Record<string, { url?: string; procedural?: ProceduralTextureDef; rawPath?: string }>
  missingSlots: { slot: string; rawPath: string; reason: string }[]
}

export interface GodotSceneModelAsset {
  kind: 'mesh' | 'fbx' | 'obj' | 'stl' | 'ply' | 'dae'
  url: string
  resolveBase: string
  fileRecordId: string | number
  unitScaleCm?: number
  upAxis?: number
}

export interface GodotSceneResolvedNode {
  name: string
  type?: string
  /** Parent index in `nodes`, or `-1` for root. */
  parent: number
  visible?: false
  transform?: GodotNodeTransform
  model?: GodotSceneModelAsset
  primitive?: GodotPrimitiveMesh
  materialKey?: string
  surfaceMaterialKeys?: Record<number, string>
  subNodePath?: string
  light?: GodotSceneLight
}

/** Resolved Godot `.tscn` 3D scene composition preview source. */
export interface GodotSceneSource {
  kind: 'godot-scene'
  fileRecordId: string | number
  nodes: GodotSceneResolvedNode[]
  materials: Record<string, GodotSceneResolvedMaterial>
  missingAssets: { path: string; reason: string }[]
  environment?: GodotSceneEnvironment
  truncated?: boolean
  stats: {
    nodeCount: number
    meshCount: number
    lightCount: number
    subSceneCount: number
  }
}
export type PreviewSource =
  | { kind: 'mesh'; glbUrl: string; resolveBase: string; fileRecordId: string | number }
  | { kind: 'fbx'; url: string; resolveBase: string; fileRecordId: string | number; unitScaleCm?: number; upAxis?: number }
  | { kind: 'obj' | 'stl' | 'ply' | 'dae'; url: string; resolveBase: string; fileRecordId: string | number }
  | {
      kind: 'sprite'
      frames: string[]
      fps: number
      width?: number
      height?: number
      origin?: { x: number; y: number }
      bbox?: { left: number; top: number; right: number; bottom: number }
      nineSlice?: { left: number; top: number; right: number; bottom: number }
      playback?: 'loop' | 'once' | 'pingpong'
      frameDurations?: number[]
      /** Optional per-frame crop regions (e.g. Godot AtlasTexture frames). */
      frameRegions?: ({ x: number; y: number; w: number; h: number } | null)[]
      /** Uniform grid slice of a single strip/sheet image (e.g. hero_strip8.png or walk_4x2_sheet.png). */
      gridSlice?: { cols: number; rows: number }
      /** Frame indices whose composite PNG was missing and should be composited from visible `layers`. */
      compositeMissingFrames?: number[]
      /** Additional animations (e.g. Godot SpriteFrames with multiple named animations). */
      animations?: {
        name: string
        frames: string[]
        fps: number
        playback?: 'loop' | 'once' | 'pingpong'
        frameDurations?: number[]
        frameRegions?: ({ x: number; y: number; w: number; h: number } | null)[]
      }[]
      speedNote?: string
      maskBbox?: { left: number; top: number; right: number; bottom: number }
      layers?: { name: string; displayName?: string; visible: boolean; opacity: number; frames: (string | null)[] }[]
    }
  | {
      kind: 'gm-tileset'
      name: string
      imageUrl: string
      width?: number
      height?: number
      tileWidth: number
      tileHeight: number
      xoff: number
      yoff: number
      hsep: number
      vsep: number
      tileCount?: number
      animations?: { name: string; frames: number[] }[]
      animationSpeed?: number
    }
  | {
      kind: 'gm-font'
      name: string
      fontName?: string
      size?: number
      atlasUrl: string
      glyphs: { ch: number; x: number; y: number; w: number; h: number; shift: number; offset: number }[]
    }
  | {
      kind: 'gm-path'
      name: string
      closed: boolean
      pathKind: number
      precision: number
      points: { x: number; y: number; speed: number }[]
    }
  | {
      kind: 'gm-curve'
      name: string
      curveFunction: number
      channels: { name: string; colour: number; points: { x: number; y: number }[] }[]
    }
  | {
      kind: 'gm-room'
      name: string
      url: string
      fileRecordId: string | number
      width: number
      height: number
      parentUrls?: string[]
      sprites: Record<string, { url: string; width?: number; height?: number; xorigin?: number; yorigin?: number }>
      tilesets: Record<string, { spritePath: string; tileWidth: number; tileHeight: number; xoff: number; yoff: number; hsep: number; vsep: number; outColumns?: number }>
      objects: Record<string, { name: string; spritePath: string | null; visible?: boolean; fileId: string | number }>
      paths: Record<string, { closed: boolean; kind: number; precision: number; points: { x: number; y: number; speed: number }[] }>
      missingSprites: string[]
      incomplete?: boolean
    }
  | {
      kind: 'gm-sequence'
      name: string
      length: number
      playback: number
      playbackSpeed: number
      playbackSpeedType?: number | string
      xorigin?: number
      yorigin?: number
      trackCount: number
      trackKinds: Record<string, number>
      tracks: { name: string; trackType: string; keyframes: number }[]
    }
  | { kind: 'image'; url: string }
  | { kind: 'hdr-image'; url: string; format: 'hdr' | 'exr' }
  | { kind: 'font'; url: string; format: 'ttf' | 'otf' | 'woff' | 'woff2'; family?: string; subfamily?: string; glyphs?: number; weightClass?: number; variable?: boolean }
  | { kind: 'video'; url: string; fps?: number; width?: number; height?: number; durationS?: number }
  /**
   * Audio, played by the browser's own <audio> from /raw (docs/areas/audio.md §5). `loop`: the loop the
   * file states, in seconds. `peaks`: up to 256 values 0-255 for the waveform (uncompressed PCM only).
   * `playable: false`: a format Chromium has no decoder for; the player shows the facts and a message.
   */
  | { kind: 'audio'; url: string; durationS?: number; loop?: { startS: number; endS: number }; peaks?: number[]; facts?: AudioFacts; playable?: false }
  /**
   * A Quake .map, drawn by its own viewer: never a ModelSource, so it gets no 3D poster. All URLs are
   * app routes.
   */
  | (QuakePaletteFields & {
      kind: 'quake-map'
      name: string
      url: string
      fileRecordId: string | number
      /**
       * The loose images found, by stored texture name. A WAD texture of the same name comes first,
       * except over an image that is `configured`: from the folder the map's FuncGodot settings name,
       * which is what Godot will show.
       */
      textures: { name: string; url: string; configured?: true }[]
      /**
       * The WADs found, by the file name the map lists, in its order: the first that holds a texture
       * wins. `afterUnsearched`: an earlier WAD of the list was not searched.
       */
      wads: { name: string; url: string; afterUnsearched?: boolean }[]
      /** The user's palette file, for WAD2 textures. Its bytes are checked by the browser. */
      paletteUrl?: string
      /** The search for a palette failed or stopped early: there may be one. */
      paletteUnsearched?: boolean
      /** WAD file names looked for in every folder and not found. */
      missingWads: string[]
      /** WAD file names not looked for everywhere: they may exist. */
      unsearchedWads: string[]
      /** A limit or a failure cut the WAD search, or the map lists more WADs than are read. */
      wadSearchStopped?: boolean
      /** Not every texture name was looked up everywhere as a loose image. */
      texturesIncomplete?: boolean
    })
  /** The texture sheet of a .wad. Never a ModelSource. The palette is for a WAD2. */
  | (QuakePaletteFields & { kind: 'quake-wad'; name: string; url: string; fileRecordId: string | number; paletteUrl?: string; paletteUnsearched?: boolean })
  | GodotMaterialSource
  | GodotShaderSource
  | GodotSceneSource
  | { kind: 'none'; reason: string }

/** Every source the 3D viewer, the poster renderer and loadModel can draw. */
export type ModelSource = Extract<PreviewSource, { kind: 'mesh' | 'fbx' | 'obj' | 'stl' | 'ply' | 'dae' }>
