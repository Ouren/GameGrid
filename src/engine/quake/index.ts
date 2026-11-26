/**
 * Readers for the Quake-family formats (docs/engines/quake.md §1). Pure TypeScript, safe to import
 * from a Web Worker. Bad input throws only `EngineParseError` with format 'quake'.
 */
export { decodeMapText, displayText, wadFileNames } from './text'
export { sniffMap } from './sniff'
export { parseMap } from './map'
export { mapStructure } from './structure'
export { sniffWad, parseWadHeader, parseWadDirectory, parseMiptexHeader } from './wad'
export { buildGeometry } from './geometry'
export { surfaceFor } from './surface'
export { drawThumbnail, thumbnailHidden, QUAKE_THUMBNAIL } from './thumbnail'
export type { ThumbnailOptions, ThumbnailResult, ThumbnailStatus } from './thumbnail'
export { analyzeQuakeMap, QUAKE_STORE_LIMITS, QuakeTimeLimitError } from './analyze'
export type { DroppedReason, QuakeAnalyzeOptions, QuakeMapAnalysis, QuakeMapMetadata, QuakeVariant } from './analyze'
export { describeQuakeWad } from './analyzeWad'
export type { QuakeWadAnalysis, QuakeWadMetadata, WadUnsupportedReason } from './analyzeWad'
export { MAP_IMPORT_MAX_BYTES, matchSceneRow, parseMapImport } from './funcgodot'
export type { FuncGodotMapIdentity, FuncGodotMatchedNode, FuncGodotSceneMatch, FuncGodotSceneRow, MapImport } from './funcgodot'
export * from './geometryTypes'
export * from './types'
export * from './limits'
