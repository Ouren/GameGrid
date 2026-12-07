/**
 * Review history and published outputs (docs/contracts/review-filters-views-publishes.md §1, §4).
 * Both are read-only over REST and written only through src/model/review.ts and publish.ts, so
 * the history can never disagree with the status it explains.
 */
import type { CollectionConfig } from 'payload'
import { ValidationError } from 'payload'

import { Playlists } from './Playlists'

export const REVIEW_STATUSES = ['pending', 'needs-changes', 'approved'] as const
export type ReviewStatus = (typeof REVIEW_STATUSES)[number]
export const MAX_NOTE_LENGTH = 4000

const readOnly = { read: () => true, create: () => false, update: () => false, delete: () => false }

/** Append-only: one row per status change (or per new note on the same status). */
export const VersionReviews: CollectionConfig = {
  slug: 'version-reviews',
  admin: { defaultColumns: ['version', 'status', 'at'] },
  access: readOnly,
  indexes: [{ fields: ['version', 'at'] }],
  hooks: {
    beforeChange: [
      ({ operation, data }) => {
        if (operation !== 'create') throw new ValidationError({ collection: 'version-reviews', errors: [{ path: 'id', message: 'review history is append-only' }] })
        return data
      },
    ],
    beforeDelete: [
      () => {
        throw new ValidationError({ collection: 'version-reviews', errors: [{ path: 'id', message: 'review history is never deleted' }] })
      },
    ],
  },
  fields: [
    { name: 'version', type: 'relationship', relationTo: 'versions', required: true },
    { name: 'status', type: 'select', options: [...REVIEW_STATUSES], required: true },
    { name: 'note', type: 'text', maxLength: MAX_NOTE_LENGTH },
    { name: 'profile', type: 'relationship', relationTo: 'profiles' },
    { name: 'at', type: 'date', required: true },
  ],
}

/** What was published, when, by whom, and which earlier publish it replaced. Never deleted. */
export const Publishes: CollectionConfig = {
  slug: 'publishes',
  admin: { defaultColumns: ['version', 'file', 'status', 'publishedAt'] },
  access: readOnly,
  indexes: [{ fields: ['file', 'status'] }, { fields: ['version', 'status'] }],
  hooks: {
    beforeDelete: [
      () => {
        throw new ValidationError({ collection: 'publishes', errors: [{ path: 'id', message: 'publish records are never deleted' }] })
      },
    ],
  },
  fields: [
    { name: 'version', type: 'relationship', relationTo: 'versions', required: true },
    { name: 'file', type: 'relationship', relationTo: 'files', required: true },
    { name: 'note', type: 'text', maxLength: MAX_NOTE_LENGTH },
    { name: 'profile', type: 'relationship', relationTo: 'profiles' },
    { name: 'publishedAt', type: 'date', required: true },
    /** The file's checksum when it was published: what "changed since publish" compares against. */
    { name: 'checksumAtPublish', type: 'text', required: true },
    { name: 'supersedes', type: 'relationship', relationTo: 'publishes' },
    { name: 'status', type: 'select', options: ['current', 'superseded'], required: true, defaultValue: 'current' },
  ],
}

export const reviewCollections: CollectionConfig[] = [VersionReviews, Publishes, Playlists]
