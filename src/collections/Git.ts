import type { CollectionConfig } from 'payload'

/**
 * Local git data (contract step 8 §1). Written only by src/git through the local API; REST and
 * the admin UI can read, never write. No email addresses are stored.
 * File IO registers these in payload.config.ts and creates the migration.
 */
export const GitRepos: CollectionConfig = {
  slug: 'git-repos',
  admin: { useAsTitle: 'rootRelPath', defaultColumns: ['sourceId', 'rootRelPath', 'defaultBranch', 'lastScanAt'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['sourceId', 'rootRelPath'], unique: true }],
  fields: [
    { name: 'sourceId', type: 'text', required: true },
    /** Folder of the repo's working tree, relative to the source root; "" is the root itself. */
    { name: 'rootRelPath', type: 'text' },
    { name: 'defaultBranch', type: 'text' },
    { name: 'headOid', type: 'text' },
    /** Hash of HEAD + every branch and tag tip: the cheap "did anything move" check. */
    { name: 'refsHash', type: 'text' },
    { name: 'branches', type: 'json' },
    { name: 'tags', type: 'json' },
    { name: 'truncated', type: 'checkbox', defaultValue: false },
    { name: 'lastScanAt', type: 'text' },
    /** Which repository the row was read from: 'in-folder', or a hash naming a worktree's repository outside it, so a pointer that moves resets the row. No path is stored. */
    { name: 'linkedRepoKey', type: 'text' },
    /** Why the last read failed: { reason, key, failures } (src/git/sync.ts). Null once a read succeeds. */
    { name: 'scanFailure', type: 'json' },
    /** Remote host provider id ('github', 'gitlab', 'forgejo', 'gitea', ...). */
    { name: 'remoteProvider', type: 'text' },
    /** Optional base URL for self-hosted remote repositories. */
    { name: 'instanceUrl', type: 'text' },
    /** "owner/name", set only after the user confirms a suggested match. Never automatic. */
    { name: 'githubRepo', type: 'text' },
    { name: 'originSuggestion', type: 'text' },
    { name: 'githubEtag', type: 'text' },
    { name: 'githubLastPollAt', type: 'text' },
    { name: 'githubLastSha', type: 'text' },
  ],
}

export const GitCommits: CollectionConfig = {
  slug: 'git-commits',
  admin: { useAsTitle: 'oid', defaultColumns: ['oid', 'authorName', 'authoredAt', 'source'] },
  access: { read: () => true, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['repo', 'oid'], unique: true }, { fields: ['repo', 'authoredAt'] }],
  fields: [
    { name: 'repo', type: 'relationship', relationTo: 'git-repos', required: true },
    { name: 'oid', type: 'text', required: true },
    { name: 'message', type: 'text' },
    { name: 'authorName', type: 'text' },
    { name: 'authoredAt', type: 'text' },
    { name: 'parents', type: 'json' },
    { name: 'changedPaths', type: 'json' },
    /** Ids of `files` records whose path changed in this commit. */
    { name: 'linkedFiles', type: 'json' },
    /** Ids like "GG-123" found in the message. */
    { name: 'explicitRefs', type: 'json' },
    {
      name: 'source',
      type: 'text',
      required: true,
      defaultValue: 'local',
      validate: (v: unknown) => (typeof v === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(v) ? true : 'Invalid commit source'),
    },
  ],
}
