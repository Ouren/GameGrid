/**
 * Headless CI folder checker using pure-JS parsers only (zero native addons: no sharp, libsql,
 * payload, or next). Code files are classified with `isCodeFile` and never read or parsed.
 */
import path from 'node:path'

import { AUDIO_HEAD_BYTES, AUDIO_MAX_READ_BYTES, bytesAre, fail as audioFail, type AudioInfo, type Source as AudioSource } from '@/analysis/audioBytes'
import { parseFlac } from '@/analysis/audioFlac'
import { parseM4a } from '@/analysis/audioM4a'
import { id3v2Length, parseMp3 } from '@/analysis/audioMp3'
import { parseOgg } from '@/analysis/audioOgg'
import { parseAiff, parseWav } from '@/analysis/audioRiff'
import { parseGodotText } from '@/engine/godot/parse'
import { readLegacyImageInfo, sniffLegacyFormat, sniffSharpFormat } from '@/engine/image'
import { HDR_HEADER_MAX_BYTES, readHdrExrInfo } from '@/engine/image/hdrExr'
import { PRODUCTION_HEADER_MAX_BYTES, readProductionImageInfo } from '@/engine/image/productionHeaders'
import { scanObj } from '@/engine/mesh'
import { parseUnityMeta, UNITY_META_MAX_BYTES } from '@/engine/unity/meta'
import { isCodeFile } from '@/lib/codeFiles'
import { budgetsSchema, DEFAULT_BUDGETS, evaluateFileBudget, mergeBudgets, type BudgetsConfig } from '@/model/budgets'
import { extractFileSpecs, formatBytesCompact } from '@/model/fileSpecs'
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

const IMAGE_HEADER_BYTES = 128 * 1024
const MESH_MAX_BYTES = 32 * 1024 * 1024
const GODOT_MAX_BYTES = 8 * 1024 * 1024
const LARGE_NON_POT_THRESHOLD = 512

const IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif',
  'bmp', 'tga', 'targa', 'icb', 'vda', 'vst', 'pcx', 'dds',
  'hdr', 'exr',
  'ktx2', 'psd', 'psb', 'ase', 'aseprite',
])
const AUDIO_EXTS = new Set(['wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'aif', 'aiff', 'aifc', 'm4a'])
const GODOT_TEXT_EXTS = new Set(['tscn', 'escn', 'tres', 'material'])

const isPow2 = (n: number): boolean => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0

interface SimpleImageHeader {
  width: number
  height: number
  hasAlpha?: boolean
  compression?: string
  pixelFormat?: string
  depth?: number
  frames?: number
  mipmaps?: number
  cubemap?: boolean
}

function readPngHeader(b: Uint8Array): SimpleImageHeader | null {
  if (b.length < 26) return null
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null
  if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const width = dv.getUint32(16, false)
  const height = dv.getUint32(20, false)
  const colorType = b[25]!
  if (width <= 0 || height <= 0) return null
  return { width, height, hasAlpha: colorType === 4 || colorType === 6, compression: 'png' }
}

function readGifHeader(b: Uint8Array): SimpleImageHeader | null {
  if (b.length < 10) return null
  if (b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x38) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const width = dv.getUint16(6, true)
  const height = dv.getUint16(8, true)
  if (width <= 0 || height <= 0) return null
  return { width, height, hasAlpha: true, compression: 'gif' }
}

function readJpegHeader(b: Uint8Array): SimpleImageHeader | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let pos = 2
  while (pos + 4 <= b.length) {
    if (b[pos] !== 0xff) {
      pos++
      continue
    }
    while (pos < b.length && b[pos] === 0xff) pos++
    if (pos >= b.length) break
    const marker = b[pos++]!
    if (marker === 0xd9 || marker === 0xda) break // EOI / SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (pos + 2 > b.length) break
    const segLen = dv.getUint16(pos, false)
    if (segLen < 2) break
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof && pos + 7 <= b.length) {
      const height = dv.getUint16(pos + 3, false)
      const width = dv.getUint16(pos + 5, false)
      if (width > 0 && height > 0) return { width, height, hasAlpha: false, compression: 'jpeg' }
      return null
    }
    pos += segLen
  }
  return null
}

function readWebpHeader(b: Uint8Array): SimpleImageHeader | null {
  if (b.length < 21) return null
  if (
    b[0] !== 0x52 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x46 ||
    b[8] !== 0x57 || b[9] !== 0x45 || b[10] !== 0x42 || b[11] !== 0x50
  ) {
    return null
  }
  const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!)
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (chunk === 'VP8X' && b.length >= 30) {
    const flags = b[20]!
    const width = 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16))
    const height = 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16))
    return { width, height, hasAlpha: (flags & 0x10) !== 0, compression: 'webp' }
  }
  if (chunk === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
    const bits = dv.getUint32(21, true)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return { width, height, hasAlpha: true, compression: 'webp' }
  }
  if (chunk === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    const width = dv.getUint16(26, true) & 0x3fff
    const height = dv.getUint16(28, true) & 0x3fff
    if (width > 0 && height > 0) return { width, height, hasAlpha: false, compression: 'webp' }
  }
  return null
}

function readImageHeader(file: CliScannedFile): SimpleImageHeader | null {
  try {
    const readSize = Math.min(file.size, IMAGE_HEADER_BYTES)
    if (readSize < 4) return null
    const bytes = readFileSlice(file.absPath, 0, readSize)
    const sharpFmt = sniffSharpFormat(bytes)
    if (sharpFmt === 'png') return readPngHeader(bytes)
    if (sharpFmt === 'jpeg') return readJpegHeader(bytes)
    if (sharpFmt === 'webp') return readWebpHeader(bytes)
    if (sharpFmt === 'gif') return readGifHeader(bytes)

    const legacyFmt = sniffLegacyFormat(bytes, file.ext)
    if (legacyFmt) {
      const info = readLegacyImageInfo(legacyFmt, bytes)
      return {
        width: info.width,
        height: info.height,
        hasAlpha: info.hasAlpha,
        compression: info.compression ?? legacyFmt,
        depth: info.depth,
        mipmaps: info.mipmaps,
        cubemap: info.cubemap,
      }
    }

    if (file.ext === 'hdr' || file.ext === 'exr') {
      const hdrBytes = readSize > HDR_HEADER_MAX_BYTES ? bytes.subarray(0, HDR_HEADER_MAX_BYTES) : bytes
      const info = readHdrExrInfo(hdrBytes, file.ext)
      return {
        width: info.width,
        height: info.height,
        hasAlpha: info.hasAlpha,
        compression: info.compression,
        pixelFormat: info.pixelFormat,
      }
    }

    if (file.ext === 'ktx2' || file.ext === 'psd' || file.ext === 'psb' || file.ext === 'ase' || file.ext === 'aseprite') {
      const prodBytes = readSize > PRODUCTION_HEADER_MAX_BYTES ? bytes.subarray(0, PRODUCTION_HEADER_MAX_BYTES) : bytes
      const info = readProductionImageInfo(prodBytes, file.ext)
      return {
        width: info.width,
        height: info.height,
        hasAlpha: info.hasAlpha,
        compression: info.compression,
        pixelFormat: info.pixelFormat,
        depth: info.depth,
        frames: info.frames,
        mipmaps: info.mipmaps,
        cubemap: info.cubemap,
      }
    }
  } catch {
    return null
  }
  return null
}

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

    if (bytesAre(head, 0, 'RIFF') || bytesAre(head, 0, 'RF64') || bytesAre(head, 0, 'BW64')) {
      return (await parseWav(src)).info
    }
    if (bytesAre(head, 0, 'FORM')) {
      return (await parseAiff(src)).info
    }
    if (bytesAre(head, 0, 'OggS')) {
      return (await parseOgg(src)).info
    }
    if (bytesAre(head, 0, 'fLaC')) {
      return (await parseFlac(src, 0)).info
    }
    if (bytesAre(head, 4, 'ftyp')) {
      return (await parseM4a(src)).info
    }
    const start = id3v2Length(head, file.size)
    if (start > 0 && bytesAre(await src.read(start, Math.min(4, file.size - start)), 0, 'fLaC')) {
      return (await parseFlac(src, start)).info
    }
    return (await parseMp3(src, start)).info
  } catch {
    return null
  }
}

function summarizeGltfJson(json: Record<string, unknown>): Record<string, unknown> {
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  const accessors = arr(json.accessors)
  const accessorCount = (idx: unknown): number => {
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0) return 0
    const a = accessors[idx]
    return isObj(a) && typeof a.count === 'number' && Number.isInteger(a.count) && a.count >= 0 ? a.count : 0
  }

  let vertices = 0
  let triangles = 0
  const meshes = arr(json.meshes)
  for (const m of meshes) {
    if (!isObj(m)) continue
    for (const p of arr(m.primitives)) {
      if (!isObj(p)) continue
      const attrs = isObj(p.attributes) ? p.attributes : {}
      const vcount = accessorCount(attrs.POSITION)
      vertices += vcount
      const mode = p.mode === undefined ? 4 : p.mode
      const n = p.indices !== undefined ? accessorCount(p.indices) : vcount
      if (mode === 4) triangles += Math.floor(n / 3)
      else if (mode === 5 || mode === 6) triangles += Math.max(n - 2, 0)
    }
  }

  const joints = new Set<number>()
  for (const s of arr(json.skins)) {
    if (!isObj(s)) continue
    for (const j of arr(s.joints)) {
      if (typeof j === 'number' && Number.isInteger(j) && j >= 0) joints.add(j)
    }
  }

  return {
    meshes: meshes.length,
    materials: arr(json.materials).length,
    textures: arr(json.textures).length,
    joints: joints.size,
    animations: arr(json.animations).length,
    vertices,
    triangles,
  }
}

const GLB_MAGIC = 0x46546c67 // 'glTF'
const GLB_CHUNK_JSON = 0x4e4f534a // 'JSON'

function parseGlbJson(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength < 20) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== 2) return null
  const total = dv.getUint32(8, true)
  if (total < 20 || total > bytes.byteLength) return null
  let offset = 12
  let chunks = 0
  while (offset + 8 <= total && ++chunks <= 16) {
    const len = dv.getUint32(offset, true)
    const type = dv.getUint32(offset + 4, true)
    const start = offset + 8
    if (len > total - start) return null
    if (type === GLB_CHUNK_JSON) {
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, start + len))) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
    }
    offset = start + len + ((4 - (len % 4)) % 4)
  }
  return null
}

function readGltfStats(file: CliScannedFile): Record<string, unknown> | null {
  if (file.size > MESH_MAX_BYTES) return null
  try {
    const bytes = readFileSlice(file.absPath, 0, file.size)
    if (file.ext === 'glb') {
      const json = parseGlbJson(bytes)
      return json ? summarizeGltfJson(json) : null
    }
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return summarizeGltfJson(parsed as Record<string, unknown>)
  } catch {
    return null
  }
}

function normalizeResPath(resPath: string): string | null {
  if (!resPath.startsWith('res://')) return null
  const body = resPath.slice('res://'.length)
  if (!body || body.includes('\u0000') || body.includes('\\')) return null
  const out: string[] = []
  for (const seg of body.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (out.pop() === undefined) return null
    } else {
      out.push(seg)
    }
  }
  return out.length > 0 ? out.join('/') : null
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
    if (IMAGE_EXTS.has(file.ext)) {
      const img = readImageHeader(file)
      if (img) {
        assetsChecked.images++
        const specs = extractFileSpecs(
          { ext: file.ext, size: file.size },
          [{ analyzer: 'image', data: img }],
        )
        const evalRes = evaluateFileBudget(specs, budgets)
        let sawNonPot = false
        for (const v of evalRes.violations) {
          if (v.code === 'budget-non-pot') sawNonPot = true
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
        if (
          !sawNonPot &&
          (img.width >= LARGE_NON_POT_THRESHOLD || img.height >= LARGE_NON_POT_THRESHOLD) &&
          (!isPow2(img.width) || !isPow2(img.height))
        ) {
          findings.push({
            severity: 'warn',
            code: 'texture-non-pot',
            relPath: file.relPath,
            message: `${img.width}×${img.height} is not power-of-two`,
            suggestion: 'Use power-of-two dimensions for large textures to improve mipmapping and GPU compression.',
            actual: `${img.width}×${img.height}`,
            limit: 'power-of-two',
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
              const norm = normalizeResPath(extRes.path)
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
