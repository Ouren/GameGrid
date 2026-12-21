import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-agent-api-'))
const userDataDir = path.join(tmpDir, 'user-data')
const dbPath = path.join(tmpDir, 'test.db')
fs.mkdirSync(userDataDir, { recursive: true })

process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
process.env.GG_USER_DATA_DIR = userDataDir
delete process.env.GG_AGENT_ENDPOINT_FILE
delete process.env.GG_AGENT_ACCESS_FORCE

import { createHttpAgentClient } from '@/agent/client'
import { dispatchAgentRequest } from '@/agent/dispatch'
import { guardAgentRequest } from '@/agent/auth'
import { cleanUntrustedText, wrapUntrusted } from '@/agent/sanitize'
import { isCrossOrigin } from '@/lib/requestGuard'
import {
  agentEndpointPath,
  isAgentAccessEnabled,
  readAgentAccess,
  readAgentEndpoint,
  removeAgentEndpoint,
  writeAgentAccess,
  writeAgentEndpoint,
} from '@/storage/agentEndpoint'

const VALID_TOKEN = 'test-agent-token-0123456789abcdef'
const SECRET_OS_ROOT = path.join(tmpDir, 'secret-project-root')
const BIDI_SAMPLE = 'Hero\u202Etxt\u200B\u0007\nName'

let payload: Payload
let projectId: number
let sourceId: number
let imageFileId: number
let codeFileId: number
let assetId: number

function makeReq(urlPath: string, opts: { method?: string; token?: string | null; origin?: string; host?: string } = {}) {
  const host = opts.host ?? '127.0.0.1:4321'
  const headers = new Headers()
  headers.set('host', host)
  if (opts.token !== null) {
    headers.set('authorization', `Bearer ${opts.token ?? VALID_TOKEN}`)
  }
  if (opts.origin) headers.set('origin', opts.origin)
  return new Request(`http://${host}${urlPath}`, { method: opts.method ?? 'GET', headers })
}

describe('Agent API /agent/v1/* security & contract', () => {
  beforeAll(async () => {
    const { default: config } = await import('@/payload.config')
    payload = await getPayload({ config: await config })

    const proj = await payload.create({
      collection: 'projects',
      data: { name: `Project ${BIDI_SAMPLE}`, description: 'Top secret description\u2066override' },
    })
    projectId = Number(proj.id)

    const src = await payload.create({
      collection: 'folder-sources',
      data: {
        name: 'Main Source',
        project: projectId,
        mappings: { win32: SECRET_OS_ROOT, linux: '/opt/secret-root' },
      } as never,
    })
    sourceId = Number(src.id)

    const nowIso = new Date().toISOString()
    const imgFile = await payload.create({
      collection: 'files',
      data: {
        sourceId: String(sourceId),
        relPath: 'textures/hero_albedo.png',
        identityKey: 'textures/hero_albedo.png',
        name: `hero_albedo\u202E.png`,
        ext: 'png',
        class: 'asset',
        assetType: 'texture',
        size: 1024,
        mtimeMs: Date.now(),
        status: 'present',
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      } as never,
    })
    imageFileId = Number(imgFile.id)

    const codeFile = await payload.create({
      collection: 'files',
      data: {
        sourceId: String(sourceId),
        relPath: 'scripts/player.gd',
        identityKey: 'scripts/player.gd',
        name: 'player.gd',
        ext: 'gd',
        class: 'code',
        assetType: 'other',
        size: 256,
        mtimeMs: Date.now(),
        status: 'present',
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      } as never,
    })
    codeFileId = Number(codeFile.id)

    await payload.create({
      collection: 'file-metadata',
      data: {
        fileRecordId: String(imageFileId),
        analyzer: 'image',
        analyzerVersion: 1,
        checksum: 'deadbeef',
        analyzedAt: nowIso,
        data: { width: 1024, height: 1024, hasAlpha: true, compression: 'png' },
      } as never,
    })

    const asset = await payload.create({
      collection: 'assets',
      data: {
        name: `Hero\u200BAsset`,
        project: projectId,
        assetType: 'character',
        status: 'in-progress',
        files: [imageFileId],
      } as never,
    })
    assetId = Number(asset.id)

    await payload.create({
      collection: 'versions',
      data: {
        asset: assetId,
        number: 1,
        reviewStatus: 'pending',
        description: 'Initial pass\u202Eevil',
        files: [imageFileId],
      } as never,
    })

    await payload.create({
      collection: 'notes',
      data: {
        target: { relationTo: 'assets', value: assetId },
        body: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Check normal\u202Eseam\u0007 please' }],
            },
          ],
        },
      } as never,
    })
  })

  beforeEach(() => {
    process.env.GG_AGENT_TOKEN = VALID_TOKEN
    writeAgentAccess(true, userDataDir)
  })

  afterAll(async () => {
    delete process.env.GG_AGENT_TOKEN
    await payload?.destroy?.()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // Windows may keep SQLite WAL handles briefly open; globalSetup cleans up the run temp dir.
    }
  })

  it('manages agent-access.json and agent-endpoint.json lifecycle cleanly', () => {
    writeAgentAccess(false, userDataDir)
    expect(readAgentAccess(userDataDir).enabled).toBe(false)
    expect(isAgentAccessEnabled(userDataDir)).toBe(false)

    writeAgentAccess(true, userDataDir)
    expect(readAgentAccess(userDataDir).enabled).toBe(true)
    expect(isAgentAccessEnabled(userDataDir)).toBe(true)

    const ok = writeAgentEndpoint(
      { version: 1, url: 'http://127.0.0.1:4321/ignored', token: VALID_TOKEN, pid: process.pid, startedAt: new Date().toISOString() },
      userDataDir,
    )
    expect(ok).toBe(true)
    expect(fs.existsSync(agentEndpointPath(userDataDir))).toBe(true)
    const readBack = readAgentEndpoint(userDataDir)
    expect(readBack?.url).toBe('http://127.0.0.1:4321')
    expect(readBack?.token).toBe(VALID_TOKEN)

    // Non-loopback URLs must be rejected on read.
    writeAgentEndpoint(
      { version: 1, url: 'http://evil.example:4321', token: VALID_TOKEN, pid: process.pid, startedAt: new Date().toISOString() },
      userDataDir,
    )
    expect(readAgentEndpoint(userDataDir)).toBeNull()

    removeAgentEndpoint(userDataDir)
    expect(fs.existsSync(agentEndpointPath(userDataDir))).toBe(false)
    expect(readAgentEndpoint(userDataDir)).toBeNull()
  })

  it('returns plain 404 when disabled or missing/wrong Bearer token, 403 on foreign Origin, 405 on non-GET', async () => {
    // Disabled -> 404
    writeAgentAccess(false, userDataDir)
    const resDisabled = await dispatchAgentRequest(makeReq('/agent/v1/status'), payload)
    expect(resDisabled.status).toBe(404)
    expect(resDisabled.headers.get('cache-control')).toBe('no-store')
    expect(resDisabled.headers.get('x-content-type-options')).toBe('nosniff')

    // Re-enable
    writeAgentAccess(true, userDataDir)

    // Missing token -> 404 (never 401)
    expect((await dispatchAgentRequest(makeReq('/agent/v1/status', { token: null }), payload)).status).toBe(404)

    // Wrong token -> 404
    expect((await dispatchAgentRequest(makeReq('/agent/v1/status', { token: 'wrong-token' }), payload)).status).toBe(404)

    // Foreign Origin -> 403
    expect((await dispatchAgentRequest(makeReq('/agent/v1/status', { origin: 'http://attacker.example' }), payload)).status).toBe(403)

    // Same Origin -> allowed
    expect((await dispatchAgentRequest(makeReq('/agent/v1/status', { origin: 'http://127.0.0.1:4321' }), payload)).status).toBe(200)

    // Unknown subpath -> 404
    expect((await dispatchAgentRequest(makeReq('/agent/v1/does-not-exist'), payload)).status).toBe(404)

    // Non-GET/HEAD -> 405 from dispatchAgentRequest's route table (guardAgentRequest is auth/origin only)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(guardAgentRequest(makeReq('/agent/v1/status', { method }))).toBeNull()
      expect((await dispatchAgentRequest(makeReq('/agent/v1/status', { method }), payload)).status).toBe(405)
    }
  })

  it('serves 200 across all /agent/v1/* endpoints with zero OS paths/mappings/code and sanitized untrusted fields', async () => {
    const statusRes = await dispatchAgentRequest(makeReq('/agent/v1/status'), payload)
    expect(statusRes.status).toBe(200)
    const statusBody = (await statusRes.json()) as Record<string, unknown>
    expect(statusBody.ok).toBe(true)
    expect(statusBody.readOnly).toBe(true)
    expect(statusBody.apiVersion).toBe('v1')
    expect(Number(statusBody.projectsCount)).toBeGreaterThanOrEqual(1)

    const projectsRes = await dispatchAgentRequest(makeReq('/agent/v1/projects'), payload)
    expect(projectsRes.status).toBe(200)
    const projectsRaw = await projectsRes.text()
    expect(projectsRaw).not.toContain(SECRET_OS_ROOT)
    expect(projectsRaw).not.toContain('secret-project-root')
    expect(projectsRaw).not.toContain('mappings')
    expect(projectsRaw).not.toContain(VALID_TOKEN)
    expect(projectsRaw).not.toContain('\u202E')
    expect(projectsRaw).not.toContain('\u2066')
    const projectsBody = JSON.parse(projectsRaw) as { items: Array<{ id: number; untrusted: { name: string; description: string } }> }
    expect(projectsBody.items.some((p) => p.id === projectId && !p.untrusted.name.includes('\u202E'))).toBe(true)

    // File search must exclude code files.
    const searchRes = await dispatchAgentRequest(makeReq(`/agent/v1/files/search?projectId=${projectId}`), payload)
    expect(searchRes.status).toBe(200)
    const searchBody = (await searchRes.json()) as { items: Array<{ id: number; untrusted: { name: string } }> }
    expect(searchBody.items.some((f) => f.id === imageFileId)).toBe(true)
    expect(searchBody.items.some((f) => f.id === codeFileId)).toBe(false)
    expect(JSON.stringify(searchBody)).not.toContain('player.gd')

    // Direct lookup of code file must return 404.
    const codeLookup = await dispatchAgentRequest(makeReq(`/agent/v1/files/${codeFileId}`), payload)
    expect(codeLookup.status).toBe(404)

    // Direct lookup of asset file returns specs & sanitized untrusted fields.
    const fileRes = await dispatchAgentRequest(makeReq(`/agent/v1/files/${imageFileId}`), payload)
    expect(fileRes.status).toBe(200)
    const fileBody = (await fileRes.json()) as { specs: { width?: number; height?: number }; untrusted: { name: string } }
    expect(fileBody.specs.width).toBe(1024)
    expect(fileBody.specs.height).toBe(1024)
    expect(fileBody.untrusted.name).not.toContain('\u202E')

    // Graph endpoint works for asset file, validates query params, and 404s for code file.
    const graphRes = await dispatchAgentRequest(makeReq(`/agent/v1/files/${imageFileId}/graph?dir=both&depth=1`), payload)
    expect(graphRes.status).toBe(200)
    const badGraphRes = await dispatchAgentRequest(makeReq(`/agent/v1/files/${imageFileId}/graph?dir=sideways`), payload)
    expect(badGraphRes.status).toBe(400)
    const graphCodeRes = await dispatchAgentRequest(makeReq(`/agent/v1/files/${codeFileId}/graph`), payload)
    expect(graphCodeRes.status).toBe(404)

    // Assets, versions, review-summary, readiness, audits, notes.
    const assetsRes = await dispatchAgentRequest(makeReq(`/agent/v1/assets?projectId=${projectId}`), payload)
    expect(assetsRes.status).toBe(200)
    expect(await assetsRes.text()).not.toContain('\u200B')

    const versionsRes = await dispatchAgentRequest(makeReq(`/agent/v1/versions?assetId=${assetId}`), payload)
    expect(versionsRes.status).toBe(200)
    expect(await versionsRes.text()).not.toContain('\u202E')

    const reviewRes = await dispatchAgentRequest(makeReq(`/agent/v1/review-summary?projectId=${projectId}`), payload)
    expect(reviewRes.status).toBe(200)
    const reviewBody = (await reviewRes.json()) as { counts: { pending: number } }
    expect(reviewBody.counts.pending).toBe(1)

    const readinessRes = await dispatchAgentRequest(makeReq(`/agent/v1/readiness?projectId=${projectId}`), payload)
    expect(readinessRes.status).toBe(200)

    const auditsRes = await dispatchAgentRequest(makeReq(`/agent/v1/audits?projectId=${projectId}`), payload)
    expect(auditsRes.status).toBe(200)

    const notesRes = await dispatchAgentRequest(makeReq(`/agent/v1/notes?targetType=assets&targetId=${assetId}`), payload)
    expect(notesRes.status).toBe(200)
    const notesText = await notesRes.text()
    expect(notesText).not.toContain('\u202E')
    expect(notesText).not.toContain('\u0007')
    expect(notesText).toContain('Check normalseam please')
  })

  it('strips bidi overrides, zero-width chars, and control bytes in sanitize helpers', () => {
    expect(cleanUntrustedText('a\u202Eb\u200Bc\u0000d\u2069e\nf')).toBe('abcde f')
    const wrapped = wrapUntrusted({ title: '\uFEFFhi\u202Dthere\t\t!' })
    expect(wrapped.title).toBe('hithere !')
  })

  it('rejects malformed query IDs, scopes /versions by both assetId and projectId, normalizes Host case, and hides 405 when disabled', async () => {
    // Bug #6: malformed numeric query params return 400 instead of silently falling back
    expect((await dispatchAgentRequest(makeReq('/agent/v1/review-summary?projectId=abc'), payload)).status).toBe(400)
    expect((await dispatchAgentRequest(makeReq('/agent/v1/readiness?levelFileId=-1'), payload)).status).toBe(400)
    expect((await dispatchAgentRequest(makeReq('/agent/v1/files/search?projectId=0'), payload)).status).toBe(400)
    expect((await dispatchAgentRequest(makeReq('/agent/v1/notes?targetType=assets&targetId=nope'), payload)).status).toBe(400)

    // Bug #6: /versions with both assetId and a non-matching projectId returns empty
    const otherProj = await payload.create({ collection: 'projects', data: { name: 'OtherAgentProj' }, depth: 0 })
    const crossRes = await dispatchAgentRequest(makeReq(`/agent/v1/versions?projectId=${otherProj.id}&assetId=${assetId}`), payload)
    expect(crossRes.status).toBe(200)
    expect(await crossRes.json()).toEqual({ total: 0, items: [] })

    // Bug #10: case-insensitive / default-port Host matching
    expect(isCrossOrigin('http://LOCALHOST:4321', 'LOCALHOST:4321')).toBe(false)
    expect(isCrossOrigin('http://localhost', 'localhost:80')).toBe(false)

    // Bug #10: disabled agent access returns 404 even on POST (never leaks 405)
    writeAgentAccess(false, userDataDir)
    const disabledPost = await dispatchAgentRequest(
      makeReq('/agent/v1/status', { method: 'POST', token: null }),
      payload,
    )
    expect(disabledPost.status).toBe(404)

    // Malformed numeric IDs return 404 before 405
    writeAgentAccess(true, userDataDir)
    expect((await dispatchAgentRequest(makeReq('/agent/v1/files/abc', { method: 'POST' }), payload)).status).toBe(404)
    expect((await dispatchAgentRequest(makeReq('/agent/v1/files/abc/graph', { method: 'POST' }), payload)).status).toBe(404)

    // Client preserves specific non-toggle POST 403 messages
    const clientCodeDeny = createHttpAgentClient({
      url: 'http://127.0.0.1:4321',
      token: VALID_TOKEN,
      fetchFn: async () => new Response(JSON.stringify({ error: 'code files cannot be tagged by agents' }), { status: 403 }),
    })
    await expect(clientCodeDeny.postJson!('/agent/v1/tags', {})).rejects.toThrow(/code files cannot be tagged/i)

    const clientWritesOff = createHttpAgentClient({
      url: 'http://127.0.0.1:4321',
      token: VALID_TOKEN,
      fetchFn: async () => new Response(JSON.stringify({ error: 'agent writes are disabled' }), { status: 403 }),
    })
    await expect(clientWritesOff.postJson!('/agent/v1/tags', {})).rejects.toThrow(/writes are disabled/i)
  })
})
