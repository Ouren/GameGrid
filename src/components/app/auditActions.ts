'use server'

import { getPayload } from 'payload'

import { SIZE_KINDS, sizeLimitsSchema } from '@/audits/largeFiles'
import { findAudit } from '@/audits/registry'
import config from '@/payload.config'

/** The project's "run after each scan" switch (`projects.settings.audits.afterScan`). Cheap audits only. */
export async function setAfterScan(projectId: number, auditId: string, on: boolean): Promise<{ ok: boolean; error?: string }> {
  const audit = findAudit(String(auditId))
  if (!Number.isInteger(projectId) || projectId < 1 || !audit?.cheap) return { ok: false, error: 'That audit cannot run after a scan.' }
  try {
    const payload = await getPayload({ config: await config })
    const project = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 })
    const settings = (project.settings && typeof project.settings === 'object' && !Array.isArray(project.settings) ? project.settings : {}) as Record<string, unknown>
    const audits = (settings.audits && typeof settings.audits === 'object' ? settings.audits : {}) as Record<string, unknown>
    const before = Array.isArray(audits.afterScan) ? audits.afterScan.filter((x): x is string => typeof x === 'string') : []
    const afterScan = on ? [...new Set([...before, audit.id])] : before.filter((x) => x !== audit.id)
    await payload.update({ collection: 'projects', id: projectId, data: { settings: { ...settings, audits: { ...audits, afterScan } } }, depth: 0 })
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not save the setting.' }
  }
}

/** The project's own large-file limits in MB (`projects.settings.audits.largeFiles`). A kind left out uses the default. */
export async function setLargeFileLimits(projectId: number, limits: Record<string, number>): Promise<{ ok: boolean; error?: string }> {
  const parsed = sizeLimitsSchema.safeParse(limits)
  if (!Number.isInteger(projectId) || projectId < 1 || !parsed.success) return { ok: false, error: 'Each limit must be a number above 0, in MB.' }
  const clean = Object.fromEntries(SIZE_KINDS.flatMap((k) => (parsed.data[k] === undefined ? [] : [[k, parsed.data[k]]])))
  try {
    const payload = await getPayload({ config: await config })
    const project = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 })
    const settings = (project.settings && typeof project.settings === 'object' && !Array.isArray(project.settings) ? project.settings : {}) as Record<string, unknown>
    const audits = (settings.audits && typeof settings.audits === 'object' ? settings.audits : {}) as Record<string, unknown>
    await payload.update({ collection: 'projects', id: projectId, data: { settings: { ...settings, audits: { ...audits, largeFiles: clean } } }, depth: 0 })
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not save the limits.' }
  }
}
