import type { CollectionConfig } from 'payload'

import { customFieldsHook } from '../model/customFields'

/**
 * A project: the top-level container for folder sources, assets and tasks (docs/context.md §4).
 * v1 is single-user with no login, so access is open; the server binds to 127.0.0.1 only.
 */
export const Projects: CollectionConfig = {
  slug: 'projects',
  admin: { useAsTitle: 'name' },
  access: {
    read: () => true,
    create: () => true,
    update: () => true,
    delete: () => true,
  },
  hooks: { beforeValidate: [customFieldsHook('projects')] },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'description', type: 'text' },
    { name: 'settings', type: 'json' },
    { name: 'customFields', type: 'json' },
  ],
}
