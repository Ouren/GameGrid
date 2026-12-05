import { audioAnalyzer } from './audio'
import { daeAnalyzer } from './dae'
import { fbxAnalyzer } from './fbx'
import { gamemakerAnalyzer } from './gamemaker'
import { gltfAnalyzer } from './gltf'
import { godotAnalyzer } from './godot'
import { godotShaderAnalyzer } from './godotShader'
import { godotSidecarAnalyzer } from './godotSidecar'
import { imageAnalyzer } from './image'
import { objAnalyzer } from './obj'
import { plyAnalyzer } from './ply'
import { quakeMapAnalyzer } from './quakeMap'
import { quakeWadAnalyzer } from './quakeWad'
import { stlAnalyzer } from './stl'
import type { Analyzer } from './types'
import { unrealAnalyzer } from './unreal'
import { unrealProjectAnalyzer } from './unrealProject'
import { videoAnalyzer } from './video'

export { analyzePending, runAnalysis } from './runner'
export type { AnalysisDeps, AnalysisResult, Analyzer, FileDoc, RunReport } from './types'
export { audioAnalyzer, daeAnalyzer, fbxAnalyzer, gamemakerAnalyzer, gltfAnalyzer, godotAnalyzer, godotShaderAnalyzer, godotSidecarAnalyzer, imageAnalyzer, objAnalyzer, plyAnalyzer, quakeMapAnalyzer, quakeWadAnalyzer, stlAnalyzer, unrealAnalyzer, unrealProjectAnalyzer, videoAnalyzer }

export const defaultAnalyzers: Analyzer[] = [imageAnalyzer, gltfAnalyzer, fbxAnalyzer, objAnalyzer, daeAnalyzer, stlAnalyzer, plyAnalyzer, godotAnalyzer, godotShaderAnalyzer, godotSidecarAnalyzer, gamemakerAnalyzer, unrealAnalyzer, unrealProjectAnalyzer, videoAnalyzer, audioAnalyzer, quakeMapAnalyzer, quakeWadAnalyzer]
