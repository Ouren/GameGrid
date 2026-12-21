/**
 * Opt-in content-addressed Local Publish Vault under `<userData>/publish-vault/`.
 * Lives inside `src/storage/` to honor `check-fs-boundary`. Off by default.
 * Restoring a snapshot always creates a NEW non-existing sibling file using `flag: 'wx'`
 * and never overwrites active files or restores code files.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { isCodeFile } from '../lib/codeFiles'
import { assertRelPath, currentOs, rootFor } from './paths'
import { atomicWriteFile, resolveUserDataDir } from './userDataFiles'
import type { FolderSource } from './types'

export const PUBLISH_VAULT_DIR = 'publish-vault'
export const DEFAULT_VAULT_MAX_BYTES = 512 * 1024 * 1024
export const MIN_VAULT_MAX_BYTES = 64 * 1024 * 1024
export const MAX_VAULT_MAX_BYTES = 20 * 1024 * 1024 * 1024
export const MAX_VAULT_SINGLE_FILE_BYTES = 128 * 1024 * 1024

export interface PublishVaultConfig {
  version: 1
  enabled: boolean
  maxBytes: number
  updatedAt?: string
}

export interface PublishVaultRecord {
  publishId: string
  versionId: string
  fileId: string
  sourceId: string
  relPath: string
  fileName: string
  sha256: string
  sizeBytes: number
  capturedAt: string
  lastAccessedAt: string
}

interface PublishVaultIndex {
  version: 1
  entries: PublishVaultRecord[]
}

export interface PublishVaultStats {
  enabled: boolean
  maxBytes: number
  usedBytes: number
  snapshotCount: number
  uniqueBlobs: number
}

const DEFAULT_CONFIG: PublishVaultConfig = {
  version: 1,
  enabled: false,
  maxBytes: DEFAULT_VAULT_MAX_BYTES,
}

const SHA256_RE = /^[a-f0-9]{64}$/

function normalizeSha256(raw: string): string | null {
  const clean = raw.trim().replace(/^sha256:/i, '').toLowerCase()
  return SHA256_RE.test(clean) ? clean : null
}

function clampMaxBytes(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_VAULT_MAX_BYTES
  return Math.max(MIN_VAULT_MAX_BYTES, Math.min(MAX_VAULT_MAX_BYTES, Math.floor(v)))
}

export function vaultRootDir(userDataDir?: string): string {
  const base = resolveUserDataDir(userDataDir)
  return base ? path.join(base, PUBLISH_VAULT_DIR) : ''
}

function configPath(userDataDir?: string): string {
  const root = vaultRootDir(userDataDir)
  return root ? path.join(root, 'config.json') : ''
}

function indexPath(userDataDir?: string): string {
  const root = vaultRootDir(userDataDir)
  return root ? path.join(root, 'index.json') : ''
}

function blobPath(sha256: string, userDataDir?: string): string {
  const root = vaultRootDir(userDataDir)
  if (!root || !SHA256_RE.test(sha256)) return ''
  return path.join(root, 'blobs', sha256.slice(0, 2), sha256)
}

export function readPublishVaultConfig(userDataDir?: string): PublishVaultConfig {
  const file = configPath(userDataDir)
  if (!file || !fs.existsSync(file)) return { ...DEFAULT_CONFIG }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_CONFIG }
    const obj = raw as Record<string, unknown>
    if (obj.version !== 1) return { ...DEFAULT_CONFIG }
    return {
      version: 1,
      enabled: obj.enabled === true,
      maxBytes: clampMaxBytes(obj.maxBytes),
      ...(typeof obj.updatedAt === 'string' ? { updatedAt: obj.updatedAt } : {}),
    }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export function writePublishVaultConfig(
  patch: { enabled?: boolean; maxBytes?: number },
  userDataDir?: string,
): PublishVaultConfig {
  const prev = readPublishVaultConfig(userDataDir)
  const next: PublishVaultConfig = {
    version: 1,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
    maxBytes: patch.maxBytes !== undefined ? clampMaxBytes(patch.maxBytes) : prev.maxBytes,
    updatedAt: new Date().toISOString(),
  }
  const file = configPath(userDataDir)
  if (file) atomicWriteFile(file, `${JSON.stringify(next, null, 2)}\n`)
  return next
}

function readIndex(userDataDir?: string): PublishVaultIndex {
  const file = indexPath(userDataDir)
  if (!file || !fs.existsSync(file)) return { version: 1, entries: [] }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { version: 1, entries: [] }
    const obj = raw as Record<string, unknown>
    if (obj.version !== 1 || !Array.isArray(obj.entries)) return { version: 1, entries: [] }
    const entries = obj.entries.filter((e): e is PublishVaultRecord => {
      if (!e || typeof e !== 'object') return false
      const r = e as Record<string, unknown>
      return (
        typeof r.publishId === 'string' &&
        typeof r.versionId === 'string' &&
        typeof r.fileId === 'string' &&
        typeof r.sourceId === 'string' &&
        typeof r.relPath === 'string' &&
        typeof r.fileName === 'string' &&
        typeof r.sha256 === 'string' &&
        SHA256_RE.test(r.sha256) &&
        typeof r.sizeBytes === 'number' &&
        Number.isFinite(r.sizeBytes) &&
        r.sizeBytes >= 0 &&
        typeof r.capturedAt === 'string' &&
        typeof r.lastAccessedAt === 'string'
      )
    })
    return { version: 1, entries }
  } catch {
    return { version: 1, entries: [] }
  }
}

function writeIndex(index: PublishVaultIndex, userDataDir?: string): boolean {
  const file = indexPath(userDataDir)
  if (!file) return false
  return atomicWriteFile(file, `${JSON.stringify(index, null, 2)}\n`)
}

function computeBlobUsage(entries: readonly PublishVaultRecord[], userDataDir?: string): { usedBytes: number; uniqueBlobs: number } {
  const unique = new Map<string, number>()
  for (const e of entries) {
    if (!unique.has(e.sha256)) {
      const bp = blobPath(e.sha256, userDataDir)
      if (bp && fs.existsSync(bp)) {
        try {
          unique.set(e.sha256, fs.statSync(bp).size)
        } catch {
          unique.set(e.sha256, e.sizeBytes)
        }
      } else {
        unique.set(e.sha256, e.sizeBytes)
      }
    }
  }
  let usedBytes = 0
  for (const size of unique.values()) usedBytes += size
  return { usedBytes, uniqueBlobs: unique.size }
}

function removeOrphanedBlobs(referenced: ReadonlySet<string>, userDataDir?: string): number {
  const root = vaultRootDir(userDataDir)
  if (!root) return 0
  const blobsDir = path.join(root, 'blobs')
  if (!fs.existsSync(blobsDir)) return 0
  let removed = 0
  for (const bucket of fs.readdirSync(blobsDir, { withFileTypes: true })) {
    if (!bucket.isDirectory()) continue
    const bDir = path.join(blobsDir, bucket.name)
    for (const file of fs.readdirSync(bDir, { withFileTypes: true })) {
      if (!file.isFile()) continue
      if (!referenced.has(file.name)) {
        try {
          fs.rmSync(path.join(bDir, file.name), { force: true })
          removed++
        } catch {
          // ignore
        }
      }
    }
    try {
      if (fs.readdirSync(bDir).length === 0) fs.rmdirSync(bDir)
    } catch {
      // ignore
    }
  }
  return removed
}

export function listPublishVaultEntries(userDataDir?: string): PublishVaultRecord[] {
  return readIndex(userDataDir).entries
}

export function getPublishVaultEntry(publishId: string, userDataDir?: string): PublishVaultRecord | null {
  const pid = String(publishId)
  return readIndex(userDataDir).entries.find((e) => e.publishId === pid) ?? null
}

export function getPublishVaultStats(userDataDir?: string): PublishVaultStats {
  const config = readPublishVaultConfig(userDataDir)
  const index = readIndex(userDataDir)
  const { usedBytes, uniqueBlobs } = computeBlobUsage(index.entries, userDataDir)
  return {
    enabled: config.enabled,
    maxBytes: config.maxBytes,
    usedBytes,
    snapshotCount: index.entries.length,
    uniqueBlobs,
  }
}

export interface CaptureVaultInput {
  publishId: string
  versionId: string
  fileId: string
  sourceId: string
  relPath: string
  fileName: string
  sha256?: string
  bytes: Uint8Array
}

export interface CaptureVaultResult {
  captured: boolean
  reason?: 'disabled' | 'no-vault-dir' | 'code-file' | 'too-large' | 'write-failed'
  entry?: PublishVaultRecord
  evicted?: number
}

/**
 * Captures a deduplicated snapshot into `<userData>/publish-vault/blobs/<prefix>/<sha256>`.
 * Enforces opt-in config, code-file exclusion, size cap, and LRU eviction.
 */
export function captureVaultBlob(input: CaptureVaultInput, userDataDir?: string): CaptureVaultResult {
  const config = readPublishVaultConfig(userDataDir)
  if (!config.enabled) return { captured: false, reason: 'disabled' }
  const root = vaultRootDir(userDataDir)
  if (!root) return { captured: false, reason: 'no-vault-dir' }
  if (isCodeFile(input.fileName) || isCodeFile(path.basename(input.relPath))) {
    return { captured: false, reason: 'code-file' }
  }
  const sizeBytes = input.bytes.byteLength
  if (sizeBytes > config.maxBytes || sizeBytes > MAX_VAULT_SINGLE_FILE_BYTES) {
    return { captured: false, reason: 'too-large' }
  }

  let safeRel: string
  try {
    safeRel = assertRelPath(input.relPath.replace(/\\/g, '/'))
  } catch {
    return { captured: false, reason: 'write-failed' }
  }

  const providedSha = input.sha256 ? normalizeSha256(input.sha256) : null
  const sha256 = providedSha ?? createHash('sha256').update(input.bytes).digest('hex')
  const bp = blobPath(sha256, userDataDir)
  if (!bp) return { captured: false, reason: 'no-vault-dir' }

  if (!fs.existsSync(bp)) {
    if (!atomicWriteFile(bp, input.bytes)) {
      return { captured: false, reason: 'write-failed' }
    }
  }

  const now = new Date().toISOString()
  const entry: PublishVaultRecord = {
    publishId: String(input.publishId),
    versionId: String(input.versionId),
    fileId: String(input.fileId),
    sourceId: String(input.sourceId),
    relPath: safeRel,
    fileName: path.basename(safeRel) || input.fileName,
    sha256,
    sizeBytes,
    capturedAt: now,
    lastAccessedAt: now,
  }

  const index = readIndex(userDataDir)
  const entries = index.entries.filter((e) => e.publishId !== entry.publishId)
  entries.push(entry)

  // Evict least-recently-accessed entries in O(N log N) memory before running one orphan sweep.
  let evicted = 0
  let finalEntries = entries
  const sizeBySha = new Map<string, number>()
  const refCountBySha = new Map<string, number>()
  let usedBytes = 0
  for (const e of entries) {
    refCountBySha.set(e.sha256, (refCountBySha.get(e.sha256) ?? 0) + 1)
    if (!sizeBySha.has(e.sha256)) {
      const bpExisting = blobPath(e.sha256, userDataDir)
      let actual = e.sizeBytes
      if (bpExisting) {
        try {
          actual = fs.statSync(bpExisting).size
        } catch {
          actual = 0
        }
      }
      sizeBySha.set(e.sha256, actual)
      usedBytes += actual
    }
  }
  if (usedBytes > config.maxBytes) {
    const evictedIds = new Set<string>()
    const sorted = [...entries].sort((a, b) => a.lastAccessedAt.localeCompare(b.lastAccessedAt))
    for (const candidate of sorted) {
      if (candidate.publishId === entry.publishId) continue
      evictedIds.add(candidate.publishId)
      evicted++
      const nextCount = (refCountBySha.get(candidate.sha256) ?? 1) - 1
      refCountBySha.set(candidate.sha256, nextCount)
      if (nextCount <= 0) {
        usedBytes -= sizeBySha.get(candidate.sha256) ?? 0
      }
      if (usedBytes <= config.maxBytes) break
    }
    if (evictedIds.size > 0) {
      finalEntries = entries.filter((e) => !evictedIds.has(e.publishId))
      const refSet = new Set(finalEntries.map((e) => e.sha256))
      removeOrphanedBlobs(refSet, userDataDir)
    }
  }

  writeIndex({ version: 1, entries: finalEntries }, userDataDir)
  return { captured: true, entry, evicted }
}

export function readVaultBlob(
  publishId: string,
  userDataDir?: string,
): { entry: PublishVaultRecord; bytes: Uint8Array } | null {
  const index = readIndex(userDataDir)
  const entry = index.entries.find((e) => e.publishId === String(publishId))
  if (!entry) return null
  if (isCodeFile(entry.fileName) || isCodeFile(path.basename(entry.relPath))) return null
  const bp = blobPath(entry.sha256, userDataDir)
  if (!bp || !fs.existsSync(bp)) return null
  try {
    const bytes = new Uint8Array(fs.readFileSync(bp))
    entry.lastAccessedAt = new Date().toISOString()
    writeIndex(index, userDataDir)
    return { entry, bytes }
  } catch {
    return null
  }
}

export interface RestoreVaultResult {
  ok: boolean
  restoredRelPath?: string
  error?: string
}

/**
 * Copies an archived snapshot beside the original file inside `source` under a brand-new
 * non-existing filename (`flag: 'wx'`). Never overwrites existing files, never escapes the
 * source root, and never restores code files.
 */
export function restoreVaultCopy(
  source: FolderSource,
  publishId: string,
  opts?: { userDataDir?: string },
): RestoreVaultResult {
  const found = readVaultBlob(publishId, opts?.userDataDir)
  if (!found) return { ok: false, error: 'Snapshot not found in Publish Vault.' }
  if (isCodeFile(found.entry.fileName) || isCodeFile(path.basename(found.entry.relPath))) {
    return { ok: false, error: 'Code files cannot be restored from the vault.' }
  }

  let rootAbs: string
  let safeRel: string
  try {
    rootAbs = rootFor(source, currentOs())
    safeRel = assertRelPath(found.entry.relPath)
  } catch {
    return { ok: false, error: 'Invalid folder source mapping or path.' }
  }

  let realRoot: string
  try {
    realRoot = fs.realpathSync(/* turbopackIgnore: true */ rootAbs)
  } catch {
    return { ok: false, error: 'Folder source is not accessible on disk.' }
  }

  const relDir = path.posix.dirname(safeRel)
  const dirPart = relDir === '.' ? '' : relDir
  const origName = path.posix.basename(safeRel)
  const dot = origName.lastIndexOf('.')
  const stem = dot > 0 ? origName.slice(0, dot) : origName
  const ext = dot > 0 ? origName.slice(dot) : ''
  const pubTag = String(publishId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'copy'

  const targetDirAbs = dirPart ? path.join(/* turbopackIgnore: true */ realRoot, ...dirPart.split('/')) : realRoot
  try {
    fs.mkdirSync(/* turbopackIgnore: true */ targetDirAbs, { recursive: true })
    const realDir = fs.realpathSync(/* turbopackIgnore: true */ targetDirAbs)
    const dirCheck = path.relative(/* turbopackIgnore: true */ realRoot, realDir)
    if (dirCheck.startsWith('..') || path.isAbsolute(dirCheck)) {
      return { ok: false, error: 'Target folder resolves outside the folder source root.' }
    }
  } catch {
    return { ok: false, error: 'Could not access the destination folder.' }
  }

  for (let attempt = 1; attempt <= 99; attempt++) {
    const suffix = attempt === 1 ? `_restored_pub${pubTag}` : `_restored_pub${pubTag}_${attempt}`
    const candidateName = `${stem}${suffix}${ext}`
    if (isCodeFile(candidateName)) return { ok: false, error: 'Refused to write a code file.' }
    const candidateAbs = path.join(/* turbopackIgnore: true */ targetDirAbs, candidateName)
    const relCheck = path.relative(/* turbopackIgnore: true */ realRoot, candidateAbs)
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      return { ok: false, error: 'Target path escapes the folder source root.' }
    }
    try {
      fs.writeFileSync(/* turbopackIgnore: true */ candidateAbs, found.bytes, { flag: 'wx' })
      const restoredRelPath = dirPart ? `${dirPart}/${candidateName}` : candidateName
      return { ok: true, restoredRelPath }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EEXIST') continue
      return { ok: false, error: 'Could not write restored copy to disk.' }
    }
  }
  return { ok: false, error: 'Too many restored copies already exist for this file.' }
}

export function prunePublishVault(opts?: { clearAll?: boolean; userDataDir?: string }): {
  removedEntries: number
  removedBlobs: number
  stats: PublishVaultStats
} {
  const index = readIndex(userDataDirOrUndefined(opts?.userDataDir))
  const before = index.entries.length
  const nextEntries = opts?.clearAll ? [] : index.entries
  if (opts?.clearAll) {
    writeIndex({ version: 1, entries: [] }, opts?.userDataDir)
  }
  const refSet = new Set(nextEntries.map((e) => e.sha256))
  const removedBlobs = removeOrphanedBlobs(refSet, opts?.userDataDir)
  return {
    removedEntries: before - nextEntries.length,
    removedBlobs,
    stats: getPublishVaultStats(opts?.userDataDir),
  }
}

function userDataDirOrUndefined(d?: string): string | undefined {
  return d && d.trim() ? d : undefined
}
