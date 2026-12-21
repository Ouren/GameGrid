import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { dispatchAgentRequest } from '@/agent/dispatch'
import { createMcpHandler } from '@/agent/mcpProtocol'
import { currentOs } from '@/storage'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-agent-writes-db-')
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-agent-writes-ud-'))
const prevUd = process.env.GG_USER_DATA_DIR
const prevForce = process.env.GG_AGENT_ACCESS_FORCE
const prevWrites = process.env.GG_AGENT_WRITES_FORCE
const prevToken = process.env.GG_AGENT_TOKEN

const TOKEN = 'test-agent-writes-token'
let payload: Payload

beforeAll(async () => {
  process.env.GG_USER_DATA_DIR = userDataDir
  process.env.GG_AGENT_ACCESS_FORCE = '1'
  process.env.GG_AGENT_TOKEN = TOKEN
  payload = await boot()
})

beforeEach(() => {
  process.env.GG_AGENT_ACCESS_FORCE = '1'
  process.env.GG_AGENT_WRITES_FORCE = '0'
})

afterAll(async () => {
  await payload?.destroy?.()
  if (prevUd === undefined) delete process.env.GG_USER_DATA_DIR
  else process.env.GG_USER_DATA_DIR = prevUd
  if (prevForce === undefined) delete process.env.GG_AGENT_ACCESS_FORCE
  else process.env.GG_AGENT_ACCESS_FORCE = prevForce
  if (prevWrites === undefined) delete process.env.GG_AGENT_WRITES_FORCE
  else process.env.GG_AGENT_WRITES_FORCE = prevWrites
  if (prevToken === undefined) delete process.env.GG_AGENT_TOKEN
  else process.env.GG_AGENT_TOKEN = prevToken
  fs.rmSync(userDataDir, { recursive: true, force: true })
})

function req(method: string, urlPath: string, body?: unknown, token = TOKEN): Request {
  return new Request(`http://127.0.0.1:4123${urlPath}`, {
    method,
    headers: {
      Host: '127.0.0.1:4123',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

describe('MCP Phase 2 scoped agent writes', () => {
  it('refuses POST with 403 when writes are disabled, and allows audited reversible writes when enabled', async () => {
    const proj = await payload.create({ collection: 'projects', data: { name: 'AgentWritesProj' } })
    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: 'Art', project: proj.id, mappings: { [currentOs()]: 'Z:/fake-aw' }, caseSensitive: 'auto' },
    })
    const meshFile = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'hero.glb',
      name: 'hero.glb',
      ext: 'glb',
      assetType: 'model',
      identityKey: identityKey('hero.glb', false),
      size: 1024,
    })
    const codeFile = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'hero.gd',
      name: 'hero.gd',
      ext: 'gd',
      assetType: 'code',
      class: 'code',
      identityKey: identityKey('hero.gd', false),
      size: 512,
    })
    const asset = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'Hero', assetType: 'character', status: 'todo', files: [meshFile.id] },
    })
    const version = await payload.create({
      collection: 'versions',
      data: { asset: asset.id, files: [meshFile.id], reviewStatus: 'pending' },
    })

    // Writes off -> 403
    const denied = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: meshFile.id, tag: 'hero' }),
      payload,
    )
    expect(denied.status).toBe(403)

    // Enable writes
    process.env.GG_AGENT_WRITES_FORCE = '1'

    // Code file refused
    const codeDenied = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: codeFile.id, tag: 'bad' }),
      payload,
    )
    expect(codeDenied.status).toBe(403)

    // Add tag + non-overwriting duplicate check
    const addRes = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: meshFile.id, tag: 'Needs Polish' }),
      payload,
    )
    expect(addRes.status).toBe(201)
    const addJson = (await addRes.json()) as { created: boolean; actionId: string; overrideId: number }
    expect(addJson.created).toBe(true)

    const dupRes = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: meshFile.id, tag: 'Needs Polish' }),
      payload,
    )
    expect(dupRes.status).toBe(200)
    expect(((await dupRes.json()) as { alreadyPresent: boolean }).alreadyPresent).toBe(true)

    // Undo tag
    const undoRes = await dispatchAgentRequest(
      req('POST', `/agent/v1/actions/${addJson.actionId}/undo`, {}),
      payload,
    )
    expect(undoRes.status).toBe(200)
    const afterUndo = await payload
      .findByID({ collection: 'tag-overrides', id: addJson.overrideId })
      .catch(() => null)
    expect(afterUndo).toBeNull()

    // Create review queue + undo
    const qRes = await dispatchAgentRequest(
      req('POST', '/agent/v1/review-queues', {
        projectId: proj.id,
        name: 'Triage Queue',
        versionIds: [version.id],
      }),
      payload,
    )
    expect(qRes.status).toBe(201)
    const qJson = (await qRes.json()) as { playlistId: number; actionId: string }
    const qUndo = await dispatchAgentRequest(
      req('POST', `/agent/v1/actions/${qJson.actionId}/undo`, {}),
      payload,
    )
    expect(qUndo.status).toBe(200)

    // Draft Ship Gate report
    const repRes = await dispatchAgentRequest(
      req('POST', '/agent/v1/ship-gate/report', { projectId: proj.id }),
      payload,
    )
    expect(repRes.status).toBe(200)
    const repJson = (await repRes.json()) as { markdown: string }
    expect(repJson.markdown).toContain('# Ship Gate Report — AgentWritesProj')

    // List actions
    const listRes = await dispatchAgentRequest(req('GET', '/agent/v1/actions'), payload)
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { actions: { id: string }[] }
    expect(listJson.actions.length).toBeGreaterThanOrEqual(3)

    // MCP protocol handler routes POST tools cleanly
    const handler = createMcpHandler({
      getJson: async () => ({ ok: true }),
      postJson: async (p, b) => ({ posted: p, body: b }),
    })
    const mcpRes = await handler({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'gg_draft_ship_gate_report', arguments: { projectId: Number(proj.id) } },
    })
    expect(mcpRes?.result).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('/agent/v1/ship-gate/report') }],
    })
  })
})
