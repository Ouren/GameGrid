/**
 * Jira REST v3 read-mode `TaskProvider` adapter (Cloud and self-hosted).
 * Converts Atlassian Document Format (ADF) descriptions into clean plain/Markdown text.
 * Status: UNTESTED against live Jira servers (mock-HTTP unit tests only).
 */
import { capBody, cleanRemoteString, DEFAULT_MAX_PAGES, mapHttpError, numericId, trimTrailingSlash, type TrackerHttpClient } from './httpClient'
import { jiraDescriptor } from './tracker'
import {
  ProviderError,
  type GetResult,
  type RemoteItemData,
  type RemoteRepo,
  type RepoCursor,
  type RepoPage,
  type RepoResolution,
  type TaskProvider,
} from './types'

interface AdfNode {
  type?: string
  text?: string
  content?: AdfNode[]
}

/** Converts Atlassian Document Format (ADF) JSON or plain text into Markdown-safe text. */
export function adfToText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (!raw || typeof raw !== 'object') return ''
  const parts: string[] = []
  const walk = (node: AdfNode, depth: number) => {
    if (depth > 16 || !node || typeof node !== 'object') return
    if (typeof node.text === 'string') parts.push(node.text)
    if (node.type === 'hardBreak') parts.push('\n')
    if (Array.isArray(node.content)) {
      for (const child of node.content) walk(child, depth + 1)
    }
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem' || node.type === 'blockquote') {
      parts.push('\n')
    }
  }
  walk(raw as AdfNode, 0)
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim()
}

interface JiraIssueRaw {
  id?: unknown
  key?: unknown
  fields?: {
    summary?: unknown
    description?: unknown
    status?: { name?: unknown; statusCategory?: { key?: unknown; name?: unknown } } | null
    labels?: unknown
    assignee?: { displayName?: unknown; name?: unknown } | null
    updated?: unknown
  }
}

function toRemoteItem(projectKey: string, raw: JiraIssueRaw, baseUrl: string): RemoteItemData | null {
  const key = cleanRemoteString(raw.key, 48)
  const num = numericId(key)
  if (!key || !num) return null
  const fields = raw.fields ?? {}
  const { body, truncated } = capBody(adfToText(fields.description))
  const catKey = String(fields.status?.statusCategory?.key ?? '').toLowerCase()
  const state = catKey === 'done' ? 'closed' : 'open'
  const labels = Array.isArray(fields.labels)
    ? fields.labels.map((l) => cleanRemoteString(l, 64)).filter(Boolean).slice(0, 50)
    : []
  const assignee = cleanRemoteString(fields.assignee?.displayName ?? fields.assignee?.name, 64)
  return {
    remoteId: cleanRemoteString(raw.id ?? key, 64),
    repo: projectKey,
    number: num,
    kind: 'issue',
    state,
    stateReason: state === 'closed' ? 'completed' : null,
    statusName: fields.status?.name ? cleanRemoteString(fields.status.name, 64) : null,
    statusCategory: catKey || null,
    title: cleanRemoteString(fields.summary, 256) || key,
    bodyMarkdown: body,
    ...(truncated ? { bodyTruncated: true } : {}),
    labels,
    assignees: assignee ? [assignee] : [],
    milestone: null,
    url: jiraDescriptor.itemUrl({ container: projectKey, key, number: num }, baseUrl),
    remoteUpdatedAt: cleanRemoteString(fields.updated, 40) || new Date(0).toISOString(),
  }
}

export function createJiraProvider(client: TrackerHttpClient, baseUrl = ''): TaskProvider {
  const root = trimTrailingSlash(baseUrl)

  return {
    id: 'jira',
    describe: () => ({ ...jiraDescriptor, ...(root ? { defaultBaseUrl: root } : {}) }),

    async changes(accountId: string, repo: string, cursor: RepoCursor): Promise<RepoPage> {
      const safeProj = repo.replace(/[^A-Za-z0-9_]/g, '')
      if (!safeProj) throw new ProviderError('corrupt')
      const sinceDate = cursor.since ? new Date(cursor.since) : null
      const nowMs = Date.now()
      const sinceClause =
        sinceDate && Number.isFinite(sinceDate.getTime()) && sinceDate.getTime() <= nowMs
          ? ` AND updated >= "-${Math.max(1, Math.ceil((nowMs - sinceDate.getTime()) / 60_000) + 1)}m"`
          : ''
      const jql = `project = "${safeProj}"${sinceClause} ORDER BY updated ASC`
      const items: RemoteItemData[] = []
      let maxUpdated = cursor.since ?? ''
      let nextPageToken: string | undefined
      const seenTokens = new Set<string>()
      let more = false
      for (let page = 0; page < DEFAULT_MAX_PAGES; page++) {
        const params = new URLSearchParams({
          jql,
          maxResults: '50',
          fields: 'summary,description,status,labels,assignee,updated',
        })
        if (nextPageToken) params.set('nextPageToken', nextPageToken)
        const res = await client.request({
          accountId,
          method: 'GET',
          path: `/rest/api/3/search/jql?${params.toString()}`,
        })
        if (res.status < 200 || res.status >= 300) mapHttpError(res)
        const payload = (res.json ?? {}) as { issues?: JiraIssueRaw[]; isLast?: boolean; nextPageToken?: string; total?: number }
        const rawIssues = Array.isArray(payload.issues) ? payload.issues : []
        for (const raw of rawIssues) {
          const item = toRemoteItem(safeProj, raw, root)
          if (!item) continue
          items.push(item)
          if (item.remoteUpdatedAt > maxUpdated) maxUpdated = item.remoteUpdatedAt
        }
        const token = typeof payload.nextPageToken === 'string' && payload.nextPageToken ? payload.nextPageToken : undefined
        if (payload.isLast === true || !token || rawIssues.length === 0 || seenTokens.has(token)) {
          more = false
          break
        }
        seenTokens.add(token)
        nextPageToken = token
        if (page === DEFAULT_MAX_PAGES - 1) more = true
      }
      return {
        notModified: false,
        items,
        cursor: { ...cursor, ...(maxUpdated ? { since: maxUpdated } : {}), readAt: new Date().toISOString() },
        more,
      }
    },

    async get(accountId: string, repo: string, number: number): Promise<GetResult> {
      const safeProj = repo.replace(/[^A-Za-z0-9_]/g, '')
      if (!safeProj) throw new ProviderError('corrupt')
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/rest/api/3/issue/${safeProj}-${number}?fields=summary,description,status,labels,assignee,updated`,
      })
      if (res.status === 404 || res.status === 410) return { missing: true, reason: 'not_found' }
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      const item = toRemoteItem(safeProj, (res.json ?? {}) as JiraIssueRaw, root)
      return item ? { item } : { missing: true, reason: 'not_found' }
    },

    async listRepos(accountId: string): Promise<RemoteRepo[]> {
      const res = await client.request({
        accountId,
        method: 'GET',
        path: '/rest/api/3/project/search?maxResults=100',
      })
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      const values = ((res.json as { values?: { id?: unknown; key?: unknown }[] } | null)?.values ?? [])
      return values
        .map((p) => ({ fullName: cleanRemoteString(p.key, 32), repoId: numericId(p.id) }))
        .filter((p) => Boolean(p.fullName) && p.repoId > 0)
    },

    async resolveRepo(accountId: string, fullName: string): Promise<RepoResolution> {
      const safeProj = fullName.replace(/[^A-Za-z0-9_]/g, '')
      if (!safeProj) throw new ProviderError('corrupt')
      const res = await client.request({
        accountId,
        method: 'GET',
        path: `/rest/api/3/project/${safeProj}`,
      })
      if (res.status === 404 || res.status === 410) return { missing: true }
      if (res.status < 200 || res.status >= 300) mapHttpError(res)
      const raw = (res.json ?? {}) as { id?: unknown; key?: unknown }
      const key = cleanRemoteString(raw.key, 32)
      return key ? { repo: { fullName: key, repoId: numericId(raw.id) } } : { missing: true }
    },
  }
}
