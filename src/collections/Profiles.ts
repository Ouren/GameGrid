import type { CollectionConfig } from 'payload'
import { ValidationError } from 'payload'

import { assertViewLimits } from '../model/limits'
import { validatePreferences as normalizePreferences } from '../prefs/schema'

/**
 * Local profiles (backlog B2): a name, a colour, preferences and recent items for whoever is at
 * the keyboard. No passwords: a profile is a convenience, not a security boundary (the OS account
 * is). The current profile is remembered per machine in a cookie (src/profiles).
 */

export const MAX_RECENT_ITEMS = 50
const MAX_NAME = 60

const fail = (path: string, message: string) => new ValidationError({ collection: 'profiles', errors: [{ path, message }] })

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Most-recent-first list of { kind, id, at } entries; extra entries beyond the cap are dropped. */
export function normalizeRecentItems(input: unknown): Record<string, unknown>[] {
  if (input == null) return []
  if (!Array.isArray(input)) throw fail('recentItems', 'must be a list')
  for (const item of input) if (!isPlainObject(item)) throw fail('recentItems', 'each entry must be an object')
  return (input as Record<string, unknown>[]).slice(0, MAX_RECENT_ITEMS)
}

export const Profiles: CollectionConfig = {
  slug: 'profiles',
  admin: { useAsTitle: 'name' },
  access: { read: () => true, create: () => true, update: () => true, delete: () => true },
  hooks: {
    beforeValidate: [
      ({ data }) => {
        if (!data) return data
        if (typeof data.name === 'string') {
          data.name = data.name.trim()
          if (!data.name || data.name.length > MAX_NAME) throw fail('name', `must be 1 to ${MAX_NAME} characters`)
        }
        if ('preferences' in data) {
          // Limits first, on the raw input: over the limit is refused, never reset or dropped by the schema.
          assertViewLimits(data.preferences)
          // UX/UI's schema: throws on a non-object or >64 KB, otherwise returns the normalized document.
          try {
            data.preferences = normalizePreferences(data.preferences ?? {})
          } catch {
            throw fail('preferences', 'must be a JSON object under 64 KB')
          }
        }
        if ('recentItems' in data) data.recentItems = normalizeRecentItems(data.recentItems)
        return data
      },
    ],
    beforeDelete: [
      async ({ id, req }) => {
        const others = await req.payload.count({ collection: 'profiles', where: { id: { not_equals: id } }, req })
        if (others.totalDocs === 0) throw fail('id', 'the last profile cannot be deleted')
      },
    ],
  },
  fields: [
    { name: 'name', type: 'text', required: true, unique: true },
    {
      name: 'color',
      type: 'text',
      defaultValue: '#4c6ef5',
      validate: (v: unknown) => v == null || (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) || 'must be a #rrggbb colour',
    },
    { name: 'preferences', type: 'json', defaultValue: {} },
    { name: 'recentItems', type: 'json', defaultValue: [] },
  ],
}
