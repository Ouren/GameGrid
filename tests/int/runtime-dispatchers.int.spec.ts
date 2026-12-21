import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { dispatchAuditRequest } from '@/audits/http'
import {
  dispatchMilestoneRequest,
  dispatchTaskConnectionsRequest,
  dispatchTaskItemRequest,
} from '@/tasks/httpSync'

const fakePayload = {
  async find() {
    return { docs: [], totalDocs: 0, hasNextPage: false }
  },
  async findByID() {
    return null
  },
} as unknown as Payload

const makeReq = (path: string, method = 'GET') =>
  new Request(`http://127.0.0.1:3000${path}`, {
    method,
    headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
  })

describe('runtime catch-all HTTP dispatchers', () => {
  it('enforces 404/405 and dispatches valid audit routes', async () => {
    expect((await dispatchAuditRequest(fakePayload, makeReq('/runtime/audits', 'POST'), [])).status).toBe(405)
    expect((await dispatchAuditRequest(fakePayload, makeReq('/runtime/audits/waivers', 'PATCH'), ['waivers'])).status).toBe(405)
    expect((await dispatchAuditRequest(fakePayload, makeReq('/runtime/audits/nope', 'GET'), ['nope'])).status).toBe(404)
    expect((await dispatchAuditRequest(fakePayload, makeReq('/runtime/audits/1/run', 'GET'), ['1', 'run'])).status).toBe(405)
    expect((await dispatchAuditRequest(fakePayload, makeReq('/runtime/audits/runs/1/export', 'POST'), ['runs', '1', 'export'])).status).toBe(405)
    expect((await dispatchAuditRequest(fakePayload, makeReq('/runtime/audits/waivers/1', 'GET'), ['waivers', '1'])).status).toBe(405)
  })

  it('enforces 404/405 on task-connections, milestones, and tasks dispatchers (including legacy github/* aliases)', async () => {
    expect((await dispatchTaskConnectionsRequest(fakePayload, makeReq('/runtime/task-connections', 'DELETE'), [])).status).toBe(405)
    expect((await dispatchTaskConnectionsRequest(fakePayload, makeReq('/runtime/task-connections/repos', 'POST'), ['repos'])).status).toBe(405)
    expect((await dispatchTaskConnectionsRequest(fakePayload, makeReq('/runtime/task-connections/1/sync', 'GET'), ['1', 'sync'])).status).toBe(405)
    expect((await dispatchTaskConnectionsRequest(fakePayload, makeReq('/runtime/task-connections/1/unknown', 'GET'), ['1', 'unknown'])).status).toBe(404)

    expect((await dispatchMilestoneRequest(fakePayload, '1', makeReq('/runtime/milestones/1/progress', 'POST'), ['progress'])).status).toBe(405)
    expect((await dispatchMilestoneRequest(fakePayload, '1', makeReq('/runtime/milestones/1/send', 'GET'), ['send'])).status).toBe(405)
    expect((await dispatchMilestoneRequest(fakePayload, '1', makeReq('/runtime/milestones/1/nope', 'POST'), ['nope'])).status).toBe(404)

    expect((await dispatchTaskItemRequest(fakePayload, '1', makeReq('/runtime/tasks/1/github', 'POST'), ['github'])).status).toBe(405)
    expect((await dispatchTaskItemRequest(fakePayload, '1', makeReq('/runtime/tasks/1/github/send', 'GET'), ['github', 'send'])).status).toBe(405)
    expect((await dispatchTaskItemRequest(fakePayload, '1', makeReq('/runtime/tasks/1/tracker/send', 'GET'), ['tracker', 'send'])).status).toBe(405)
    expect((await dispatchTaskItemRequest(fakePayload, '1', makeReq('/runtime/tasks/1/tracker/comments/opt-in', 'GET'), ['tracker', 'comments', 'opt-in'])).status).toBe(405)
    expect((await dispatchTaskItemRequest(fakePayload, '1', makeReq('/runtime/tasks/1/nope', 'GET'), ['nope'])).status).toBe(404)

    // Valid legacy alias routes through to the handler (returns 404 from fakePayload lookup, not 405)
    const ghGet = await dispatchTaskItemRequest(fakePayload, '1', makeReq('/runtime/tasks/1/github', 'GET'), ['github'])
    expect(ghGet.status).toBe(404)
    const body = (await ghGet.json()) as { error?: string }
    expect(body.error).not.toBe('not found')
  })
})
