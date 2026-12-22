/**
 * Regression tests for /files performance optimizations:
 * - View-snapshot & tree caching + structural event invalidation (ignoring analysisDone)
 * - Server-side `hasThumbnail` flag eliminating thumbnail 404 storms
 * - Warm `getLocksForFiles` cache skipping `folder-sources` DB lookups
 * - Client `prefetch={false}` on file/nav links and non-destructive `analysisDone` refresh
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildBrowserTree, invalidateBrowserCache, queryBrowserFiles } from '@/model/fileBrowser'
import { createVcsLockResolver } from '@/model/vcsLocks'
import { publishRuntimeEvent } from '@/runtime/events'

function makeMockPayload(
  files: Record<string, unknown>[],
  metadata: Record<string, unknown>[] = [],
) {
  const findCalls: string[] = []
  const payload = {
    find: vi.fn(async (args: { collection: string; where?: Record<string, unknown> }) => {
      findCalls.push(args.collection)
      if (args.collection === 'files') return { docs: files }
      if (args.collection === 'file-metadata') return { docs: metadata }
      if (args.collection === 'folder-sources') return { docs: [{ id: 1, name: 'game', mappings: { win32: 'C:/nonexistent-bench-path' } }] }
      return { docs: [] }
    }),
  }
  return { payload: payload as unknown as Payload, findCalls }
}

describe('fileBrowser caching and hasThumbnail', () => {
  const prevCacheDir = process.env.GG_CACHE_DIR
  let tmpCache = ''

  afterEach(() => {
    invalidateBrowserCache()
    if (prevCacheDir === undefined) delete process.env.GG_CACHE_DIR
    else process.env.GG_CACHE_DIR = prevCacheDir
    if (tmpCache) {
      fs.rmSync(tmpCache, { recursive: true, force: true })
      tmpCache = ''
    }
  })

  it('reuses cached rows & tree across scroll pages and invalidates on structural runtime events only', async () => {
    const files = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      sourceId: '1',
      name: `asset_${String(i).padStart(3, '0')}.png`,
      relPath: `art/asset_${String(i).padStart(3, '0')}.png`,
      ext: 'png',
      assetType: 'image',
      class: 'asset',
      status: 'present',
      size: 100 + i,
      mtimeMs: 1000 + i,
    }))
    const { payload, findCalls } = makeMockPayload(files)
    invalidateBrowserCache()

    const p0 = await queryBrowserFiles(payload, { offset: 0, limit: 60, sortKey: 'name', sortDir: 'asc', groupSpriteSets: false })
    expect(p0.total).toBe(120)
    expect(p0.rows).toHaveLength(60)
    const filesQueriesAfterP0 = findCalls.filter((c) => c === 'files').length
    expect(filesQueriesAfterP0).toBe(1)

    // Scroll to page 1: hits row cache & view cache (no extra `files` query)
    const p1 = await queryBrowserFiles(payload, { offset: 60, limit: 60, sortKey: 'name', sortDir: 'asc', groupSpriteSets: false })
    expect(p1.rows).toHaveLength(60)
    expect(p1.rows[0]?.name).toBe('asset_060.png')
    expect(findCalls.filter((c) => c === 'files').length).toBe(1)

    // Tree cache hit on second call
    const folderQueriesBeforeTree = findCalls.filter((c) => c === 'folder-sources').length
    const t1 = await buildBrowserTree(payload, { showEngine: false })
    const t2 = await buildBrowserTree(payload, { showEngine: false })
    expect(t2).toBe(t1)
    expect(findCalls.filter((c) => c === 'folder-sources').length).toBe(folderQueriesBeforeTree + 1)

    // analysisDone must NOT drop the row cache
    publishRuntimeEvent({ name: 'analysisDone', data: { sourceId: '1', fileId: '1', relPath: 'art/asset_000.png' } })
    await queryBrowserFiles(payload, { offset: 0, limit: 60, sortKey: 'name', sortDir: 'asc', groupSpriteSets: false })
    expect(findCalls.filter((c) => c === 'files').length).toBe(1)

    // Structural file event MUST invalidate the row cache
    publishRuntimeEvent({ name: 'fileAdded', data: { sourceId: '1', fileId: '121', relPath: 'art/new.png' } })
    await queryBrowserFiles(payload, { offset: 0, limit: 60, sortKey: 'name', sortDir: 'asc', groupSpriteSets: false })
    expect(findCalls.filter((c) => c === 'files').length).toBe(2)
  })

  it('sets hasThumbnail accurately when GG_CACHE_DIR is configured', async () => {
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-fb-perf-'))
    const thumbDir = path.join(tmpCache, 'thumbnails')
    fs.mkdirSync(thumbDir, { recursive: true })
    const cachedHex = 'a'.repeat(64)
    const missingHex = 'b'.repeat(64)
    fs.writeFileSync(path.join(thumbDir, `${cachedHex}-256.webp`), Buffer.from('RIFF'))
    process.env.GG_CACHE_DIR = tmpCache

    const files = [
      { id: 1, sourceId: '1', name: 'cached.png', relPath: 'cached.png', ext: 'png', assetType: 'image', class: 'asset', status: 'present', size: 10, mtimeMs: 1, checksum: `sha256:${cachedHex}` },
      { id: 2, sourceId: '1', name: 'missing.json', relPath: 'missing.json', ext: 'json', assetType: 'data', class: 'asset', status: 'present', size: 10, mtimeMs: 1, checksum: `sha256:${missingHex}` },
      { id: 3, sourceId: '1', name: 'plain.tres', relPath: 'plain.tres', ext: 'tres', assetType: 'godot-resource', class: 'asset', status: 'present', size: 10, mtimeMs: 1, checksum: `sha256:${missingHex}` },
      { id: 4, sourceId: '1', name: 'anim.tres', relPath: 'anim.tres', ext: 'tres', assetType: 'godot-resource', class: 'asset', status: 'present', size: 10, mtimeMs: 1, checksum: `sha256:${missingHex}` },
      { id: 5, sourceId: '1', name: 'spr_hero.yy', relPath: 'sprites/spr_hero/spr_hero.yy', ext: 'yy', assetType: 'gamemaker', class: 'asset', status: 'present', size: 10, mtimeMs: 1 },
      { id: 6, sourceId: '1', name: 'scr_init.yy', relPath: 'scripts/scr_init/scr_init.yy', ext: 'yy', assetType: 'gamemaker', class: 'asset', status: 'present', size: 10, mtimeMs: 1 },
      { id: 7, sourceId: '1', name: 'bank.bnk', relPath: 'audio/bank.bnk', ext: 'bnk', assetType: 'wwise-bank', class: 'asset', status: 'present', size: 10, mtimeMs: 1 },
    ]
    const metadata = [
      { fileRecordId: '4', analyzer: 'godot', data: { kind: 'resource', resourceType: 'SpriteFrames', spriteFrames: [{ name: 'idle', frames: [] }] }, error: null },
      { fileRecordId: '5', analyzer: 'gamemaker', data: { resourceType: 'sprite' }, error: null },
      { fileRecordId: '6', analyzer: 'gamemaker', data: { resourceType: 'script' }, error: null },
    ]
    const { payload } = makeMockPayload(files, metadata)
    invalidateBrowserCache()

    const page = await queryBrowserFiles(payload, { offset: 0, limit: 60 })
    const byName = new Map(page.rows.map((r) => [r.name, r.hasThumbnail]))
    expect(byName.get('cached.png')).toBe(true)
    expect(byName.get('anim.tres')).toBe(true)
    expect(byName.get('spr_hero.yy')).toBe(true)
    expect(byName.get('scr_init.yy')).toBe(false)
    expect(byName.get('missing.json')).toBe(false)
    expect(byName.get('plain.tres')).toBe(false)
    expect(byName.get('bank.bnk')).toBe(false)
  })
})

describe('vcsLocks warm cache', () => {
  it('skips folder-sources DB queries on warm cache hits and preserves lock lookups', async () => {
    let sourceFinds = 0
    let t = 1_000
    const resolver = createVcsLockResolver({
      now: () => t,
      runCmd: async () => ({ ok: true, code: 0, stdout: '', stderr: '' }),
    })
    const payload = {
      find: vi.fn(async (args: { collection: string }) => {
        if (args.collection === 'folder-sources') {
          sourceFinds++
          return { docs: [{ id: 1, name: 'game', mappings: { win32: 'C:/nonexistent-bench-path' } }] }
        }
        return { docs: [] }
      }),
    } as unknown as Payload

    await resolver.getLocksForFiles(payload, [{ id: 10, sourceId: '1', relPath: 'a.png' }])
    expect(sourceFinds).toBe(1)

    // Subsequent scroll page within empty TTL performs ZERO folder-sources queries
    t += 25_000
    await resolver.getLocksForFiles(payload, [{ id: 11, sourceId: '1', relPath: 'b.png' }])
    expect(sourceFinds).toBe(1)

    // After empty TTL expires (60s), it refreshes once
    t += 40_000
    await resolver.getLocksForFiles(payload, [{ id: 12, sourceId: '1', relPath: 'c.png' }])
    expect(sourceFinds).toBe(2)
  })
})

describe('client prefetch and SSE guards', () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

  it('disables Next.js SSR prefetch on FileBrowser, NavItemLink, and Files graph link', () => {
    const fb = read('src/components/app/FileBrowser.tsx')
    const linkMatches = fb.match(/<Link[^>]*href=\{`\/files\/\$\{r\.id\}`\}[^>]*>/g) ?? []
    expect(linkMatches.length).toBeGreaterThanOrEqual(2)
    for (const tag of linkMatches) expect(tag).toContain('prefetch={false}')
    expect(read('src/components/app/NavItemLink.tsx')).toContain('prefetch={false}')
    expect(read('src/app/(frontend)/files/page.tsx')).toContain('prefetch={false}')
  })

  it('handles analysisDone non-destructively in FileBrowser without invalidating cache or reloading tree', () => {
    const fb = read('src/components/app/FileBrowser.tsx')
    expect(fb).toMatch(/if \(e\.name === 'analysisDone'\)[\s\S]*?refreshVisibleInPlace\(false, false\)/)
    expect(fb).toContain('hasThumbnail === false')
    expect(fb).toContain('React.memo(function FileRow')
    expect(read('src/components/app/FolderTree.tsx')).toContain('React.memo(function FolderTree')
  })
})
