'use server'

import { getPayload } from 'payload'

import { SIZE_KINDS, sizeLimitsSchema } from '@/audits/largeFiles'
import { findAudit } from '@/audits/registry'
import config from '@/payload.config'
import { updateProjectSetting } from '@/storage'

const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/** The project's "run after each scan" switch (`projects.settings.audits.afterScan`). Cheap audits only. */
export async function setAfterScan(projectId: number, auditId: string, on: boolean): Promise<{ ok: boolean; error?: string }> {
  const audit = findAudit(String(auditId))
  if (!Number.isInteger(projectId) || projectId < 1 || !audit?.cheap) return { ok: false, error: 'That audit cannot run after a scan.' }
  try {
    const payload = await getPayload({ config: await config })
    await updateProjectSetting(payload, projectId, 'audits', (current: unknown) => {
      const audits = objectOf(current)
      const before = Array.isArray(audits.afterScan) ? audits.afterScan.filter((x): x is string => typeof x === 'string') : []
      return { ...audits, afterScan: on ? [...new Set([...before, audit.id])] : before.filter((x) => x !== audit.id) }
    })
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
    await updateProjectSetting(payload, projectId, 'audits', (current: unknown) => ({ ...objectOf(current), largeFiles: clean }))
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not save the limits.' }
  }
}
