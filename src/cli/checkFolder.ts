/**
 * Headless CI folder checker using pure-JS parsers only (zero native addons: no sharp, libsql,
 * payload, or next). Code files are classified with `isCodeFile` and never read or parsed.
 */
import path from 'node:path'

import { AUDIO_HEAD_BYTES, AUDIO_MAX_READ_BYTES, fail as audioFail, type AudioInfo, type Source as AudioSource } from '@/analysis/audioBytes'
import { AUDIO_EXTS, parseAudioHeader } from '@/analysis/audioHeader'
import { parseGodotText } from '@/engine/godot/parse'
import { resRemainder } from '@/engine/godot/resPath'
import { PURE_IMAGE_EXTS, PURE_IMAGE_HEADER_BYTES, readPureImageHeader } from '@/engine/image/headers'
import { scanObj } from '@/engine/mesh'
import { parseGlb, summarizeGltfJson } from '@/engine/mesh/gltfHeader'
import { parseUnityMeta, UNITY_META_MAX_BYTES } from '@/engine/unity/meta'
import { isCodeFile } from '@/lib/codeFiles'
import { budgetsSchema, DEFAULT_BUDGETS, evaluateFileBudget, mergeBudgets, type BudgetsConfig } from '@/model/budgets'
import { extractFileSpecs, formatBytesCompact } from '@/model/fileSpecs'
import { evaluateTextureHygiene } from '@/model/textureHygiene'
import { readFileSlice, readJsonFile, readTextFileCapped, scanFolderForCli, type CliScannedFile } from '@/storage/cliScan'
import { windowsNameIssues } from '@/storage/paths'

export type FailOnMode = 'error' | 'warn' | 'none'

export interface CliFinding {
  severity: 'error' | 'warn'
  code: string
  relPath: string
  message: string
  suggestion?: string
  actual?: string
  limit?: string
}

export interface CliCheckOptions {
  budgetsFile?: string
  budgets?: BudgetsConfig
  maxFileMb?: number
  failOn?: FailOnMode
  maxFiles?: number
}

export interface CliCheckReport {
  version: 1
  folder: string
  generatedAt: string
  scannedFiles: number
  truncated: boolean
  skippedSymlinks: number
  unreadableDirs: number
  codeFilesSkipped: number
  assetsChecked: {
    images: number
    audio: number
    meshes: number
    godot: number
    unityMeta: number
  }
  unityMetaGuids: number
  summary: {
    errors: number
    warnings: number
    total: number
  }
  findings: CliFinding[]
  failOn: FailOnMode
  failed: boolean
}

const MESH_MAX_BYTES = 32 * 1024 * 1024
const GODOT_MAX_BYTES = 8 * 1024 * 1024

const GODOT_TEXT_EXTS = new Set(['tscn', 'escn', 'tres', 'material'])

function makeCliAudioSource(absPath: string, head: Uint8Array, size: number): AudioSource {
  let spent = head.length
  return {
    head,
    size,
    async read(start: number, length: number): Promise<Uint8Array> {
      if (!(Number.isSafeInteger(start) && Number.isSafeInteger(length) && start >= 0 && length >= 0 && start + length <= size)) {
        throw audioFail('truncated')
      }
      if (length === 0) return new Uint8Array(0)
      if (start + length <= head.length) return head.subarray(start, start + length)
      spent += length
      if (spent > AUDIO_MAX_READ_BYTES) throw audioFail('read limit reached')
      const chunk = readFileSlice(absPath, start, length)
      if (chunk.length < length) throw audioFail('truncated')
      return chunk
    },
  }
}

async function readAudioHeader(file: CliScannedFile): Promise<AudioInfo | null> {
  if (!Number.isSafeInteger(file.size) || file.size < 12) return null
  try {
    const headLen = Math.min(file.size, AUDIO_HEAD_BYTES)
    const head = readFileSlice(file.absPath, 0, headLen)
    const src = makeCliAudioSource(file.absPath, head, file.size)
    return (await parseAudioHeader(head, file.size, src)).info
  } catch {
    return null
  }
}

function readGltfStats(file: CliScannedFile): Record<string, unknown> | null {
  if (file.size > MESH_MAX_BYTES) return null
  try {
    const bytes = readFileSlice(file.absPath, 0, file.size)
    const json =
      file.ext === 'glb'
        ? parseGlb(bytes).json
        : (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown)
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null
    const summary = summarizeGltfJson(json as Record<string, unknown>)
    return {
      meshes: summary.meshes,
      materials: summary.materials,
      textures: summary.textures,
      joints: summary.joints,
      animations: summary.animations,
      vertices: summary.vertices,
      triangles: summary.triangles,
    }
  } catch {
    return null
  }
}

function findGodotProjectDir(
  relPath: string,
  fileSetLower: ReadonlySet<string>,
): string | null {
  const parts = relPath.split('/')
  parts.pop() // file name
  for (let i = parts.length; i >= 0; i--) {
    const prefix = parts.slice(0, i).join('/')
    const candidate = prefix ? `${prefix}/project.godot` : 'project.godot'
    if (fileSetLower.has(candidate.toLowerCase())) return prefix
  }
  return null
}

function loadBudgets(opts: CliCheckOptions): BudgetsConfig {
  if (opts.budgets) return opts.budgets
  if (!opts.budgetsFile) return DEFAULT_BUDGETS
  const raw = readJsonFile(opts.budgetsFile)
  const parsed = budgetsSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`Invalid budgets file "${opts.budgetsFile}": ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`)
  }
  return mergeBudgets(DEFAULT_BUDGETS, parsed.data)
}

export async function checkFolder(rootDir: string, opts: CliCheckOptions = {}): Promise<CliCheckReport> {
  const failOn: FailOnMode = opts.failOn ?? 'error'
  const maxFileMb = opts.maxFileMb ?? 100
  if (!Number.isFinite(maxFileMb) || maxFileMb <= 0) {
    throw new Error(`--max-file-mb must be a positive number, got ${String(opts.maxFileMb)}`)
  }
  const maxFileBytes = maxFileMb * 1024 * 1024
  const budgets = loadBudgets(opts)

  const scan = scanFolderForCli(rootDir, { maxFiles: opts.maxFiles })
  const findings: CliFinding[] = []

  const fileSet = new Set<string>()
  const fileSetLower = new Set<string>()
  const dirSetLower = new Set<string>()
  for (const d of scan.dirs) {
    dirSetLower.add(d.toLowerCase())
  }
  for (const f of scan.files) {
    fileSet.add(f.relPath)
    fileSetLower.add(f.relPath.toLowerCase())
    const parts = f.relPath.split('/')
    for (let i = 1; i < parts.length; i++) {
      dirSetLower.add(parts.slice(0, i).join('/').toLowerCase())
    }
  }

  const warnedNameKeys = new Set<string>()
  const unityGuids = new Map<string, string>()
  let codeFilesSkipped = 0
  const assetsChecked = { images: 0, audio: 0, meshes: 0, godot: 0, unityMeta: 0 }

  for (const file of scan.files) {
    // Windows filename hygiene (dedupe directory segments so one bad folder warns once).
    const segments = file.relPath.split('/')
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!
      const isDir = i < segments.length - 1
      const segPath = segments.slice(0, i + 1).join('/')
      const key = `${isDir ? 'd' : 'f'}:${segPath}`
      if (warnedNameKeys.has(key)) continue
      const issues = windowsNameIssues(seg)
      if (issues.length > 0) {
        warnedNameKeys.add(key)
        findings.push({
          severity: 'warn',
          code: 'windows-name',
          relPath: segPath,
          message: `Name has Windows compatibility issues: ${issues.join(', ')}`,
          suggestion: 'Rename to avoid reserved names, trailing dots/spaces, or invalid characters.',
        })
      }
    }

    // Large file check (applies even to opaque files using stat size only).
    if (file.size > maxFileBytes) {
      findings.push({
        severity: 'warn',
        code: 'large-file',
        relPath: file.relPath,
        message: `File size ${formatBytesCompact(file.size)} exceeds limit of ${maxFileMb} MB`,
        suggestion: 'Compress, split, or move large assets out of the repository, or raise --max-file-mb.',
        actual: formatBytesCompact(file.size),
        limit: `${maxFileMb} MB`,
      })
    }

    // Never read or parse code files.
    if (isCodeFile(file.name)) {
      codeFilesSkipped++
      continue
    }

    // 1. Images / textures
    if (PURE_IMAGE_EXTS.has(file.ext)) {
      let img = null
      try {
        const readSize = Math.min(file.size, PURE_IMAGE_HEADER_BYTES)
        if (readSize >= 4) {
          img = readPureImageHeader(readFileSlice(file.absPath, 0, readSize), file.ext)
        }
      } catch {
        img = null
      }
      if (img) {
        assetsChecked.images++
        const metaRows = [{ analyzer: 'image', data: img }]
        const specs = extractFileSpecs({ ext: file.ext, size: file.size }, metaRows)
        const evalRes = evaluateFileBudget(specs, budgets)
        let sawNonPot = false
        let sawOversize = false
        for (const v of evalRes.violations) {
          if (v.code === 'budget-non-pot') sawNonPot = true
          if (v.code === 'budget-texture-dimensions') sawOversize = true
          findings.push({
            severity: 'warn',
            code: v.code,
            relPath: file.relPath,
            message: v.message,
            suggestion: v.suggestion,
            actual: v.actual,
            limit: v.limit,
          })
        }
        for (const hygiene of evaluateTextureHygiene({ id: 0, sourceId: 'cli', relPath: file.relPath, size: file.size }, metaRows)) {
          if (hygiene.severity !== 'warning') continue
          if (hygiene.code === 'npot-texture' && sawNonPot) continue
          if (hygiene.code === 'oversize-texture' && sawOversize) continue
          findings.push({
            severity: 'warn',
            code: hygiene.code,
            relPath: file.relPath,
            message: hygiene.message,
            suggestion: hygiene.suggestion,
          })
        }
      }
      continue
    }

    // 2. Audio
    if (AUDIO_EXTS.has(file.ext)) {
      const aud = await readAudioHeader(file)
      if (aud) {
        assetsChecked.audio++
        const specs = extractFileSpecs(
          { ext: file.ext, size: file.size },
          [{ analyzer: 'audio', data: aud }],
        )
        const evalRes = evaluateFileBudget(specs, budgets)
        for (const v of evalRes.violations) {
          findings.push({
            severity: 'warn',
            code: v.code,
            relPath: file.relPath,
            message: v.message,
            suggestion: v.suggestion,
            actual: v.actual,
            limit: v.limit,
          })
        }
      }
      continue
    }

    // 3. 3D meshes (glTF / GLB / OBJ)
    if (file.ext === 'glb' || file.ext === 'gltf') {
      const data = readGltfStats(file)
      if (data) {
        assetsChecked.meshes++
        const specs = extractFileSpecs(
          { ext: file.ext, size: file.size },
          [{ analyzer: 'gltf', data }],
        )
        const evalRes = evaluateFileBudget(specs, budgets)
        for (const v of evalRes.violations) {
          findings.push({
            severity: 'warn',
            code: v.code,
            relPath: file.relPath,
            message: v.message,
            suggestion: v.suggestion,
            actual: v.actual,
            limit: v.limit,
          })
        }
      }
      continue
    }

    if (file.ext === 'obj' && file.size <= MESH_MAX_BYTES) {
      try {
        const bytes = readFileSlice(file.absPath, 0, file.size)
        const obj = scanObj(bytes)
        assetsChecked.meshes++
        const specs = extractFileSpecs(
          { ext: file.ext, size: file.size },
          [{
            analyzer: 'obj',
            data: {
              vertices: obj.vertices,
              triangles: obj.triangles,
              objects: obj.objects,
              materials: obj.usedMaterialCount,
            },
          }],
        )
        const evalRes = evaluateFileBudget(specs, budgets)
        for (const v of evalRes.violations) {
          findings.push({
            severity: 'warn',
            code: v.code,
            relPath: file.relPath,
            message: v.message,
            suggestion: v.suggestion,
            actual: v.actual,
            limit: v.limit,
          })
        }
      } catch {
        // skip unreadable/corrupt mesh
      }
      continue
    }

    // 4. Godot text scenes and resources
    if (GODOT_TEXT_EXTS.has(file.ext)) {
      const text = readTextFileCapped(file.absPath, GODOT_MAX_BYTES)
      if (text !== null) {
        assetsChecked.godot++
        try {
          const doc = parseGodotText(text)
          const projectDir = findGodotProjectDir(file.relPath, fileSetLower)
          if (projectDir !== null) {
            const seenMissing = new Set<string>()
            for (const extRes of doc.extResources) {
              if (!extRes.path.startsWith('res://')) continue
              const norm = resRemainder(extRes.path)
              if (!norm) continue
              // Ignore Godot's generated import cache directory (.godot/).
              if (norm === '.godot' || norm.startsWith('.godot/')) continue
              const targetRel = projectDir ? `${projectDir}/${norm}` : norm
              if (!fileSet.has(targetRel) && !fileSetLower.has(targetRel.toLowerCase())) {
                if (!seenMissing.has(extRes.path)) {
                  seenMissing.add(extRes.path)
                  findings.push({
                    severity: 'error',
                    code: 'missing-godot-ref',
                    relPath: file.relPath,
                    message: `Missing Godot ext_resource: ${extRes.path}`,
                    suggestion: 'Restore the referenced file or update the path in Godot.',
                  })
                }
              }
            }
          }
        } catch {
          // leave malformed/non-Godot text files silent unless strict mode is requested
        }
      }
      continue
    }

    // 5. Unity .meta GUIDs
    if (file.ext === 'meta') {
      const text = readTextFileCapped(file.absPath, UNITY_META_MAX_BYTES)
      if (text !== null) {
        const info = parseUnityMeta(text)
        if (info) {
          assetsChecked.unityMeta++
          const prev = unityGuids.get(info.guid)
          if (prev && prev !== file.relPath) {
            findings.push({
              severity: 'warn',
              code: 'duplicate-unity-guid',
              relPath: file.relPath,
              message: `Duplicate Unity GUID ${info.guid} (also in ${prev})`,
              suggestion: 'Regenerate one of the duplicate .meta files in Unity.',
            })
          } else {
            unityGuids.set(info.guid, file.relPath)
          }

          const ownerRel = file.relPath.slice(0, -'.meta'.length)
          const ownerLower = ownerRel.toLowerCase()
          if (ownerRel && !fileSetLower.has(ownerLower) && !dirSetLower.has(ownerLower)) {
            findings.push({
              severity: 'warn',
              code: 'orphan-unity-meta',
              relPath: file.relPath,
              message: `Unity .meta has no matching asset: ${ownerRel}`,
              suggestion: 'Remove the orphaned .meta file or restore its asset.',
            })
          }
        }
      }
    }
  }

  let errors = 0
  let warnings = 0
  for (const f of findings) {
    if (f.severity === 'error') errors++
    else warnings++
  }

  const failed = failOn === 'error' ? errors > 0 : failOn === 'warn' ? errors > 0 || warnings > 0 : false

  return {
    version: 1,
    folder: path.basename(scan.rootReal) || '.',
    generatedAt: new Date().toISOString(),
    scannedFiles: scan.files.length,
    truncated: scan.truncated,
    skippedSymlinks: scan.skippedSymlinks,
    unreadableDirs: scan.unreadableDirs,
    codeFilesSkipped,
    assetsChecked,
    unityMetaGuids: unityGuids.size,
    summary: { errors, warnings, total: findings.length },
    findings,
    failOn,
    failed,
  }
}
