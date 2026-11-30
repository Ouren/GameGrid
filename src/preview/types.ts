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

/** Preview sources: what the client viewers draw. Contract: docs/contracts/step-7-preview.md §3. */
export type PreviewSource =
  | { kind: 'mesh'; glbUrl: string; resolveBase: string; fileRecordId: string | number }
  | { kind: 'fbx'; url: string; resolveBase: string; fileRecordId: string | number; unitScaleCm?: number; upAxis?: number }
  | { kind: 'obj' | 'stl' | 'ply'; url: string; resolveBase: string; fileRecordId: string | number }
  | { kind: 'sprite'; frames: string[]; fps: number; width?: number; height?: number }
  | { kind: 'image'; url: string }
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
  | { kind: 'none'; reason: string }

/** Every source the 3D viewer, the poster renderer and loadModel can draw. */
export type ModelSource = Extract<PreviewSource, { kind: 'mesh' | 'fbx' | 'obj' | 'stl' | 'ply' }>
