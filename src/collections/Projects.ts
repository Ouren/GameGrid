import type { CollectionConfig } from 'payload'

/**
 * Minimal Project record for the step-1 round trip. The full data model is step 4.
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
  fields: [{ name: 'name', type: 'text', required: true }],
}
