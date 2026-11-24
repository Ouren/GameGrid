/**
 * Tags: derived values and user overrides are stored apart (docs/context.md §2), so re-analysis
 * can replace what an analyzer derived without ever undoing a correction the user made.
 *
 *   effective tags = derived tags + 'add' overrides - 'remove' overrides
 */
import type { Payload, PayloadRequest } from 'payload'

export type TagTargetRelation = 'assets' | 'versions' | 'files'
export interface TagTarget {
  relationTo: TagTargetRelation
  value: string | number
}
export type OverrideAction = 'add' | 'remove'
export interface EffectiveTag {
  name: string
  /** 'derived' if any analyzer produced it; 'manual' if it exists only because the user added it. */
  source: 'derived' | 'manual'
  /** Analyzers that derived it (empty for manual tags). */
  analyzers: string[]
  /** True when the user has an override on this tag (an 'add'; removed tags are not listed). */
  overridden: boolean
}

/** Stable text key for a polymorphic target. It is what the unique indexes and queries use. */
export const targetKeyOf = (t: TagTarget): string => `${t.relationTo}:${t.value}`

/** Payload ids are numbers on SQLite; accept numeric strings too. */
const relTarget = (t: TagTarget) =>
  ({ relationTo: t.relationTo, value: typeof t.value === 'string' && /^\d+$/.test(t.value) ? Number(t.value) : t.value }) as { relationTo: 'files'; value: number }

export const normalizeTagName = (name: string): string => name.trim().toLowerCase()

const normalizeNames = (names: readonly string[]): string[] => [...new Set(names.map(normalizeTagName).filter(Boolean))]

async function inTransaction<T>(payload: Payload, fn: (req: PayloadRequest) => Promise<T>): Promise<T> {
  const req = { payload } as unknown as PayloadRequest
  const txId = await payload.db.beginTransaction()
  if (txId) req.transactionID = txId
  try {
    const out = await fn(req)
    if (txId) await payload.db.commitTransaction(txId)
    return out
  } catch (e) {
    if (txId) await payload.db.rollbackTransaction(txId)
    throw e
  }
}

async function findTag(payload: Payload, name: string, req?: PayloadRequest) {
  const r = await payload.find({ collection: 'tags', where: { name: { equals: name } }, limit: 1, depth: 0, req })
  return r.docs[0] ?? null
}

async function ensureTag(payload: Payload, rawName: string, req?: PayloadRequest) {
  const name = normalizeTagName(rawName)
  if (!name) throw new Error('A tag name cannot be empty')
  return (await findTag(payload, name, req)) ?? (await payload.create({ collection: 'tags', data: { name, scope: 'global' }, req, depth: 0 }))
}

/**
 * Replaces exactly this analyzer's assignments on this target with `tagNames`. Creates tags as
 * needed. Never touches overrides or other analyzers' assignments.
 */
export async function applyDerivedTags(
  payload: Payload,
  target: TagTarget,
  analyzer: string,
  tagNames: readonly string[],
): Promise<void> {
  if (!analyzer.trim()) throw new Error('An analyzer name is required')
  const wanted = normalizeNames(tagNames)
  const targetKey = targetKeyOf(target)
  await inTransaction(payload, async (req) => {
    const have = await payload.find({
      collection: 'tag-assignments',
      where: { and: [{ targetKey: { equals: targetKey } }, { analyzer: { equals: analyzer } }] },
      limit: 0,
      pagination: false,
      depth: 1,
      req,
    })
    const keep = new Set<string>()
    for (const a of have.docs) {
      const tag = typeof a.tag === 'object' ? a.tag : null
      if (tag && wanted.includes(tag.name) && !keep.has(tag.name)) keep.add(tag.name)
      else await payload.delete({ collection: 'tag-assignments', id: a.id, req })
    }
    const now = new Date().toISOString()
    for (const name of wanted) {
      if (keep.has(name)) continue
      const tag = await ensureTag(payload, name, req)
      await payload.create({
        collection: 'tag-assignments',
        data: { tag: tag.id, target: relTarget(target), targetKey, analyzer, analyzedAt: now },
        req,
        depth: 0,
      })
    }
  })
}

/** Sets the user's override for one tag on one target. `null` removes the override. */
export async function setTagOverride(
  payload: Payload,
  target: TagTarget,
  tagName: string,
  action: OverrideAction | null,
): Promise<void> {
  const targetKey = targetKeyOf(target)
  await inTransaction(payload, async (req) => {
    const tag = action === null ? await findTag(payload, normalizeTagName(tagName), req) : await ensureTag(payload, tagName, req)
    if (!tag) return // nothing to remove
    const found = await payload.find({
      collection: 'tag-overrides',
      where: { and: [{ tag: { equals: tag.id } }, { targetKey: { equals: targetKey } }] },
      limit: 1,
      depth: 0,
      req,
    })
    const existing = found.docs[0]
    if (action === null) {
      if (existing) await payload.delete({ collection: 'tag-overrides', id: existing.id, req })
    } else if (existing) {
      await payload.update({ collection: 'tag-overrides', id: existing.id, data: { action, at: new Date().toISOString() }, req, depth: 0 })
    } else {
      await payload.create({
        collection: 'tag-overrides',
        data: { tag: tag.id, target: relTarget(target), targetKey, action, at: new Date().toISOString() },
        req,
        depth: 0,
      })
    }
  })
}

const TARGET_CHUNK = 400

/**
 * Effective tags for many targets at once: derived tags plus 'add' overrides, minus 'remove'
 * overrides, sorted by name. Two queries per chunk of ${TARGET_CHUNK} targets, however many targets
 * there are. The Map is keyed by targetKeyOf(target) ("files:12"); every requested target has an
 * entry (an empty list when it has no tags). This is the one implementation of the rule.
 */
export async function effectiveTagsMany(payload: Payload, targets: readonly TagTarget[]): Promise<Map<string, EffectiveTag[]>> {
  const keys = [...new Set(targets.map(targetKeyOf))]
  const perTarget = new Map<string, Map<string, EffectiveTag>>(keys.map((k) => [k, new Map()]))
  for (let i = 0; i < keys.length; i += TARGET_CHUNK) {
    const where = { targetKey: { in: keys.slice(i, i + TARGET_CHUNK) } }
    const [assigned, overrides] = await Promise.all([
      payload.find({ collection: 'tag-assignments', where, limit: 0, pagination: false, depth: 1 }),
      payload.find({ collection: 'tag-overrides', where, limit: 0, pagination: false, depth: 1 }),
    ])
    for (const a of assigned.docs) {
      const out = perTarget.get(a.targetKey)
      if (!out || typeof a.tag !== 'object' || !a.tag) continue
      const e = out.get(a.tag.name) ?? { name: a.tag.name, source: 'derived' as const, analyzers: [], overridden: false }
      if (!e.analyzers.includes(a.analyzer)) e.analyzers.push(a.analyzer)
      out.set(e.name, e)
    }
    for (const o of overrides.docs) {
      const out = perTarget.get(o.targetKey)
      if (!out || typeof o.tag !== 'object' || !o.tag) continue
      const name = o.tag.name
      if (o.action === 'remove') out.delete(name)
      else {
        const e = out.get(name) ?? { name, source: 'manual' as const, analyzers: [], overridden: false }
        e.overridden = true
        out.set(name, e)
      }
    }
  }
  const result = new Map<string, EffectiveTag[]>()
  for (const [k, out] of perTarget) {
    result.set(
      k,
      [...out.values()]
        .map((e) => ({ ...e, analyzers: [...e.analyzers].sort() }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    )
  }
  return result
}

/** Derived tags plus 'add' overrides, minus 'remove' overrides, sorted by name. */
export async function effectiveTags(payload: Payload, target: TagTarget): Promise<EffectiveTag[]> {
  return (await effectiveTagsMany(payload, [target])).get(targetKeyOf(target)) ?? []
}
