/**
 * The one way to save into `projects.settings`: a JSON column several features share, one top-level
 * key each. Reading it, changing a key and writing it back outside a transaction lets two saves at
 * once drop each other's change.
 */
import type { Payload } from 'payload'

import { inTransaction } from '../model/tx'

const plainObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Gets the key's saved value (undefined when unset) and returns the new one. */
export type SettingUpdater = (current: unknown) => unknown

/**
 * Sets one key of a project's settings and keeps every other key. The settings are read again inside
 * the same transaction that writes them, so a change inside a key (one switch, one limit) belongs in
 * an updater: it then sees what any save before it wrote. The updater must be quick, synchronous and
 * must not use the database. Never call this from inside another transaction. Resolves with the
 * key's new value, after the commit.
 */
export function updateProjectSetting(payload: Payload, projectId: number | string, key: string, value: unknown | SettingUpdater): Promise<unknown> {
  return inTransaction(payload, async (req) => {
    const project = await payload.findByID({ collection: 'projects', id: projectId, depth: 0, req })
    const settings = plainObject(project.settings)
    const next = typeof value === 'function' ? (value as SettingUpdater)(settings[key]) : value
    await payload.update({ collection: 'projects', id: projectId, data: { settings: { ...settings, [key]: next } }, depth: 0, req })
    return next
  })
}
