import { fbxAnalyzer } from './fbx'
import { gamemakerAnalyzer } from './gamemaker'
import { gltfAnalyzer } from './gltf'
import { godotAnalyzer } from './godot'
import { imageAnalyzer } from './image'
import type { Analyzer } from './types'
import { unrealAnalyzer } from './unreal'

export { analyzePending, runAnalysis } from './runner'
export type { AnalysisDeps, AnalysisResult, Analyzer, FileDoc, RunReport } from './types'
export { fbxAnalyzer, gamemakerAnalyzer, gltfAnalyzer, godotAnalyzer, imageAnalyzer, unrealAnalyzer }

export const defaultAnalyzers: Analyzer[] = [imageAnalyzer, gltfAnalyzer, fbxAnalyzer, godotAnalyzer, gamemakerAnalyzer, unrealAnalyzer]
