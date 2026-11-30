/**
 * Connected issue trackers (docs/contracts/tasks-t2.md §1): a project's connection, the local
 * mirror of the polled issues and pull requests, and the link from a task to one of them. REST can
 * only read these; src/tasks writes them through the local API. No token is ever stored here.
 * Deletes are explicit: src/tasks removes link and mirror rows before a task or a connection.
 */
import type { SQLiteSchemaHook } from '@payloadcms/db-sqlite'
import type { CollectionConfig } from 'payload'

import { WRITE_OPS } from '../github/writeOps'
import { BODY_MAX } from '../tasks/providers/github'

const readOnly = { read: () => true, create: () => false, update: () => false, delete: () => false }

export const TaskConnections: CollectionConfig = {
  slug: 'task-connections',
  admin: { defaultColumns: ['project', 'provider', 'state', 'lastPolledAt'] },
  access: readOnly,
  indexes: [{ fields: ['project', 'provider'], unique: true }],
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects', required: true },
    { name: 'provider', type: 'select', options: ['github'], required: true },
    /** The broker's id for the account. Never a token. */
    { name: 'accountId', type: 'text', required: true },
    /** The GitHub user id when connected. */
    { name: 'accountUserId', type: 'number' },
    /** [{ fullName: 'owner/name', repoId }], picked by the user. */
    { name: 'repos', type: 'json', defaultValue: [] },
    /** 'two-way' only after Set up two-way sync, and main's own grant (two-way design §1.2). Display state: main decides what may be written. */
    { name: 'mode', type: 'select', options: ['read', 'two-way'], defaultValue: 'read', required: true },
    { name: 'pollSec', type: 'number', defaultValue: 300, min: 60, required: true },
    /** [{ login, profile }]. Logins only, never emails. */
    { name: 'loginMap', type: 'json', defaultValue: [] },
    /** Per repo { etag, since, commentsEtag? }, owned by the provider. */
    { name: 'cursor', type: 'json', defaultValue: {} },
    { name: 'state', type: 'select', options: ['idle', 'polling', 'paused', 'needs-signin', 'error'], defaultValue: 'idle', required: true },
    { name: 'lastPolledAt', type: 'text' },
    /** An error kind only. */
    { name: 'lastError', type: 'text' },
  ],
}

export const RemoteItems: CollectionConfig = {
  slug: 'remote-items',
  admin: { useAsTitle: 'title', defaultColumns: ['repo', 'number', 'kind', 'state'] },
  access: readOnly,
  indexes: [
    { fields: ['connection', 'repo', 'number'], unique: true },
    { fields: ['connection', 'remoteId'], unique: true },
    { fields: ['connection', 'remoteUpdatedAt'] },
  ],
  fields: [
    { name: 'connection', type: 'relationship', relationTo: 'task-connections', required: true },
    /** The GraphQL node id. */
    { name: 'remoteId', type: 'text', required: true },
    { name: 'repo', type: 'text', required: true },
    { name: 'number', type: 'number', required: true },
    { name: 'kind', type: 'select', options: ['issue', 'pull'] },
    { name: 'state', type: 'select', options: ['open', 'closed'] },
    { name: 'stateReason', type: 'text' },
    { name: 'title', type: 'text' },
    /** UNTRUSTED text from GitHub, kept raw and capped by the writer. Never render it as it is. */
    // Payload's own limit for a textarea is 40,000 characters: a longer description failed the whole
    // page's save. The provider cuts at GitHub's limit and flags the row.
    { name: 'bodyMarkdown', type: 'textarea', maxLength: BODY_MAX },
    /**
     * bodyMarkdown as a safe note document (contract §6), made ONCE when the mirror row is written,
     * so views, links and retries never parse remote Markdown again (lead S2 review, blocker 8).
     */
    { name: 'bodyDoc', type: 'json' },
    /**
     * The body was longer than GitHub's 65,536 characters and is stored cut, or was stored by T2,
     * which cut at 64 KB of UTF-8 with no flag (the migration sets this on every T2 row). Two-way
     * sync never edits a body with this set; a full re-read clears it (two-way design §2.4).
     */
    { name: 'bodyTruncated', type: 'checkbox', defaultValue: false },
    { name: 'labels', type: 'json' },
    { name: 'assignees', type: 'json' },
    { name: 'milestone', type: 'text' },
    { name: 'url', type: 'text' },
    { name: 'remoteUpdatedAt', type: 'text' },
    { name: 'missing', type: 'checkbox', defaultValue: false },
    { name: 'lastSeenAt', type: 'text' },
  ],
}

export const TaskLinks: CollectionConfig = {
  slug: 'task-links',
  admin: { defaultColumns: ['task', 'remoteItem', 'syncState'] },
  access: readOnly,
  fields: [
    /** At most one link per task, and one task per remote item. */
    { name: 'task', type: 'relationship', relationTo: 'tasks', required: true, unique: true },
    { name: 'connection', type: 'relationship', relationTo: 'task-connections', required: true, index: true },
    { name: 'remoteItem', type: 'relationship', relationTo: 'remote-items', required: true, unique: true },
    /** The synced field values as last applied. */
    { name: 'base', type: 'json' },
    { name: 'syncState', type: 'select', options: ['linked', 'remote-missing', 'error'], defaultValue: 'linked', required: true },
    { name: 'linkedAt', type: 'text' },
    { name: 'lastSyncedAt', type: 'text' },
    { name: 'lastError', type: 'text' },
    /**
     * Where an 'error' came from: 'apply' (the task refused the mirror's values; retried from the
     * mirror with a back-off) or 'fetch' (reading the item failed; the next sync or reconcile reads it again).
     */
    { name: 'errorKind', type: 'select', options: ['apply', 'fetch'] },
    { name: 'lastErrorAt', type: 'text' },
    /** Apply failures in a row, for the retry back-off. */
    { name: 'errorCount', type: 'number', defaultValue: 0 },
  ],
}

/**
 * The sync state of each target of a link (two-way design §2.3, src/tasks/sync/fieldSync.ts): one
 * row per field, per label or login, and one for an issue not yet created. Written in the same
 * transaction as every save, send result, pass and choice that changes it.
 */
export const TaskSyncTargets: CollectionConfig = {
  slug: 'task-sync-targets',
  admin: { defaultColumns: ['link', 'target', 'state'] },
  access: readOnly,
  indexes: [{ fields: ['link', 'target'], unique: true }, { fields: ['state'] }],
  fields: [
    { name: 'link', type: 'relationship', relationTo: 'task-links', required: true },
    /** 'title', 'body', 'state', 'milestone', 'project:<fieldId>', 'labels:<name>', 'assignees:<login>' or 'create'. */
    { name: 'target', type: 'text', required: true },
    { name: 'state', type: 'select', options: ['clean', 'local-pending', 'conflict', 'choice-pending', 'kept'], defaultValue: 'clean', required: true },
    { name: 'reason', type: 'select', options: ['setup-differs', 'setup-fill', 'not-applied', 'kept-different', 'kept-local'] },
    /** The outbox sequence (row id) of the newest local edit for the target. */
    { name: 'editSeq', type: 'number' },
    /**
     * What both sides last agreed on, in full (a body as its complete raw Markdown), as { value }:
     * Payload reads a bare string in a json field as JSON text, so values are always wrapped.
     */
    { name: 'base', type: 'json' },
    /** GitHub's latest value as read, as { value }. */
    { name: 'mirror', type: 'json' },
    { name: 'since', type: 'text' },
  ],
}

/**
 * Changes waiting for GitHub (two-way design §5.2). The row id is the outbox sequence. The table is
 * `id integer PRIMARY KEY` without AUTOINCREMENT, so SQLite would reuse the highest id once that row
 * is gone (File IO's review): rows are never deleted by sync, and pruning (finished rows after 90
 * days) always keeps the newest row, so an id is never reused.
 * Nothing here is sent by the server: main sends, after its own checks and approvals (§7).
 */
export const TaskOutbox: CollectionConfig = {
  slug: 'task-outbox',
  admin: { defaultColumns: ['task', 'op', 'target', 'state'] },
  access: readOnly,
  indexes: [{ fields: ['link', 'target', 'state'] }, { fields: ['connection', 'state'] }],
  fields: [
    /**
     * Not required, and "set null" on delete (File IO's review): disconnecting keeps sent and unknown
     * rows for the activity view. Disconnect is refused while a row is sending or unknown (§2.7).
     */
    { name: 'connection', type: 'relationship', relationTo: 'task-connections' },
    { name: 'task', type: 'relationship', relationTo: 'tasks' },
    /** Empty for a create until it lands. */
    { name: 'link', type: 'relationship', relationTo: 'task-links' },
    /** The ordering target (as in task-sync-targets); empty for a comment. */
    { name: 'target', type: 'text', index: true },
    { name: 'op', type: 'select', options: [...WRITE_OPS], required: true },
    /** The request's arguments, validated with the same schema main uses (src/github/writeOps.ts). */
    { name: 'args', type: 'json', required: true },
    /** Main's approval id and the canonical envelope's hash (§7.2, §7.6). */
    { name: 'approval', type: 'json' },
    { name: 'base', type: 'json' },
    /** The outbox key: main refuses one it has seen. */
    { name: 'key', type: 'text', required: true, unique: true },
    {
      name: 'state',
      type: 'select',
      options: ['waiting', 'held', 'sending', 'sent', 'not-applied', 'failed', 'unknown', 'superseded', 'discarded', 'untracked'],
      defaultValue: 'waiting',
      required: true,
      index: true,
    },
    {
      name: 'holdReason',
      type: 'select',
      options: [
        'not-approved',
        'changed-since-approval',
        'needs-confirmation',
        'confirmation-cancelled',
        'paused',
        'account-changed',
        'signed-out',
        'missing',
        'moved',
        'project-fields-changed',
        'label-gone',
        'bulk-review',
        'waits-for-issue',
        'issue-not-created',
        'review-to-send',
      ],
    },
    { name: 'attempts', type: 'number', defaultValue: 0 },
    { name: 'nextAttemptAt', type: 'text' },
    /** A fixed kind, never GitHub's text. */
    { name: 'error', type: 'select', options: ['no-permission', 'not-approved-yet', 'locked', 'gone', 'rejected', 'rate-limited', 'network', 'moved', 'signed-out'] },
    /** What GitHub applied: the issue number, comment id, item id and the non-text values set. */
    { name: 'result', type: 'json' },
    { name: 'dependsOn', type: 'relationship', relationTo: 'task-outbox' },
    { name: 'sentAt', type: 'text' },
  ],
}

/** The part of Payload's not-yet-built tables that holds the foreign keys. */
type RawTables = Record<string, { columns: Record<string, { name: string; reference?: { table: string; onDelete: string } }> }>

/**
 * The foreign keys that cascade: [table, column, the table it points to]. They only ever remove
 * connection, mirror and link rows.
 */
export const TASK_SYNC_CASCADES = [
  ['task_connections', 'project_id', 'projects'],
  ['remote_items', 'connection_id', 'task_connections'],
  ['task_links', 'task_id', 'tasks'],
  ['task_links', 'connection_id', 'task_connections'],
  ['task_links', 'remote_item_id', 'remote_items'],
  // Two-way sync: a target means nothing without its link. Outbox rows cascade from nothing: their
  // connection, task, link and dependsOn are "set null", so finished rows outlive an unlink, a task
  // delete and a disconnect, for the activity view.
  ['task_sync_targets', 'link_id', 'task_links'],
] as const

/**
 * Payload makes every relationship "set null", which these NOT NULL columns cannot take. This says
 * "cascade" in the schema itself, so that it, the migration and the drizzle snapshot agree: the next
 * generated migration is the difference between the snapshot and this schema, and would otherwise
 * put "set null" back. Registered as a beforeSchemaInit hook in payload.config.ts. A key it cannot
 * find stops start-up: after a rename it must not quietly do nothing.
 */
export const taskSyncCascades: SQLiteSchemaHook = (args) => {
  // Payload passes the adapter to every schema hook, but its public type leaves it out.
  const { adapter, schema } = args as typeof args & { adapter?: { rawTables?: RawTables } }
  for (const [table, column, target] of TASK_SYNC_CASCADES) {
    const reference = Object.values(adapter?.rawTables?.[table]?.columns ?? {}).find((c) => c.name === column)?.reference
    if (reference?.table !== target) throw new Error(`taskSyncCascades: no foreign key ${table}.${column} -> ${target}`)
    reference.onDelete = 'cascade'
  }
  return schema
}

export const taskSyncCollections: CollectionConfig[] = [TaskConnections, RemoteItems, TaskLinks, TaskSyncTargets, TaskOutbox]
