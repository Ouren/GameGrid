/**
 * Linear GraphQL read-mode `TaskProvider` adapter.
 * Maps Linear teams -> `repo` containers, workflow states -> `statusName`/`statusCategory`,
 * and cycles -> milestones.
 * Status: UNTESTED against live Linear servers (mock-HTTP unit tests only).
 */
import {
  capBody,
  cleanRemoteString,
  DEFAULT_MAX_PAGES,
  normalizeLabels,
  normalizeMilestone,
  numericId,
  requestGraphQl,
  safeHttpsUrl,
  type TrackerHttpClient,
} from './httpClient'
import { linearDescriptor } from './tracker'
import type {
  GetResult,
  RemoteItemData,
  RemoteMilestone,
  RemoteRepo,
  RepoCursor,
  RepoLabel,
  RepoPage,
  RepoResolution,
  TaskProvider,
} from './types'

interface LinearIssueNode {
  id?: unknown
  number?: unknown
  identifier?: unknown
  title?: unknown
  description?: unknown
  url?: unknown
  updatedAt?: unknown
  state?: { name?: unknown; type?: unknown } | null
  labels?: { nodes?: { name?: unknown }[] } | null
  assignee?: { displayName?: unknown; name?: unknown } | null
  cycle?: { name?: unknown; number?: unknown } | null
  team?: { key?: unknown } | null
}

function stateFromLinearType(type: string): { state: 'open' | 'closed'; reason: string | null } {
  if (type === 'completed') return { state: 'closed', reason: 'completed' }
  if (type === 'canceled' || type === 'cancelled') return { state: 'closed', reason: 'not_planned' }
  return { state: 'open', reason: null }
}

function toRemoteItem(teamKey: string, raw: LinearIssueNode): RemoteItemData | null {
  const num = Number(raw.number)
  if (!Number.isInteger(num) || num < 1) return null
  const { body, truncated } = capBody(raw.description)
  const stType = String(raw.state?.type ?? '').toLowerCase()
  const { state, reason } = stateFromLinearType(stType)
  const labels = Array.isArray(raw.labels?.nodes)
    ? raw.labels!.nodes.map((l) => cleanRemoteString(l.name, 64)).filter(Boolean).slice(0, 50)
    : []
  const assignee = cleanRemoteString(raw.assignee?.name ?? raw.assignee?.displayName, 64)
  const key = cleanRemoteString(raw.identifier ?? `${teamKey}-${num}`, 40)
  const url = safeHttpsUrl(raw.url) || linearDescriptor.itemUrl({ container: teamKey, key, number: num })
  const milestone = raw.cycle?.name
    ? cleanRemoteString(raw.cycle.name, 120)
    : raw.cycle?.number != null
      ? `Cycle ${raw.cycle.number}`
      : null

  return {
    remoteId: cleanRemoteString(raw.id ?? key, 100),
    repo: cleanRemoteString(raw.team?.key ?? teamKey, 32),
    number: num,
    kind: 'issue',
    state,
    stateReason: reason,
    statusName: raw.state?.name ? cleanRemoteString(raw.state.name, 64) : null,
    statusCategory: stType || null,
    title: cleanRemoteString(raw.title, 256) || key,
    bodyMarkdown: body,
    ...(truncated ? { bodyTruncated: true } : {}),
    labels,
    assignees: assignee ? [assignee] : [],
    milestone,
    url,
    remoteUpdatedAt: cleanRemoteString(raw.updatedAt, 40) || new Date(0).toISOString(),
  }
}

export function createLinearProvider(client: TrackerHttpClient): TaskProvider {
  const gql = (accountId: string, query: string, variables: Record<string, unknown>) =>
    requestGraphQl(client, accountId, '/graphql', query, variables)

  return {
    id: 'linear',
    describe: () => linearDescriptor,

    async changes(accountId: string, repo: string, cursor: RepoCursor): Promise<RepoPage> {
      const items: RemoteItemData[] = []
      const baseSince = cursor.since ?? ''
      let maxUpdated = cursor.pendingSince ?? baseSince
      let endCursor: string | undefined =
        typeof cursor.pageCursor === 'string' && cursor.pageCursor ? cursor.pageCursor : undefined
      const seenCursors = new Set<string>(endCursor ? [endCursor] : [])
      let more = false
      let nextPageCursor: string | undefined
      for (let page = 0; page < DEFAULT_MAX_PAGES; page++) {
        const data = await gql(
          accountId,
          `query($team:String!,$after:DateTimeOrDuration,$afterCursor:String){issues(first:50,after:$afterCursor,filter:{team:{key:{eq:$team}},updatedAt:{gte:$after}}){nodes{id number identifier title description url updatedAt state{name type} labels{nodes{name}} assignee{name displayName} cycle{name number} team{key}} pageInfo{hasNextPage endCursor}}}`,
          { team: repo, after: baseSince || '1970-01-01T00:00:00.000Z', afterCursor: endCursor ?? null },
        )
        const issuesObj = data.issues as
          | { nodes?: LinearIssueNode[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } }
          | undefined
        const nodes = Array.isArray(issuesObj?.nodes) ? issuesObj!.nodes : []
        for (const n of nodes) {
          const item = toRemoteItem(repo, n)
          if (!item) continue
          items.push(item)
          if (item.remoteUpdatedAt > maxUpdated) maxUpdated = item.remoteUpdatedAt
        }
        const hasNext = Boolean(issuesObj?.pageInfo?.hasNextPage)
        const nextCur = typeof issuesObj?.pageInfo?.endCursor === 'string' && issuesObj.pageInfo.endCursor ? issuesObj.pageInfo.endCursor : undefined
        if (!hasNext || !nextCur || nodes.length === 0 || seenCursors.has(nextCur)) {
          more = false
          nextPageCursor = undefined
          break
        }
        seenCursors.add(nextCur)
        endCursor = nextCur
        if (page === DEFAULT_MAX_PAGES - 1) {
          more = true
          nextPageCursor = nextCur
        }
      }
      const nextCursor: RepoCursor = {
        ...cursor,
        readAt: new Date().toISOString(),
      }
      if (more && nextPageCursor) {
        if (baseSince) nextCursor.since = baseSince
        nextCursor.pageCursor = nextPageCursor
        if (maxUpdated) nextCursor.pendingSince = maxUpdated
      } else {
        if (maxUpdated) nextCursor.since = maxUpdated
        delete nextCursor.pageCursor
        delete nextCursor.pendingSince
      }
      return {
        notModified: false,
        items,
        cursor: nextCursor,
        more,
      }
    },

    async get(accountId: string, repo: string, number: number): Promise<GetResult> {
      const data = await gql(
        accountId,
        `query($id:String!){issue(id:$id){id number identifier title description url updatedAt state{name type} labels{nodes{name}} assignee{name displayName} cycle{name number} team{key}}}`,
        { id: `${repo}-${number}` },
      )
      const raw = data.issue as LinearIssueNode | null | undefined
      if (!raw) return { missing: true, reason: 'not_found' }
      const item = toRemoteItem(repo, raw)
      return item ? { item } : { missing: true, reason: 'not_found' }
    },

    async listRepos(accountId: string): Promise<RemoteRepo[]> {
      const data = await gql(accountId, 'query{teams(first:100){nodes{id key name}}}', {})
      const nodes = ((data.teams as { nodes?: { id?: unknown; key?: unknown }[] } | undefined)?.nodes ?? [])
      return nodes
        .map((t, idx) => ({
          fullName: cleanRemoteString(t.key, 32),
          repoId: numericId(t.id) || idx + 1,
        }))
        .filter((t) => Boolean(t.fullName))
    },

    async resolveRepo(accountId: string, fullName: string): Promise<RepoResolution> {
      const teams = await this.listRepos(accountId)
      const hit = teams.find((t) => t.fullName.toLowerCase() === fullName.toLowerCase())
      return hit ? { repo: hit } : { missing: true }
    },

    async labels(accountId: string, repo: string): Promise<RepoLabel[]> {
      const data = await gql(
        accountId,
        'query($team:String!){issueLabels(first:100,filter:{team:{key:{eq:$team}}}){nodes{name color}}}',
        { team: repo },
      )
      const nodes = ((data.issueLabels as { nodes?: { name?: unknown; color?: unknown }[] } | undefined)?.nodes ?? [])
      return normalizeLabels(nodes)
    },

    async milestoneList(accountId: string, repo: string): Promise<{ items: RemoteMilestone[]; complete: boolean }> {
      const data = await gql(
        accountId,
        'query($team:String!){cycles(first:50,filter:{team:{key:{eq:$team}}}){nodes{number name description endsAt completedAt}}}',
        { team: repo },
      )
      const nodes = ((data.cycles as { nodes?: { number?: unknown; name?: unknown; description?: unknown; endsAt?: unknown; completedAt?: unknown }[] } | undefined)?.nodes ?? [])
      const items = nodes
        .map((c) => {
          const num = Number(c.number)
          if (!Number.isInteger(num) || num < 1) return null
          return normalizeMilestone({
            number: num,
            title: c.name || `Cycle ${num}`,
            description: c.description,
            dueOn: c.endsAt,
            closed: Boolean(c.completedAt),
          })
        })
        .filter((m): m is RemoteMilestone => m !== null)
      return { items, complete: true }
    },
  }
}
