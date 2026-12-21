import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { dispatchAgentRequest } from '@/agent/dispatch'
import { createMcpHandler } from '@/agent/mcpProtocol'
import { GET as getAgentActionsUi, POST as postAgentActionsUi } from '@/app/(frontend)/runtime/agent-actions/route'
import { saveResult } from '@/audits/store'
import { fingerprint } from '@/audits/waivers'
import { currentOs } from '@/storage'
import { listAgentAuditEntries } from '@/storage/agentAuditLog'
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

    // Writes off -> status reflects readOnly: true, POST -> 403
    const statusOff = await dispatchAgentRequest(req('GET', '/agent/v1/status'), payload)
    expect(statusOff.status).toBe(200)
    expect(await statusOff.json()).toMatchObject({ ok: true, readOnly: true, writesEnabled: false })

    const denied = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: meshFile.id, tag: 'hero' }),
      payload,
    )
    expect(denied.status).toBe(403)

    // Enable writes
    process.env.GG_AGENT_WRITES_FORCE = '1'

    const statusOn = await dispatchAgentRequest(req('GET', '/agent/v1/status'), payload)
    expect(statusOn.status).toBe(200)
    expect(await statusOn.json()).toMatchObject({ ok: true, readOnly: false, writesEnabled: true })

    // dryRun tag on code file still refused with 403
    const dryCode = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: codeFile.id, tag: 'bad', dryRun: true }),
      payload,
    )
    expect(dryCode.status).toBe(403)

    // dryRun tag creates no tag, override, or audit entry
    const dryCountBefore = listAgentAuditEntries(200).length
    const dryTag = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: meshFile.id, tag: 'Needs Polish', dryRun: true }),
      payload,
    )
    expect(dryTag.status).toBe(200)
    expect(await dryTag.json()).toMatchObject({
      dryRun: true,
      wouldCreate: true,
      alreadyPresent: false,
      existingAction: null,
      tag: 'needs polish',
    })
    expect(listAgentAuditEntries(200).length).toBe(dryCountBefore)
    const createdTagCheck = await payload.find({
      collection: 'tags',
      where: { name: { equals: 'needs polish' } },
      limit: 1,
      depth: 0,
    })
    expect(createdTagCheck.docs).toHaveLength(0)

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

    const dryDupRes = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: meshFile.id, tag: 'Needs Polish', dryRun: true }),
      payload,
    )
    expect(dryDupRes.status).toBe(200)
    expect(await dryDupRes.json()).toMatchObject({
      dryRun: true,
      wouldCreate: false,
      alreadyPresent: true,
      existingAction: 'add',
    })

    // Undo tag with empty HTTP body (no JSON payload required on undo)
    const undoRes = await dispatchAgentRequest(
      new Request(`http://127.0.0.1:4321/agent/v1/actions/${addJson.actionId}/undo`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}` },
      }),
      payload,
    )
    expect(undoRes.status).toBe(200)
    const afterUndo = await payload
      .findByID({ collection: 'tag-overrides', id: addJson.overrideId })
      .catch(() => null)
    expect(afterUndo).toBeNull()

    // Non-object JSON bodies return 400; oversized body returns 413
    for (const rawBody of ['[]', 'null', '"str"', '123']) {
      const badJson = await dispatchAgentRequest(
        new Request('http://127.0.0.1:4321/agent/v1/tags', {
          method: 'POST',
          headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
          body: rawBody,
        }),
        payload,
      )
      expect(badJson.status).toBe(400)
    }
    const hugeBody = await dispatchAgentRequest(
      new Request('http://127.0.0.1:4321/agent/v1/tags', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'files', targetId: meshFile.id, tag: 'x'.repeat(70_000) }),
      }),
      payload,
    )
    expect(hugeBody.status).toBe(413)

    // Over-length tag slices cleanly without appending Unicode ellipsis (…)
    const longTagRes = await dispatchAgentRequest(
      req('POST', '/agent/v1/tags', { targetType: 'files', targetId: meshFile.id, tag: 'a'.repeat(80), dryRun: true }),
      payload,
    )
    expect(longTagRes.status).toBe(200)
    const longTagBody = (await longTagRes.json()) as { tag: string }
    expect(longTagBody.tag.length).toBe(64)
    expect(longTagBody.tag.includes('…')).toBe(false)

    // dryRun review queue creates no playlist or audit entry
    const preQueueCount = listAgentAuditEntries(200).length
    const dryQueue = await dispatchAgentRequest(
      req('POST', '/agent/v1/review-queues', {
        projectId: proj.id,
        name: 'Preview Queue',
        versionIds: [version.id],
        dryRun: true,
      }),
      payload,
    )
    expect(dryQueue.status).toBe(200)
    expect(await dryQueue.json()).toMatchObject({
      dryRun: true,
      wouldCreate: true,
      versionCount: 1,
      versionIds: [Number(version.id)],
    })
    expect(listAgentAuditEntries(200).length).toBe(preQueueCount)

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

    // fromAuditFailures reads audit_run_chunks via loadRun and skips waived findings
    const waivedFile = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'waived_prop.glb',
      name: 'waived_prop.glb',
      ext: 'glb',
      assetType: 'model',
      identityKey: identityKey('waived_prop.glb', false),
      size: 2048,
    })
    const waivedAsset = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'WaivedProp', assetType: 'prop', status: 'todo', files: [waivedFile.id] },
    })
    const waivedVersion = await payload.create({
      collection: 'versions',
      data: { asset: waivedAsset.id, files: [waivedFile.id], reviewStatus: 'pending' },
    })
    const auditRun = await payload.create({
      collection: 'audit-runs',
      data: {
        auditId: 'naming',
        project: String(proj.id),
        params: {},
        startedAt: new Date().toISOString(),
        status: 'running',
        counts: { error: 0, warning: 0, info: 0 },
      },
      depth: 0,
    })
    const meshFp = fingerprint(meshFile)
    const waivedFp = fingerprint(waivedFile)
    await saveResult(payload, Number(auditRun.id), {
      counts: { error: 2, warning: 0, info: 0 },
      findings: [
        {
          code: 'bad-name',
          severity: 'error',
          state: 'new',
          fileId: Number(meshFile.id),
          path: 'hero.glb',
          message: 'Rename hero',
          fp: meshFp,
        },
        {
          code: 'bad-name',
          severity: 'error',
          state: 'new',
          fileId: Number(waivedFile.id),
          path: 'waived_prop.glb',
          message: 'Waived rename',
          fp: waivedFp,
        },
      ],
      fixed: [],
      keys: [],
      truncated: false,
    })
    await payload.create({
      collection: 'audit-waivers',
      data: {
        auditId: 'naming',
        code: 'bad-name',
        fileId: String(waivedFile.id),
        checksum: waivedFp,
        reason: 'Legacy asset accepted',
        at: new Date().toISOString(),
      },
    })

    const auditQueueRes = await dispatchAgentRequest(
      req('POST', '/agent/v1/review-queues', {
        projectId: proj.id,
        name: 'Audit Failures Queue',
        fromAuditFailures: true,
      }),
      payload,
    )
    expect(auditQueueRes.status).toBe(201)
    const auditQueueJson = (await auditQueueRes.json()) as {
      playlistId: number
      versionIds: number[]
      actionId: string
    }
    expect(auditQueueJson.versionIds).toEqual([Number(version.id)])
    expect(auditQueueJson.versionIds).not.toContain(Number(waivedVersion.id))

    // Settings UI /runtime/agent-actions GET + POST undo (works even with writes disabled)
    process.env.GG_AGENT_WRITES_FORCE = '0'
    const uiListRes = await getAgentActionsUi()
    expect(uiListRes.status).toBe(200)
    const uiListJson = (await uiListRes.json()) as { actions: { id: string }[] }
    expect(uiListJson.actions.some((a) => a.id === auditQueueJson.actionId)).toBe(true)

    const uiNoOrigin = await postAgentActionsUi(
      new Request('http://127.0.0.1:4123/runtime/agent-actions', {
        method: 'POST',
        headers: { Host: '127.0.0.1:4123', 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId: auditQueueJson.actionId }),
      }),
    )
    expect(uiNoOrigin.status).toBe(403)

    const uiUndo = await postAgentActionsUi(
      new Request('http://127.0.0.1:4123/runtime/agent-actions', {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4123',
          Origin: 'http://127.0.0.1:4123',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ actionId: auditQueueJson.actionId }),
      }),
    )
    expect(uiUndo.status).toBe(200)
    const deletedPlaylist = await payload
      .findByID({ collection: 'playlists', id: auditQueueJson.playlistId })
      .catch(() => null)
    expect(deletedPlaylist).toBeNull()

    process.env.GG_AGENT_WRITES_FORCE = '1'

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
