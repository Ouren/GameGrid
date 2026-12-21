/**
 * GitLab REST v4 read-mode `TaskProvider` adapter (supports gitlab.com and self-hosted instances).
 * Status: UNTESTED against live GitLab servers (mock-HTTP unit tests only).
 */
import { capBody, cleanRemoteString, mapHttpError, numericId, safeHttpsUrl, trimTrailingSlash, type TrackerHttpClient } from './httpClient'
import { gitlabDescriptor } from './tracker'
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

const MAX_PAGES = 5
const PER_PAGE = 50

interface GitlabIssueRaw {
  id?: unknown
  iid?: unknown
  title?: unknown
  description?: unknown
  state?: unknown
  state_reason?: unknown
  labels?: unknown
  assignees?: unknown
  milestone?: { title?: unknown } | null
  web_url?: unknown
  updated_at?: unknown
}

function toRemoteItem(repo: string, raw: GitlabIssueRaw, baseUrl: string): RemoteItemData | null {
  const num = Number(raw.iid)
  if (!Number.isInteger(num) || num < 1) return null
  const { body, truncated } = capBody(raw.description)
  const labels = Array.isArray(raw.labels)
    ? raw.labels.map((l) => cleanRemoteString(l, 64)).filter(Boolean).slice(0, 50)
    : []
  const assignees = Array.isArray(raw.assignees)
    ? raw.assignees
        .map((a) => cleanRemoteString((a as { username?: unknown } | null)?.username, 64))
        .filter(Boolean)
        .slice(0, 20)
    : []
  const msTitle = raw.milestone?.title ? cleanRemoteString(raw.milestone.title, 120) : null
  const state = raw.state === 'closed' ? 'closed' : 'open'
  const url = safeHttpsUrl(raw.web_url) || gitlabDescriptor.itemUrl({ container: repo, key: String(num), number: num }, baseUrl)
  return {
    remoteId: String(raw.id ?? num),
    repo,
    number: num,
    kind: 'issue',
    state,
    stateReason: raw.state_reason ? cleanRemoteString(raw.state_reason, 32) : null,
    title: cleanRemoteString(raw.title, 256) || `Issue #${num}`,
    bodyMarkdown: body,
    ...(truncated ? { bodyTruncated: true } : {}),
    labels,
    assignees,
    milestone: msTitle,
    url,
    remoteUpdatedAt: cleanRemoteString(raw.updated_at, 40) || new Date(0).toISOString(),
  }
}

export function createGitlabProvider(client: TrackerHttpClient, baseUrl = 'https://gitlab.com'): TaskProvider {
  const root = trimTrailingSlash(baseUrl)
  const enc = (repo: string) => encodeURIComponent(repo)

  return {
    id: 'gitlab',
    describe: () => ({ ...gitlabDescriptor, defaultBaseUrl: root }),

    async changes(accountId: string, repo: string, cursor: RepoCursor): Promise<RepoPage> {
      const items: RemoteItemData[] = []
      const unreadable: number[] = []
      let maxUpdated = cursor.since ?? ''
      let page = 1
      let more = false

      while (page <= MAX_PAGES) {
        const params = new URLSearchParams({
          state: 'all',
          order_by: 'updated_at',
          sort: 'asc',
          per_page: String(PER_PAGE),
          page: String(page),
        })
        if (cursor.since) params.set('updated_after', cursor.since)

        const res = await client.request({
          accountId,
          method: 'GET',
          path: `/api/v4/projects/${enc(repo)}/issues?${params.toString()}`,
          etag: page === 1 ? cursor.etag : undefined,
        })
        if (res.status === 304 && page === 1) {
          return { notModified: true, items: [], cursor, more: false }
        }
        if (res.status < 200 || res.status >= 300) mapHttpError(res)
        if (!Array.isArray(res.json)) break

        for (const raw of res.json as GitlabIssueRaw[]) {
          const item = toRemoteItem(repo, raw, root)
          if (!item) {
            unreadable.push(numericId(raw?.iid))
            continue
          }
          items.push(item)
          if (item.remoteUpdatedAt > maxUpdated) maxUpdated = item.remoteUpdatedAt
        }

        if (res.json.length < PER_PAGE) break
        if (page === MAX_PAGES) {
          more = true
          break
        }
        page++
      }

      return {
        notModified: false,
        items,
        ...(unreadable.length ? { unreadable } : {}),
        cursor: {
          ...cursor,
          ...(maxUpdated ? { since: maxUpdated } : {}),
          readAt: new Date().toISOString(),
        },
        more,
      }
    },

    async get(accountId: string, repo: string, number: number): Promise<GetResult> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v4/projects/${enc(repo)}/issues/${number}`,
      })
      if (res.status === 404 || res.status === 410) return { missing: true, reason: 'not_found' }
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      const item = toRemoteItem(repo, (res.json ?? {}) as GitlabIssueRaw, root)
      if (!item) return { missing: true, reason: 'not_found' }
      return { item }
    },

    async listRepos(accountId: string): Promise<RemoteRepo[]> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: '/api/v4/projects?membership=true&simple=true&per_page=100',
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      if (!Array.isArray(res.json)) return []
      return (res.json as { id?: unknown; path_with_namespace?: unknown }[])
        .map((r) => ({ fullName: cleanRemoteString(r.path_with_namespace, 200), repoId: numericId(r.id) }))
        .filter((r) => Boolean(r.fullName) && r.repoId > 0)
    },

    async resolveRepo(accountId: string, fullName: string): Promise<RepoResolution> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v4/projects/${enc(fullName)}?simple=true`,
      })
      if (res.status === 404 || res.status === 410) return { missing: true }
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      const raw = (res.json ?? {}) as { id?: unknown; path_with_namespace?: unknown }
      const resolved = cleanRemoteString(raw.path_with_namespace, 200)
      if (!resolved) return { missing: true }
      if (resolved.toLowerCase() !== fullName.toLowerCase()) return { movedTo: resolved }
      return { repo: { fullName: resolved, repoId: numericId(raw.id) } }
    },

    async labels(accountId: string, repo: string): Promise<RepoLabel[]> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v4/projects/${enc(repo)}/labels?per_page=100`,
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      if (!Array.isArray(res.json)) return []
      return (res.json as { name?: unknown; color?: unknown }[])
        .map((l) => ({
          name: cleanRemoteString(l.name, 64),
          color: String(l.color ?? '').replace(/^#/, '').toLowerCase() || '888888',
        }))
        .filter((l) => Boolean(l.name))
    },

    async milestoneList(accountId: string, repo: string): Promise<{ items: RemoteMilestone[]; complete: boolean }> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v4/projects/${enc(repo)}/milestones?per_page=100`,
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      if (!Array.isArray(res.json)) return { items: [], complete: true }
      const items = (res.json as { iid?: unknown; title?: unknown; description?: unknown; due_date?: unknown; state?: unknown }[])
        .map((m): RemoteMilestone | null => {
          const num = numericId(m.iid)
          const title = cleanRemoteString(m.title, 120)
          if (!num || !title) return null
          return {
            number: num,
            title,
            description: m.description ? cleanRemoteString(m.description, 2000) : null,
            dueOn: typeof m.due_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.due_date) ? m.due_date : null,
            state: m.state === 'closed' ? 'closed' : 'open',
            counts: null,
          }
        })
        .filter((m): m is RemoteMilestone => m !== null)
      return { items, complete: res.json.length < 100 }
    },

    async issueComments(accountId: string, repo: string, number: number): Promise<RemoteCommentData[]> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/api/v4/projects/${enc(repo)}/issues/${number}/notes?per_page=100`,
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      if (!Array.isArray(res.json)) return []
      return (res.json as { id?: unknown; system?: unknown; body?: unknown; author?: { username?: unknown }; created_at?: unknown; updated_at?: unknown }[])
        .filter((n) => !n.system)
        .map((n): RemoteCommentData => {
          const { body, truncated } = capBody(n.body)
          return {
            remoteId: String(n.id ?? ''),
            repo,
            issueNumber: number,
            author: cleanRemoteString(n.author?.username, 64),
            bodyMarkdown: body,
            bodyTruncated: truncated,
            createdAt: cleanRemoteString(n.created_at, 40) || new Date(0).toISOString(),
            updatedAt: cleanRemoteString(n.updated_at, 40) || new Date(0).toISOString(),
          }
        })
    },
  }
}
