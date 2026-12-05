/**
 * What local task tracking adds beside `tasks` (docs/contracts/tasks-t1.md §1): a project's
 * milestones and labels, and the change log. The rules about them live in src/tasks.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { CollectionBeforeChangeHook, CollectionBeforeValidateHook, CollectionConfig, Field } from 'payload'
import { ValidationError } from 'payload'

import { labelHooks, milestoneHooks } from '../tasks/hooks'
import { taskSyncCollections } from './TaskSync'

const open = { read: () => true, create: () => true, update: () => true, delete: () => true }

/** Two names are the same when they differ only in case, surrounding space or Unicode form. */
export const nameKeyOf = (name: string): string => name.trim().normalize('NFC').toLowerCase()

/**
 * Keeps the hidden key column in step with the name, whatever the request says about it. A unique
 * index on (project, key) then makes names unique per project regardless of case: SQLite's own
 * comparison ignores case for ASCII letters only.
 */
const keyHook =
  (from: 'name' | 'title', to: 'nameKey' | 'titleKey'): CollectionBeforeValidateHook =>
  ({ data, originalDoc }) => {
    if (!data) return data
    const value = (data[from] ?? originalDoc?.[from]) as unknown
    if (typeof value === 'string') {
      if (typeof data[from] === 'string') data[from] = data[from].trim()
      data[to] = nameKeyOf(value)
    }
    return data
  }

/** Derived on every save, so anything a request sends for it is overwritten. */
const keyField = (name: 'nameKey' | 'titleKey'): Field => ({ name, type: 'text', required: true, admin: { hidden: true } })

const text = (max: number) => (v: unknown) =>
  (typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= max) || `must be 1 to ${max} characters`

/** A calendar day as text, YYYY-MM-DD. Never a timestamp: those move a day across time zones. */
export const isDay = (v: unknown): boolean => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const t = Date.parse(`${v}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v
}
export const optionalDay = (v: unknown) => v === null || v === undefined || v === '' || isDay(v) || 'must be a real date, YYYY-MM-DD'

/** The row of the `counters` table that numbers tasks. */
export const TASK_REF_COUNTER = 'task-ref'

type Db = { all<T>(query: unknown): Promise<T[]> }

/**
 * A task's `ref` is its lasting number (GGT-<ref>, and what the change log records). The row id
 * will not do: SQLite gives a deleted newest row's id to the next one, which would then inherit its
 * history. The counter only goes up, and it is raised in the transaction that creates the task: a
 * create that fails gives its number back, and since writes run one at a time (the single writer),
 * two creates never get the same one.
 */
export const assignTaskRef: CollectionBeforeChangeHook = async ({ data, operation, originalDoc, req }) => {
  if (operation !== 'create') {
    // Never changed, whatever the caller sends.
    if ('ref' in data) data.ref = originalDoc?.ref
    return data
  }
  const adapter = req.payload.db as unknown as { drizzle: Db; sessions: Record<string, { db: Db }> }
  const transaction = await req.transactionID
  const db = transaction ? adapter.sessions[String(transaction)].db : adapter.drizzle
  const [row] = await db.all<{ value: number }>(
    sql`INSERT INTO counters (name, value) VALUES (${TASK_REF_COUNTER}, 1) ON CONFLICT (name) DO UPDATE SET value = value + 1 RETURNING value`,
  )
  data.ref = Number(row.value)
  return data
}

export const Milestones: CollectionConfig = {
  slug: 'milestones',
  admin: { useAsTitle: 'title', defaultColumns: ['project', 'title', 'dueOn', 'state'] },
  access: open,
  indexes: [{ fields: ['project', 'titleKey'], unique: true }],
  // The key hook runs last, so what is stored always follows the one rule above.
  hooks: { ...milestoneHooks, beforeValidate: [...milestoneHooks.beforeValidate, keyHook('title', 'titleKey')] },
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects', required: true },
    { name: 'title', type: 'text', required: true, validate: text(120) },
    keyField('titleKey'),
    { name: 'dueOn', type: 'text', validate: optionalDay },
    { name: 'state', type: 'select', options: ['open', 'closed'], defaultValue: 'open', required: true },
    { name: 'description', type: 'textarea' },
    // The tracker's milestones it is (src/tasks/sync/milestoneEntries.ts). Only the server writes it.
    { name: 'remote', type: 'json', admin: { hidden: true }, access: { create: () => false, update: () => false } },
  ],
}

export const TaskLabels: CollectionConfig = {
  slug: 'task-labels',
  admin: { useAsTitle: 'name', defaultColumns: ['project', 'name', 'color'] },
  access: open,
  indexes: [{ fields: ['project', 'nameKey'], unique: true }],
  hooks: { ...labelHooks, beforeValidate: [...labelHooks.beforeValidate, keyHook('name', 'nameKey')] },
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects', required: true },
    { name: 'name', type: 'text', required: true, validate: text(50) },
    keyField('nameKey'),
    {
      name: 'color',
      type: 'text',
      required: true,
      defaultValue: '#868e96',
      validate: (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) || 'must be a #rrggbb colour',
    },
  ],
}

const refuseRewrite = (): never => {
  throw new ValidationError({ collection: 'task-events', errors: [{ path: 'id', message: 'The change log cannot be changed or removed.' }] })
}

/**
 * The change log: append only. REST can only read it. The access rules do not bind the local API,
 * so hooks refuse every update and delete there too. `task` is a plain number, not a relationship:
 * the log outlives its task. Written by src/tasks.
 */
export const TaskEvents: CollectionConfig = {
  slug: 'task-events',
  admin: { defaultColumns: ['task', 'field', 'at'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['task', 'at'] }],
  hooks: {
    beforeChange: [({ data, operation }) => (operation === 'update' ? refuseRewrite() : data)],
    beforeDelete: [refuseRewrite],
  },
  fields: [
    { name: 'task', type: 'number', required: true },
    /** The title at the time, so that the log still reads after the task is gone. */
    { name: 'taskTitle', type: 'text' },
    { name: 'at', type: 'text', required: true },
    { name: 'profile', type: 'relationship', relationTo: 'profiles' },
    /** The changed field, or 'create' / 'delete' for the task itself. `task` above is its ref. */
    { name: 'field', type: 'text', required: true },
    // Any value: a status is a bare string, which the default JSON check refuses. Only the server writes.
    { name: 'from', type: 'json', validate: () => true },
    { name: 'to', type: 'json', validate: () => true },
    /**
     * Where the change came from: 'local', 'sent' (recovery copy of a replaced remote value), or a
     * tracker provider id ('github', 'gitlab', 'forgejo', 'gitea', ...). A synced change has no profile.
     */
    {
      name: 'source',
      type: 'text',
      defaultValue: 'local',
      validate: (v: unknown) => (v === undefined || v === null || (typeof v === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(v)) ? true : 'Invalid event source'),
    },
  ],
}

export const taskCollections: CollectionConfig[] = [Milestones, TaskLabels, TaskEvents, ...taskSyncCollections]
