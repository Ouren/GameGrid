/**
 * Stacked filters (contract §2): one evaluator for every field, used by the file browser's server
 * actions. `matchesFilter` is pure and fast; `loadFilterFacts` / `filterFiles` fetch the facts a
 * group needs (tags, review status, publish state) in batches, never per file, and only for the
 * fields the group actually uses.
 */
import type { Payload } from 'payload'
import { namingFactsAll, namingFactsFor } from '../naming/facts'
import { getPublishState, publishStateAll } from './publish'
import type { FilterClause, FilterGroup } from './filterSchema'
import { reviewStatusAll, reviewStatusForFiles } from './review'
import type { ReviewStatus } from './review'
import { effectiveTagNamesFor, effectiveTagsMany } from './tags'

export * from './filterSchema'

/** What the evaluator reads from a file record. */
export interface FilterableFile {
  id: number | string
  name: string
  relPath: string
  assetType?: string | null
  class?: string | null
  status?: string | null
  sourceId?: string | null
}

/** Facts that need other tables. Missing facts mean: no tags, no version ('none'), not published. */
export interface FilterFacts {
  tags: string[]
  review: ReviewStatus | 'none'
  published: 'no' | 'yes' | 'changed'
  /** Naming result: status plus the failing rule's severity. Absent means not evaluated (not-covered). */
  naming: { status: 'pass' | 'fail' | 'not-covered'; severity?: 'error' | 'warning' | 'info' }
}

const lower = (s: string | null | undefined) => (s ?? '').toLowerCase()

function clauseMatches(file: FilterableFile & Partial<FilterFacts>, c: FilterClause): boolean {
  const v = c.value.toLowerCase()
  const positive = c.op === 'is' || c.op === 'contains'
  const exact = c.op === 'is' || c.op === 'is-not'
  const test = (text: string) => (exact ? text === v : text.includes(v))
  let hit: boolean
  switch (c.field) {
    case 'name':
      hit = test(lower(file.name))
      break
    case 'path':
      hit = test(lower(file.relPath))
      break
    case 'type':
      hit = test(lower(file.assetType))
      break
    case 'class':
      hit = test(lower(file.class))
      break
    case 'status':
      hit = test(lower(file.status))
      break
    case 'source':
      hit = test(lower(file.sourceId))
      break
    case 'tag':
      hit = (file.tags ?? []).some((t) => test(t.toLowerCase()))
      break
    case 'review': {
      // A file in no version is "none": it matches 'is none' and nothing else; 'contains' never
      // matches it, so every "not" form does.
      const r = file.review ?? 'none'
      hit = exact ? r === v : r !== 'none' && r.includes(v)
      break
    }
    case 'naming': {
      // 'fail' matches any failing file; 'error' / 'warning' match a failure of that severity.
      const n = file.naming ?? { status: 'not-covered' as const }
      const words = n.status === 'fail' ? ['fail', n.severity ?? 'warning'] : [n.status]
      hit = exact ? words.includes(v) : words.some((w) => w.includes(v))
      break
    }
    case 'published': {
      // Same pattern: a file that was never published matches no positive test.
      const p = file.published ?? 'no'
      hit = exact ? (v === 'yes' ? p !== 'no' : p === 'changed') : p !== 'no' && p.includes(v)
      break
    }
  }
  return positive ? hit : !hit
}

/**
 * Does this file satisfy the group? `all` needs every clause, `any` needs at least one, and an
 * empty group matches everything. `is` is case-insensitive equality, `contains` a case-insensitive
 * substring match; the "not" forms are their exact negations (for tags: no tag matches).
 */
export function matchesFilter(file: FilterableFile & Partial<FilterFacts>, group: FilterGroup): boolean {
  if (group.clauses.length === 0) return true
  return group.mode === 'all' ? group.clauses.every((c) => clauseMatches(file, c)) : group.clauses.some((c) => clauseMatches(file, c))
}

/** Above this many files, facts are read for the whole library at once instead of file by file. */
export const BULK_THRESHOLD = 400

export interface FilterFactsOptions {
  /** 'auto' (default) picks bulk for more than BULK_THRESHOLD files. Both give identical results. */
  strategy?: 'auto' | 'batched' | 'bulk'
}

/**
 * Loads only the facts this group needs, for many files. Keyed by String(file.id).
 *  - batched: asks about exactly these files, 400 at a time (best for a window of a few hundred).
 *  - bulk: reads each fact for the whole library in a fixed number of queries, then picks out the
 *    files wanted. Tags are read only for the tags the group can match, so the cost follows the
 *    number of tagged files, not the library size (best for a 50,000-file list).
 */
export async function loadFilterFacts(
  payload: Payload,
  files: readonly FilterableFile[],
  group: FilterGroup,
  opts: FilterFactsOptions = {},
): Promise<Map<string, Partial<FilterFacts>>> {
  const used = new Set(group.clauses.map((c) => c.field))
  const facts = new Map<string, Partial<FilterFacts>>(files.map((f) => [String(f.id), {}]))
  if (!files.length || group.clauses.length === 0) return facts
  const bulk = opts.strategy === 'bulk' || (opts.strategy !== 'batched' && files.length > BULK_THRESHOLD)
  const ids = files.map((f) => f.id)

  const tagClauses = group.clauses.filter((c) => c.field === 'tag')
  const [tags, review, published, naming] = await Promise.all([
    used.has('tag')
      ? bulk
        ? effectiveTagNamesFor(
            payload,
            tagClauses.map((c) => ({ value: c.value.toLowerCase(), exact: c.op === 'is' || c.op === 'is-not' })),
          )
        : effectiveTagsMany(payload, ids.map((value) => ({ relationTo: 'files' as const, value })))
      : null,
    used.has('review') ? (bulk ? reviewStatusAll(payload) : reviewStatusForFiles(payload, ids)) : null,
    used.has('published') ? (bulk ? publishStateAll(payload) : getPublishState(payload, ids)) : null,
    used.has('naming') ? (bulk ? namingFactsAll(payload) : namingFactsFor(payload, ids)) : null,
  ])
  for (const f of files) {
    const k = String(f.id)
    const x = facts.get(k)!
    if (tags) {
      const entry = tags.get(`files:${f.id}`)
      x.tags = !entry ? [] : (entry as unknown[]).map((t) => (typeof t === 'string' ? t : (t as { name: string }).name))
    }
    if (review) x.review = review.get(k)?.status ?? 'none'
    if (naming) x.naming = naming.get(k) ?? { status: 'not-covered' }
    if (published) {
      const p = published.get(k)
      x.published = !p?.published ? 'no' : p.changedSincePublish ? 'changed' : 'yes'
    }
  }
  return facts
}

/** Filters a list of files: batch-loads the facts, then evaluates each file in memory. */
export async function filterFiles<F extends FilterableFile>(
  payload: Payload,
  files: readonly F[],
  group: FilterGroup,
  opts: FilterFactsOptions = {},
): Promise<F[]> {
  if (group.clauses.length === 0) return [...files]
  const facts = await loadFilterFacts(payload, files, group, opts)
  return files.filter((f) => matchesFilter({ ...f, ...facts.get(String(f.id)) }, group))
}
