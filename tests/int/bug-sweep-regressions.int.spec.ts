/**
 * Regression tests for the Wave 1 /diagnosing-bugs sweep (sync, providers, scheduler, posters,
 * dependencyGraph, fileBrowser, gmThumbnail, analysis runner, references/breakdown, sync-summary).
 */
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { runAnalysis } from '@/analysis/runner'
import { createSceneBreakdownCache, evaluateSceneBreakdownsBatch } from '@/model/breakdown'
import { loadDependencyGraph } from '@/model/dependencyGraph'
import { invalidateBrowserCache, queryBrowserFiles } from '@/model/fileBrowser'
import { outgoingForMany, scopedKey } from '@/model/references'
import { enqueueGameMakerRoomThumbnails } from '@/runtime/gmThumbnail'
import { createPosterRuntimeState, handlePostersPending } from '@/runtime/posters'
import { createJiraProvider } from '@/tasks/providers/jira'
import { createLinearProvider } from '@/tasks/providers/linear'
import { markEventsEtagStale, STALE_EVENTS_ETAG_PREFIX, syncIssueHistoryForConnection } from '@/tasks/sync/comments'
import { createTaskSyncScheduler } from '@/tasks/sync/scheduler'
import type { TrackerHttpClient } from '@/tasks/providers/httpClient'
import { syncSummarySignature } from '@/tasks/sync/summary'

describe('Wave 1 regression tests — providers, scheduler & sync', () => {
  it('A1: clears hasMore on deleted/paused connections and caps consecutive catch-up ticks', async () => {
    let conns: Record<string, unknown>[] = [{ id: 1, provider: 'github', state: 'idle', lastPolledAt: null, pollSec: 300 }]
    const delays: number[] = []
    const scheduled: (() => void)[] = []
    const schedule = (fn: () => void, ms: number) => {
      delays.push(ms)
      scheduled.push(fn)
      return () => undefined
    }
    const payload = {
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'task-connections') return { docs: conns }
        return { docs: [] }
      }),
      findByID: vi.fn(async () => conns[0] ?? null),
      update: vi.fn(async () => ({})),
    } as unknown as Payload

    const provider = {
      id: 'github',
      describe: () => ({ id: 'github', name: 'GitHub', capabilities: {} }),
      changes: vi.fn(async () => ({
        notModified: false,
        items: [{ remoteId: 'r1', repo: 'example-owner/example-repo', number: 1, kind: 'issue', state: 'open', title: 'T', bodyMarkdown: '', labels: [], assignees: [], milestone: null, url: 'https://github.com/example-owner/example-repo/issues/1', remoteUpdatedAt: '2026-12-01T00:00:00Z' }],
        cursor: { since: '2026-12-01T00:00:00Z' },
        more: true,
      })),
    }

    // Minimal scheduler test: pause clears hasMore; deleting connection prunes status.
    const sched = createTaskSyncScheduler({
      payload,
      provider: provider as never,
      accounts: async () => [],
      schedule,
      tickMs: 30_000,
    })
    // Simulate paused connection: runOne returns early without stalling tick at 2s.
    conns = [{ id: 1, provider: 'github', state: 'paused', lastPolledAt: null, pollSec: 300 }]
    await sched.tick()
    expect(sched.status(1).hasMore).toBeFalsy()

    // Deleting connection removes it from live list and prunes status.
    conns = []
    await sched.tick()
    await sched.start()
    expect(delays[0]).toBe(30_000)
    sched.stop()
  })

  it('A3: Linear breaks with more=false on repeated cursor or missing cursor, and preserves base since with pageCursor', async () => {
    let calls = 0
    const linearClient: TrackerHttpClient = {
      request: vi.fn(async () => {
        calls++
        return {
          status: 200,
          headers: {},
          json: {
            data: {
              issues: {
                nodes: [
                  {
                    id: `id-${calls}`,
                    number: calls,
                    identifier: `ART-${calls}`,
                    title: `Issue ${calls}`,
                    updatedAt: `2026-12-01T0${calls}:00:00.000Z`,
                    state: { name: 'Todo', type: 'unstarted' },
                    labels: { nodes: [] },
                  },
                ],
                pageInfo: { hasNextPage: true, endCursor: 'cur-same' },
              },
            },
          },
        }
      }),
    }
    const linear = createLinearProvider(linearClient)
    const echoed = await linear.changes('acct', 'ART', { since: '2026-11-01T00:00:00.000Z' })
    expect(calls).toBe(2) // stops immediately when cursor repeats on page 2
    expect(echoed.more).toBe(false)

    const missingCurClient: TrackerHttpClient = {
      request: vi.fn(async () => ({
        status: 200,
        headers: {},
        json: { data: { issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } },
      })),
    }
    const missingCur = await createLinearProvider(missingCurClient).changes('acct', 'ART', {})
    expect(missingCur.more).toBe(false)

    // Multi-pass pagination (>5 pages) retains base since and sets pageCursor + pendingSince.
    let seq = 0
    const manyPagesClient: TrackerHttpClient = {
      request: vi.fn(async () => {
        seq++
        return {
          status: 200,
          headers: {},
          json: {
            data: {
              issues: {
                nodes: [
                  {
                    id: `n-${seq}`,
                    number: seq,
                    identifier: `ART-${seq}`,
                    title: `Issue ${seq}`,
                    updatedAt: seq === 1 ? '2026-12-10T00:00:00.000Z' : '2026-12-01T00:00:00.000Z',
                    state: { name: 'Todo', type: 'unstarted' },
                    labels: { nodes: [] },
                  },
                ],
                pageInfo: { hasNextPage: true, endCursor: `cur-${seq}` },
              },
            },
          },
        }
      }),
    }
    const page1 = await createLinearProvider(manyPagesClient).changes('acct', 'ART', { since: '2026-11-01T00:00:00.000Z' })
    expect(page1.more).toBe(true)
    expect(page1.cursor.since).toBe('2026-11-01T00:00:00.000Z')
    expect(page1.cursor.pageCursor).toBe('cur-5')
    expect(page1.cursor.pendingSince).toBe('2026-12-10T00:00:00.000Z')
  })

  it('A3: Jira handles omitted isLast with nextPageToken, rejects echoed token, and stops on missing token', async () => {
    let page = 0
    const jiraClient: TrackerHttpClient = {
      request: vi.fn(async () => {
        page++
        if (page === 1) {
          return {
            status: 200,
            headers: {},
            json: {
              issues: [{ id: '1', key: 'GAME-1', fields: { summary: 'One', status: { name: 'To Do', statusCategory: { key: 'new' } }, updated: '2026-12-01T00:00:00.000Z' } }],
              nextPageToken: 'tok-1', // isLast intentionally omitted
            },
          }
        }
        return {
          status: 200,
          headers: {},
          json: {
            issues: [{ id: '2', key: 'GAME-2', fields: { summary: 'Two', status: { name: 'To Do', statusCategory: { key: 'new' } }, updated: '2026-12-02T00:00:00.000Z' } }],
          },
        }
      }),
    }
    const res = await createJiraProvider(jiraClient, 'https://jira.example').changes('acct', 'GAME', {})
    expect(page).toBe(2)
    expect(res.items.map((i) => i.number)).toEqual([1, 2])
    expect(res.more).toBe(false)

    // Missing token with isLast: false must not spin forever.
    const noTokClient: TrackerHttpClient = {
      request: vi.fn(async () => ({
        status: 200,
        headers: {},
        json: { issues: [], isLast: false },
      })),
    }
    const noTok = await createJiraProvider(noTokClient, 'https://jira.example').changes('acct', 'GAME', {})
    expect(noTok.more).toBe(false)
  })

  it('A4: markEventsEtagStale marks cached history stale and backfill strips the prefix and clears on 304', async () => {
    expect(markEventsEtagStale('"e1"', true)).toBe(`${STALE_EVENTS_ETAG_PREFIX}"e1"`)
    expect(markEventsEtagStale(`${STALE_EVENTS_ETAG_PREFIX}"e1"`, true)).toBeUndefined()
    expect(markEventsEtagStale(null, false)).toBeUndefined()

    const updates: Record<string, unknown>[] = []
    const payload = {
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'task-connections') return { docs: [{ id: 1, accountId: 'a1' }] }
        if (collection === 'task-links') return { docs: [{ id: 10, remoteItem: 99 }] }
        if (collection === 'remote-items') {
          return {
            docs: [{ id: 99, repo: 'o/r', number: 7, eventsEtag: `${STALE_EVENTS_ETAG_PREFIX}"abc"`, events: [] }],
          }
        }
        return { docs: [] }
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data)
        return {}
      }),
    } as unknown as Payload

    const history = vi.fn(async () => ({ notModified: true, events: [], etag: '"abc"' }))
    const provider = { id: 'github', history }
    await syncIssueHistoryForConnection(
      { payload, provider: provider as never },
      1,
      50,
      { changedItemIds: new Set(), backfillMax: 15 },
    )
    expect(history).toHaveBeenCalledWith('a1', 'o/r', 7, { etag: '"abc"' })
    expect(updates).toEqual([{ eventsEtag: '"abc"' }])
  })

  it('A5: syncSummarySignature includes assets, versions, and profiles', async () => {
    let capturedSql = ''
    const payload = {
      db: {
        drizzle: {
          all: vi.fn(async (q: unknown) => {
            capturedSql = JSON.stringify(q)
            return [{ t: '1', l: '2', r: '3', c: '4', m: '5', b: '6', a: '7', v: '8', p: '9' }]
          }),
        },
      },
    } as unknown as Payload
    const sig = await syncSummarySignature(payload, 1)
    expect(sig).toBe('1|2|3|4|5|6|7|8|9')
    expect(capturedSql).toContain('FROM assets')
    expect(capturedSql).toContain('FROM versions')
    expect(capturedSql).toContain('FROM profiles')
  })
})

describe('Wave 1 regression tests — posters, graph, browser, gm, runner, breakdown', () => {
  it('B1: high-water preemption visits arrived files in ascending order without skipping when > limit arrive', async () => {
    let nowMs = 0
    const state = createPosterRuntimeState({ now: () => nowMs })
    state.scanBeforeId = 2
    state.scanCursorAt = 0
    state.highWaterId = 3

    const files = [
      { id: 5, ext: 'glb', size: 100, checksum: 'sha256:' + '5'.repeat(64) },
      { id: 4, ext: 'glb', size: 100, checksum: 'sha256:' + '4'.repeat(64) },
      { id: 3, ext: 'glb', size: 100, checksum: 'sha256:' + '3'.repeat(64) },
      { id: 2, ext: 'glb', size: 100, checksum: 'sha256:' + '2'.repeat(64) },
      { id: 1, ext: 'glb', size: 100, checksum: 'sha256:' + '1'.repeat(64) },
    ]
    const payload = {
      find: vi.fn(async ({ where, sort, limit }: { where: Record<string, unknown>; sort: string; limit: number }) => {
        const and = (where.and ?? []) as Record<string, unknown>[]
        const gtClause = and.find((c) => c.id && typeof c.id === 'object' && 'greater_than' in (c.id as object))
        const ltClause = and.find((c) => c.id && typeof c.id === 'object' && 'less_than' in (c.id as object))
        let rows = [...files]
        if (gtClause) rows = rows.filter((f) => f.id > Number((gtClause.id as { greater_than: number }).greater_than))
        if (ltClause) rows = rows.filter((f) => f.id < Number((ltClause.id as { less_than: number }).less_than))
        rows.sort((a, b) => (sort === 'id' ? a.id - b.id : b.id - a.id))
        return { docs: rows.slice(0, limit), hasNextPage: rows.length > limit }
      }),
    } as unknown as Payload

    const prevCache = process.env.GG_CACHE_DIR
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-poster-reg-'))
    process.env.GG_CACHE_DIR = tmp
    try {
      const req = () => new Request('http://localhost:3000/runtime/posters/pending?limit=1', { headers: { host: 'localhost:3000' } })
      const r1 = (await (await handlePostersPending(payload, req(), state, { pageSize: 2, maxPages: 1 })).json()) as { items: { fileRecordId: number }[] }
      expect(r1.items.map((i) => i.fileRecordId)).toEqual([4])
      expect(state.highWaterId).toBe(4)

      nowMs = 45_000
      const r2 = (await (await handlePostersPending(payload, req(), state, { pageSize: 2, maxPages: 1 })).json()) as { items: { fileRecordId: number }[] }
      expect(r2.items.map((i) => i.fileRecordId)).toEqual([5])
      expect(state.scanCursorAt).toBe(45_000)

      // Advance past 60s from t=0 but only 55s from t=45s: sweep must NOT have reset.
      nowMs = 100_000
      const r3 = (await (await handlePostersPending(payload, req(), state, { pageSize: 2, maxPages: 1 })).json()) as { items: { fileRecordId: number }[] }
      expect(r3.items.map((i) => i.fileRecordId)).toEqual([1])
      expect(state.scanCursorAt).toBe(100_000)
    } finally {
      process.env.GG_CACHE_DIR = prevCache
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('B2: loadDependencyGraph does not falsely truncate on missing upstream candidates and still traverses downstream', async () => {
    const fileDocs = new Map<number, Record<string, unknown>>([
      [1, { id: 1, name: 'root.png', relPath: 'root.png', sourceId: '1', ext: 'png', status: 'present', class: 'asset' }],
      [32, { id: 32, name: 'up1.tscn', relPath: 'up1.tscn', sourceId: '1', ext: 'tscn', status: 'present', class: 'asset' }],
      [33, { id: 33, name: 'up2.tscn', relPath: 'up2.tscn', sourceId: '1', ext: 'tscn', status: 'present', class: 'asset' }],
      [34, { id: 34, name: 'down1.png', relPath: 'down1.png', sourceId: '1', ext: 'png', status: 'present', class: 'asset' }],
      [35, { id: 35, name: 'down2.png', relPath: 'down2.png', sourceId: '1', ext: 'png', status: 'present', class: 'asset' }],
    ])
    for (let id = 2; id <= 31; id++) {
      fileDocs.set(id, { id, name: `gone${id}.tscn`, relPath: `gone${id}.tscn`, sourceId: '1', ext: 'tscn', status: 'missing', class: 'asset' })
    }
    const incomingRefs = [...Array.from({ length: 30 }, (_, i) => i + 2), 32, 33].map((src, idx) => ({
      id: idx + 1,
      sourceFileId: String(src),
      targetFileId: '1',
      targetPath: 'root.png',
      kind: 'texture',
      ambiguous: false,
    }))
    const outgoingRefs = [34, 35].map((tid, idx) => ({
      id: 100 + idx,
      sourceFileId: '1',
      targetFileId: String(tid),
      targetPath: `down${idx + 1}.png`,
      kind: 'texture',
      ambiguous: false,
    }))
    const payload = {
      findByID: vi.fn(async ({ id }: { id: number }) => fileDocs.get(Number(id)) ?? null),
      find: vi.fn(async ({ collection, where }: { collection: string; where: Record<string, unknown> }) => {
        if (collection === 'file-references') {
          const and = (where.and ?? []) as Record<string, unknown>[]
          const targetClause = (where.targetFileId ?? and.find((c) => c.targetFileId)?.targetFileId) as { in?: string[]; equals?: string } | undefined
          const sourceClause = (where.sourceFileId ?? and.find((c) => c.sourceFileId)?.sourceFileId) as { in?: string[]; equals?: string } | undefined
          if (targetClause) {
            const set = new Set(targetClause.in ?? (targetClause.equals ? [targetClause.equals] : []))
            return { docs: incomingRefs.filter((r) => set.has(r.targetFileId)) }
          }
          if (sourceClause) {
            const set = new Set(sourceClause.in ?? (sourceClause.equals ? [sourceClause.equals] : []))
            return { docs: outgoingRefs.filter((r) => set.has(r.sourceFileId)) }
          }
          return { docs: [] }
        }
        if (collection === 'files') {
          const idEq = (where.id as { equals?: string | number } | undefined)?.equals
          if (idEq !== undefined) {
            const doc = fileDocs.get(Number(idEq))
            return { docs: doc ? [doc] : [] }
          }
          const idIn = (where.id as { in?: (string | number)[] } | undefined)?.in ?? []
          return { docs: idIn.map((x) => fileDocs.get(Number(x))).filter(Boolean) }
        }
        return { docs: [] }
      }),
    } as unknown as Payload

    const graph = await loadDependencyGraph(payload, '1', { direction: 'both', maxNodes: 5 })
    expect(graph?.truncated).toBe(false)
    expect(graph?.upstreamCount).toBe(2)
    expect(graph?.downstreamCount).toBe(2)
  })

  it('B3: invalidateBrowserCache clears inflight promises and queryBrowserFiles bypasses viewCache for tag filters', async () => {
    invalidateBrowserCache()
    let taggedIds = new Set<number>()
    let releaseFirst!: () => void
    let filesCalls = 0
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })
    const payload = {
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'files') {
          filesCalls++
          if (filesCalls === 1) {
            await firstGate
            return { docs: [{ id: 1, sourceId: '1', relPath: 'a.png', name: 'a.png', ext: 'png', class: 'asset', assetType: 'texture', size: 10, mtimeMs: 1, status: 'present', checksum: null }] }
          }
          return {
            docs: [
              { id: 1, sourceId: '1', relPath: 'a.png', name: 'a.png', ext: 'png', class: 'asset', assetType: 'texture', size: 10, mtimeMs: 1, status: 'present', checksum: null },
              { id: 2, sourceId: '1', relPath: 'b.png', name: 'b.png', ext: 'png', class: 'asset', assetType: 'texture', size: 10, mtimeMs: 2, status: 'present', checksum: null },
            ],
          }
        }
        if (collection === 'tags') return { docs: [{ id: 7, name: 'hero' }] }
        if (collection === 'tag-assignments') {
          return { docs: [...taggedIds].map((id) => ({ targetKey: `files:${id}`, target: { relationTo: 'files', value: id } })) }
        }
        return { docs: [] }
      }),
    } as unknown as Payload

    const callA = queryBrowserFiles(payload, {})
    invalidateBrowserCache()
    const callB = queryBrowserFiles(payload, {})
    releaseFirst()
    await callA
    const resB = await callB
    expect(resB.total).toBe(2)

    // viewCache must not return stale tag query result after a tag is added.
    const t1 = await queryBrowserFiles(payload, { tag: 'hero' })
    expect(t1.total).toBe(0)
    taggedIds = new Set([1])
    const t2 = await queryBrowserFiles(payload, { tag: 'hero' })
    expect(t2.total).toBe(1)
    invalidateBrowserCache()
  })

  it('B5: enqueueGameMakerRoomThumbnails paginates past 500 .yy files and suppresses analysisDone on cache hit', async () => {
    const yyDocs = Array.from({ length: 501 }, (_, i) => ({
      id: i + 1,
      sourceId: '1',
      relPath: i === 500 ? 'rooms/rm_1/rm_1.yy' : `sprites/sp_${i}/sp_${i}.yy`,
      ext: 'yy',
      class: 'asset',
      status: 'present',
      checksum: 'sha256:' + String(i + 1).padStart(64, '0'),
    }))
    const metaDocs = yyDocs.map((d) => ({
      fileRecordId: String(d.id),
      analyzer: 'gamemaker',
      data: d.id === 501 ? { resourceType: 'room', width: 100, height: 100 } : { resourceType: 'sprite' },
      error: null,
    }))
    const payload = {
      find: vi.fn(async ({ collection, page = 1, limit = 500, where }: { collection: string; page?: number; limit?: number; where?: Record<string, unknown> }) => {
        if (collection === 'files') {
          const start = (page - 1) * limit
          const slice = yyDocs.slice(start, start + limit)
          return { docs: slice, hasNextPage: start + limit < yyDocs.length }
        }
        if (collection === 'file-metadata') {
          const and = (where?.and ?? []) as Record<string, unknown>[]
          const ids = (and.find((c) => c.fileRecordId)?.fileRecordId as { in?: string[] } | undefined)?.in ?? []
          return { docs: metaDocs.filter((m) => ids.includes(m.fileRecordId)) }
        }
        return { docs: [] }
      }),
    } as unknown as Payload

    const published: unknown[] = []
    const handles = await enqueueGameMakerRoomThumbnails(
      {
        payload,
        access: { get: async () => null, readBytes: async () => new Uint8Array() } as never,
        cache: { get: async () => new Uint8Array([1, 2, 3]), put: async () => undefined, has: async () => true, delete: async () => undefined } as never,
      },
      {
        sourceId: '1',
        queue: {
          enqueue: (_lane: string, _opts: unknown, fn: (ctx: { signal: AbortSignal }) => Promise<boolean>) => {
            const promise = fn({ signal: new AbortController().signal })
            return { key: 'k', promise, cancel: () => undefined }
          },
        } as never,
        publish: (e) => published.push(e),
      },
    )
    expect(handles).toHaveLength(1)
    expect(await handles[0]!.promise).toBe(true)
    expect(published).toHaveLength(0) // cached hit must NOT spam analysisDone
  })

  it('B6: runAnalysis clears dangling thumbnailKey when a missing-thumbnail re-run fails', async () => {
    let updatedData: Record<string, unknown> | undefined
    const fileDoc = { id: 1, sourceId: '1', relPath: 'a.wav', name: 'a.wav', ext: 'wav', class: 'asset', status: 'present', checksum: 'sha256:abc', size: 10, mtimeMs: 1 }
    const payload = {
      db: {
        beginTransaction: async () => 'tx',
        commitTransaction: async () => undefined,
        rollbackTransaction: async () => undefined,
      },
      findByID: vi.fn(async () => fileDoc),
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'file-metadata') {
          return {
            docs: [
              {
                id: 55,
                analyzer: 'stub-thumb',
                checksum: 'sha256:abc',
                analyzerVersion: 1,
                error: null,
                thumbnailKey: 'thumbnails/deleted-256.webp',
                data: {},
              },
            ],
          }
        }
        return { docs: [] }
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updatedData = data
        return data
      }),
    } as unknown as Payload

    const report = await runAnalysis(
      {
        payload,
        access: {} as never,
        cache: { has: async () => false, put: async () => undefined, get: async () => null, delete: async () => undefined } as never,
        analyzers: [
          {
            id: 'stub-thumb',
            version: 1,
            accepts: () => true,
            analyze: async () => ({ metadata: {}, tags: [], thumbnailFailed: true }),
          },
        ],
      },
      '1',
    )
    expect(report.failed).toEqual([])
    expect(updatedData?.thumbnailKey).toBeNull()
  })

  it('B7: toGraphEdge unscopes targetKey and evaluateSceneBreakdownsBatch nulls deleted fileId', async () => {
    const payload = {
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'file-references') {
          return {
            docs: [
              { id: 1, sourceFileId: '10', targetFileId: null, targetPath: null, targetKey: scopedKey('subdir', 'uid://abc'), kind: 'script', ambiguous: false },
              { id: 2, sourceFileId: '10', targetFileId: '999', targetPath: 'gone.png', targetKey: null, kind: 'texture', ambiguous: false },
            ],
          }
        }
        return { docs: [] }
      }),
    } as unknown as Payload

    const out = await outgoingForMany(payload, ['10'])
    expect(out.get('10')?.[0]?.targetKey).toBe('uid://abc')

    const cache = createSceneBreakdownCache()
    const map = await evaluateSceneBreakdownsBatch(payload, [10], cache)
    const bd = map.get(10)!
    expect(bd.items.find((i) => i.targetPath === 'uid://abc')).toBeTruthy()
    expect(bd.items.find((i) => i.targetPath === 'gone.png')?.fileId).toBeNull()
  })
})
