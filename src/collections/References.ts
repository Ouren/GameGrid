import type { CollectionConfig } from 'payload'

/**
 * Engine-neutral references between files (docs/architecture/references.md): "this file refers to that
 * file, of this kind". An analyzer reports strings (a path, a key); src/model/references.ts stores and
 * resolves them. Nothing here names an engine. Written only through the local API; REST can read.
 */
export const FileReferences: CollectionConfig = {
  slug: 'file-references',
  admin: { useAsTitle: 'kind', defaultColumns: ['sourceFileId', 'analyzer', 'kind', 'targetFileId'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['sourceFileId', 'analyzer'] }],
  fields: [
    { name: 'sourceFileId', type: 'text', required: true, index: true },
    { name: 'analyzer', type: 'text', required: true },
    { name: 'kind', type: 'text', required: true },
    // Order inside the source file, for a stable display.
    { name: 'ordinal', type: 'number' },
    // Null while unresolved.
    { name: 'targetFileId', type: 'text', index: true },
    // As the analyzer wrote it after its own normalisation (forward slashes, no leading slash, no "..").
    { name: 'targetPath', type: 'text', index: true },
    // A stable id such as an engine uid.
    { name: 'targetKey', type: 'text', index: true },
    { name: 'via', type: 'select', options: ['path', 'case', 'key'] },
    // A key matched several files and the nearest was chosen.
    { name: 'ambiguous', type: 'checkbox', defaultValue: false },
  ],
}

/**
 * Keys a file declares: "the file identified by this key is that one" (an engine uid, say). `writerFileId`
 * is the file whose analysis wrote the row; `ownerFileId` is the file the key identifies (the writer
 * itself, or the file named by `ownerPath`). Not unique on key: copied packs repeat keys.
 */
export const FileKeys: CollectionConfig = {
  slug: 'file-keys',
  admin: { useAsTitle: 'key', defaultColumns: ['writerFileId', 'analyzer', 'key', 'ownerFileId'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['writerFileId', 'analyzer'] }],
  fields: [
    { name: 'writerFileId', type: 'text', required: true, index: true },
    { name: 'analyzer', type: 'text', required: true },
    { name: 'key', type: 'text', required: true, index: true },
    // Null until resolved.
    { name: 'ownerFileId', type: 'text', index: true },
    // Absent: the writer file is the owner.
    { name: 'ownerPath', type: 'text', index: true },
  ],
}
