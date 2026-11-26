/**
 * Output of the brush geometry builder (docs/engines/quake.md §2.2 to §2.4, §2.7, §6). Pure data in
 * flat typed arrays, so a worker can transfer it. Everything stays in QUAKE coordinates (Z up): the
 * viewer and the thumbnail apply their own axis mapping.
 */

export const GEOMETRY_LIMITS = {
  /** On-plane tolerance, in map units. */
  epsilon: 0.01,
  /** A plane or vertex beyond this drops the whole brush. */
  coordinate: 1_048_576,
  /**
   * Work units: one per duplicate-plane comparison, plane-loop iteration, vertex visit and vertex
   * merge comparison. When spent, the result is partial.
   */
  workBudget: 40_000_000,
  /** Output vertices; reaching it makes the result partial. */
  vertices: 6_000_000,
  /** Draw batches; further textures share the fallback batch. */
  batches: 2048,
} as const

/** How a surface is drawn (§2.7). Decided from the texture name, then the owning entity's classname. */
export const SURFACE = {
  normal: 0,
  /** Brush of a mover (func_door, func_plat, func_button, func_train and the like). */
  moving: 1,
  /** Brush of a trigger_* entity: hidden by default. */
  trigger: 2,
  /** clip, skip, trigger, hint, hintskip or origin texture: hidden by default. */
  tool: 3,
  liquid: 4,
  sky: 5,
  /** A `{` texture: alpha cut-out. */
  cutout: 6,
  /** `__TB_empty`: the editor's no-texture placeholder. */
  untextured: 7,
} as const
export type Surface = (typeof SURFACE)[keyof typeof SURFACE]

/** Texture index of the batch that takes every texture beyond the batch cap. */
export const FALLBACK_TEXTURE = -1

export interface GeometryBatch {
  /** Index into QuakeMap.textureNames, or FALLBACK_TEXTURE. */
  texture: number
  surface: Surface
  /** This batch's triangles are `indices[indexStart .. indexStart + indexCount - 1]`. */
  indexStart: number
  indexCount: number
}

/** Numbers per record in `QuakeGeometry.ranges`: indexStart, indexCount, brush, entity. */
export const RANGE_STRIDE = 4

export type BrushDropReason = 'non-finite' | 'collinear' | 'out-of-bounds' | 'open' | 'too-few-faces'

export interface QuakeGeometry {
  /** Length vertexCount * 3: map position minus `origin`. */
  positions: Float32Array
  /** Length vertexCount * 3: outward unit normal of the vertex's face. */
  normals: Float32Array
  /**
   * Length vertexCount * 2: texture coordinates divided by the texture size, shifted per face by a
   * whole number so values stay small.
   */
  uvs: Float32Array
  /** Triangles, counterclockwise seen from outside. Grouped by batch. */
  indices: Uint32Array
  batches: GeometryBatch[]
  /**
   * RANGE_STRIDE numbers per (brush, batch) run, in index order, so layers can be toggled and a
   * picked triangle mapped back to its brush and entity.
   */
  ranges: Uint32Array
  /** Length brushCount * 6: min x y z, max x y z in map units; all zero for a dropped brush. */
  brushBounds: Float32Array
  /** Length brushCount: 1 when the brush produced geometry. */
  brushBuilt: Uint8Array
  /** Subtracted from every position: the median of built brush box centres, or 0 0 0 with none. */
  origin: [number, number, number]
  /** All built geometry. Null with none. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
  /**
   * For framing: per axis, from the 2nd percentile of brush minimums to the 98th percentile of brush
   * maximums, so one stray brush does not shrink the view. Null with none.
   */
  framingBounds: { min: [number, number, number]; max: [number, number, number] } | null
  polygons: number
  /** Brushes dropped by the builder, per reason (non-finite numbers reject the brush, not the file). */
  droppedBrushes: Record<BrushDropReason, number>
  /** Faces whose texturing numbers were unusable; they get zero UVs. */
  badTexturingFaces: number
  /** Standard-format faces: their UVs are a placeholder and must be shown as approximate. */
  approximateUvFaces: number
  workUsed: number
  /** Why the build stopped early, or null when complete. 'time' means `stop` asked for it. */
  partial: null | 'work' | 'vertices' | 'time'
}

export interface GeometryOptions {
  /**
   * Width and height per texture name index (length textureNames.length * 2). A zero or missing entry
   * means 64.
   */
  textureSizes?: ArrayLike<number>
  /** Overrides for tests and for a smaller in-thread budget. Never above GEOMETRY_LIMITS. */
  workBudget?: number
  maxVertices?: number
  /** Asked before each brush; true ends the build with partial 'time'. The caller owns the clock. */
  stop?: () => boolean
  /**
   * The one exception: each surface class present keeps at least one fallback batch, so hidden
   * surfaces stay separate. A value below the number of classes present is exceeded.
   */
  maxBatches?: number
}
