/**
 * Gitea / Forgejo (e.g. Codeberg) REST v1 read-mode `TaskProvider` adapter.
 * Status: UNTESTED against live Gitea/Forgejo/Codeberg servers (mock-HTTP unit tests only).
 */
import {
  capBody,
  cleanRemoteString,
  encodeOwnerRepo,
  fetchPagedChanges,
  mapHttpError,
  normalizeComment,
  normalizeLabels,
  normalizeMilestone,
  numericId,
  safeHttpsUrl,
  trimTrailingSlash,
  type TrackerHttpClient,
} from './httpClient'
import { forgejoDescriptor, giteaDescriptor } from './tracker'
import type {
  GetResult,
  RemoteCommentData,
  RemoteItemData,
  RemoteMilestone,
  RemoteRepo,
  RepoCursor,
  RepoLabel,
  RepoPage,
  RepoResolution,
  TaskProvider,
} from './types'

interface ForgeIssueRaw {
  id?: unknown
  number?: unknown
  title?: unknown
  body?: unknown
  state?: unknown
  labels?: unknown
  assignees?: unknown
  milestone?: { title?: unknown } | null
  pull_request?: unknown
  html_url?: unknown
  updated_at?: unknown
}

function toRemoteItem(
  kind: 'gitea' | 'forgejo',
  repo: string,
  raw: ForgeIssueRaw,
  baseUrl: string,
): RemoteItemData | null {
  const num = Number(raw.number)
  if (!Number.isInteger(num) || num < 1) return null
  const { body, truncated } = capBody(raw.body)
  const labels = Array.isArray(raw.labels)
    ? raw.labels
        .map((l) => cleanRemoteString(typeof l === 'string' ? l : (l as { name?: unknown } | null)?.name, 64))
        .filter(Boolean)
        .slice(0, 50)
    : []
  const assignees = Array.isArray(raw.assignees)
    ? raw.assignees
        .map((a) => cleanRemoteString((a as { login?: unknown; username?: unknown } | null)?.login ?? (a as { username?: unknown } | null)?.username, 64))
        .filter(Boolean)
        .slice(0, 20)
    : []
  const desc = kind === 'forgejo' ? forgejoDescriptor : giteaDescriptor
  const url = safeHttpsUrl(raw.html_url) || desc.itemUrl({ container: repo, key: String(num), number: num }, baseUrl)
  return {
    remoteId: String(raw.id ?? num),
    repo,
    number: num,
    kind: raw.pull_request ? 'pull' : 'issue',
    state: raw.state === 'closed' ? 'closed' : 'open',
    stateReason: null,
    title: cleanRemoteString(raw.title, 256) || `Issue #${num}`,
    bodyMarkdown: body,
    ...(truncated ? { bodyTruncated: true } : {}),
    labels,
    assignees,
    milestone: raw.milestone?.title ? cleanRemoteString(raw.milestone.title, 120) : null,
    url,
    remoteUpdatedAt: cleanRemoteString(raw.updated_at, 40) || new Date(0).toISOString(),
  }
}

export function createGiteaProvider(
  client: TrackerHttpClient,
  kind: 'gitea' | 'forgejo' = 'gitea',
  baseUrl = '',
): TaskProvider {
  const root = trimTrailingSlash(baseUrl)
  const desc = kind === 'forgejo' ? forgejoDescriptor : giteaDescriptor

  return {
    id: kind,
    describe: () => ({ ...desc, ...(root ? { defaultBaseUrl: root } : {}) }),

    async changes(accountId: string, repo: string, cursor: RepoCursor): Promise<RepoPage> {
      const repoPath = encodeOwnerRepo(repo)
      return fetchPagedChanges<ForgeIssueRaw>(client, {
        accountId,
        cursor,
        buildPath: (page, perPage) => {
          const params = new URLSearchParams({
            state: 'all',
            limit: String(perPage),
            page: String(page),
          })
          if (cursor.since) params.set('since', cursor.since)
          return `/api/v1/repos/${repoPath}/issues?${params.toString()}`
        },
        toItem: (raw) => toRemoteItem(kind, repo, raw, root),
        rawNumber: (raw) => raw?.number,
      })
    },

    async get(accountId: string, repo: string, number: number): Promise<GetResult> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v1/repos/${encodeOwnerRepo(repo)}/issues/${number}`,
      })
      if (res.status === 404 || res.status === 410) return { missing: true, reason: 'not_found' }
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      const item = toRemoteItem(kind, repo, (res.json ?? {}) as ForgeIssueRaw, root)
      return item ? { item } : { missing: true, reason: 'not_found' }
    },

    async listRepos(accountId: string): Promise<RemoteRepo[]> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: '/api/v1/user/repos?limit=100',
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      if (!Array.isArray(res.json)) return []
      return (res.json as { id?: unknown; full_name?: unknown }[])
        .map((r) => ({ fullName: cleanRemoteString(r.full_name, 200), repoId: numericId(r.id) }))
        .filter((r) => Boolean(r.fullName) && r.repoId > 0)
    },

    async resolveRepo(accountId: string, fullName: string): Promise<RepoResolution> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v1/repos/${encodeOwnerRepo(fullName)}`,
      })
      if (res.status === 404 || res.status === 410) return { missing: true }
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      const raw = (res.json ?? {}) as { id?: unknown; full_name?: unknown }
      const resolved = cleanRemoteString(raw.full_name, 200)
      if (!resolved) return { missing: true }
      if (resolved.toLowerCase() !== fullName.toLowerCase()) return { movedTo: resolved }
      return { repo: { fullName: resolved, repoId: numericId(raw.id) } }
    },

    async labels(accountId: string, repo: string): Promise<RepoLabel[]> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v1/repos/${encodeOwnerRepo(repo)}/labels?limit=100`,
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      return normalizeLabels(res.json)
    },

    async milestoneList(accountId: string, repo: string): Promise<{ items: RemoteMilestone[]; complete: boolean }> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v1/repos/${encodeOwnerRepo(repo)}/milestones?state=all&limit=100`,
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      if (!Array.isArray(res.json)) return { items: [], complete: true }
      const items = (res.json as { id?: unknown; title?: unknown; description?: unknown; due_on?: unknown; state?: unknown }[])
        .map((m) => normalizeMilestone({ number: m.id, title: m.title, description: m.description, dueOn: m.due_on, closed: m.state === 'closed' }))
        .filter((m): m is RemoteMilestone => m !== null)
      return { items, complete: res.json.length < 100 }
    },

    async issueComments(accountId: string, repo: string, number: number): Promise<RemoteCommentData[]> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v1/repos/${encodeOwnerRepo(repo)}/issues/${number}/comments?limit=100`,
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      if (!Array.isArray(res.json)) return []
      return (res.json as { id?: unknown; body?: unknown; user?: { login?: unknown }; created_at?: unknown; updated_at?: unknown }[])
        .map((c) =>
          normalizeComment({
            remoteId: c.id,
            repo,
            issueNumber: number,
            author: c.user?.login,
            body: c.body,
            createdAt: c.created_at,
            updatedAt: c.updated_at,
          }),
        )
    },
  }
}
