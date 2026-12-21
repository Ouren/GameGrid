/**
 * Tags: derived values and user overrides are stored apart (docs/context.md §2), so re-analysis
 * can replace what an analyzer derived without ever undoing a correction the user made.
 *
 *   effective tags = derived tags + 'add' overrides - 'remove' overrides
 */
import type { Payload, PayloadRequest } from 'payload'

import { inTransaction } from './tx'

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
  outerReq?: PayloadRequest,
): Promise<void> {
  if (!analyzer.trim()) throw new Error('An analyzer name is required')
  const wanted = normalizeNames(tagNames)
  const targetKey = targetKeyOf(target)
  const run = async (req: PayloadRequest) => {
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
  }
  if (outerReq) await run(outerReq)
  else await inTransaction(payload, run)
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
 * overrides, sorted by name. Two queries per chunk of ${TARGET_CHUNK} targets (plus one batched lookup of tag names), however many targets
 * there are. The Map is keyed by targetKeyOf(target) ("files:12"); every requested target has an
 * entry (an empty list when it has no tags). This is the one implementation of the rule.
 */
export async function effectiveTagsMany(payload: Payload, targets: readonly TagTarget[]): Promise<Map<string, EffectiveTag[]>> {
  const keys = [...new Set(targets.map(targetKeyOf))]
  const perTarget = new Map<string, Map<string, EffectiveTag>>(keys.map((k) => [k, new Map()]))
  const idOf = (v: unknown): string => String(v && typeof v === 'object' ? (v as { id: string | number }).id : v)

  // Depth 0: no relationship population (it would fetch every target file too). Tag names come
  // from one batched lookup afterwards.
  const assignments: { targetKey: string; tag: string; analyzer: string }[] = []
  const overrides: { targetKey: string; tag: string; action: string }[] = []
  for (let i = 0; i < keys.length; i += TARGET_CHUNK) {
    const where = { targetKey: { in: keys.slice(i, i + TARGET_CHUNK) } }
    const [a, o] = await Promise.all([
      payload.find({ collection: 'tag-assignments', where, limit: 0, pagination: false, depth: 0 }),
      payload.find({ collection: 'tag-overrides', where, limit: 0, pagination: false, depth: 0 }),
    ])
    for (const x of a.docs) assignments.push({ targetKey: x.targetKey, tag: idOf(x.tag), analyzer: x.analyzer })
    for (const x of o.docs) overrides.push({ targetKey: x.targetKey, tag: idOf(x.tag), action: x.action })
  }

  const tagIds = [...new Set([...assignments.map((x) => x.tag), ...overrides.map((x) => x.tag)])]
  const names = new Map<string, string>()
  for (let i = 0; i < tagIds.length; i += TARGET_CHUNK) {
    const found = await payload.find({
      collection: 'tags',
      where: { id: { in: tagIds.slice(i, i + TARGET_CHUNK) } },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const t of found.docs) names.set(String(t.id), t.name)
  }

  for (const a of assignments) {
    const out = perTarget.get(a.targetKey)
    const name = names.get(a.tag)
    if (!out || !name) continue
    const e = out.get(name) ?? { name, source: 'derived' as const, analyzers: [], overridden: false }
    if (!e.analyzers.includes(a.analyzer)) e.analyzers.push(a.analyzer)
    out.set(name, e)
  }
  for (const o of overrides) {
    const out = perTarget.get(o.targetKey)
    const name = names.get(o.tag)
    if (!out || !name) continue
    if (o.action === 'remove') out.delete(name)
    else {
      const e = out.get(name) ?? { name, source: 'manual' as const, analyzers: [], overridden: false }
      e.overridden = true
      out.set(name, e)
    }
  }
  const result = new Map<string, EffectiveTag[]>()
  for (const [k, out] of perTarget) {
    result.set(
      k,
      [...out.values()]
        .map((e) => ({ ...e, analyzers: [...e.analyzers].sort() }))
        .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0)),
    )
  }
  return result
}

/** Derived tags plus 'add' overrides, minus 'remove' overrides, sorted by name. */
export async function effectiveTags(payload: Payload, target: TagTarget): Promise<EffectiveTag[]> {
  return (await effectiveTagsMany(payload, [target])).get(targetKeyOf(target)) ?? []
}

/**
 * Returns both effective tags and names of tags explicitly hidden by 'remove' overrides
 * using strictly `depth: 0` queries (never populating polymorphic target docs).
 */
export async function effectiveTagsWithHidden(
  payload: Payload,
  target: TagTarget,
): Promise<{ tags: EffectiveTag[]; hidden: string[] }> {
  const key = targetKeyOf(target)
  const idOf = (v: unknown): string => String(v && typeof v === 'object' ? (v as { id: string | number }).id : v)
  const [a, o] = await Promise.all([
    payload.find({ collection: 'tag-assignments', where: { targetKey: { in: [key] } }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'tag-overrides', where: { targetKey: { in: [key] } }, limit: 0, pagination: false, depth: 0 }),
  ])
  const tagIds = [...new Set([...a.docs.map((x) => idOf(x.tag)), ...o.docs.map((x) => idOf(x.tag))])]
  const names = new Map<string, string>()
  for (let i = 0; i < tagIds.length; i += TARGET_CHUNK) {
    const found = await payload.find({
      collection: 'tags',
      where: { id: { in: tagIds.slice(i, i + TARGET_CHUNK) } },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const t of found.docs) names.set(String(t.id), t.name)
  }
  const out = new Map<string, EffectiveTag>()
  const hiddenSet = new Set<string>()
  for (const x of a.docs) {
    const name = names.get(idOf(x.tag))
    if (!name) continue
    const e = out.get(name) ?? { name, source: 'derived' as const, analyzers: [], overridden: false }
    if (!e.analyzers.includes(x.analyzer)) e.analyzers.push(x.analyzer)
    out.set(name, e)
  }
  for (const x of o.docs) {
    const name = names.get(idOf(x.tag))
    if (!name) continue
    if (x.action === 'remove') {
      out.delete(name)
      hiddenSet.add(name)
    } else {
      const e = out.get(name) ?? { name, source: 'manual' as const, analyzers: [], overridden: false }
      e.overridden = true
      out.set(name, e)
    }
  }
  const tags = [...out.values()]
    .map((e) => ({ ...e, analyzers: [...e.analyzers].sort() }))
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
  return { tags, hidden: [...hiddenSet].sort() }
}

/**
 * Effective tags for the whole library, but ONLY for the tags a filter can match: the tags whose
 * name equals or contains one of `needles` (lower-case). Instead of asking about every file, it
 * reads the assignments and overrides of those few tags, so the cost follows the number of tagged
 * files, not the size of the library. Returns targetKey ("files:12") -> matching effective tag
 * names. Same rule as effectiveTagsMany: derived + 'add' - 'remove'.
 */
export async function effectiveTagNamesFor(
  payload: Payload,
  needles: readonly { value: string; exact: boolean }[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (!needles.length) return out
  const idOf = (v: unknown): string => String(v && typeof v === 'object' ? (v as { id: string | number }).id : v)
  const tags = (
    await payload.find({
      collection: 'tags',
      where: { or: needles.map((n) => ({ name: { [n.exact ? 'equals' : 'contains']: n.value } })) },
      select: { name: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
  ).docs
  if (!tags.length) return out
  const names = new Map(tags.map((t) => [String(t.id), t.name]))
  const state = new Map<string, Map<string, { derived: boolean; add: boolean; remove: boolean }>>()
  const slot = (key: string, tag: string) => {
    const m = state.get(key) ?? state.set(key, new Map()).get(key)!
    return m.get(tag) ?? m.set(tag, { derived: false, add: false, remove: false }).get(tag)!
  }
  for (let i = 0; i < tags.length; i += TARGET_CHUNK) {
    const where = { tag: { in: tags.slice(i, i + TARGET_CHUNK).map((t) => t.id) } }
    const [a, o] = await Promise.all([
      payload.find({ collection: 'tag-assignments', where, select: { tag: true, targetKey: true }, limit: 0, pagination: false, depth: 0 }),
      payload.find({ collection: 'tag-overrides', where, select: { tag: true, targetKey: true, action: true }, limit: 0, pagination: false, depth: 0 }),
    ])
    for (const x of a.docs) slot(x.targetKey, idOf(x.tag)).derived = true
    for (const x of o.docs) slot(x.targetKey, idOf(x.tag))[x.action === 'remove' ? 'remove' : 'add'] = true
  }
  for (const [key, perTag] of state) {
    const list: string[] = []
    for (const [tag, s] of perTag) if ((s.derived || s.add) && !s.remove) list.push(names.get(tag)!)
    if (list.length) out.set(key, list)
  }
  return out
}
