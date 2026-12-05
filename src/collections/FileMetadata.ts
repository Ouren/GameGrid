import type { CollectionConfig } from 'payload'

/**
 * Output of the analyzers (docs/contracts/step-5-analysis.md §3): one row per file record and
 * analyzer. Written only by the analysis runner through the local API; REST can read.
 */
export const FileMetadata: CollectionConfig = {
  slug: 'file-metadata',
  admin: { useAsTitle: 'analyzer', defaultColumns: ['fileRecordId', 'analyzer', 'analyzerVersion', 'analyzedAt'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['fileRecordId', 'analyzer'], unique: true }],
  fields: [
    { name: 'fileRecordId', type: 'text', required: true, index: true },
    { name: 'analyzer', type: 'text', required: true, index: true },
    { name: 'analyzerVersion', type: 'number', required: true },
    { name: 'checksum', type: 'text', required: true },
    { name: 'data', type: 'json' },
    { name: 'thumbnailKey', type: 'text', index: true },
    { name: 'error', type: 'text' },
    { name: 'analyzedAt', type: 'date', required: true },
  ],
}
