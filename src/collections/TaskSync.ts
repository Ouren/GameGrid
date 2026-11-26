/**
 * Connected issue trackers (docs/contracts/tasks-t2.md §1): a project's connection, the local
 * mirror of the polled issues and pull requests, and the link from a task to one of them. REST can
 * only read these; src/tasks writes them through the local API. No token is ever stored here.
 * Deletes are explicit: src/tasks removes link and mirror rows before a task or a connection.
 */
import type { CollectionConfig } from 'payload'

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
    { name: 'mode', type: 'select', options: ['read'], defaultValue: 'read', required: true },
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
    { name: 'bodyMarkdown', type: 'textarea' },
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
    /** At most one link per task. */
    { name: 'task', type: 'relationship', relationTo: 'tasks', required: true, unique: true },
    { name: 'connection', type: 'relationship', relationTo: 'task-connections', required: true, index: true },
    { name: 'remoteItem', type: 'relationship', relationTo: 'remote-items', required: true },
    /** The synced field values as last applied. */
    { name: 'base', type: 'json' },
    { name: 'syncState', type: 'select', options: ['linked', 'remote-missing', 'error'], defaultValue: 'linked', required: true },
    { name: 'linkedAt', type: 'text' },
    { name: 'lastSyncedAt', type: 'text' },
    { name: 'lastError', type: 'text' },
  ],
}

export const taskSyncCollections: CollectionConfig[] = [TaskConnections, RemoteItems, TaskLinks]
