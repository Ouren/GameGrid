import type { EngineName } from '@/lib/engineFiles'

import { alembicAnalyzer } from './alembic'
import { audioAnalyzer } from './audio'
import { audioMiddlewareAnalyzer } from './audioMiddleware'
import { bbmodelAnalyzer } from './bbmodel'
import { blenderAnalyzer } from './blender'
import { daeAnalyzer } from './dae'
import { fbxAnalyzer } from './fbx'
import { fontAnalyzer } from './font'
import { gamemakerAnalyzer } from './gamemaker'
import { gltfAnalyzer } from './gltf'
import { godotAnalyzer } from './godot'
import { godotShaderAnalyzer } from './godotShader'
import { godotSidecarAnalyzer } from './godotSidecar'
import { imageAnalyzer } from './image'
import { ldtkAnalyzer } from './ldtk'
import { localizationAnalyzer } from './localization'
import { objAnalyzer } from './obj'
import { mtlAnalyzer } from './mtl'
import { plyAnalyzer } from './ply'
import { quakeMapAnalyzer } from './quakeMap'
import { quakeWadAnalyzer } from './quakeWad'
import { spineAnalyzer } from './spine'
import { stlAnalyzer } from './stl'
import { tiledAnalyzer } from './tiled'
import type { Analyzer } from './types'
import { unityAnalyzer } from './unity'
import { unityMetaAnalyzer } from './unityMeta'
import { unityProjectAnalyzer } from './unityProject'
import { unrealAnalyzer } from './unreal'
import { unrealProjectAnalyzer } from './unrealProject'
import { usdAnalyzer } from './usd'
import { videoAnalyzer } from './video'
import { voxAnalyzer } from './vox'

export { analyzePending, runAnalysis } from './runner'
export type { AnalysisDeps, AnalysisResult, Analyzer, FileDoc, RunReport } from './types'
export { alembicAnalyzer, audioAnalyzer, audioMiddlewareAnalyzer, bbmodelAnalyzer, blenderAnalyzer, daeAnalyzer, fbxAnalyzer, fontAnalyzer, gamemakerAnalyzer, gltfAnalyzer, godotAnalyzer, godotShaderAnalyzer, godotSidecarAnalyzer, imageAnalyzer, ldtkAnalyzer, localizationAnalyzer, mtlAnalyzer, objAnalyzer, plyAnalyzer, quakeMapAnalyzer, quakeWadAnalyzer, spineAnalyzer, stlAnalyzer, tiledAnalyzer, unityAnalyzer, unityMetaAnalyzer, unityProjectAnalyzer, unrealAnalyzer, unrealProjectAnalyzer, usdAnalyzer, videoAnalyzer, voxAnalyzer }

export const defaultAnalyzers: Analyzer[] = [imageAnalyzer, gltfAnalyzer, fbxAnalyzer, objAnalyzer, mtlAnalyzer, daeAnalyzer, stlAnalyzer, plyAnalyzer, voxAnalyzer, bbmodelAnalyzer, blenderAnalyzer, usdAnalyzer, alembicAnalyzer, godotAnalyzer, godotShaderAnalyzer, godotSidecarAnalyzer, gamemakerAnalyzer, unityAnalyzer, unityMetaAnalyzer, unityProjectAnalyzer, unrealAnalyzer, unrealProjectAnalyzer, videoAnalyzer, audioAnalyzer, audioMiddlewareAnalyzer, fontAnalyzer, localizationAnalyzer, quakeMapAnalyzer, quakeWadAnalyzer, tiledAnalyzer, ldtkAnalyzer, spineAnalyzer]

export interface InvalidationTarget {
  analyzer: string
  exts: readonly string[]
}

/** Analyzers whose stored paths/keys depend on the location of an engine's project root marker. */
export function projectScopedAnalyzers(engine: EngineName, analyzers: readonly Analyzer[] = defaultAnalyzers): InvalidationTarget[] {
  return analyzers
    .filter((a) => a.projectScoped === engine && a.exts && a.exts.length > 0)
    .map((a) => ({ analyzer: a.id, exts: a.exts! }))
}

/** Analyzers that read companion files with `ext` during analysis (so edits to `ext` require re-analysis). */
export function companionDependentAnalyzers(ext: string, analyzers: readonly Analyzer[] = defaultAnalyzers): InvalidationTarget[] {
  const clean = ext.toLowerCase().replace(/^\./, '')
  if (!clean) return []
  return analyzers
    .filter((a) => a.exts && a.exts.length > 0 && a.companionExts?.some((c) => c.toLowerCase() === clean))
    .map((a) => ({ analyzer: a.id, exts: a.exts! }))
}
