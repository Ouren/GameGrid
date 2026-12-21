import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { MantineProvider } from '@mantine/core'
import type { Payload } from 'payload'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { VcsLockBadge } from '@/components/app/VcsLockBadge'
import {
  cleanVcsText,
  clearVcsLocksCache,
  createVcsLockResolver,
  getLocksForFiles,
  getProjectVcsLocks,
  indexVcsLocks,
  normalizeLockRelPath,
  parseGitLfsLocks,
  parsePerforceZtagOpened,
  parsePlasticLocks,
} from '@/model/vcsLocks'
import { currentOs } from '@/storage'
import { identityKey } from '@/storage/paths'
import { detectVcsLockMarkers, scanSourceVcsLocks, type VcsCommandRunner } from '@/storage/vcsLocks'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-vcs-locks-db-')
const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-vcs-locks-fs-'))

let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

beforeEach(() => {
  clearVcsLocksCache()
})

afterAll(async () => {
  await payload?.destroy?.()
  fs.rmSync(sandboxRoot, { recursive: true, force: true })
})

describe('vcsLocks pure parsers & sanitization', () => {
  it('strips control/bidi characters and rejects path traversal, drives, UNC, and NUL', () => {
    expect(cleanVcsText('alice\u202e\x07  smith\n\t')).toBe('alice smith')
    expect(cleanVcsText('a'.repeat(200), 20)).toHaveLength(20)
    expect(normalizeLockRelPath('./Assets\\Hero.fbx')).toBe('Assets/Hero.fbx')
    expect(normalizeLockRelPath('/Assets/Hero.fbx', 'game')).toBe('game/Assets/Hero.fbx')
    expect(normalizeLockRelPath('../secret.png')).toBeNull()
    expect(normalizeLockRelPath('Assets/../../secret.png')).toBeNull()
    expect(normalizeLockRelPath('C:/Windows/System32/cmd.exe')).toBeNull()
    expect(normalizeLockRelPath('//server/share/file.fbx')).toBeNull()
    expect(normalizeLockRelPath('bad\u0000name.png')).toBeNull()
  })

  it('parses Git LFS --verify --json, array JSON, and legacy tab output', () => {
    const verifyJson = JSON.stringify({
      ours: [{ id: '11', path: 'art/hero.fbx', owner: { name: 'alex' }, locked_at: '2026-12-20T10:00:00Z' }],
      theirs: [
        { id: '12', path: 'art/boss.fbx', owner: { name: 'maya\u202e' } },
        { id: '13', path: '../escape.fbx', owner: { name: 'mallory' } },
      ],
    })
    const parsedVerify = parseGitLfsLocks(verifyJson, '1', 'sub')
    expect(parsedVerify).toHaveLength(2)
    expect(parsedVerify.find((l) => l.relPath === 'sub/art/hero.fbx')).toMatchObject({
      provider: 'git-lfs',
      owner: 'alex',
      detail: 'ID:11',
      exclusive: true,
      isMine: true,
    })
    expect(parsedVerify.find((l) => l.relPath === 'sub/art/boss.fbx')).toMatchObject({
      provider: 'git-lfs',
      owner: 'maya',
      isMine: false,
    })

    const arrJson = JSON.stringify([{ id: '99', path: 'textures/wall.png', owner: { name: 'sam' } }])
    expect(parseGitLfsLocks(arrJson, '1')).toMatchObject([
      { relPath: 'textures/wall.png', owner: 'sam', detail: 'ID:99', exclusive: true },
    ])

    const legacy = 'models/prop.glb\tjane\tID:404\n../bad.glb\tmallory\tID:500\n'
    expect(parseGitLfsLocks(legacy, '1')).toEqual([
      {
        provider: 'git-lfs',
        sourceId: '1',
        relPath: 'models/prop.glb',
        fileId: null,
        owner: 'jane',
        detail: 'ID:404',
        exclusive: true,
      },
    ])
  })

  it('parses Perforce -ztag opened output on win32 and posix and drops out-of-root entries', () => {
    const ztagWin = [
      '... depotFile //depot/game/art/hero.uasset',
      '... clientFile D:\\Work\\Game\\Content\\Hero.uasset',
      '... action edit',
      '... change 412',
      '... type binary+l',
      '... user bob',
      '... otherLock',
      '',
      '... depotFile //depot/other/outside.uasset',
      '... clientFile C:\\Other\\Outside.uasset',
      '... action edit',
      '... user eve',
      '... depotFile //depot/game/art/shared.uasset',
      '... clientFile D:\\Work\\Game\\Content\\Shared.uasset',
      '... action edit',
      '... change default',
      '... type binary',
      '... user alice',
      '... ourLock',
    ].join('\n')

    const entries = parsePerforceZtagOpened(ztagWin, '2', 'D:\\Work\\Game', 'win32', 'alice')
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      provider: 'perforce',
      relPath: 'Content/Hero.uasset',
      owner: 'bob',
      detail: 'edit · CL 412',
      exclusive: true,
      isMine: false,
    })
    expect(entries[1]).toMatchObject({
      provider: 'perforce',
      relPath: 'Content/Shared.uasset',
      owner: 'alice',
      detail: 'edit · default',
      exclusive: true,
      isMine: true,
    })

    const ztagPosix = [
      '... depotFile //depot/game/levels/l1.umap',
      '... clientFile /srv/ws/Levels/L1.umap',
      '... action add',
      '... type binary',
      '... user chris',
    ].join('\n')
    expect(parsePerforceZtagOpened(ztagPosix, '3', '/srv/ws', 'linux', 'alex')).toEqual([
      {
        provider: 'perforce',
        sourceId: '3',
        relPath: 'Levels/L1.umap',
        fileId: null,
        owner: 'chris',
        detail: 'add',
        exclusive: false,
        isMine: false,
      },
    ])
  })

  it('parses Unity VCS (Plastic) tab and column lock list formats', () => {
    const tabOut = 'maya\tLocked\t/Assets/Scenes/Main.unity\nalex\tCheckedOut\t/Assets/Prefabs/Hero.prefab\n'
    const parsedTab = parsePlasticLocks(tabOut, '4', '', 'alex')
    expect(parsedTab).toHaveLength(2)
    expect(parsedTab[0]).toMatchObject({
      provider: 'plastic',
      relPath: 'Assets/Prefabs/Hero.prefab',
      owner: 'alex',
      detail: 'CheckedOut',
      exclusive: false,
      isMine: true,
    })
    expect(parsedTab[1]).toMatchObject({
      provider: 'plastic',
      relPath: 'Assets/Scenes/Main.unity',
      owner: 'maya',
      detail: 'Locked',
      exclusive: true,
      isMine: false,
    })

    const colOut = 'Locked bob /Assets/Textures/Sky.hdr\nRetained sue /Assets/Audio/Boss.wav\n'
    const parsedCol = parsePlasticLocks(colOut, '4', '', 'bob')
    expect(parsedCol).toHaveLength(2)
    expect(parsedCol.find((l) => l.relPath === 'Assets/Textures/Sky.hdr')).toMatchObject({
      owner: 'bob',
      exclusive: true,
      isMine: true,
    })
  })

  it('prefers another teammate lock and exclusive locks when indexing primary badge', () => {
    const map = indexVcsLocks([
      { provider: 'perforce', sourceId: '1', relPath: 'a.uasset', fileId: null, owner: 'me', exclusive: false, isMine: true },
      { provider: 'git-lfs', sourceId: '1', relPath: 'A.uasset', fileId: null, owner: 'teammate', exclusive: true, isMine: false },
    ])
    expect(map.get('1:a.uasset')?.owner).toBe('teammate')
  })
})

describe('vcsLocks storage scanner & marker fast-path', () => {
  it('skips spawning any CLI when no VCS markers exist', async () => {
    const emptyDir = path.join(sandboxRoot, 'plain-folder')
    fs.mkdirSync(emptyDir, { recursive: true })
    const runCmd = vi.fn<VcsCommandRunner>()

    const markers = detectVcsLockMarkers(emptyDir, [], { NODE_ENV: 'test' })
    expect(markers).toEqual({ gitLfsRoots: [], perforce: false, plastic: false })

    const res = await scanSourceVcsLocks(
      { id: '1', name: 'Plain', mappings: { [currentOs()]: emptyDir }, caseSensitive: 'auto' },
      { runCmd, env: { NODE_ENV: 'test' } },
    )
    expect(res).toEqual({ locks: [], providers: [] })
    expect(runCmd).not.toHaveBeenCalled()
  })

  it('handles offline Git LFS fallback, ENOENT, timeout, and leaves folder untouched', async () => {
    const dir = path.join(sandboxRoot, 'multi-vcs')
    fs.mkdirSync(path.join(dir, '.git', 'lfs'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.plastic'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.p4config'), 'P4PORT=ssl:example:1666\n', 'utf8')
    const beforeFiles = fs.readdirSync(dir).sort()

    const runCmd = vi.fn<VcsCommandRunner>(async (cmd, args) => {
      if (cmd === 'git' && args.includes('--verify')) {
        return { ok: false, stdout: '', stderr: 'offline', code: 2 }
      }
      if (cmd === 'git' && args.includes('--local')) {
        return { ok: true, stdout: JSON.stringify([{ id: '7', path: 'art/hero.glb', owner: { name: 'nina' } }]), stderr: '', code: 0 }
      }
      if (cmd === 'p4') {
        return { ok: false, stdout: '', stderr: 'spawn p4 ENOENT', code: 'ENOENT' }
      }
      if (cmd === 'cm') {
        return { ok: false, stdout: '', stderr: 'timed out', code: 'ETIMEDOUT' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected', code: 1 }
    })

    const res = await scanSourceVcsLocks(
      { id: '9', name: 'Studio', mappings: { [currentOs()]: dir }, caseSensitive: 'auto' },
      { runCmd, env: { NODE_ENV: 'test' } },
    )
    expect(res.locks).toHaveLength(1)
    expect(res.locks[0]).toMatchObject({ provider: 'git-lfs', relPath: 'art/hero.glb', owner: 'nina' })
    expect(res.providers.find((p) => p.provider === 'perforce')).toMatchObject({ available: false, error: 'p4 CLI not installed' })
    expect(res.providers.find((p) => p.provider === 'plastic')).toMatchObject({ available: false, error: 'Unity VCS query timed out' })
    expect(fs.readdirSync(dir).sort()).toEqual(beforeFiles)
  })
})

describe('vcsLocks DB resolution & badge rendering', () => {
  it('resolves lock relPaths to indexed file IDs and renders VcsLockBadge without emojis', async () => {
    const dir = path.join(sandboxRoot, 'db-resolve')
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.glb filter=lfs diff=lfs merge=lfs -text\n', 'utf8')

    const proj = await payload.create({ collection: 'projects', data: { name: 'VcsProj' } })
    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: 'Art', project: proj.id, mappings: { [currentOs()]: dir }, caseSensitive: 'auto' },
    })
    const file = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'models/hero.glb',
      name: 'hero.glb',
      ext: 'glb',
      assetType: 'model',
      identityKey: identityKey('models/hero.glb', false),
      size: 2048,
    })

    const runCmd: VcsCommandRunner = async () => ({
      ok: true,
      stdout: JSON.stringify({
        theirs: [{ id: '42', path: 'models/hero.glb', owner: { name: 'maya' } }],
      }),
      stderr: '',
      code: 0,
    })

    const snapshot = await getProjectVcsLocks(payload, proj.id, { runCmd })
    expect(snapshot.locks).toHaveLength(1)
    expect(snapshot.locks[0]).toMatchObject({
      provider: 'git-lfs',
      relPath: 'models/hero.glb',
      fileId: Number(file.id),
      owner: 'maya',
      isMine: false,
    })

    const byFile = await getLocksForFiles(
      payload,
      [{ id: Number(file.id), sourceId: String(src.id), relPath: 'models/hero.glb' }],
      { runCmd },
    )
    const lock = byFile.get(Number(file.id))!
    expect(lock).toBeTruthy()

    const html = renderToStaticMarkup(
      React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(VcsLockBadge, { lock })),
    )
    expect(html).toContain('data-testid="vcs-lock-badge"')
    expect(html).toContain('Locked: maya')
    expect(html).toContain('Git LFS')
    expect(html).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u)
  })

  it('caches scans within TTL, expires after TTL, bypasses on refresh, and deduplicates concurrent inflight scans', async () => {
    const dir = path.join(sandboxRoot, 'db-cache')
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.glb filter=lfs diff=lfs merge=lfs -text\n', 'utf8')

    const proj = await payload.create({ collection: 'projects', data: { name: 'VcsCacheProj' } })
    await payload.create({
      collection: 'folder-sources',
      data: { name: 'CacheArt', project: proj.id, mappings: { [currentOs()]: dir }, caseSensitive: 'auto' },
    })

    let nowMs = 1_000_000
    let calls = 0
    const runCmd: VcsCommandRunner = async () => {
      calls++
      await new Promise((r) => setTimeout(r, 25))
      return { ok: true, stdout: '[]', stderr: '', code: 0 }
    }

    const resolver = createVcsLockResolver({ runCmd, now: () => nowMs, ttlMs: 20_000 })
    // Concurrent singleflight: both calls share one underlying scan.
    await Promise.all([resolver.getProjectVcsLocks(payload, proj.id), resolver.getProjectVcsLocks(payload, proj.id)])
    expect(calls).toBe(1)

    // Within TTL -> cache hit.
    nowMs += 10_000
    await resolver.getProjectVcsLocks(payload, proj.id)
    expect(calls).toBe(1)

    // Explicit refresh -> bypasses cache.
    await resolver.getProjectVcsLocks(payload, proj.id, { refresh: true })
    expect(calls).toBe(2)

    // Past TTL -> re-scans.
    nowMs += 25_000
    await resolver.getProjectVcsLocks(payload, proj.id)
    expect(calls).toBe(3)
  })

  it('prevents stale refresh and clearCache races from overwriting cache or evicting active inflight scans', async () => {
    const dir = path.join(sandboxRoot, 'db-cache-race')
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.glb filter=lfs diff=lfs merge=lfs -text\n', 'utf8')

    const proj = await payload.create({ collection: 'projects', data: { name: 'VcsRaceProj' } })
    await payload.create({
      collection: 'folder-sources',
      data: { name: 'RaceArt', project: proj.id, mappings: { [currentOs()]: dir }, caseSensitive: 'auto' },
    })

    const deferreds: Array<{ resolve: (owner: string) => void; promise: Promise<string> }> = []
    const makeDeferred = () => {
      let resolve!: (owner: string) => void
      const promise = new Promise<string>((r) => {
        resolve = r
      })
      const d = { resolve, promise }
      deferreds.push(d)
      return d
    }

    const runCmd: VcsCommandRunner = async () => {
      const d = makeDeferred()
      const owner = await d.promise
      return {
        ok: true,
        stdout: JSON.stringify([{ id: owner, path: 'hero.glb', owner: { name: owner } }]),
        stderr: '',
        code: 0,
      }
    }

    const resolver = createVcsLockResolver({ runCmd, now: () => 10_000, ttlMs: 60_000 })

    // (a) Slow initial scan vs fast refresh: true -> concurrent caller C receives fresh refresh result, and fresh wins cache.
    const slowP = resolver.getProjectVcsLocks(payload, proj.id)
    await vi.waitFor(() => expect(deferreds.length).toBe(1))
    const fastP = resolver.getProjectVcsLocks(payload, proj.id, { refresh: true })
    await vi.waitFor(() => expect(deferreds.length).toBe(2))
    const callerC = resolver.getProjectVcsLocks(payload, proj.id)

    deferreds[1]!.resolve('fresh-owner')
    const [fastRes, callerCRes] = await Promise.all([fastP, callerC])
    expect(fastRes.locks[0]?.owner).toBe('fresh-owner')
    expect(callerCRes.locks[0]?.owner).toBe('fresh-owner')
    deferreds[0]!.resolve('stale-owner')
    await slowP

    const cachedAfterRace = await resolver.getProjectVcsLocks(payload, proj.id)
    expect(cachedAfterRace.locks[0]?.owner).toBe('fresh-owner')
    expect(deferreds.length).toBe(2)

    // (b) clearCache() mid-scan + new scan -> old settling must not repopulate cache or evict new inflight.
    resolver.clearCache()
    const oldP = resolver.getProjectVcsLocks(payload, proj.id)
    await vi.waitFor(() => expect(deferreds.length).toBe(3))
    resolver.clearCache()
    const newP1 = resolver.getProjectVcsLocks(payload, proj.id)
    await vi.waitFor(() => expect(deferreds.length).toBe(4))

    deferreds[2]!.resolve('pre-clear')
    await oldP

    // A third call while newP1 is still inflight must reuse newP1 (not start a 5th scan).
    const newP2 = resolver.getProjectVcsLocks(payload, proj.id)
    deferreds[3]!.resolve('post-clear')
    const [r1, r2] = await Promise.all([newP1, newP2])
    expect(deferreds.length).toBe(4)
    expect(r1.locks[0]?.owner).toBe('post-clear')
    expect(r2.locks[0]?.owner).toBe('post-clear')
  })
})
