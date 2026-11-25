import type { CollectionConfig } from 'payload'

/** Append-only history of what the indexer did to a file record (moves keep links intact). */
export const FileEvents: CollectionConfig = {
  slug: 'file-events',
  admin: { defaultColumns: ['type', 'fromPath', 'toPath', 'at'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['fileRecordId', 'at'] }, { fields: ['sourceId', 'at'] }],
  fields: [
    { name: 'fileRecordId', type: 'text', required: true },
    { name: 'type', type: 'select', required: true, options: ['added', 'changed', 'moved', 'removed', 'restored'] },
    { name: 'fromPath', type: 'text' },
    { name: 'toPath', type: 'text' },
    { name: 'at', type: 'text', required: true },
    // For the history views. Rows written before these existed have only sourceId (backfilled).
    { name: 'sourceId', type: 'text' },
    // Size in bytes and content checksum, before and after the event. No 'after' for a removal.
    { name: 'prevSize', type: 'number' },
    { name: 'size', type: 'number' },
    { name: 'prevChecksum', type: 'text' },
    { name: 'checksum', type: 'text' },
  ],
}
