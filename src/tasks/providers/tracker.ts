/**
 * Tracker descriptors and capabilities: pure, client-safe definitions of external issue trackers.
 * No server, database or fs imports live here so both server code and React UI can share them.
 */

export type TrackerKind = 'github' | 'gitlab' | 'forgejo' | 'gitea' | 'linear' | 'jira' | (string & {})

/** What a tracker supports natively or through its configured integration. */
export interface TrackerCapabilities {
  customFields: boolean
  milestones: boolean
  labels: 'none' | 'apply' | 'manage'
  assignees: boolean
  comments: boolean
  pullRequests: boolean
  stepStatus: boolean
  /** True when the tracker can point at a user-hosted server (GitLab, Forgejo, Gitea, etc.). */
  selfHosted: boolean
  /** Maximum description body length stored whole in GameGrid's mirror. */
  maxBody: number
}

/** A tracker-neutral reference to one remote item inside a container (repo, project, board). */
export interface RemoteRef {
  container: string
  /** Display/lookup key (e.g. '12', 'FAKE-7', 'PROJ-123'). */
  key: string
  /** Integer item number when the tracker uses numeric issue numbers. */
  number?: number
}

export interface TrackerDescriptor {
  kind: TrackerKind
  name: string
  /** Singular noun for tracked work items ('issue', 'ticket', 'card'). */
  itemNoun: string
  /** Singular noun for the grouping container ('repository', 'project', 'board'). */
  containerNoun: string
  /** Singular noun for code review items ('pull request', 'merge request'). */
  changeRequestNoun: string
  defaultBaseUrl?: string
  /** True when the adapter has only been verified with mock-HTTP unit tests, not live servers. */
  untested?: boolean
  capabilities: TrackerCapabilities
  /** Parses a user-entered reference or URL belonging to this tracker; returns null if unrecognized. */
  parseRef(input: string, containers?: readonly string[], baseUrl?: string): RemoteRef | null
  /** Canonical web URL for an item. */
  itemUrl(ref: RemoteRef, baseUrl?: string): string
  /** Canonical web URL for a container's item list. */
  containerUrl?(container: string, baseUrl?: string): string
}

/** Default maximum body length kept whole in the local mirror (matches GitHub's 65,536-char issue limit). */
export const MIRROR_BODY_MAX = 65_536

const GITHUB_REPO_PART = '[A-Za-z0-9][A-Za-z0-9-]{0,38}\\/(?!\\.\\.?(?![A-Za-z0-9_.-]))[A-Za-z0-9_.-]{1,100}'
/** GitLab allows nested subgroup namespaces: group/subgroup/project. */
const GITLAB_PATH_PART = '(?:[A-Za-z0-9_.-]{1,100}\\/){1,20}[A-Za-z0-9_.-]{1,100}'
const FORGE_REPO_PART = '[A-Za-z0-9_.-]{1,100}\\/(?!\\.\\.?(?![A-Za-z0-9_.-]))[A-Za-z0-9_.-]{1,100}'

const trimSlash = (url: string): string => url.replace(/\/+$/, '')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function matchConnected(container: string, containers?: readonly string[]): string | null {
  if (!containers) return container
  return containers.find((c) => c.toLowerCase() === container.toLowerCase()) ?? null
}

function parseShorthandNumber(s: string, containers?: readonly string[]): RemoteRef | null {
  const m = /^#(\d{1,9})$/.exec(s)
  if (!m) return null
  const num = Number(m[1])
  if (num < 1 || !containers || containers.length !== 1) return null
  return { container: containers[0], key: String(num), number: num }
}

export const githubDescriptor: TrackerDescriptor = {
  kind: 'github',
  name: 'GitHub',
  itemNoun: 'issue',
  containerNoun: 'repository',
  changeRequestNoun: 'pull request',
  defaultBaseUrl: 'https://github.com',
  capabilities: {
    customFields: true,
    milestones: true,
    labels: 'apply',
    assignees: true,
    comments: true,
    pullRequests: true,
    stepStatus: true,
    selfHosted: false,
    maxBody: MIRROR_BODY_MAX,
  },
  parseRef(input, containers) {
    const s = String(input ?? '').trim()
    const short = parseShorthandNumber(s, containers)
    if (short) return short
    let m = new RegExp(`^(${GITHUB_REPO_PART})#(\\d{1,9})$`).exec(s)
    if (!m) m = new RegExp(`^https://github\\.com/(${GITHUB_REPO_PART})/(?:issues|pull)/(\\d{1,9})/?$`).exec(s)
    if (!m) return null
    const num = Number(m[2])
    if (num < 1) return null
    const container = matchConnected(m[1], containers)
    if (!container) return null
    return { container, key: String(num), number: num }
  },
  itemUrl(ref, baseUrl = 'https://github.com') {
    const num = ref.number ?? ref.key
    return `${trimSlash(baseUrl)}/${ref.container}/issues/${num}`
  },
  containerUrl(container, baseUrl = 'https://github.com') {
    return `${trimSlash(baseUrl)}/${container}/issues`
  },
}

export const gitlabDescriptor: TrackerDescriptor = {
  kind: 'gitlab',
  name: 'GitLab',
  itemNoun: 'issue',
  containerNoun: 'project',
  changeRequestNoun: 'merge request',
  defaultBaseUrl: 'https://gitlab.com',
  untested: true,
  capabilities: {
    customFields: false,
    milestones: true,
    labels: 'manage',
    assignees: true,
    comments: false,
    pullRequests: false,
    stepStatus: false,
    selfHosted: true,
    maxBody: 1_000_000,
  },
  parseRef(input, containers, baseUrl = 'https://gitlab.com') {
    const s = String(input ?? '').trim()
    const short = parseShorthandNumber(s, containers)
    if (short) return short
    let m = new RegExp(`^(${GITLAB_PATH_PART})#(\\d{1,9})$`).exec(s)
    if (!m) {
      const origin = escapeRe(trimSlash(baseUrl))
      m = new RegExp(`^${origin}/(${GITLAB_PATH_PART})/-/issues/(\\d{1,9})/?$`).exec(s)
    }
    if (!m) return null
    const num = Number(m[2])
    if (num < 1) return null
    const container = matchConnected(m[1], containers)
    if (!container) return null
    return { container, key: String(num), number: num }
  },
  itemUrl(ref, baseUrl = 'https://gitlab.com') {
    const num = ref.number ?? ref.key
    return `${trimSlash(baseUrl)}/${ref.container}/-/issues/${num}`
  },
  containerUrl(container, baseUrl = 'https://gitlab.com') {
    return `${trimSlash(baseUrl)}/${container}/-/issues`
  },
}

function makeForgeDescriptor(kind: 'forgejo' | 'gitea', name: string): TrackerDescriptor {
  return {
    kind,
    name,
    itemNoun: 'issue',
    containerNoun: 'repository',
    changeRequestNoun: 'pull request',
    untested: true,
    capabilities: {
      customFields: false,
      milestones: true,
      labels: 'manage',
      assignees: true,
      comments: false,
      pullRequests: false,
      stepStatus: false,
      selfHosted: true,
      maxBody: MIRROR_BODY_MAX,
    },
    parseRef(input, containers, baseUrl) {
      const s = String(input ?? '').trim()
      const short = parseShorthandNumber(s, containers)
      if (short) return short
      let m = new RegExp(`^(${FORGE_REPO_PART})#(\\d{1,9})$`).exec(s)
      if (!m && baseUrl) {
        const origin = escapeRe(trimSlash(baseUrl))
        m = new RegExp(`^${origin}/(${FORGE_REPO_PART})/(?:issues|pulls)/(\\d{1,9})/?$`).exec(s)
      }
      if (!m) return null
      const num = Number(m[2])
      if (num < 1) return null
      const container = matchConnected(m[1], containers)
      if (!container) return null
      return { container, key: String(num), number: num }
    },
    itemUrl(ref, baseUrl = '') {
      const num = ref.number ?? ref.key
      return baseUrl ? `${trimSlash(baseUrl)}/${ref.container}/issues/${num}` : ''
    },
    containerUrl(container, baseUrl = '') {
      return baseUrl ? `${trimSlash(baseUrl)}/${container}/issues` : ''
    },
  }
}

export const forgejoDescriptor: TrackerDescriptor = makeForgeDescriptor('forgejo', 'Forgejo')
export const giteaDescriptor: TrackerDescriptor = makeForgeDescriptor('gitea', 'Gitea')

export const linearDescriptor: TrackerDescriptor = {
  kind: 'linear',
  name: 'Linear',
  itemNoun: 'issue',
  containerNoun: 'team',
  changeRequestNoun: 'pull request',
  defaultBaseUrl: 'https://linear.app',
  untested: true,
  capabilities: {
    customFields: false,
    milestones: true,
    labels: 'apply',
    assignees: true,
    comments: true,
    pullRequests: false,
    stepStatus: true,
    selfHosted: false,
    maxBody: MIRROR_BODY_MAX,
  },
  parseRef(input, containers) {
    const s = String(input ?? '').trim()
    let m = /^([A-Z][A-Z0-9]{0,11})-(\d{1,9})$/.exec(s)
    if (!m) m = /^https:\/\/linear\.app\/[^/\s]+\/issue\/([A-Z][A-Z0-9]{0,11})-(\d{1,9})(?:\/[^?\s]*)?$/i.exec(s)
    if (!m) return null
    const team = m[1]!.toUpperCase()
    const num = Number(m[2])
    if (num < 1) return null
    const container = matchConnected(team, containers)
    if (!container) return null
    return { container, key: `${container}-${num}`, number: num }
  },
  itemUrl(ref, baseUrl = 'https://linear.app') {
    const key = ref.key.includes('-') ? ref.key : `${ref.container}-${ref.number ?? ref.key}`
    return `${trimSlash(baseUrl)}/issue/${key}`
  },
  containerUrl(container, baseUrl = 'https://linear.app') {
    return `${trimSlash(baseUrl)}/team/${container}`
  },
}

export const jiraDescriptor: TrackerDescriptor = {
  kind: 'jira',
  name: 'Jira',
  itemNoun: 'issue',
  containerNoun: 'project',
  changeRequestNoun: 'pull request',
  untested: true,
  capabilities: {
    customFields: false,
    milestones: false,
    labels: 'apply',
    assignees: true,
    comments: true,
    pullRequests: false,
    stepStatus: true,
    selfHosted: true,
    maxBody: MIRROR_BODY_MAX,
  },
  parseRef(input, containers, baseUrl) {
    const s = String(input ?? '').trim()
    let m = /^([A-Z][A-Z0-9_]{0,15})-(\d{1,9})$/.exec(s)
    if (!m && baseUrl) {
      const origin = escapeRe(trimSlash(baseUrl))
      m = new RegExp(`^${origin}/browse/([A-Z][A-Z0-9_]{0,15})-(\\d{1,9})/?$`, 'i').exec(s)
    }
    if (!m) return null
    const proj = m[1]!.toUpperCase()
    const num = Number(m[2])
    if (num < 1) return null
    const container = matchConnected(proj, containers)
    if (!container) return null
    return { container, key: `${container}-${num}`, number: num }
  },
  itemUrl(ref, baseUrl = '') {
    const key = ref.key.includes('-') ? ref.key : `${ref.container}-${ref.number ?? ref.key}`
    return baseUrl ? `${trimSlash(baseUrl)}/browse/${key}` : ''
  },
  containerUrl(container, baseUrl = '') {
    return baseUrl ? `${trimSlash(baseUrl)}/jira/software/projects/${container}/boards` : ''
  },
}

export const BUILT_IN_DESCRIPTORS: Readonly<Record<string, TrackerDescriptor>> = {
  github: githubDescriptor,
  gitlab: gitlabDescriptor,
  forgejo: forgejoDescriptor,
  gitea: giteaDescriptor,
  linear: linearDescriptor,
  jira: jiraDescriptor,
}

/** Safe fallback descriptor for an unregistered/removed tracker kind so the UI degrades cleanly. */
export function fallbackDescriptor(kind: TrackerKind): TrackerDescriptor {
  const clean = String(kind || 'tracker')
  const name = clean.charAt(0).toUpperCase() + clean.slice(1)
  return {
    kind: clean,
    name,
    itemNoun: 'item',
    containerNoun: 'project',
    changeRequestNoun: 'change request',
    capabilities: {
      customFields: false,
      milestones: false,
      labels: 'none',
      assignees: false,
      comments: false,
      pullRequests: false,
      stepStatus: false,
      selfHosted: false,
      maxBody: MIRROR_BODY_MAX,
    },
    parseRef: () => null,
    itemUrl: () => '',
  }
}

/** Client-safe lookup for a tracker's display metadata and capabilities. */
export function describeTracker(kind: TrackerKind): TrackerDescriptor {
  return BUILT_IN_DESCRIPTORS[kind] ?? fallbackDescriptor(kind)
}
