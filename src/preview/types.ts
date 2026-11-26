/** Preview sources: what the client viewers draw. Contract: docs/contracts/step-7-preview.md §3. */
export type PreviewSource =
  | { kind: 'mesh'; glbUrl: string; resolveBase: string; fileRecordId: string | number }
  | { kind: 'fbx'; url: string; resolveBase: string; fileRecordId: string | number; unitScaleCm?: number; upAxis?: number }
  | { kind: 'obj' | 'stl' | 'ply'; url: string; resolveBase: string; fileRecordId: string | number }
  | { kind: 'sprite'; frames: string[]; fps: number; width?: number; height?: number }
  | { kind: 'image'; url: string }
  | { kind: 'video'; url: string; fps?: number; width?: number; height?: number; durationS?: number }
  /**
   * A Quake .map, drawn by its own viewer: never a ModelSource, so it gets no 3D poster. `textures` are
   * the loose images found, by stored texture name; `wads` the WAD file names the map lists, whose
   * textures are not shown yet. `texturesIncomplete`: not every name was looked up everywhere.
   */
  | { kind: 'quake-map'; name: string; url: string; fileRecordId: string | number; textures: { name: string; url: string }[]; wads: string[]; texturesIncomplete?: boolean }
  | { kind: 'none'; reason: string }

/** Every source the 3D viewer, the poster renderer and loadModel can draw. */
export type ModelSource = Extract<PreviewSource, { kind: 'mesh' | 'fbx' | 'obj' | 'stl' | 'ply' }>
