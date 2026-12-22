/**
 * Shared relation-ID coercion and chunked asset-name loading helpers for `src/model/*` and RSC pages.
 */
import type { Payload } from 'payload'

import { CHUNK, chunked } from './tx'

/** Extracts a numeric ID from a Payload relation field (`number`, numeric `string`, or populated `{ id }`), or null. */
export function idOf(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const raw = typeof v === 'object' ? (v as { id?: unknown }).id : v
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

/** Extracts a numeric ID from a required Payload relation field. */
export function requiredIdOf(v: unknown): number {
  return Number(v && typeof v === 'object' ? (v as { id: number }).id : v)
}

/** Extracts all numeric IDs from a Payload hasMany relation array. */
export function idsOf(v: unknown): number[] {
  return Array.isArray(v) ? v.flatMap((x) => idOf(x) ?? []) : []
}

/** The id of the first file of a relationship that may hold ids or loaded documents. */
export function firstFileId(files: unknown): number | null {
  if (!Array.isArray(files) || files.length === 0) return null
  const f = files[0] as unknown
  const id = typeof f === 'object' && f !== null ? (f as { id?: unknown }).id : f
  return typeof id === 'number' && Number.isFinite(id) ? id : null
}

/** Loads `id -> name` for a batch of asset IDs using chunked queries. */
export async function loadAssetNames(payload: Payload, ids: readonly number[]): Promise<Map<number, string>> {
  const unique = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))]
  const names = new Map<number, string>()
  for (const part of chunked(unique, CHUNK)) {
    const res = await payload.find({
      collection: 'assets',
      where: { id: { in: part } },
      select: { name: true },
      limit: part.length,
      pagination: false,
      depth: 0,
    })
    for (const a of res.docs) names.set(Number(a.id), String(a.name))
  }
  return names
}
