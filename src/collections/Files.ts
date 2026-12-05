import type { CollectionConfig } from 'payload'

/**
 * Index of the files found under a folder source (docs/areas/file-io.md §6). Written only by the
 * indexer through the local API; REST and the admin UI can read, never write.
 */
export const Files: CollectionConfig = {
  slug: 'files',
  admin: { useAsTitle: 'relPath', defaultColumns: ['relPath', 'class', 'status', 'size'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [
    { fields: ['sourceId', 'identityKey'], unique: true },
    { fields: ['checksum'] },
    { fields: ['sourceId', 'fileId'] },
    { fields: ['sourceId', 'status'] },
    { fields: ['sourceId', 'status', 'class'] },
    { fields: ['status', 'class', 'ext'] },
  ],
  fields: [
    { name: 'sourceId', type: 'text', required: true },
    { name: 'relPath', type: 'text', required: true },
    { name: 'identityKey', type: 'text', required: true },
    { name: 'name', type: 'text', required: true },
    { name: 'ext', type: 'text' },
    { name: 'kind', type: 'select', required: true, options: ['file', 'link'], defaultValue: 'file' },
    { name: 'class', type: 'select', required: true, options: ['asset', 'engine-binary', 'code'] },
    { name: 'assetType', type: 'text', required: true },
    { name: 'size', type: 'number', required: true },
    { name: 'mtimeMs', type: 'number', required: true },
    { name: 'fileId', type: 'text' },
    { name: 'checksum', type: 'text' },
    { name: 'status', type: 'select', required: true, options: ['present', 'missing', 'offline', 'error'], defaultValue: 'present' },
    { name: 'firstSeenAt', type: 'text', required: true },
    { name: 'lastSeenAt', type: 'text', required: true },
    { name: 'lastHashedAt', type: 'text' },
    { name: 'errorCode', type: 'text' },
    // The naming check's verdict, copied here so that filters need not read each result's JSON
    // (the full result is the 'naming' row in file-metadata). Empty: no rule covers the file.
    // Written only by src/naming/pass.ts, in the same transaction as the result and its tag.
    { name: 'namingStatus', type: 'text', index: true },
    { name: 'namingSeverity', type: 'text', index: true },
  ],
}
