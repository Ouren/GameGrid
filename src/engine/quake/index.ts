/**
 * Readers for the Quake-family formats (docs/engines/quake.md §1). Pure TypeScript, safe to import
 * from a Web Worker. Bad input throws only `EngineParseError` with format 'quake'.
 */
export { decodeMapText, displayText, wadFileNames } from './text'
export { sniffMap } from './sniff'
export { parseMap } from './map'
export { mapStructure } from './structure'
export { sniffWad, parseWadHeader, parseWadDirectory, parseMiptexHeader } from './wad'
export * from './types'
export * from './limits'
