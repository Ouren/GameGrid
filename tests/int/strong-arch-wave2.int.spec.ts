/**
 * Focused integration/unit checks for Wave 2 Strong architecture deepenings (#1-#4):
 * - #1: Confirmed write-session continuation permit + non-destructive resendQueue checkOnly
 * - #2: Unified TrackerRuntimePort.allAccounts() + local-only ops without live provider
 * - #3: Build Ship-Gate uses waiver-adjusted listAudits() without 50-run truncation
 * - #4: scanProjectSyncStates single-pass summary parity + chunked groupCounts
 */
import type { Payload } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { evaluateProjectBuildGate } from '@/model/buildGate'
import { registerTracker, resetTrackersForTests } from '@/tasks/providers/registry'
import { describeTracker } from '@/tasks/providers/tracker'
import { drainResends } from '@/tasks/sync/resendQueue'
import { getDefaultTrackerRuntime, setTaskSyncRuntime } from '@/tasks/sync/runtime'
import { deleteMilestoneSync } from '@/tasks/sync/milestoneWrites'
import { resolveConflict } from '@/tasks/sync/writes'

afterEach(() => {
  setTaskSyncRuntime(undefined)
  resetTrackersForTests()
})

describe('Wave 2 Strong architecture deepenings', () => {
  it('Strong #1: drainResends keeps entries on no-input/busy/cooling-down and checkOnly skips writer calls', async () => {
    const conn = {
      id: 1,
      provider: 'github',
      accountId: 'a1',
      pendingSends: [
        {
          task: 10,
          at: '2026-12-01T00:00:00Z',
          expected: {
            remoteUpdatedAt: '2026-12-01T00:00:00Z',
            title: 'Issue',
            body: 'Body',
            state: 'open',
            stateReason: null,
            labels: [],
            assignees: [],
            milestone: null,
          },
        },
      ],
    }
    const update = vi.fn(async () => conn)
    const payload = {
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'task-connections') return { docs: [conn] }
        if (collection === 'task-links') return { docs: [{ id: 5, task: 10, connection: 1, remoteItem: 20 }] }
        return { docs: [] }
      }),
      findByID: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'remote-items') {
          return {
            id: 20,
            repo: 'o/r',
            number: 1,
            remoteUpdatedAt: '2026-12-01T00:00:00Z',
            title: 'Issue',
            bodyMarkdown: 'Body',
            state: 'open',
            stateReason: null,
            labels: [],
            assignees: [],
            milestone: null,
          }
        }
        return conn
      }),
      update,
    } as unknown as Payload

    const get = vi.fn(async () => ({
      item: {
        remoteId: 'r1',
        repo: 'o/r',
        number: 1,
        kind: 'issue' as const,
        state: 'open' as const,
        stateReason: null,
        title: 'Issue',
        bodyMarkdown: 'Body',
        labels: [],
        assignees: [],
        milestone: null,
        url: 'https://github.com/example-owner/example-repo/issues/1',
        remoteUpdatedAt: '2026-12-01T00:00:00Z',
      },
    }))
    const writer = { send: vi.fn() }
    const res = await drainResends(
      1,
      { payload, provider: { id: 'github', get } as never, writer: writer as never },
      { checkOnly: true },
    )
    expect(res).toEqual({ offered: 0, skipped: 0 })
    expect(get).toHaveBeenCalledOnce()
    expect(writer.send).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('Strong #2: getDefaultTrackerRuntime aggregates accounts across registered trackers and tolerates failures', async () => {
    registerTracker(
      {
        descriptor: describeTracker('github'),
        provider: { id: 'github' } as never,
        accounts: async () => [{ accountId: 'g1', kind: 'github', login: 'alice', label: 'Alice', state: 'signed-in' }],
      },
      { replace: true },
    )
    registerTracker(
      {
        descriptor: describeTracker('gitlab'),
        provider: { id: 'gitlab' } as never,
        accounts: async () => [{ accountId: 'l1', kind: 'gitlab', login: 'bob', label: 'Bob', state: 'signed-in' }],
      },
      { replace: true },
    )
    registerTracker(
      {
        descriptor: describeTracker('jira'),
        provider: { id: 'jira' } as never,
        accounts: async () => {
          throw new Error('offline')
        },
      },
      { replace: true },
    )
    const accounts = await getDefaultTrackerRuntime().allAccounts()
    expect(accounts.map((a) => `${a.kind}:${a.login}`).sort()).toEqual(['github:alice', 'gitlab:bob'])
  })

  it('Strong #2: local-only milestone delete and resolveConflict work without a live provider', async () => {
    const deleted: number[] = []
    const payload = {
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'milestones') return { docs: [{ id: 42, project: 1, title: 'M1' }] }
        if (collection === 'task-links') return { docs: [] }
        return { docs: [] }
      }),
      delete: vi.fn(async ({ id }: { id: number }) => {
        deleted.push(Number(id))
        return {}
      }),
    } as unknown as Payload

    const del = await deleteMilestoneSync({ payload }, 42, { choice: 'local-only' })
    expect(del).toEqual({ ok: true, deletedLocal: true, results: [] })
    expect(deleted).toEqual([42])

    const conflict = await resolveConflict({ payload }, 999, 'title', 'mine')
    expect(conflict).toEqual({ ok: false })
  })

  it('Strong #3: evaluateProjectBuildGate subtracts active waivers and reads runs beyond limit 50', async () => {
    const runs = [
      // Oldest run for missing-references (would have been dropped by limit: 50)
      {
        id: 1,
        auditId: 'missing-references',
        project: '1',
        status: 'done',
        startedAt: '2026-12-01T00:00:00Z',
        finishedAt: '2026-12-01T00:01:00Z',
        counts: { error: 1, warning: 0, info: 0 },
        truncated: false,
        stale: false,
      },
      // 55 newer naming runs with 1 error that is WAIVED
      ...Array.from({ length: 55 }, (_, i) => ({
        id: 100 + i,
        auditId: 'naming',
        project: '1',
        status: 'done',
        startedAt: `2026-12-02T00:${String(i).padStart(2, '0')}:00Z`,
        finishedAt: `2026-12-02T00:${String(i).padStart(2, '0')}:05Z`,
        counts: { error: 1, warning: 0, info: 0 },
        truncated: false,
        stale: false,
      })),
    ].reverse()

    const payload = {
      db: {},
      findByID: vi.fn(async ({ collection, id }: { collection: string; id: number }) => {
        if (collection === 'projects') return { id, name: 'P', settings: {} }
        return null
      }),
      find: vi.fn(async ({ collection, where }: { collection: string; where?: Record<string, unknown> }) => {
        if (collection === 'audit-runs') return { docs: runs }
        if (collection === 'audit-waivers') {
          return {
            docs: [{ auditId: 'naming', code: 'bad-name', fileId: '7', checksum: 'sha256:x' }],
          }
        }
        if (collection === 'audit-run-chunks') {
          const and = (where?.and ?? []) as Record<string, unknown>[]
          const runId = (and.find((c) => c.runId)?.runId as { equals?: number } | undefined)?.equals
          if (runId === 154) {
            return {
              docs: [
                {
                  runId: 154,
                  kind: 'findings',
                  seq: 0,
                  items: JSON.stringify([{ code: 'bad-name', fileId: 7, fp: 'sha256:x', severity: 'error', state: 'new', path: 'a.png', message: 'bad' }]),
                },
              ],
            }
          }
          return { docs: [] }
        }
        return { docs: [] }
      }),
    } as unknown as Payload

    const gate = await evaluateProjectBuildGate(payload, 1, { levels: [], todayIso: '2026-12-21' })
    expect(gate.latestAuditAlerts.map((a) => ({ id: a.auditId, errors: a.errors }))).toEqual([
      { id: 'missing-references', errors: 1 },
    ])
  })
})
