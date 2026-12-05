/**
 * Proves the modular tracker seam end-to-end:
 * - Built-in descriptors (GitHub, GitLab w/ nested subgroups + self-hosted, Forgejo, Gitea)
 * - Registry isolation, duplicate checks, unknown host rejection
 * - Full sync + local edit + Send + task-events source logging with ONLY the test-only `fake` tracker
 * - Graceful read-only degradation when a linked task's tracker is unregistered
 * - Parity between /runtime/tasks/:id/tracker and legacy /runtime/tasks/:id/github handlers
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { handleTaskGithub, handleTaskTracker } from '@/tasks/httpSync'
import { listTrackers, parseAnyRef, registerTracker, resetTrackersForTests, trackerFor, unregisterTracker } from '@/tasks/providers/registry'
import { describeTracker, forgejoDescriptor, giteaDescriptor, githubDescriptor, gitlabDescriptor } from '@/tasks/providers/tracker'
import { COLLECTIONS, linkTask, syncConnection } from '@/tasks/sync/engine'
import { setTaskSyncRuntime } from '@/tasks/sync/runtime'
import { sendTask, syncView } from '@/tasks/sync/writes'

import { createFakeTracker } from '../helpers/fakeTracker'
import { bootPayload } from '../helpers/indexMatchesDisk'

describe('tracker descriptors & registry (pure)', () => {
  afterEach(() => resetTrackersForTests())

  it('parses GitHub, GitLab (subgroups & self-hosted), Forgejo and Gitea refs without guessing unknown hosts', () => {
    expect(githubDescriptor.parseRef('studio/game#12')).toEqual({ container: 'studio/game', key: '12', number: 12 })
    expect(githubDescriptor.parseRef('https://github.com/example-owner/example-repo/issues/12')).toEqual({ container: 'example-owner/example-repo', key: '12', number: 12 })
    expect(githubDescriptor.parseRef('https://example.invalid/studio/game/issues/12')).toBeNull()

    expect(gitlabDescriptor.parseRef('org/games/fps#42')).toEqual({ container: 'org/games/fps', key: '42', number: 42 })
    expect(gitlabDescriptor.parseRef('https://git.studio.local/org/games/fps/-/issues/42', undefined, 'https://git.studio.local')).toEqual({
      container: 'org/games/fps',
      key: '42',
      number: 42,
    })
    expect(gitlabDescriptor.itemUrl({ container: 'org/games/fps', key: '42', number: 42 }, 'https://git.studio.local')).toBe(
      'https://git.studio.local/org/games/fps/-/issues/42',
    )

    expect(forgejoDescriptor.parseRef('https://code.studio.local/team/art/issues/7', undefined, 'https://code.studio.local')).toEqual({
      container: 'team/art',
      key: '7',
      number: 7,
    })
    expect(giteaDescriptor.capabilities.selfHosted).toBe(true)
    expect(describeTracker('unknown-tracker').name).toBe('Unknown-tracker')
  })

  it('registers trackers, rejects duplicates, parses registered refs, and returns null for unknown hosts', () => {
    const fake = createFakeTracker()
    registerTracker(fake)
    expect(() => registerTracker(fake)).toThrow(/already registered/)
    expect(trackerFor('fake')?.descriptor.name).toBe('Fake Tracker')
    expect(trackerFor('nope')).toBeNull()
    expect(listTrackers().map((d) => d.kind)).toEqual(['fake'])

    expect(parseAnyRef('FAKE-7')).toEqual({ kind: 'fake', ref: { container: 'fake/board', key: 'FAKE-7', number: 7 } })
    expect(parseAnyRef('https://example.invalid/x/y/issues/3')).toBeNull()
  })

  it('writes.ts and screenTypes.ts contain no hard-coded github string literals', () => {
    for (const rel of ['src/tasks/sync/writes.ts', 'src/tasks/sync/screenTypes.ts']) {
      const text = fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
      expect(text).not.toMatch(/['"]github['"]/)
    }
  })
})

describe('tracker seam end-to-end with fake tracker', () => {
  let payload: Payload
  let close: () => Promise<void>

  beforeAll(async () => {
    const booted = await bootPayload()
    payload = booted.payload
    close = booted.close
  })

  afterAll(async () => {
    setTaskSyncRuntime(undefined)
    resetTrackersForTests()
    await close?.()
  })

  afterEach(() => {
    setTaskSyncRuntime(undefined)
    resetTrackersForTests()
  })

  it('syncs, links, sends, records source="fake" in task-events, and degrades cleanly when unregistered', async () => {
    const fake = createFakeTracker({
      items: [
        {
          remoteId: 'fake-1',
          repo: 'fake/board',
          number: 7,
          kind: 'issue',
          state: 'open',
          stateReason: null,
          title: 'Rig hero mesh',
          bodyMarkdown: '',
          labels: [],
          assignees: [],
          milestone: null,
          url: 'https://fake.invalid/fake/board/tickets/7',
          remoteUpdatedAt: '2026-12-04T12:00:00.000Z',
        },
      ],
    })
    setTaskSyncRuntime({ provider: fake.provider, accounts: fake.accounts!, writer: fake.writer })

    const project = await payload.create({ collection: 'projects', data: { name: 'Fake Tracker Project' }, depth: 0 })
    const conn = (await payload.create({
      collection: COLLECTIONS.connections as never,
      data: {
        project: project.id,
        provider: 'fake',
        instanceUrl: 'https://fake.invalid',
        accountId: fake.account.accountId,
        accountUserId: 9001,
        mode: 'two-way',
        repos: [{ fullName: 'fake/board', repoId: 777 }],
      } as never,
      depth: 0,
    })) as unknown as { id: number }

    const synced = await syncConnection({ payload, provider: fake.provider, accounts: fake.accounts! }, Number(conn.id))
    expect(synced.error).toBeUndefined()
    expect(synced.items).toBe(1)

    const task = (await payload.create({
      collection: 'tasks',
      data: { project: project.id, title: 'Local draft', status: 'todo' } as never,
      depth: 0,
    })) as unknown as { id: number; ref: number }

    const linked = await linkTask(
      { payload, provider: fake.provider, accounts: fake.accounts! },
      { taskId: Number(task.id), connectionId: Number(conn.id), ref: 'FAKE-7', dryRun: false },
    )
    expect(linked.linked).toBe(true)

    // Verify task-events recorded source: 'fake' (not 'github').
    const events = await payload.find({
      collection: 'task-events' as never,
      where: { task: { equals: task.ref } } as never,
      depth: 0,
    })
    expect((events.docs as unknown as { source?: string }[]).some((e) => e.source === 'fake')).toBe(true)

    // Edit title locally and Send through the fake writer.
    await payload.update({ collection: 'tasks', id: task.id, data: { title: 'Rig hero mesh v2' } as never, depth: 0 })
    const sent = await sendTask({ payload, provider: fake.provider, writer: fake.writer, accounts: fake.accounts! }, Number(task.id))
    expect(sent.kind).toBe('sent')
    expect(fake.sends).toHaveLength(1)
    expect(fake.sends[0].changes.title).toBe('Rig hero mesh v2')

    // Verify /tracker and legacy /github routes return identical payloads.
    const [rNew, rOld] = await Promise.all([handleTaskTracker(payload, String(task.id)), handleTaskGithub(payload, String(task.id))])
    expect(rNew.status).toBe(200)
    expect(rOld.status).toBe(200)
    const bodyNew = await rNew.json()
    const bodyOld = await rOld.json()
    expect(bodyNew).toEqual(bodyOld)
    expect(bodyNew.sync.tracker.kind).toBe('fake')
    expect(bodyNew.sync.tracker.name).toBe('Fake Tracker')
    expect(bodyNew.sync.tracker.itemNoun).toBe('ticket')
    expect(bodyNew.sync.tracker.capabilities.customFields).toBe(false)

    // Unregister the fake tracker: syncView must degrade cleanly without throwing.
    unregisterTracker('fake')
    const linkDoc = (await payload.find({ collection: COLLECTIONS.links as never, where: { task: { equals: task.id } } as never, limit: 1, depth: 0 })).docs[0] as unknown as Record<string, unknown> & { id: number }
    const itemDoc = (await payload.findByID({ collection: COLLECTIONS.items as never, id: Number(linkDoc.remoteItem), depth: 0 })) as unknown as Record<string, unknown> & { id: number }
    const unavailableView = await syncView(payload, undefined, linkDoc, itemDoc)
    expect(unavailableView.tracker?.unavailable).toBe(true)
    expect(unavailableView.canSend).toEqual({ ok: false, why: 'not-found' })
  })
})
