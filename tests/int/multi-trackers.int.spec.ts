import { describe, expect, it, vi } from 'vitest'

import { MULTI_TRACKER_STATUS, createTrackerProvider } from '@/tasks/providers/factories'
import {
  capBody,
  cleanRemoteString,
  encodeOwnerRepo,
  safeHttpsUrl,
  type TrackerHttpClient,
} from '@/tasks/providers/httpClient'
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

  it('persists ETags, validates URLs/paths/colors, strips C1 controls, throws on GraphQL errors, and filters Jira JQL since', async () => {
    // Sanitization delegates to remoteText.ts (C1 + ALM + bidi stripped)
    expect(cleanRemoteString('Hi\u0085\u061c\u202eworld', 50)).toBe('Hiworld')
    expect(capBody('ok\u0085end').body).toBe('okend')
    expect(capBody('hi' + ' '.repeat(20) + 'end', 10)).toEqual({ body: 'hi        ', truncated: true })
    expect(safeHttpsUrl('javascript:alert(1)')).toBe('')
    expect(safeHttpsUrl('https://gitlab.example/a/b')).toBe('https://gitlab.example/a/b')
    expect(() => encodeOwnerRepo('../evil')).toThrow()
    expect(() => encodeOwnerRepo('org/repo/issues/1')).toThrow()
    expect(() => encodeOwnerRepo('/org//repo/')).toThrow()
    expect(encodeOwnerRepo('org name/repo#1')).toBe('org%20name/repo%231')

    // Aligned capabilities.comments with implemented issueComments()
    expect(gitlabDescriptor.capabilities.comments).toBe(true)
    expect(giteaDescriptor.capabilities.comments).toBe(true)
    expect(forgejoDescriptor.capabilities.comments).toBe(true)
    expect(linearDescriptor.capabilities.comments).toBe(false)
    expect(jiraDescriptor.capabilities.comments).toBe(false)

    // GitLab persists response etag and validates label hex colors
    const glClient = mockClient(async (req) => {
      if (req.path.includes('/labels')) {
        return {
          status: 200,
          headers: {},
          json: [
            { name: 'ok', color: '#00ffaa' },
            { name: 'bad', color: 'not-hex' },
          ],
        }
      }
      return {
        status: 200,
        headers: { ETag: '"gl-etag-9"' } as Record<string, string>,
        json: [],
      }
    })
    const gl = createTrackerProvider('gitlab', glClient)!
    const glPage = await gl.changes('acc1', 'org/game', {})
    expect(glPage.cursor.etag).toBe('"gl-etag-9"')
    expect(await gl.labels!('acc1', 'org/game')).toEqual([
      { name: 'ok', color: '00ffaa' },
      { name: 'bad', color: '888888' },
    ])

    // Gitea persists response etag only when unchanged and no more pages, clears stale etag when omitted or since advances
    let giteaPath = ''
    let giteaMode: 'etag' | 'no-etag' | 'advance' = 'etag'
    const gtClient = mockClient(async (req) => {
      giteaPath = req.path
      if (giteaMode === 'no-etag') return { status: 200, headers: {}, json: [] }
      if (giteaMode === 'advance') {
        return {
          status: 200,
          headers: { etag: '"gt-etag-3"' } as Record<string, string>,
          json: [{ id: 1, number: 1, title: 'New', body: '', state: 'open', labels: [], assignees: [], updated_at: '2026-12-21T00:00:00Z' }],
        }
      }
      if (req.etag === '"gt-etag-2"') return { status: 304, headers: {}, json: null }
      return { status: 200, headers: { etag: '"gt-etag-2"' } as Record<string, string>, json: [] }
    })
    const gt = createTrackerProvider('gitea', gtClient, { baseUrl: 'https://git.example' })!
    const gtPage = await gt.changes('acc1', 'my org/my repo', {})
    expect(giteaPath).toContain('/repos/my%20org/my%20repo/issues')
    expect(gtPage.cursor.etag).toBe('"gt-etag-2"')
    expect((await gt.changes('acc1', 'my org/my repo', gtPage.cursor)).notModified).toBe(true)
    giteaMode = 'no-etag'
    expect((await gt.changes('acc1', 'my org/my repo', { etag: '"stale"' })).cursor.etag).toBeUndefined()
    giteaMode = 'advance'
    expect((await gt.changes('acc1', 'my org/my repo', { since: '2026-12-20T00:00:00Z', etag: '"stale"' })).cursor.etag).toBeUndefined()

    // Linear throws ProviderError when HTTP 200 payload contains GraphQL errors
    const linErrClient = mockClient(async () => ({
      status: 200,
      headers: {},
      json: { data: {}, errors: [{ message: 'rate limit' }] },
    }))
    const linErr = createTrackerProvider('linear', linErrClient)!
    await expect(linErr.changes('acc1', 'ART', {})).rejects.toThrow(/corrupt/i)

    // Jira passes timezone-independent relative updated >= "-<n>m" filter and rejects invalid project keys
    let jiraPath = ''
    const jiraClient = mockClient(async (req) => {
      jiraPath = req.path
      return { status: 200, headers: {}, json: { isLast: true, issues: [] } }
    })
    const jira = createTrackerProvider('jira', jiraClient, { baseUrl: 'https://jira.example' })!
    await jira.changes('acc1', 'GAME', { since: new Date(Date.now() - 10 * 60_000).toISOString() })
    const decoded = decodeURIComponent(jiraPath.replace(/\+/g, ' '))
    expect(decoded).toMatch(/updated >= "-\d+m"/)
    await expect(jira.changes('acc1', '!!!', {})).rejects.toThrow(/corrupt/i)
  })

  it('paginates Linear endCursor and Jira nextPageToken across multiple pages in one changes() call', async () => {
    const linCursors: (string | null)[] = []
    const linClient = mockClient(async (req) => {
      const vars = (req.body as { variables?: { afterCursor?: string | null } })?.variables
      const after = vars?.afterCursor ?? null
      linCursors.push(after)
      if (after === null) {
        return {
          status: 200,
          headers: {},
          json: {
            data: {
              issues: {
                nodes: [{ id: 'l1', number: 1, identifier: 'ART-1', title: 'One', description: '', updatedAt: '2026-12-20T01:00:00Z', state: { name: 'Todo', type: 'unstarted' }, team: { key: 'ART' } }],
                pageInfo: { hasNextPage: true, endCursor: 'cur-1' },
              },
            },
          },
        }
      }
      return {
        status: 200,
        headers: {},
        json: {
          data: {
            issues: {
              nodes: [{ id: 'l2', number: 2, identifier: 'ART-2', title: 'Two', description: '', updatedAt: '2026-12-20T02:00:00Z', state: { name: 'Todo', type: 'unstarted' }, team: { key: 'ART' } }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      }
    })
    const lin = createTrackerProvider('linear', linClient)!
    const linPage = await lin.changes('acc1', 'ART', {})
    expect(linCursors).toEqual([null, 'cur-1'])
    expect(linPage.items.map((i) => i.number)).toEqual([1, 2])
    expect(linPage.more).toBe(false)

    const jiraPaths: string[] = []
    const jiraClient = mockClient(async (req) => {
      jiraPaths.push(req.path)
      if (!req.path.includes('nextPageToken=')) {
        return {
          status: 200,
          headers: {},
          json: {
            isLast: false,
            nextPageToken: 'tok-1',
            issues: [{ id: 'j1', key: 'GAME-1', fields: { summary: 'One', updated: '2026-12-20T01:00:00Z', status: { name: 'Open', statusCategory: { key: 'new' } } } }],
          },
        }
      }
      return {
        status: 200,
        headers: {},
        json: {
          isLast: true,
          issues: [{ id: 'j2', key: 'GAME-2', fields: { summary: 'Two', updated: '2026-12-20T02:00:00Z', status: { name: 'Open', statusCategory: { key: 'new' } } } }],
        },
      }
    })
    const jira = createTrackerProvider('jira', jiraClient, { baseUrl: 'https://jira.example' })!
    const jiraPage = await jira.changes('acc1', 'GAME', {})
    expect(jiraPaths).toHaveLength(2)
    expect(jiraPaths[1]).toContain('nextPageToken=tok-1')
    expect(jiraPage.items.map((i) => i.number)).toEqual([1, 2])
    expect(jiraPage.more).toBe(false)
  })
})
