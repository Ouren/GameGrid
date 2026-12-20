import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Payload } from 'payload'

import { resolveInitialRoute } from '../../electron/setupTrigger'
import { toBmp24 } from '../../scripts/build-installer-art.mjs'
import { onboardProjectModel } from '../../src/model/projectOnboarding'
import { welcomeMeta } from '../../src/components/setup/wizardCopy'
import { GET as setupGet, POST as setupPost } from '../../src/app/(frontend)/runtime/setup/route'
import {
  markSetupCompleted,
  readSetupState,
  resolveUserDataDir,
  SETUP_STATE_FILE,
  setupStatePath,
  workspaceHasDatabase,
  writeSetupState,
} from '../../src/storage/setupState'

describe('setupState storage', () => {
  let tmp: string
  const prevUserData = process.env.GG_USER_DATA
  const prevUserDataDir = process.env.GG_USER_DATA_DIR

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-setup-state-'))
  })

  afterEach(() => {
    if (prevUserData === undefined) delete process.env.GG_USER_DATA
    else process.env.GG_USER_DATA = prevUserData
    if (prevUserDataDir === undefined) delete process.env.GG_USER_DATA_DIR
    else process.env.GG_USER_DATA_DIR = prevUserDataDir
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('resolves userData paths and returns empty/null when unset', () => {
    delete process.env.GG_USER_DATA
    delete process.env.GG_USER_DATA_DIR
    expect(resolveUserDataDir()).toBe('')
    expect(setupStatePath()).toBe('')
    expect(readSetupState()).toBeNull()
    expect(writeSetupState({ version: 1, completed: false })).toBe(false)
    expect(workspaceHasDatabase()).toBe(false)
  })

  it('writes atomically, handles corrupt JSON, and marks completion while preserving createdAt', () => {
    const file = setupStatePath(tmp)
    expect(file).toBe(path.join(tmp, SETUP_STATE_FILE))
    expect(readSetupState(tmp)).toBeNull()

    expect(writeSetupState({ version: 1, completed: false, createdAt: '2026-01-01T00:00:00.000Z' }, tmp)).toBe(true)
    expect(readSetupState(tmp)).toEqual({
      version: 1,
      completed: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    })

    const done = markSetupCompleted({ skipped: true, userDataDir: tmp })
    expect(done.written).toBe(true)
    expect(done.state).toMatchObject({
      version: 1,
      completed: true,
      skipped: true,
      reason: 'skipped',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    expect(typeof done.state.completedAt).toBe('string')

    fs.writeFileSync(file, '{not-valid-json', 'utf8')
    expect(readSetupState(tmp)).toBeNull()

    fs.writeFileSync(file, JSON.stringify({ version: 2, completed: true }), 'utf8')
    expect(readSetupState(tmp)).toBeNull()
  })

  it('resolves initial route for fresh installs, upgrades, flags, and smoke mode', () => {
    const fresh = path.join(tmp, 'fresh')
    fs.mkdirSync(fresh, { recursive: true })
    expect(resolveInitialRoute({ userData: fresh, argv: [], env: {} })).toBe('/setup')
    expect(readSetupState(fresh)).toMatchObject({ version: 1, completed: false })
    expect(resolveInitialRoute({ userData: fresh, argv: [], env: {} })).toBe('/setup')

    markSetupCompleted({ userDataDir: fresh })
    expect(resolveInitialRoute({ userData: fresh, argv: [], env: {} })).toBe('/')
    expect(resolveInitialRoute({ userData: fresh, argv: ['--setup-wizard'], env: {} })).toBe('/setup')

    const existing = path.join(tmp, 'existing')
    fs.mkdirSync(existing, { recursive: true })
    fs.writeFileSync(path.join(existing, 'gamegrid.db'), 'sqlite-stub')
    expect(workspaceHasDatabase(existing)).toBe(true)
    expect(resolveInitialRoute({ userData: existing, argv: [], env: {} })).toBe('/')
    expect(readSetupState(existing)).toMatchObject({
      version: 1,
      completed: true,
      reason: 'existing-workspace',
    })

    const suppressed = path.join(tmp, 'suppressed')
    fs.mkdirSync(suppressed, { recursive: true })
    expect(resolveInitialRoute({ userData: suppressed, argv: [], env: { GG_SKIP_SETUP_WIZARD: '1' } })).toBe('/')
    expect(resolveInitialRoute({ userData: suppressed, argv: ['--setup-wizard'], env: { GG_SMOKE_OUT: 'out.json' } })).toBe('/')
    expect(fs.existsSync(setupStatePath(suppressed))).toBe(false)
  })
})

describe('/runtime/setup route handler', () => {
  let tmp: string
  const prevUserDataDir = process.env.GG_USER_DATA_DIR

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-setup-route-'))
    process.env.GG_USER_DATA_DIR = tmp
  })

  afterEach(() => {
    if (prevUserDataDir === undefined) delete process.env.GG_USER_DATA_DIR
    else process.env.GG_USER_DATA_DIR = prevUserDataDir
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('enforces same-origin on POST and persists setup completion', async () => {
    const r0 = await setupGet()
    expect(r0.headers.get('cache-control')).toBe('no-store')
    expect(await r0.json()).toMatchObject({ completed: false, os: process.platform })

    const noOrigin = new Request('http://127.0.0.1:3000/runtime/setup', { method: 'POST', headers: { host: '127.0.0.1:3000' } })
    expect((await setupPost(noOrigin)).status).toBe(403)

    const crossOrigin = new Request('http://127.0.0.1:3000/runtime/setup', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' },
    })
    expect((await setupPost(crossOrigin)).status).toBe(403)

    const badJson = new Request('http://127.0.0.1:3000/runtime/setup', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      body: '{bad',
    })
    expect((await setupPost(badJson)).status).toBe(400)

    const okReq = new Request('http://127.0.0.1:3000/runtime/setup', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      body: JSON.stringify({ skipped: true }),
    })
    const res = await setupPost(okReq)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, state: { version: 1, completed: true, skipped: true } })

    const r1 = await setupGet()
    expect(await r1.json()).toMatchObject({ completed: true, state: { skipped: true } })
  })
})

describe('consolidated project onboarding, copy, and BMP encoder', () => {
  it('creates projects with description and folders in a single project write, rejects duplicates, and updates cleanly', async () => {
    const calls: Array<{ op: string; collection: string; data?: Record<string, unknown> }> = []
    let existing = 0
    const mockPayload = {
      count: async () => ({ totalDocs: existing }),
      create: async (args: { collection: string; data: Record<string, unknown> }) => {
        calls.push({ op: 'create', collection: args.collection, data: args.data })
        return args.collection === 'projects' ? { id: 42, ...args.data } : { id: 99, ...args.data }
      },
      update: async (args: { collection: string; data: Record<string, unknown> }) => {
        calls.push({ op: 'update', collection: args.collection, data: args.data })
        return { id: 42, ...args.data }
      },
    } as unknown as Payload

    const created = await onboardProjectModel(mockPayload, {
      mode: 'create',
      name: 'Starforge',
      description: 'Co-op sci-fi prototype',
      os: 'win32',
      folders: [{ name: 'Assets', path: 'C:\\Games\\Starforge\\Assets' }],
    })
    expect(created).toEqual({
      ok: true,
      id: 42,
      name: 'Starforge',
      description: 'Co-op sci-fi prototype',
      folders: [{ id: 99, name: 'Assets' }],
      folderErrors: [],
    })
    expect(calls.filter((c) => c.collection === 'projects')).toHaveLength(1)
    expect(calls[0]!.data).toEqual({ name: 'Starforge', description: 'Co-op sci-fi prototype' })
    expect(calls[1]!).toMatchObject({ op: 'create', collection: 'folder-sources' })

    existing = 1
    const dup = await onboardProjectModel(mockPayload, { mode: 'create', name: 'Starforge' })
    expect(dup).toEqual({ ok: false, error: 'A project with that name already exists.' })

    existing = 0
    const updated = await onboardProjectModel(mockPayload, {
      mode: 'update',
      projectId: 42,
      name: 'Starforge 2',
      description: 'Updated',
    })
    expect(updated).toMatchObject({ ok: true, id: 42, name: 'Starforge 2', description: 'Updated' })
    expect(calls[calls.length - 1]).toMatchObject({ op: 'update', collection: 'projects' })

    expect(welcomeMeta(0, false).title).toBe('Welcome to the GameGrid Setup Wizard')
    expect(welcomeMeta(2, true).title).toBe('Manage your project')
    expect(welcomeMeta(4, false).title).toBe('Completing the GameGrid Setup Wizard')
  })

  it('encodes 24-bit bottom-up BMP with 4-byte row padding', () => {
    // 3x2 pixels -> 9 bytes/row padded to 12 bytes/row -> 54 + 24 = 78 bytes total.
    const rgb = Buffer.from([
      255, 0, 0,   0, 255, 0,   0, 0, 255, // top row (written last in bottom-up BMP)
      10, 20, 30,  40, 50, 60,  70, 80, 90, // bottom row (written first at offset 54)
    ])
    const bmp = toBmp24(rgb, 3, 2)
    expect(bmp.length).toBe(78)
    expect(bmp.toString('ascii', 0, 2)).toBe('BM')
    expect(bmp.readInt32LE(18)).toBe(3)
    expect(bmp.readInt32LE(22)).toBe(2)
    expect(bmp.readUInt16LE(28)).toBe(24)
    expect(bmp.readUInt32LE(30)).toBe(0)
    // Bottom-left pixel (10,20,30 RGB) -> (30,20,10 BGR) at offset 54
    expect([bmp[54], bmp[55], bmp[56]]).toEqual([30, 20, 10])
    // Top-left pixel (255,0,0 RGB) -> (0,0,255 BGR) at offset 54 + 12 = 66
    expect([bmp[66], bmp[67], bmp[68]]).toEqual([0, 0, 255])
  })
})
