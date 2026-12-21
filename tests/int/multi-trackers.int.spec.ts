import { describe, expect, it, vi } from 'vitest'

import { MULTI_TRACKER_STATUS, createTrackerProvider } from '@/tasks/providers/factories'
import type { TrackerHttpClient } from '@/tasks/providers/httpClient'
import { adfToText } from '@/tasks/providers/jira'
import {
  forgejoDescriptor,
  giteaDescriptor,
  githubDescriptor,
  gitlabDescriptor,
  jiraDescriptor,
  linearDescriptor,
} from '@/tasks/providers/tracker'

function mockClient(handler: TrackerHttpClient['request']): TrackerHttpClient {
  return { request: vi.fn(handler) }
}

describe('multi-tracker descriptors & adapters', () => {
  it('marks Linear, Jira, GitLab, and Gitea/Forgejo adapters as untested against live servers', () => {
    expect(gitlabDescriptor.untested).toBe(true)
    expect(giteaDescriptor.untested).toBe(true)
    expect(forgejoDescriptor.untested).toBe(true)
    expect(linearDescriptor.untested).toBe(true)
    expect(jiraDescriptor.untested).toBe(true)
    expect(githubDescriptor.untested).toBeUndefined()
    expect(MULTI_TRACKER_STATUS).toEqual({
      gitlab: 'untested',
      gitea: 'untested',
      forgejo: 'untested',
      linear: 'untested',
      jira: 'untested',
    })
  })

  it('parses Linear and Jira issue references and builds canonical URLs', () => {
    expect(linearDescriptor.parseRef('ART-42', ['ART'])).toEqual({ container: 'ART', key: 'ART-42', number: 42 })
    expect(linearDescriptor.parseRef('https://linear.app/studio/issue/ART-42/fix-rig', ['ART'])).toEqual({
      container: 'ART',
      key: 'ART-42',
      number: 42,
    })
    expect(linearDescriptor.itemUrl({ container: 'ART', key: 'ART-42', number: 42 })).toBe(
      'https://linear.app/issue/ART-42',
    )

    expect(jiraDescriptor.parseRef('GAME-7', ['GAME'])).toEqual({ container: 'GAME', key: 'GAME-7', number: 7 })
    expect(jiraDescriptor.parseRef('https://jira.example/browse/GAME-7', ['GAME'], 'https://jira.example')).toEqual({
      container: 'GAME',
      key: 'GAME-7',
      number: 7,
    })
    expect(jiraDescriptor.itemUrl({ container: 'GAME', key: 'GAME-7', number: 7 }, 'https://jira.example')).toBe(
      'https://jira.example/browse/GAME-7',
    )
  })

  it('adapts GitLab REST v4 issues, labels, milestones, and notes', async () => {
    const client = mockClient(async (req) => {
      if (req.path.includes('/issues?')) {
        return {
          status: 200,
          headers: {},
          json: [
            {
              id: 101,
              iid: 5,
              title: 'Fix UV seam\u202e',
              description: 'Check Hero mesh',
              state: 'opened',
              labels: ['art'],
              assignees: [{ username: 'maya' }],
              milestone: { title: 'Alpha' },
              web_url: 'https://gitlab.com/org/game/-/issues/5',
              updated_at: '2026-12-20T12:00:00Z',
            },
          ],
        }
      }
      if (req.path.includes('/labels')) {
        return { status: 200, headers: {}, json: [{ name: 'art', color: '#ff0000' }] }
      }
      return { status: 404, headers: {}, json: null }
    })

    const gl = createTrackerProvider('gitlab', client)!
    const page = await gl.changes('acc1', 'org/game', {})
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      repo: 'org/game',
      number: 5,
      title: 'Fix UV seam',
      labels: ['art'],
      assignees: ['maya'],
      milestone: 'Alpha',
    })
    const labels = await gl.labels!('acc1', 'org/game')
    expect(labels).toEqual([{ name: 'art', color: 'ff0000' }])
  })

  it('adapts Gitea/Forgejo REST v1 issues and handles 304 not modified', async () => {
    const client = mockClient(async (req) => {
      if (req.etag === 'etag-1') return { status: 304, headers: {}, json: null }
      return {
        status: 200,
        headers: {},
        json: [
          {
            id: 22,
            number: 9,
            title: 'LOD2 missing',
            body: 'Add LOD2',
            state: 'closed',
            labels: [{ name: 'mesh' }],
            assignees: [{ login: 'sam' }],
            updated_at: '2026-12-20T13:00:00Z',
          },
        ],
      }
    })
    const gitea = createTrackerProvider('gitea', client, { baseUrl: 'https://git.example' })!
    const page = await gitea.changes('acc1', 'studio/rpg', {})
    expect(page.items[0]).toMatchObject({ number: 9, state: 'closed', labels: ['mesh'], assignees: ['sam'] })
    const unchanged = await gitea.changes('acc1', 'studio/rpg', { etag: 'etag-1' })
    expect(unchanged.notModified).toBe(true)
  })

  it('adapts Linear GraphQL and Jira REST v3 with ADF conversion', async () => {
    expect(
      adfToText({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First line' }] }],
      }),
    ).toBe('First line')

    const linearClient = mockClient(async () => ({
      status: 200,
      headers: {},
      json: {
        data: {
          issues: {
            nodes: [
              {
                id: 'lin-1',
                number: 42,
                identifier: 'ART-42',
                title: 'Bake lighting',
                description: 'Re-bake courtyard',
                updatedAt: '2026-12-20T14:00:00Z',
                state: { name: 'Done', type: 'completed' },
                labels: { nodes: [{ name: 'lighting' }] },
                assignee: { name: 'alex' },
                cycle: { number: 7 },
                team: { key: 'ART' },
              },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      },
    }))
    const lin = createTrackerProvider('linear', linearClient)!
    const linPage = await lin.changes('acc1', 'ART', {})
    expect(linPage.items[0]).toMatchObject({
      number: 42,
      state: 'closed',
      statusName: 'Done',
      milestone: 'Cycle 7',
      labels: ['lighting'],
    })

    const jiraClient = mockClient(async () => ({
      status: 200,
      headers: {},
      json: {
        isLast: true,
        issues: [
          {
            id: '10001',
            key: 'GAME-7',
            fields: {
              summary: 'Audio clipping',
              description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Normalize SFX' }] }] },
              status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
              labels: ['audio'],
              assignee: { displayName: 'nina' },
              updated: '2026-12-20T15:00:00Z',
            },
          },
        ],
      },
    }))
    const jira = createTrackerProvider('jira', jiraClient, { baseUrl: 'https://jira.example' })!
    const jiraPage = await jira.changes('acc1', 'GAME', {})
    expect(jiraPage.items[0]).toMatchObject({
      number: 7,
      title: 'Audio clipping',
      bodyMarkdown: 'Normalize SFX',
      statusName: 'In Progress',
      assignees: ['nina'],
    })
  })
})
