/**
 * The v1 data model (docs/context.md §4). v1 is single-user and the server binds to 127.0.0.1,
 * so user-editable collections allow create/update/delete over REST. `tag-assignments` holds
 * derived values and is written only by src/model/tags.ts.
 */
import type { CollectionBeforeDeleteHook, CollectionBeforeValidateHook, CollectionConfig, Field } from 'payload'
import { ValidationError } from 'payload'

// The limits are enforced, with clearer messages, by src/tasks; maxRows here is the backstop.
import { TASK_LIMITS } from '../tasks/constants'
import { taskHooks } from '../tasks/hooks'
import { assignTaskRef, optionalDay } from './TaskCollections'
import { normalizeTagName, targetKeyOf } from '../model/tags'
import type { TagTarget } from '../model/tags'

const lazyCustomFields =
  (collection: 'assets' | 'versions' | 'tasks'): CollectionBeforeValidateHook =>
  async (args) => {
    const { customFieldsHook } = await import('../model/customFields')
    return customFieldsHook(collection)(args)
  }

const lazyFieldDefinitionHook: CollectionBeforeValidateHook = async (args) => {
  const { fieldDefinitionHook } = await import('../model/customFields')
  return fieldDefinitionHook(args)
}

const lazyDefaultSourceProject: CollectionBeforeValidateHook = async (args) => {
  const { defaultSourceProject } = await import('../model/folderSources')
  return defaultSourceProject(args)
}

const lazyNotesBeforeValidate: CollectionBeforeValidateHook = async (args) => {
  const { notesBeforeValidate } = await import('../model/notes')
  return notesBeforeValidate(args)
}

const lazyNotesBeforeDelete: CollectionBeforeDeleteHook = async (args) => {
  const { notesBeforeDelete } = await import('../model/notes')
  return notesBeforeDelete(args)
}

const open = { read: () => true, create: () => true, update: () => true, delete: () => true }
const readOnly = { read: () => true, create: () => false, update: () => false, delete: () => false }

const fail = (collection: string, path: string, message: string) => new ValidationError({ collection, errors: [{ path, message }] })

const customFields: Field = { name: 'customFields', type: 'json' }
const idOf = (v: unknown): string | number | undefined =>
  v && typeof v === 'object' ? (v as { id?: string | number }).id : ((v as string | number | undefined) ?? undefined)

/** Keeps the plain-text targetKey in step with the polymorphic target (for unique indexes and queries). */
const targetKeyHook: CollectionBeforeValidateHook = ({ data, originalDoc }) => {
  const target = (data?.target ?? originalDoc?.target) as { relationTo?: TagTarget['relationTo']; value?: unknown } | undefined
  const value = idOf(target?.value)
  if (data && target?.relationTo && value !== undefined) data.targetKey = targetKeyOf({ relationTo: target.relationTo, value })
  return data
}
const targetKeyField: Field = { name: 'targetKey', type: 'text', required: true, admin: { readOnly: true } }

export const FolderSources: CollectionConfig = {
  slug: 'folder-sources',
  admin: { useAsTitle: 'name' },
  access: open,
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc }) => {
        const m = { ...(originalDoc ?? {}), ...(data ?? {}) }
        const [{ ignoreSchema, mappingsSchema }, { APP_DATA_MESSAGE, currentOs, rootHoldsAppData }] = await Promise.all([
          import('../model/folderSources'),
          import('../storage'),
        ])
        const maps = mappingsSchema.safeParse(m.mappings)
        if (!maps.success) throw fail('folder-sources', 'mappings', maps.error.issues.map((i) => i.message).join('; '))
        const ig = ignoreSchema.safeParse(m.ignore ?? [])
        if (!ig.success) throw fail('folder-sources', 'ignore', 'must be a list of text patterns')
        // A folder that is, or sits inside, GameGrid's own data would index the app's database and loop.
        // (A folder that merely CONTAINS it is fine: the indexer leaves the app's data out.)
        const mine = maps.data[currentOs()]
        if (mine && (await rootHoldsAppData(mine))) throw fail('folder-sources', 'mappings', APP_DATA_MESSAGE)
        return data
      },
      lazyDefaultSourceProject,
    ],
  },
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects' }, // optional: a source can exist before it is filed under a project
    { name: 'name', type: 'text', required: true },
    { name: 'mappings', type: 'json', required: true },
    { name: 'caseSensitive', type: 'select', options: ['auto', 'true', 'false'], defaultValue: 'auto', required: true },
    { name: 'ignore', type: 'json', defaultValue: [] },
    { name: 'gitignore', type: 'checkbox', defaultValue: false },
  ],
}

export const Assets: CollectionConfig = {
  slug: 'assets',
  admin: { useAsTitle: 'name' },
  access: open,
  hooks: { beforeValidate: [lazyCustomFields('assets')] },
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects', required: true },
    { name: 'name', type: 'text', required: true },
    {
      name: 'assetType',
      type: 'select',
      options: ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other'],
      defaultValue: 'other',
      required: true,
    },
    { name: 'status', type: 'select', options: ['todo', 'in-progress', 'review', 'approved', 'final'], defaultValue: 'todo', required: true },
    { name: 'files', type: 'relationship', relationTo: 'files', hasMany: true },
    /** The highest version number this asset has ever had. A number is never given out twice, even after the newest version is deleted. */
    { name: 'lastVersionNumber', type: 'number', defaultValue: 0, admin: { hidden: true, readOnly: true }, access: { create: () => false, update: () => false } },
    customFields,
  ],
}

export const Versions: CollectionConfig = {
  slug: 'versions',
  admin: { useAsTitle: 'description', defaultColumns: ['asset', 'number', 'description'] },
  access: open,
  indexes: [{ fields: ['asset', 'number'], unique: true }],
  hooks: {
    beforeValidate: [
      async ({ data, operation, originalDoc, req }) => {
        if (!data) return data
        if (operation === 'create') {
          // Numbers count up per asset, starting at 1. A number sent by the client is ignored.
          const asset = idOf(data.asset)
          if (asset !== undefined) {
            const last = await req.payload.find({
              collection: 'versions',
              where: { asset: { equals: asset } },
              sort: '-number',
              limit: 1,
              depth: 0,
              req,
            })
            const asset_ = await req.payload.findByID({ collection: 'assets', id: asset, depth: 0, select: { lastVersionNumber: true }, req }).catch(() => null)
            // Never reuse a number: the asset remembers the highest it has given out, and a version deleted since still counts.
            data.number = Math.max(last.docs[0]?.number ?? 0, asset_?.lastVersionNumber ?? 0) + 1
            await req.payload.update({ collection: 'assets', id: asset, data: { lastVersionNumber: data.number }, depth: 0, req })
          }
        } else if (originalDoc) {
          data.number = originalDoc.number // never renumbered
        }
        return data
      },
      lazyCustomFields('versions'),
    ],
  },
  fields: [
    { name: 'asset', type: 'relationship', relationTo: 'assets', required: true },
    {
      name: 'number',
      type: 'number',
      admin: { readOnly: true },
      validate: (v: unknown) => (Number.isInteger(v) && (v as number) >= 1) || 'must be a whole number from 1',
    },
    { name: 'files', type: 'relationship', relationTo: 'files', hasMany: true },
    { name: 'thumbnail', type: 'relationship', relationTo: 'files' },
    { name: 'description', type: 'text' },
    {
      name: 'step',
      type: 'text',
      index: true,
      validate: (v: unknown) =>
        v === null ||
        v === undefined ||
        v === '' ||
        (typeof v === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(v)) ||
        'invalid step key',
    },
    {
      name: 'reviewStatus',
      type: 'select',
      options: ['pending', 'needs-changes', 'approved'],
      defaultValue: 'pending',
      required: true,
      // Changed only through setReviewStatus (src/model/review.ts), which also writes the history.
      access: { create: () => false, update: () => false },
    },
    customFields,
  ],
}

export const Tasks: CollectionConfig = {
  slug: 'tasks',
  admin: { useAsTitle: 'title' },
  access: open,
  // The default sort, the list's filters, and the date views. (Assignees, labels and files share
  // tasks_rels; its composite index for "my tasks" is written by hand in the migration.)
  indexes: [{ fields: ['project', 'status'] }, { fields: ['project', 'dueDate'] }, { fields: ['project', 'updatedAt'] }],
  // The task rules, the change log and the tombstoning of comments are src/tasks'.
  hooks: { ...taskHooks, beforeValidate: [...taskHooks.beforeValidate, lazyCustomFields('tasks')], beforeChange: [assignTaskRef] },
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects', required: true },
    // The task's lasting number (GGT-<ref>), assigned on create and never reused. Required of every
    // row, but not NOT NULL in the database: adding that would rebuild the table.
    {
      name: 'ref',
      type: 'number',
      unique: true,
      admin: { readOnly: true },
      access: { create: () => false, update: () => false },
      validate: (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 1) || 'is assigned by the app',
    },
    // 1-256 characters, checked by src/tasks only when the title changes: an older, longer title
    // must not stop a status change.
    { name: 'title', type: 'text', required: true },
    /** Rich text. Only src/tasks validates it (the note body allowlist). */
    { name: 'description', type: 'json' },
    // The description's words, for the text filter. Derived by src/tasks on every save; a request
    // cannot set it.
    { name: 'descriptionText', type: 'textarea', admin: { hidden: true }, access: { create: () => false, update: () => false } },
    // Free text from before assignees existed. Read-only from now on.
    { name: 'owner', type: 'text', label: 'Owner (text)', admin: { readOnly: true }, access: { create: () => false, update: () => false } },
    // 'cancelled': closed without being done (a linked issue closed as not planned).
    { name: 'status', type: 'select', options: ['backlog', 'todo', 'in-progress', 'in-review', 'blocked', 'done', 'cancelled'], defaultValue: 'todo', required: true },
    { name: 'priority', type: 'select', options: ['none', 'low', 'medium', 'high', 'urgent'], defaultValue: 'none', required: true },
    /** A calendar day, YYYY-MM-DD. */
    { name: 'dueDate', type: 'text', validate: optionalDay },
    /** When work begins: a calendar day, YYYY-MM-DD. */
    { name: 'startDate', type: 'text', validate: optionalDay },
    /** Relative effort, a short word (a linked issue's Effort field option, when there is one). */
    { name: 'effort', type: 'text', validate: (v: unknown) => v === null || v === undefined || v === '' || (typeof v === 'string' && v.trim().length <= 100 && !/[\r\n]/.test(v)) || 'must be one line of at most 100 characters' },
    { name: 'assignees', type: 'relationship', relationTo: 'profiles', hasMany: true, maxRows: TASK_LIMITS.assignees },
    { name: 'labels', type: 'relationship', relationTo: 'task-labels', hasMany: true, maxRows: TASK_LIMITS.labels },
    { name: 'milestone', type: 'relationship', relationTo: 'milestones', index: true },
    { name: 'files', type: 'relationship', relationTo: 'files', hasMany: true, maxRows: TASK_LIMITS.files },
    { name: 'asset', type: 'relationship', relationTo: 'assets' },
    { name: 'version', type: 'relationship', relationTo: 'versions' },
    {
      name: 'step',
      type: 'text',
      index: true,
      validate: (v: unknown) =>
        v === null ||
        v === undefined ||
        v === '' ||
        (typeof v === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(v)) ||
        'invalid step key',
    },
    { name: 'blockedBy', type: 'relationship', relationTo: 'tasks', hasMany: true, maxRows: 20 },
    customFields,
  ],
}

const isDoc = (v: unknown) =>
  (!!v && typeof v === 'object' && !Array.isArray(v) && (v as { type?: unknown }).type === 'doc') ||
  'must be a rich-text document ({ "type": "doc", ... })'

export const Notes: CollectionConfig = {
  slug: 'notes',
  access: open,
  // The rules (body validation, author, tombstones, replies) live in src/model/notes.ts.
  hooks: { beforeValidate: [lazyNotesBeforeValidate], beforeDelete: [lazyNotesBeforeDelete] },
  fields: [
    { name: 'body', type: 'json', required: true, validate: isDoc },
    { name: 'annotation', type: 'json' },
    { name: 'parent', type: 'relationship', relationTo: 'notes' },
    { name: 'target', type: 'relationship', relationTo: ['assets', 'versions', 'tasks'] },
    /** The author. Set when the note is created and never changed afterwards. */
    { name: 'profile', type: 'relationship', relationTo: 'profiles', admin: { readOnly: true } },
    /** A tombstone: the body is blanked and the replies stay in the thread. Cannot be undone. */
    { name: 'deleted', type: 'checkbox', defaultValue: false },
  ],
}

export const FieldDefinitions: CollectionConfig = {
  slug: 'field-definitions',
  admin: { useAsTitle: 'label', defaultColumns: ['entity', 'key', 'label', 'type'] },
  access: open,
  indexes: [{ fields: ['entity', 'key'], unique: true }],
  hooks: { beforeValidate: [lazyFieldDefinitionHook] },
  fields: [
    { name: 'entity', type: 'select', options: ['projects', 'assets', 'versions', 'tasks'], required: true },
    { name: 'key', type: 'text', required: true },
    { name: 'label', type: 'text', required: true },
    { name: 'type', type: 'select', options: ['text', 'number', 'boolean', 'select', 'date', 'url'], required: true },
    { name: 'options', type: 'json' },
    { name: 'required', type: 'checkbox', defaultValue: false },
    /**
     * Position in the forms for this entity: 0, 1, 2 ... A new definition is put after the last one
     * (the hook sets it); rows that predate the field got their id. Ties fall back to creation order.
     */
    { name: 'order', type: 'number', min: 0 },
  ],
}

export const Tags: CollectionConfig = {
  slug: 'tags',
  admin: { useAsTitle: 'name' },
  access: open,
  hooks: {
    beforeValidate: [
      ({ data }) => {
        if (data && typeof data.name === 'string') data.name = normalizeTagName(data.name)
        return data
      },
    ],
  },
  fields: [
    { name: 'name', type: 'text', required: true, unique: true },
    { name: 'scope', type: 'select', options: ['global', 'project'], defaultValue: 'global', required: true },
    { name: 'project', type: 'relationship', relationTo: 'projects' },
  ],
}

const targetField: Field = { name: 'target', type: 'relationship', relationTo: ['assets', 'versions', 'files'], required: true }

export const TagAssignments: CollectionConfig = {
  slug: 'tag-assignments',
  access: readOnly,
  indexes: [{ fields: ['tag', 'targetKey', 'analyzer'], unique: true }, { fields: ['targetKey'] }],
  hooks: { beforeValidate: [targetKeyHook] },
  fields: [
    { name: 'tag', type: 'relationship', relationTo: 'tags', required: true },
    targetField,
    targetKeyField,
    { name: 'analyzer', type: 'text', required: true },
    { name: 'analyzedAt', type: 'date', required: true },
  ],
}

export const TagOverrides: CollectionConfig = {
  slug: 'tag-overrides',
  access: open,
  indexes: [{ fields: ['tag', 'targetKey'], unique: true }, { fields: ['targetKey'] }],
  hooks: { beforeValidate: [targetKeyHook] },
  fields: [
    { name: 'tag', type: 'relationship', relationTo: 'tags', required: true },
    targetField,
    targetKeyField,
    { name: 'action', type: 'select', options: ['add', 'remove'], required: true },
    { name: 'reason', type: 'text' },
    { name: 'at', type: 'date' },
  ],
}

export const modelCollections: CollectionConfig[] = [
  FolderSources,
  Assets,
  Versions,
  Tasks,
  Notes,
  FieldDefinitions,
  Tags,
  TagAssignments,
  TagOverrides,
]
