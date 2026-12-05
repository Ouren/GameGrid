/**
 * Connected issue trackers (docs/contracts/tasks-t2.md §1): a project's connection, the local
 * mirror of the polled issues and pull requests, and the link from a task to one of them. REST can
 * only read these; src/tasks writes them through the local API. No token is ever stored here.
 * Deletes are explicit: src/tasks removes link and mirror rows before a task or a connection.
 */
import type { SQLiteSchemaHook } from '@payloadcms/db-sqlite'
import type { CollectionConfig } from 'payload'

import { MIRROR_BODY_MAX } from '../tasks/providers/tracker'

const TRACKER_KIND_RE = /^[a-z][a-z0-9-]{0,31}$/

const readOnly = { read: () => true, create: () => false, update: () => false, delete: () => false }

export const TaskConnections: CollectionConfig = {
  slug: 'task-connections',
  admin: { defaultColumns: ['project', 'provider', 'state', 'lastPolledAt'] },
  access: readOnly,
  indexes: [{ fields: ['project', 'provider'], unique: true }],
  fields: [
    { name: 'project', type: 'relationship', relationTo: 'projects', required: true },
    {
      name: 'provider',
      type: 'text',
      required: true,
      validate: (v: unknown) => (typeof v === 'string' && TRACKER_KIND_RE.test(v) ? true : 'Invalid tracker provider id'),
    },
    /** Optional base URL for self-hosted trackers (GitLab, Forgejo, Gitea, etc.). */
    { name: 'instanceUrl', type: 'text' },
    /** The broker's id for the account. Never a token. */
    { name: 'accountId', type: 'text', required: true },
    /** The remote user id when connected (number for GitHub/GitLab/Forgejo). */
    { name: 'accountUserId', type: 'number' },
    /** [{ fullName: 'owner/name', repoId }], picked by the user. */
    { name: 'repos', type: 'json', defaultValue: [] },
    /** Provider-specific configuration bag (field mappings, workflow rules, self-hosted metadata). */
    { name: 'providerConfig', type: 'json' },
    /** 'two-way' only after Set up two-way sync, and main's own grant (two-way design §1.2). Display state: main decides what may be written. */
    { name: 'mode', type: 'select', options: ['read', 'two-way'], defaultValue: 'read', required: true },
    { name: 'pollSec', type: 'number', defaultValue: 300, min: 60, required: true },
    /** [{ login, profile }]. Logins only, never emails. */
    { name: 'loginMap', type: 'json', defaultValue: [] },
    /**
     * Creates on GitHub started from this connection and not answered yet: [{ task, repo, at }]. Set
     * before main's window opens and cleared on its answer, so an app stopped mid-create leaves it, and
     * the next Create of that task warns "This issue may already exist" (design §3.4). On the
     * connection, not the task: it outlives the task being deleted or moved while the window is open.
     */
    { name: 'pendingCreates', type: 'json', defaultValue: [] },
    /**
     * Offline resend queue: linked tasks whose Send returned 'offline' and will be offered again
     * through main's confirmation window once the tracker is reachable ([{ task, at, expected }]).
     */
    { name: 'pendingSends', type: 'json', defaultValue: [] },
    /**
     * Issue Fields: `{ names: { stage, priority, startDate, dueDate, effort, asset }, defs: [{ id, name, type,
     * options }], readAt, error }`. `error`: why the last definitions read failed ({ kind, status?, needs?, at }). Names are which of the owner's fields each task field maps to (defaults Stage,
     * Priority, Start date, Due date, Effort, Asset); `defs` the owner's definitions as last read.
     */
    { name: 'issueFields', type: 'json' },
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
    /** Optional non-numeric display/lookup key (e.g. 'FAKE-7', 'PROJ-123') for trackers without integer numbers. */
    { name: 'remoteKey', type: 'text' },
    { name: 'kind', type: 'text' },
    { name: 'state', type: 'select', options: ['open', 'closed'] },
    { name: 'stateReason', type: 'text' },
    { name: 'title', type: 'text' },
    /** UNTRUSTED text from the tracker, kept raw and capped by the writer. Never render it as it is. */
    // Payload's own limit for a textarea is 40,000 characters: a longer description failed the whole
    // page's save. The provider cuts at MIRROR_BODY_MAX and flags the row.
    { name: 'bodyMarkdown', type: 'textarea', maxLength: MIRROR_BODY_MAX },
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
    /**
     * The issue's Issue Field values as the tracker returned them: `{ [fieldId]: { name, type, value } }`,
     * value text, a number, a date or an option name. Read for linked items only; null when not read.
     */
    { name: 'fieldValues', type: 'json' },
    /** The tracker's built-in status of the item, by name; null when it has none or it wasn't read. */
    { name: 'statusName', type: 'text' },
    /** That status's category, as the tracker names it (backlog, planned, started…). */
    { name: 'statusCategory', type: 'text' },
    { name: 'url', type: 'text' },
    { name: 'remoteUpdatedAt', type: 'text' },
    /** Cached live PR status (state/review/checks + updatedAt + etag) for conditional GETs. */
    { name: 'pullStateCache', type: 'json' },
    /** Read-only issue history events fetched from the tracker, capped at newest 200 per issue. Cleared on unlink. */
    { name: 'events', type: 'json' },
    /** ETag for conditional GET on the issue's events feed. */
    { name: 'eventsEtag', type: 'text' },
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

export const TaskLinkComments: CollectionConfig = {
  slug: 'task-link-comments',
  admin: { defaultColumns: ['link', 'note', 'remoteId', 'remoteAuthor', 'optIn'] },
  access: readOnly,
  indexes: [
    { fields: ['link', 'note'], unique: true },
    { fields: ['link', 'remoteId'], unique: true },
  ],
  fields: [
    /** Parent link; cascades on link delete (unlink preserves local notes). */
    { name: 'link', type: 'relationship', relationTo: 'task-links', required: true, index: true },
    /** Local note; SET NULL on note delete so deleteOnGithub survives until the next Send. */
    { name: 'note', type: 'relationship', relationTo: 'notes', index: true },
    /** Tracker's comment id (stringified numeric id for GitHub); null while waiting for first Send. */
    { name: 'remoteId', type: 'text' },
    /** Normalised Markdown key of the last agreed body between GameGrid and the tracker. */
    { name: 'agreedKey', type: 'text' },
    /** Cleaned tracker login of the remote comment's author. */
    { name: 'remoteAuthor', type: 'text' },
    { name: 'remoteCreatedAt', type: 'text' },
    { name: 'remoteUpdatedAt', type: 'text' },
    /** Raw remote Markdown body (capped at MIRROR_BODY_MAX) for pre-write expected checks and conflict views. */
    { name: 'remoteBodyMarkdown', type: 'textarea', maxLength: MIRROR_BODY_MAX },
    /** Parsed safe NoteDoc of the remote comment body (null if unmappable or empty). */
    { name: 'remoteBodyDoc', type: 'json' },
    /** True when the remote body exceeded MIRROR_BODY_MAX and was stored truncated (read-only). */
    { name: 'remoteBodyTruncated', type: 'checkbox', defaultValue: false },
    /** True when the remote body did not round-trip through the note allowlist (read-only plain text). */
    { name: 'remoteBodyUnmappable', type: 'checkbox', defaultValue: false },
    /** Explicit per-comment opt-in to sync this note to the tracker. Default false. */
    { name: 'optIn', type: 'checkbox', defaultValue: false },
    /** True when a single-comment GET answered 404 or 410 (note stays local, marked gone). */
    { name: 'goneOnRemote', type: 'checkbox', defaultValue: false },
    /** True when the user deleted the note locally and chose "Also delete on <tracker>" (sent on next Send). */
    { name: 'deleteOnGithub', type: 'checkbox', defaultValue: false },
    /** True when comment.create returned 'unknown' (never auto-resent). */
    { name: 'unsureCreate', type: 'checkbox', defaultValue: false },
  ],
}

/** The part of Payload's not-yet-built tables that holds the foreign keys. */
type RawTables = Record<string, { columns: Record<string, { name: string; reference?: { table: string; onDelete: string } }> }>

/**
 * The foreign keys that cascade: [table, column, the table it points to]. They only ever remove
 * connection, mirror and link rows (never tasks or notes).
 */
export const TASK_SYNC_CASCADES = [
  ['task_connections', 'project_id', 'projects'],
  ['remote_items', 'connection_id', 'task_connections'],
  ['task_links', 'task_id', 'tasks'],
  ['task_links', 'connection_id', 'task_connections'],
  ['task_links', 'remote_item_id', 'remote_items'],
  ['task_link_comments', 'link_id', 'task_links'],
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

export const taskSyncCollections: CollectionConfig[] = [TaskConnections, RemoteItems, TaskLinks, TaskLinkComments]
