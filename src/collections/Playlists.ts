/**
 * Review Queue Playlists collection (`playlists`): ordered manual lists of version IDs or dynamic
 * queries defined by `versionFilterSchema`.
 */
import type { CollectionConfig } from 'payload'
import { ValidationError } from 'payload'

export const MAX_PLAYLIST_NAME = 120
export const MAX_PLAYLIST_VERSIONS = 500

const open = { read: () => true, create: () => true, update: () => true, delete: () => true }

export const Playlists: CollectionConfig = {
  slug: 'playlists',
  admin: { useAsTitle: 'name', defaultColumns: ['name', 'kind', 'project', 'updatedAt'] },
  access: open,
  indexes: [{ fields: ['project'] }],
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc }) => {
        if (!data) return data
        const merged = { ...(originalDoc ?? {}), ...data }
        const name = typeof merged.name === 'string' ? merged.name.trim() : ''
        if (!name || name.length > MAX_PLAYLIST_NAME) {
          throw new ValidationError({
            collection: 'playlists',
            errors: [{ path: 'name', message: `Give the review queue a name (1–${MAX_PLAYLIST_NAME} chars).` }],
          })
        }
        data.name = name

        const kind = merged.kind ?? 'manual'
        if (kind !== 'manual' && kind !== 'dynamic') {
          throw new ValidationError({
            collection: 'playlists',
            errors: [{ path: 'kind', message: 'kind must be manual or dynamic' }],
          })
        }
        if ('versionIds' in data || kind === 'manual') {
          const rawIds = merged.versionIds
          if (rawIds !== undefined && rawIds !== null) {
            if (!Array.isArray(rawIds)) {
              throw new ValidationError({
                collection: 'playlists',
                errors: [{ path: 'versionIds', message: 'versionIds must be an array of version IDs' }],
              })
            }
            const clean = [...new Set(rawIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(
              0,
              MAX_PLAYLIST_VERSIONS,
            )
            data.versionIds = clean
          }
        }
        if ('filter' in data && merged.filter != null) {
          const { versionFilterSchema } = await import('../model/filterSchema')
          const parsed = versionFilterSchema.safeParse(merged.filter)
          if (!parsed.success) {
            throw new ValidationError({
              collection: 'playlists',
              errors: [{ path: 'filter', message: 'filter is not a valid version filter' }],
            })
          }
          data.filter = parsed.data
        }
        return data
      },
    ],
  },
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects', required: true },
    { name: 'name', type: 'text', required: true, maxLength: MAX_PLAYLIST_NAME },
    { name: 'description', type: 'text', maxLength: 1000 },
    { name: 'kind', type: 'select', options: ['manual', 'dynamic'], required: true, defaultValue: 'manual' },
    { name: 'versionIds', type: 'json' },
    { name: 'filter', type: 'json' },
    { name: 'createdBy', type: 'relationship', relationTo: 'profiles' },
  ],
}
