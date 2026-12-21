/**
 * Factory for creating multi-tracker `TaskProvider` adapters on the shared `TrackerHttpClient` seam.
 */
import { createGiteaProvider } from './gitea'
import { createGitlabProvider } from './gitlab'
import type { TrackerHttpClient } from './httpClient'
import { createJiraProvider } from './jira'
import { createLinearProvider } from './linear'
import { BUILT_IN_DESCRIPTORS } from './tracker'
import type { TaskProvider, TrackerKind } from './types'

export const SUPPORTED_MULTI_TRACKERS = ['gitlab', 'gitea', 'forgejo', 'linear', 'jira'] as const
export type MultiTrackerKind = (typeof SUPPORTED_MULTI_TRACKERS)[number]

/** Derived directly from `BUILT_IN_DESCRIPTORS` so live-server verification status has one source of truth. */
export const MULTI_TRACKER_STATUS: Readonly<Record<MultiTrackerKind, 'untested' | 'tested'>> = Object.fromEntries(
  SUPPORTED_MULTI_TRACKERS.map((k) => [k, BUILT_IN_DESCRIPTORS[k]?.untested ? 'untested' : 'tested']),
) as Record<MultiTrackerKind, 'untested' | 'tested'>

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
