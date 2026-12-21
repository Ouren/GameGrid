/**
 * Persistent per-project historical telemetry snapshots under `<userData>/telemetry/project-<id>.json`.
 * Lives inside `src/storage/` to honor `check-fs-boundary`. Capped at 200 snapshots per project.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { resolveUserDataDir } from './setupState'

export const TELEMETRY_DIR = 'telemetry'
export const MAX_TELEMETRY_POINTS = 200

export interface TelemetryPoint {
  id: string
  capturedAt: string
  label?: string
  gitTag?: string
  gitOid?: string
  totalFiles: number
  diskBytes: number
  estimatedVramBytes: number
  totalTriangles: number
  versionsTotal: number
  versionsApproved: number
  approvalPct: number
  staleExportCount: number
}

function telemetryFilePath(projectId: number | string, userDataDir?: string): string {
  const dir = resolveUserDataDir(userDataDir)
  const cleanId = String(projectId).replace(/[^0-9]/g, '')
  if (!dir || !cleanId) return ''
  return path.join(dir, TELEMETRY_DIR, `project-${cleanId}.json`)
}

function atomicWriteJson(file: string, data: unknown): boolean {
  const dir = path.dirname(file)
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    try {
      fs.renameSync(tmp, file)
    } catch {
      fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    }
    return true
  } catch {
    return false
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    } catch {
      // ignore
    }
  }
}

export function readTelemetryHistory(projectId: number | string, userDataDir?: string): TelemetryPoint[] {
  const file = telemetryFilePath(projectId, userDataDir)
  if (!file || !fs.existsSync(file)) return []
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter((item): item is TelemetryPoint => {
      if (!item || typeof item !== 'object') return false
      const p = item as Record<string, unknown>
      return typeof p.id === 'string' && typeof p.capturedAt === 'string' && typeof p.totalFiles === 'number'
    })
  } catch {
    return []
  }
}

export function appendTelemetryPoint(
  projectId: number | string,
  point: Omit<TelemetryPoint, 'id' | 'capturedAt'> & { id?: string; capturedAt?: string },
  opts?: { userDataDir?: string },
): TelemetryPoint {
  const entry: TelemetryPoint = {
    id: point.id ?? `tel_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`,
    capturedAt: point.capturedAt ?? new Date().toISOString(),
    ...(point.label ? { label: point.label.slice(0, 80) } : {}),
    ...(point.gitTag ? { gitTag: point.gitTag.slice(0, 80) } : {}),
    ...(point.gitOid ? { gitOid: point.gitOid.slice(0, 40) } : {}),
    totalFiles: point.totalFiles,
    diskBytes: point.diskBytes,
    estimatedVramBytes: point.estimatedVramBytes,
    totalTriangles: point.totalTriangles,
    versionsTotal: point.versionsTotal,
    versionsApproved: point.versionsApproved,
    approvalPct: point.approvalPct,
    staleExportCount: point.staleExportCount,
  }
  const history = readTelemetryHistory(projectId, opts?.userDataDir)
  history.push(entry)
  const capped = history.length > MAX_TELEMETRY_POINTS ? history.slice(-MAX_TELEMETRY_POINTS) : history
  const file = telemetryFilePath(projectId, opts?.userDataDir)
  if (file) atomicWriteJson(file, capped)
  return entry
}

export function clearTelemetryHistory(projectId: number | string, userDataDir?: string): void {
  const file = telemetryFilePath(projectId, userDataDir)
  if (!file || !fs.existsSync(file)) return
  try {
    fs.rmSync(file, { force: true })
  } catch {
    // ignore
  }
}
