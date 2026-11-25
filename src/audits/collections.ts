/**
 * Audit runs and waivers (docs/contracts/naming-and-audits.md §6). Both are written only through
 * the local API by src/audits; REST can read, never write.
 */
import type { CollectionConfig } from 'payload'

const readOnly = { read: () => true, create: () => false, update: () => false, delete: () => false }

export const AuditRuns: CollectionConfig = {
  slug: 'audit-runs',
  admin: { defaultColumns: ['auditId', 'project', 'status', 'startedAt'] },
  access: readOnly,
  // The second index answers "which runs are there" on its own: reading even one small column from
  // the rows themselves, which hold megabytes of findings, blocked for over 100 ms.
  indexes: [{ fields: ['project', 'auditId', 'startedAt'] }, { fields: ['project', 'auditId', 'status'] }],
  fields: [
    { name: 'auditId', type: 'text', required: true },
    /** The project's id, as text. */
    { name: 'project', type: 'text', required: true },
    { name: 'params', type: 'json' },
    { name: 'startedAt', type: 'text', required: true },
    { name: 'finishedAt', type: 'text' },
    { name: 'status', type: 'select', required: true, options: ['queued', 'running', 'done', 'failed', 'cancelled'] },
    { name: 'counts', type: 'json' },
    { name: 'findings', type: 'json' },
    /** Findings of the previous run that this one no longer has. */
    { name: 'fixed', type: 'json' },
    /** One key per finding, including those over the cap, so the next comparison is complete. */
    { name: 'keys', type: 'json' },
    { name: 'truncated', type: 'checkbox', defaultValue: false },
    { name: 'error', type: 'text' },
    /** Set when the project's folders changed after this run: its findings may be out of date. */
    { name: 'stale', type: 'checkbox', defaultValue: false },
  ],
}

/**
 * A run's lists (findings, fixed, keys), a slice per row. In the run's own row they made one commit
 * of megabytes, which stalled the server, and every later update of the run rewrote them all.
 * (The columns of those names on audit-runs are only read, for runs saved before this.)
 */
export const AuditRunChunks: CollectionConfig = {
  slug: 'audit-run-chunks',
  access: readOnly,
  indexes: [{ fields: ['runId', 'kind', 'seq'], unique: true }],
  fields: [
    { name: 'runId', type: 'number', required: true },
    { name: 'kind', type: 'text', required: true },
    { name: 'seq', type: 'number', required: true },
    { name: 'items', type: 'json', required: true },
  ],
}

export const AuditWaivers: CollectionConfig = {
  slug: 'audit-waivers',
  admin: { defaultColumns: ['auditId', 'code', 'fileId', 'reason'] },
  access: readOnly,
  indexes: [{ fields: ['auditId', 'code', 'fileId'], unique: true }],
  fields: [
    { name: 'auditId', type: 'text', required: true },
    { name: 'code', type: 'text', required: true },
    { name: 'fileId', type: 'text', required: true },
    /** The file's content when it was waived. A different value brings the finding back. */
    { name: 'checksum', type: 'text', required: true },
    { name: 'reason', type: 'text', required: true, maxLength: 200 },
    { name: 'at', type: 'text', required: true },
  ],
}

export const auditCollections: CollectionConfig[] = [AuditRuns, AuditRunChunks, AuditWaivers]
