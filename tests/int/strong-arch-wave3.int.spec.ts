import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { startPosterLoop, type PosterWindowHandle } from '../../electron/posterLoop'
import { createShellLauncher } from '../../electron/shellLauncher'
import { isVisualGmResourceType, thumbnailKeyFor, thumbnailKeyOrId } from '@/lib/thumbnailKeys'
import { loadOverviewPageData } from '@/model/overviewPage'
import { firstFileId } from '@/model/relationIds'
import { loadVersionPageData } from '@/model/versionPage'
import { mtlMaterialSource, usdMaterialSource } from '@/preview/extraMaterials'
import { godotMaterialSource } from '@/preview/godotMaterial'
import { createGodotRefResolver } from '@/preview/godotRefs'
import { godotSceneSource } from '@/preview/godotScene'
import { godotScene2dSource } from '@/preview/godotScene2d'
import { createPreviewLoader } from '@/preview/loader'
import { unityMaterialSource } from '@/preview/unityScene'
import { resolveThumbnailBytes } from '@/runtime/thumbnails'
import type { CacheStore, FileAccess, FileDoc } from '@/storage'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function mkTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-wave3-'))
  tempDirs.push(dir)
  return dir
}

describe('Strong #5: thumbnailKeys and resolveThumbnailBytes', () => {
  it('formats canonical keys and identifies visual GameMaker resource types', () => {
    const hex = 'a'.repeat(64)
    expect(thumbnailKeyFor(`sha256:${hex}`)).toBe(`thumbnails/${hex}-256.webp`)
    expect(thumbnailKeyFor('md5:1234')).toBeNull()
    expect(thumbnailKeyOrId('bad', 42)).toBe('thumbnails/42-256.webp')

    expect(isVisualGmResourceType('sprite')).toBe(true)
    expect(isVisualGmResourceType('room')).toBe(true)
    expect(isVisualGmResourceType('font')).toBe(true)
    expect(isVisualGmResourceType('tileset')).toBe(true)
    expect(isVisualGmResourceType('object')).toBe(true)
    expect(isVisualGmResourceType('script')).toBe(false)
    expect(isVisualGmResourceType('note')).toBe(false)
    expect(isVisualGmResourceType(undefined)).toBe(false)
  })

  it('delegates Godot SpriteFrames .tres thumbnail to first Texture2D extResource fallback', async () => {
    const texHex = 'c'.repeat(64)
    const thumbBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46])
    const cacheMap = new Map<string, Uint8Array>([[`thumbnails/${texHex}-256.webp`, thumbBytes]])
    const cache: CacheStore = {
      get: async (k) => cacheMap.get(k) ?? null,
      put: async () => undefined,
      has: async (k) => cacheMap.has(k),
      delete: async () => undefined,
    }
    const texDoc = {
      id: 2,
      sourceId: '1',
      name: 'frame0.png',
      relPath: 'sprites/frame0.png',
      ext: 'png',
      assetType: 'image',
      class: 'asset',
      status: 'present',
      size: 100,
      mtimeMs: 1,
      checksum: `sha256:${texHex}`,
    } as unknown as FileDoc
    const access = {
      get: async (id: string | number) => (String(id) === '2' ? texDoc : null),
    } as unknown as FileAccess
    const payload = {
      find: async () => ({
        docs: [
          {
            data: {
              resourceType: 'SpriteFrames',
              extResources: [{ type: 'Texture2D', fileRecordId: 2 }],
            },
            error: null,
          },
        ],
      }),
    } as unknown as Payload

    const resolved = await resolveThumbnailBytes(
      payload,
      cache,
      { ...texDoc, id: 1, name: 'hero.tres', ext: 'tres', checksum: undefined },
      { access },
    )
    expect(resolved?.bytes).toEqual(thumbBytes)
    expect(resolved?.etag).toBe(`"sha256:${texHex}-256"`)
  })
})

describe('Strong #6: shellLauncher and posterLoop', () => {
  it('records shell calls when recording is enabled and blocks unopenable extensions', async () => {
    const userData = mkTempDir()
    const goodPath = path.join(userData, 'art', 'hero.png')
    const badPath = path.join(userData, 'bin', 'evil.exe')
    const launcher = createShellLauncher({
      getServerBase: () => 'http://127.0.0.1:4100',
      mainToken: 'tok',
      getUserDataDir: () => userData,
      shouldRecordShell: () => true,
      fetch: async (url) => {
        const u = String(url)
        return new Response(JSON.stringify({ path: u.includes('/1/') ? goodPath : badPath }), { status: 200 })
      },
      openPath: async () => '',
      showItemInFolder: () => undefined,
      confirmDialog: async () => true,
    })

    expect(await launcher.openFile({}, 1)).toEqual({ ok: true })
    expect(await launcher.openFile({}, 2)).toEqual({ ok: false, reason: 'not-openable' })
    expect(await launcher.openLogFolder()).toEqual({ ok: true })

    const recorded = JSON.parse(fs.readFileSync(path.join(userData, 'shell-calls.json'), 'utf8')) as { purpose: string }[]
    expect(recorded.map((c) => c.purpose)).toEqual(['open', 'logs'])
  })

  it('persists script-capable folder confirmation in script-file-ack.json', async () => {
    const userData = mkTempDir()
    const blendPath = path.join(userData, 'models', 'hero.blend')
    const confirmDialog = vi.fn(async () => true)
    const openPath = vi.fn(async () => '')
    const launcher = createShellLauncher({
      getServerBase: () => 'http://127.0.0.1:4100',
      mainToken: 'tok',
      getUserDataDir: () => userData,
      shouldRecordShell: () => false,
      fetch: async () => new Response(JSON.stringify({ path: blendPath }), { status: 200 }),
      openPath,
      showItemInFolder: () => undefined,
      confirmDialog,
    })

    expect(await launcher.openFile({}, 1)).toEqual({ ok: true })
    expect(await launcher.openFile({}, 1)).toEqual({ ok: true })
    expect(confirmDialog).toHaveBeenCalledTimes(1)
    expect(openPath).toHaveBeenCalledTimes(2)
    expect(fs.existsSync(path.join(userData, 'script-file-ack.json'))).toBe(true)
  })

  it('backs off when paused, reports failed posters, destroys window after idle ticks, and stops cleanly', async () => {
    const scheduled: { fn: () => void; ms: number; cleared: boolean }[] = []
    let beforeQuit: (() => void) | undefined
    const failedBodies: unknown[] = []
    let destroyed = false
    let titleListener: ((t: string) => void) | undefined
    const win: PosterWindowHandle = {
      isDestroyed: () => destroyed,
      destroy: () => {
        destroyed = true
      },
      onTitleUpdated: (fn) => {
        titleListener = fn
      },
      offTitleUpdated: () => {
        titleListener = undefined
      },
      onRendererGone: () => undefined,
      offRendererGone: () => undefined,
      loadURL: async () => {
        titleListener?.('poster:failed:webgl')
      },
    }

    const responses = [
      { paused: true, items: [] },
      { paused: false, items: [{ fileRecordId: 77 }] },
      { paused: false, items: [] },
      { paused: false, items: [] },
      { paused: false, items: [] },
    ]
    let respIdx = 0

    startPosterLoop({
      base: 'http://127.0.0.1:4200',
      createWindow: () => {
        destroyed = false
        return win
      },
      onBeforeQuit: (h) => {
        beforeQuit = h
      },
      schedule: (fn, ms) => {
        const entry = { fn, ms, cleared: false }
        scheduled.push(entry)
        return entry
      },
      clearTimer: (h) => {
        ;(h as { cleared: boolean }).cleared = true
      },
      fetch: async (url, init) => {
        if (String(url).includes('/failed')) {
          failedBodies.push(JSON.parse(String(init?.body ?? '{}')))
          return new Response(null, { status: 204 })
        }
        return new Response(JSON.stringify(responses[respIdx++] ?? { paused: false, items: [] }), { status: 200 })
      },
    })

    const runLast = async () => {
      const next = scheduled[scheduled.length - 1]!
      next.fn()
      await new Promise((r) => setTimeout(r, 0))
    }

    await runLast() // paused
    expect(scheduled[scheduled.length - 1]!.ms).toBe(1_500)

    await runLast() // fails poster 77
    expect(failedBodies).toEqual([{ fileRecordId: 77, reason: 'poster:failed:webgl' }])
    expect(destroyed).toBe(false)

    await runLast() // idle 1
    await runLast() // idle 2
    expect(destroyed).toBe(false)
    await runLast() // idle 3 -> destroy
    expect(destroyed).toBe(true)

    beforeQuit?.()
    expect(scheduled[scheduled.length - 1]!.cleared).toBe(true)
  })
})

describe('Strong #7: page read-models', () => {
  it('loadVersionPageData returns null for missing versions and aggregates present versions', async () => {
    const mockPayload = {
      findByID: async ({ collection }: { collection: string }) => {
        if (collection === 'versions') return { id: 10, number: 2, asset: { id: 5, name: 'Ship' }, files: [101], reviewStatus: 'approved', customFields: { tier: 'hero' } }
        if (collection === 'projects') return { id: 1, name: 'Demo', taskSettings: { reviewToTask: false } }
        return null
      },
      find: async ({ collection }: { collection: string }) => {
        if (collection === 'files') return { docs: [{ id: 101, name: 'ship.glb', relPath: 'ship.glb', status: 'present', class: 'asset' }] }
        if (collection === 'projects') return { docs: [{ id: 1, name: 'Demo' }] }
        return { docs: [] }
      },
      count: async () => ({ totalDocs: 1 }),
      db: {},
    } as unknown as Payload

    const missing = await loadVersionPageData({ findByID: async () => null } as unknown as Payload, 999)
    expect(missing).toBeNull()

    const data = await loadVersionPageData(mockPayload, 10)
    expect(data).not.toBeNull()
    expect(data!.asset).toBe('Ship')
    expect(data!.status).toBe('approved')
    expect(data!.onGithub).toBe(true)
    expect(data!.cf).toEqual({ tier: 'hero' })
  })

  it('loadOverviewPageData computes grouped counts and skips lazy imports when empty', async () => {
    const mockPayload = {
      db: {
        client: {
          execute: async (sqlText: string) => {
            if (sqlText.includes('has_tasks')) return { rows: [{ has_tasks: 0, has_versions: 0, has_playlists: 0 }] }
            return { rows: [{ source_id: '1', class: 'asset', n: 5 }] }
          },
        },
      },
      find: async ({ collection }: { collection: string }) => {
        if (collection === 'folder-sources') return { docs: [] }
        if (collection === 'projects') return { docs: [{ id: 1, name: 'Main' }] }
        return { docs: [] }
      },
      count: async () => ({ totalDocs: 0 }),
    } as unknown as Payload

    const res = await loadOverviewPageData(mockPayload)
    expect(res.rows).toEqual([])
    expect(res.hasFolders).toBe(false)
    expect(res.audits).toEqual([])
    expect(res.overviewActions).toEqual({ needsReview: [], playlists: [] })
  })
})

describe('Strong #8: preview loader, Godot resolver reuse, and PBR parity', () => {
  it('createPreviewLoader batches and caches getFilesMany / getMetaMany', async () => {
    const find = vi.fn(async ({ collection }: { collection: string }) => {
      if (collection === 'files') {
        return { docs: [{ id: 1, name: 'a.png', class: 'asset', status: 'present' }] }
      }
      return { docs: [{ fileRecordId: '1', analyzer: 'gamemaker', data: { resourceType: 'sprite' }, error: null }] }
    })
    const loader = createPreviewLoader({ find } as unknown as Payload)

    const f1 = await loader.getFilesMany([1])
    const f2 = await loader.getFile(1)
    expect(f1.get('1')?.name).toBe('a.png')
    expect(f2?.name).toBe('a.png')

    const m1 = await loader.getMetaMany(['1'], 'gamemaker')
    const m2 = await loader.getMeta('1', 'gamemaker')
    expect(m1.get('1')).toEqual({ resourceType: 'sprite' })
    expect(m2).toEqual({ resourceType: 'sprite' })
    expect(find).toHaveBeenCalledTimes(2)
  })

  it('threads one GodotRefResolver through godotMaterialSource, godotSceneSource, and godotScene2dSource', async () => {
    const find = vi.fn(async () => ({ docs: [] }))
    const payload = { find } as unknown as Payload
    const refs = createGodotRefResolver(payload)
    const resolveSpy = vi.spyOn(refs, 'resolveTextureRef')

    const matSrc = await godotMaterialSource(
      payload,
      { id: 1, name: 'm.tres', class: 'asset', status: 'present' },
      { material: { materialType: 'StandardMaterial3D', albedoTexture: { kind: 'ext', path: 'res://missing.png' } }, extResources: [] },
      refs,
    )
    expect(matSrc?.kind).toBe('material')
    expect(resolveSpy).toHaveBeenCalledTimes(1)

    const s3d = await godotSceneSource(
      payload,
      { id: 2, name: 's.tscn', class: 'asset', status: 'present' },
      { scene3d: { nodes: [{ name: 'Root', parent: -1, primitive: { kind: 'box', size: [1, 1, 1] } }] }, extResources: [] },
      refs,
    )
    expect(s3d?.kind).toBe('scene-3d')

    const s2d = await godotScene2dSource(
      payload,
      { id: 3, name: 'u.tscn', class: 'asset', status: 'present' },
      { scene2d: { sceneKind: 'ui', nodes: [{ name: 'Panel', parent: -1, rect: { x: 0, y: 0, w: 100, h: 50 } }] }, extResources: [] },
      refs,
    )
    expect(s2d?.kind).toBe('godot-scene-2d')
  })

  it('shares scalar PBR props across mtl/usd and finalizes unityMaterialSource', async () => {
    const payload = { find: async () => ({ docs: [] }) } as unknown as Payload
    const mtl = await mtlMaterialSource(payload, { id: 1, name: 'a.mtl', status: 'present' }, { materialDefs: [{ diffuseColor: [0.5, 0.2, 0.1], roughness: 0.4, metallic: 0.8 }] })
    const usd = await usdMaterialSource(payload, { id: 2, name: 'b.usda', status: 'present' }, { materials: [{ diffuseColor: [0.5, 0.2, 0.1], roughness: 0.4, metallic: 0.8 }] })
    const unity = await unityMaterialSource(payload, { id: 3, name: 'c.mat', class: 'asset', status: 'present' }, { pbrMaterial: { baseColor: [0.5, 0.2, 0.1, 1], metallic: 0.8, roughness: 0.4 } })
    expect(mtl?.kind).toBe('material')
    expect(usd?.kind).toBe('material')
    expect(unity?.kind).toBe('material')
    if (mtl?.kind === 'material' && usd?.kind === 'material' && unity?.kind === 'material') {
      expect(mtl.material).toMatchObject({ roughness: 0.4, metallic: 0.8 })
      expect(usd.material).toMatchObject({ roughness: 0.4, metallic: 0.8 })
      expect(unity.material).toMatchObject({ roughness: 0.4, metallic: 0.8 })
    }
  })
})

describe('RSC client boundary regression', () => {
  it('firstFileId extracts numeric IDs from ids, objects, and returns null otherwise', () => {
    expect(firstFileId([42, 99])).toBe(42)
    expect(firstFileId([{ id: 7 }, { id: 8 }])).toBe(7)
    expect(firstFileId([])).toBeNull()
    expect(firstFileId(null)).toBeNull()
    expect(firstFileId(undefined)).toBeNull()
    expect(firstFileId(['42'])).toBeNull()
    expect(firstFileId([{ id: Number.NaN }])).toBeNull()
  })

  it('prevents server pages from importing lowercase helpers from client components in src/components/app/', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..')
    const appDir = path.join(repoRoot, 'src', 'app', '(frontend)')
    const componentsDir = path.join(repoRoot, 'src', 'components', 'app')

    const walk = (dir: string, predicate: (filePath: string) => boolean): string[] => {
      const out: string[] = []
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walk(full, predicate))
        else if (predicate(full)) out.push(full)
      }
      return out
    }

    const clientModules = new Set<string>()
    for (const file of walk(componentsDir, (f) => f.endsWith('.ts') || f.endsWith('.tsx'))) {
      const src = fs.readFileSync(file, 'utf8')
      if (/^['"]use client['"]\s*;?/.test(src.trimStart())) {
        const rel = path.relative(componentsDir, file).replaceAll('\\', '/').replace(/\.tsx?$/, '')
        clientModules.add(`@/components/app/${rel}`)
      }
    }

    const violations: string[] = []
    const importRe = /import\s+(?!type\s*\{)\{([^}]+)\}\s+from\s+['"](@\/components\/app\/[^'"]+)['"]/g
    for (const pageFile of walk(appDir, (f) => f.endsWith(`${path.sep}page.tsx`))) {
      const src = fs.readFileSync(pageFile, 'utf8')
      if (/^['"]use client['"]\s*;?/.test(src.trimStart())) continue
      for (const match of src.matchAll(importRe)) {
        const mod = match[2]!
        if (!clientModules.has(mod)) continue
        const specs = match[1]!.split(',').map((s) => s.trim()).filter(Boolean)
        for (const spec of specs) {
          if (spec.startsWith('type ')) continue
          const imported = spec.split(/\s+as\s+/)[0]!.trim()
          if (/^[a-z]/.test(imported)) {
            violations.push(`${path.relative(repoRoot, pageFile).replaceAll('\\', '/')} imports ${imported} from client module ${mod}`)
          }
        }
      }
    }

    expect(violations).toEqual([])
  })
})
