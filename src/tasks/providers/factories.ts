/**
 * Factory for creating multi-tracker `TaskProvider` adapters on the shared `TrackerHttpClient` seam.
 */
import { createGiteaProvider } from './gitea'
import { createGitlabProvider } from './gitlab'
import type { TrackerHttpClient } from './httpClient'
import { createJiraProvider } from './jira'
import { createLinearProvider } from './linear'
import type { TaskProvider, TrackerKind } from './types'

export const SUPPORTED_MULTI_TRACKERS = ['gitlab', 'gitea', 'forgejo', 'linear', 'jira'] as const
export type MultiTrackerKind = (typeof SUPPORTED_MULTI_TRACKERS)[number]

/** All multi-tracker adapters are currently untested against live servers (mock-HTTP unit tests only). */
export const MULTI_TRACKER_STATUS: Readonly<Record<MultiTrackerKind, 'untested'>> = {
  gitlab: 'untested',
  gitea: 'untested',
  forgejo: 'untested',
  linear: 'untested',
  jira: 'untested',
}

export function createTrackerProvider(
  kind: MultiTrackerKind | TrackerKind,
  client: TrackerHttpClient,
  opts?: { baseUrl?: string },
): TaskProvider | null {
  switch (kind) {
    case 'gitlab':
      return createGitlabProvider(client, opts?.baseUrl || 'https://gitlab.com')
    case 'gitea':
      return createGiteaProvider(client, 'gitea', opts?.baseUrl ?? '')
    case 'forgejo':
      return createGiteaProvider(client, 'forgejo', opts?.baseUrl ?? '')
    case 'linear':
      return createLinearProvider(client)
    case 'jira':
      return createJiraProvider(client, opts?.baseUrl ?? '')
    default:
      return null
  }
}
