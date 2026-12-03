import type { CollectionConfig } from 'payload'

/**
 * What the user decided about a clip file for a model (docs: animation libraries): "use these" or "not
 * these". One row per model file and clip file. It keeps the clip file's last name and path so a file that
 * went missing can still be named. Written only by the clip-matches route through the local API; REST can
 * read. Nothing here is written into the user's folders.
 */
export const ClipLinks: CollectionConfig = {
  slug: 'clip-links',
  admin: { useAsTitle: 'clipFileName', defaultColumns: ['modelId', 'clipFileId', 'state'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['modelId', 'clipFileId'], unique: true }],
  fields: [
    { name: 'modelId', type: 'text', required: true, index: true },
    { name: 'clipFileId', type: 'text', required: true },
    { name: 'state', type: 'select', required: true, options: ['use', 'reject'] },
    { name: 'clipFileName', type: 'text' },
    { name: 'clipFilePath', type: 'text' },
  ],
}
