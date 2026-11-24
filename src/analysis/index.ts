import { gltfAnalyzer } from './gltf'
import { imageAnalyzer } from './image'
import type { Analyzer } from './types'

export { analyzePending, runAnalysis } from './runner'
export type { AnalysisDeps, AnalysisResult, Analyzer, FileDoc, RunReport } from './types'
export { gltfAnalyzer, imageAnalyzer }

export const defaultAnalyzers: Analyzer[] = [imageAnalyzer, gltfAnalyzer]
