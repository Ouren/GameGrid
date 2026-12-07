/**
 * Unified version query builder shared by `/versions`, `exportSummary`, and dynamic Review Queues.
 * Keeps `asset.project` scoping, review-status validation, and asset name/type pre-filtering in one place.
 */
import type { Payload, Where } from 'payload'

import { VERSION_REVIEW_VALUES, versionFilterSchema, type VersionFilter, type VersionReviewValue } from './filterSchema'

export { VERSION_REVIEW_VALUES, versionFilterSchema }
export type { VersionFilter, VersionReviewValue }

export interface VersionQueryInput {
  projectId: number | string
  review?: string | null
  q?: string | null
  assetType?: string | null
  versionIds?: readonly number[]
}

/**
 * Builds the Payload `where` clause for `versions` in a project.
 * If an asset filter (`q` or `assetType`) matches 0 assets, or `versionIds` has 0 valid IDs,
 * returns `{ where: null, empty: true }` so callers can return empty without dropping filters.
 */
export async function buildVersionsWhere(
  payload: Payload,
  input: VersionQueryInput,
): Promise<{ where: Where | null; empty: boolean; error?: string }> {
  const review = typeof input.review === 'string' ? input.review.trim() : ''
  if (review && !(VERSION_REVIEW_VALUES as readonly string[]).includes(review)) {
    return { where: null, empty: true, error: 'Unknown review status.' }
  }

  const and: Where[] = [{ 'asset.project': { equals: Number(input.projectId) } }]
  if (review) {
    and.push({ reviewStatus: { equals: review } })
  }

  if (input.versionIds !== undefined) {
    const ids = [...new Set(input.versionIds.filter((n) => Number.isSafeInteger(n) && n > 0))]
    if (ids.length === 0) return { where: null, empty: true }
    and.push({ id: { in: ids } })
  }

  const q = typeof input.q === 'string' ? input.q.trim().slice(0, 100) : ''
  const assetType = typeof input.assetType === 'string' ? input.assetType.trim().slice(0, 64) : ''
  if (q || assetType) {
    const assetAnd: Where[] = [{ project: { equals: Number(input.projectId) } }]
    if (q) assetAnd.push({ name: { contains: q } })
    if (assetType) assetAnd.push({ assetType: { equals: assetType } })
    const assets = await payload.find({
      collection: 'assets',
      where: assetAnd.length === 1 ? assetAnd[0] : { and: assetAnd },
      limit: 0,
      pagination: false,
      depth: 0,
      select: { name: true },
    })
    if (assets.docs.length === 0) return { where: null, empty: true }
    and.push({ asset: { in: assets.docs.map((a) => a.id) } })
  }

  return { where: and.length === 1 ? and[0]! : { and }, empty: false }
}
