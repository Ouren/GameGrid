'use server'

/**
 * Custom field definitions (Settings): list, save, delete and reorder, per entity. The collection's
 * own hook (the step-4 rules: key pattern, type, select options, uniqueness) validates every save;
 * its messages come back by field so the editor can show them under the input.
 */
import { revalidatePath } from 'next/cache'
import { getPayload } from 'payload'

import config from '@/payload.config'

import { explain } from './serverHelpers'
import type { FieldErrors } from './serverHelpers'

const ENTITIES = ['assets', 'versions', 'tasks'] as const
const TYPES = ['text', 'number', 'boolean', 'select', 'date', 'url'] as const

export interface DefinitionRow {
  id: number
  entity: string
  key: string
  label: string
  type: string
  options: string[]
  required: boolean
}

export type DefinitionResult = { ok: true } | { ok: false; error: string; fieldErrors: FieldErrors }

const asId = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)
const isEntity = (v: unknown): v is (typeof ENTITIES)[number] => (ENTITIES as readonly string[]).includes(String(v))
const orderOf = (d: unknown) => Number((d as { order?: number | null }).order ?? 0)

export async function listDefinitions(entity: string): Promise<DefinitionRow[]> {
  if (!isEntity(entity)) return []
  const payload = await getPayload({ config: await config })
  const res = await payload.find({ collection: 'field-definitions', where: { entity: { equals: entity } }, limit: 0, pagination: false, depth: 0 })
  return [...res.docs]
    .sort((a, b) => orderOf(a) - orderOf(b) || Number(a.id) - Number(b.id))
    .map((d) => ({
      id: Number(d.id),
      entity: d.entity,
      key: d.key,
      label: d.label,
      type: d.type,
      options: Array.isArray(d.options) ? (d.options as unknown[]).map(String) : [],
      required: Boolean(d.required),
    }))
}

export async function saveDefinition(input: { id?: number | null; entity: string; key: string; label: string; type: string; options: string[]; required: boolean }): Promise<DefinitionResult> {
  if (!isEntity(input.entity)) return { ok: false, error: 'Pick what this field belongs to.', fieldErrors: {} }
  if (!(TYPES as readonly string[]).includes(input.type)) return { ok: false, error: 'Pick a field type.', fieldErrors: { type: 'Pick a type.' } }
  const options = input.type === 'select' ? input.options.map((o) => String(o).trim()).filter(Boolean) : undefined
  try {
    const payload = await getPayload({ config: await config })
    const data = {
      entity: input.entity,
      key: String(input.key ?? '').trim(),
      label: String(input.label ?? '').trim(),
      type: input.type as (typeof TYPES)[number],
      options: options ?? null,
      required: Boolean(input.required),
    }
    if (input.id) {
      const id = asId(input.id)
      if (id === null) return { ok: false, error: 'That field does not exist.', fieldErrors: {} }
      await payload.update({ collection: 'field-definitions', id, data, depth: 0 })
    } else {
      // New fields go to the end of their entity's list.
      const last = (await payload.find({ collection: 'field-definitions', where: { entity: { equals: input.entity } }, limit: 0, pagination: false, depth: 0 })).docs.reduce((m, d) => Math.max(m, orderOf(d)), -1)
      await payload.create({ collection: 'field-definitions', data: { ...data, ...({ order: last + 1 } as object) }, depth: 0 })
    }
    revalidatePath('/settings')
    return { ok: true }
  } catch (e) {
    // The hook reports problems by field name (key, label, type, options).
    const x = explain(e, 'Could not save the field.')
    return { ok: false, error: x.error, fieldErrors: x.fieldErrors }
  }
}

export async function deleteDefinition(id: number): Promise<{ ok: boolean; error?: string }> {
  const did = asId(id)
  if (did === null) return { ok: false, error: 'That field does not exist.' }
  try {
    const payload = await getPayload({ config: await config })
    await payload.delete({ collection: 'field-definitions', id: did })
    revalidatePath('/settings')
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not delete the field.' }
  }
}

/** Writes the new order (position 0, 1, 2 ...) for the ids given, which must be all of one entity's fields. */
export async function reorderDefinitions(entity: string, orderedIds: number[]): Promise<{ ok: boolean; error?: string }> {
  if (!isEntity(entity) || !Array.isArray(orderedIds) || orderedIds.some((i) => asId(i) === null)) return { ok: false, error: 'Could not reorder the fields.' }
  try {
    const payload = await getPayload({ config: await config })
    for (const [i, id] of orderedIds.entries()) {
      await payload.update({ collection: 'field-definitions', id, data: { order: i } as never, depth: 0 })
    }
    revalidatePath('/settings')
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not reorder the fields.' }
  }
}
