/**
 * In-memory fake tracker proving the tracker seam works for non-GitHub services (different kind,
 * display nouns, ref syntax `FAKE-<n>`, and configurable capability flags). Tests only.
 */
import type { RegisteredTracker } from '@/tasks/providers/registry'
import { MIRROR_BODY_MAX, type TrackerCapabilities, type TrackerDescriptor } from '@/tasks/providers/tracker'
import type { BrokerAccount, GetResult, RawIssueFields, RemoteItemData, TaskProvider, TaskWriter, TrackerChanges, WriteTarget } from '@/tasks/providers/types'

export interface FakeTrackerOptions {
  kind?: string
  name?: string
  capabilities?: Partial<TrackerCapabilities>
  items?: RemoteItemData[]
}

export interface FakeTrackerHandle extends RegisteredTracker {
  sends: { target: WriteTarget; changes: TrackerChanges; raw: RawIssueFields }[]
  creates: { target: WriteTarget; fields: Parameters<TaskWriter['create']>[1] }[]
  items: Map<string, RemoteItemData>
  account: BrokerAccount
}

export function createFakeTracker(opts: FakeTrackerOptions = {}): FakeTrackerHandle {
  const kind = opts.kind ?? 'fake'
  const name = opts.name ?? 'Fake Tracker'
  const caps: TrackerCapabilities = {
    customFields: false,
    milestones: false,
    labels: 'apply',
    assignees: true,
    comments: false,
    pullRequests: false,
    stepStatus: false,
    selfHosted: true,
    maxBody: MIRROR_BODY_MAX,
    ...opts.capabilities,
  }

  const descriptor: TrackerDescriptor = {
    kind,
    name,
    itemNoun: 'ticket',
    containerNoun: 'board',
    changeRequestNoun: 'merge request',
    defaultBaseUrl: 'https://fake.invalid',
    capabilities: caps,
    parseRef(input) {
      const m = /^FAKE-(\d{1,9})$/i.exec(String(input ?? '').trim())
      if (!m) return null
      const num = Number(m[1])
      if (num < 1) return null
      return { container: 'fake/board', key: `FAKE-${num}`, number: num }
    },
    itemUrl(ref) {
      const n = ref.number ?? ref.key
      return `https://fake.invalid/${ref.container}/tickets/${n}`
    },
    containerUrl(container) {
      return `https://fake.invalid/${container}/tickets`
    },
  }

  const items = new Map<string, RemoteItemData>()
  for (const item of opts.items ?? []) {
    items.set(`${item.repo}#${item.number}`, item)
  }

  const sends: FakeTrackerHandle['sends'] = []
  const creates: FakeTrackerHandle['creates'] = []
  let nextNum = Math.max(0, ...(opts.items ?? []).map((i) => i.number)) + 1

  const account: BrokerAccount = {
    accountId: `${kind}:default`,
    kind: `${kind}-token`,
    login: 'fake-user',
    label: `${name} (fake-user)`,
    userId: 9001,
    instanceUrl: 'https://fake.invalid',
    state: 'signed-in',
  }

  const provider: TaskProvider = {
    id: kind,
    describe: () => descriptor,
    async changes(_accountId, repo, cursor) {
      const matched = [...items.values()].filter((i) => i.repo.toLowerCase() === repo.toLowerCase())
      return { notModified: false, items: matched, cursor: { ...cursor, readAt: new Date().toISOString() }, more: false }
    },
    async get(_accountId, repo, number): Promise<GetResult> {
      const item = items.get(`${repo}#${number}`)
      if (!item) return { missing: true, reason: 'not_found' }
      return {
        item,
        raw: {
          title: item.title,
          body: item.bodyMarkdown,
          state: item.state,
          stateReason: item.stateReason,
          labels: [...item.labels],
          assignees: [...item.assignees],
          milestone: item.milestone,
        },
      }
    },
    async listRepos() {
      return [{ fullName: 'fake/board', repoId: 777 }]
    },
    async resolveRepo(_accountId, fullName) {
      return { repo: { fullName, repoId: 777 } }
    },
    async repoInfo() {
      return { visibility: 'private', push: true }
    },
  }

  const granted = new Set<number>([777])

  const writer: TaskWriter = {
    customFields: caps.customFields,
    async send(target, changes, raw) {
      sends.push({ target, changes, raw })
      const key = `${target.repo}#${target.number}`
      const cur = items.get(key)
      if (cur) {
        items.set(key, {
          ...cur,
          ...(changes.title !== undefined ? { title: changes.title } : {}),
          ...(changes.state ? { state: changes.state.value, stateReason: changes.state.reason ?? null } : {}),
          remoteUpdatedAt: new Date().toISOString(),
        })
      }
      return { kind: 'saved', before: raw }
    },
    async create(target, fields) {
      creates.push({ target, fields })
      const num = nextNum++
      items.set(`${target.repo}#${num}`, {
        remoteId: `${kind}-${num}`,
        repo: target.repo,
        number: num,
        kind: 'issue',
        state: 'open',
        stateReason: null,
        title: fields.title,
        bodyMarkdown: '',
        labels: fields.labels ?? [],
        assignees: fields.assignees,
        milestone: null,
        url: descriptor.itemUrl({ container: target.repo, key: `FAKE-${num}`, number: num }),
        remoteUpdatedAt: new Date().toISOString(),
      })
      return { kind: 'saved', before: null, number: num }
    },
    async requestGrant(_accountId, repoIds) {
      for (const id of repoIds) granted.add(id)
      return { granted: true }
    },
    async revoke(_accountId, repoId) {
      if (repoId === undefined) granted.clear()
      else granted.delete(repoId)
    },
    async grants() {
      return { stopped: false, repoIds: [...granted] }
    },
    issueUrl: (repo, number) =>
      number === undefined ? (descriptor.containerUrl?.(repo) ?? '') : descriptor.itemUrl({ container: repo, key: `FAKE-${number}`, number }),
  }

  return {
    descriptor,
    provider,
    writer,
    accounts: async () => [account],
    sends,
    creates,
    items,
    account,
  }
}
