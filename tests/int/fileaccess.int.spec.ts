import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import { handleTextPreview } from '@/runtime/fileResponse'
import {
  CodeFileExcludedError,
  createCacheStore,
  createFileAccess,
  currentOs,
  FileNotFoundError,
  InvalidCacheKeyError,
  localAdapter,
  OffLimitsRefError,
  resolveRef,
} from '@/storage'
import type { FileAccess } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-fa-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'

describe('resolveRef (pure)', () => {
  const base = 'models/hero/hero.gltf'
  it('resolves relative to the file folder', () => {
    expect(resolveRef(base, 'hero.bin')).toBe('models/hero/hero.bin')
    expect(resolveRef(base, './tex/a.png')).toBe('models/hero/tex/a.png')
    expect(resolveRef(base, '../shared/a.png')).toBe('models/shared/a.png')
    expect(resolveRef('root.gltf', 'a.bin')).toBe('a.bin')
  })
  it('URI-decodes once', () => {
    expect(resolveRef(base, 'my%20tex.png')).toBe('models/hero/my tex.png')
    expect(resolveRef(base, 'a%2Fb.png')).toBe('models/hero/a/b.png')
    expect(resolveRef(base, '%252e%252e/x')).toBe('models/hero/%2e%2e/x') // double-encoded stays literal
  })
  it.each([
    ['../../../etc/passwd'],
    ['../../..'],
    ['%2e%2e/%2e%2e/%2e%2e/x.png'],
    ['/etc/passwd'],
    ['%2Fetc%2Fpasswd'],
    ['C:/Windows/x.png'],
    ['C%3A/x.png'],
    ['file:///etc/passwd'],
    ['http://evil.example/a.png'],
    ['data:image/png;base64,AAAA'],
    ['javascript:alert(1)'],
    ['a\\..\\..\\b.png'],
    ['a%5Cb.png'],
    ['a.png?x=1'],
    ['a.png#frag'],
    ['a//b.png'],
    ['a%00b.png'],
    ['%E0%A4%A'],
    [''],
    ['.'],
    ['..'],
  ])('refuses %j', (ref) => {
    expect(() => resolveRef(base, ref)).toThrow(OffLimitsRefError)
  })
})

describe('CacheStore', () => {
  const dir = path.join(tmp, 'cache')
  const cache = createCacheStore({ dir })
  it('puts, gets, checks and deletes', async () => {
    const key = 'thumbnails/abc123-256.webp'
    expect(await cache.has(key)).toBe(false)
    expect(await cache.get(key)).toBeNull()
    await cache.put(key, new Uint8Array([1, 2, 3]))
    expect(await cache.has(key)).toBe(true)
    expect([...(await cache.get(key))!]).toEqual([1, 2, 3])
    await cache.put(key, new Uint8Array([9]))
    expect([...(await cache.get(key))!]).toEqual([9])
    await cache.delete(key)
    expect(await cache.has(key)).toBe(false)
    await cache.delete(key) // deleting nothing is fine
    expect(fs.readdirSync(path.join(dir, 'thumbnails'))).toEqual([]) // no temp files left behind
  })
  it.each(['../x', 'a/../../x', '/abs', 'C:/x', 'C:x', 'a\\b', 'a/./b', 'a//b', '', 'a/', '..', 'a:stream', 'a/b.', 'a/b ', 'x\u0000y', 'a?b'])(
    'refuses the key %j',
    async (key) => {
      await expect(cache.put(key, new Uint8Array([1]))).rejects.toBeInstanceOf(InvalidCacheKeyError)
      await expect(cache.get(key)).rejects.toBeInstanceOf(InvalidCacheKeyError)
      await expect(cache.has(key)).rejects.toBeInstanceOf(InvalidCacheKeyError)
      await expect(cache.delete(key)).rejects.toBeInstanceOf(InvalidCacheKeyError)
    },
  )
  it('writes nothing outside its folder', async () => {
    const before = fs.readdirSync(tmp).sort()
    await cache.put('../escape.bin', new Uint8Array([1])).catch(() => undefined)
    expect(fs.readdirSync(tmp).sort()).toEqual(before)
  })
  it('needs a folder', () => {
    const saved = process.env.GG_CACHE_DIR
    delete process.env.GG_CACHE_DIR
    try {
      expect(() => createCacheStore()).toThrow()
      process.env.GG_CACHE_DIR = path.join(tmp, 'envcache')
      expect(() => createCacheStore()).not.toThrow()
    } finally {
      if (saved === undefined) delete process.env.GG_CACHE_DIR
      else process.env.GG_CACHE_DIR = saved
    }
  })
})

describe('FileAccess', () => {
  let payload: Payload
  let access: FileAccess
  let root: string
  const ids: Record<string, string | number> = {}
  const w = (rel: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), content)
  }

  beforeAll(async () => {
    root = path.join(tmp, 'root')
    fs.mkdirSync(root)
    w('models/hero.gltf', '{"asset":{"version":"2.0"}}')
    w('models/hero.bin', 'BINDATA')
    w('models/My Tex.png', 'PNG')
    w('models/ünï.png', 'U')
    w('models/shader.hlsl', 'float4 main() : SV_Target { return 0; }')
    w('top.png', 'TOP')
    w('gone.png', 'GONE')
    fs.mkdirSync(path.join(tmp, 'outside'))
    fs.writeFileSync(path.join(tmp, 'outside', 'secret.png'), 'SECRET')

    const { default: config } = await import('@/payload.config')
    payload = await getPayload({ config: await config })
    const mappings = { [currentOs()]: root }
    const src = await payload.create({ collection: 'folder-sources', data: { name: 'fa', mappings, caseSensitive: 'auto' } })
    const ix = createIndexer({
      payload,
      adapter: localAdapter,
      source: { id: String(src.id), name: 'fa', caseSensitive: 'auto', mappings },
      watchMode: 'off',
    })
    await ix.reconcile()
    const all = await payload.find({ collection: 'files', limit: 0, pagination: false, depth: 0 })
    for (const f of all.docs) ids[f.relPath] = f.id
    fs.rmSync(path.join(root, 'gone.png'))
    await ix.reconcile() // gone.png becomes 'missing'
    access = createFileAccess({ payload, adapter: localAdapter })
  })
  afterAll(async () => {
    await access?.close()
    await payload?.destroy?.()
  })

  it('gets a present record, and null for an unknown id', async () => {
    expect((await access.get(ids['top.png']))?.relPath).toBe('top.png')
    expect(await access.get(999999)).toBeNull()
  })

  it('reads bytes and streams, with ranges', async () => {
    expect(new TextDecoder().decode(await access.readBytes(ids['top.png']))).toBe('TOP')
    const stream = await access.openRead(ids['models/hero.bin'], { start: 1, end: 3 })
    const chunks: number[] = []
    for await (const c of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(...c)
    expect(new TextDecoder().decode(new Uint8Array(chunks))).toBe('IND') // BINDATA[1..3]
  })

  it('enforces the size cap', async () => {
    await expect(access.readBytes(ids['top.png'], 1)).rejects.toThrow(/read limit/)
  })

  it('refuses code files everywhere', async () => {
    const id = ids['models/shader.hlsl']
    await expect(access.get(id)).rejects.toBeInstanceOf(CodeFileExcludedError)
    await expect(access.readBytes(id)).rejects.toBeInstanceOf(CodeFileExcludedError)
    await expect(access.openRead(id)).rejects.toBeInstanceOf(CodeFileExcludedError)
  })

  it('serves bounded viewer-only text slices for listed code files with sandbox headers', async () => {
    const id = ids['models/shader.hlsl']
    const slice = await access.readTextPreviewSlice!(id, 4)
    expect(slice.totalBytes).toBeGreaterThan(4)
    expect(slice.bytes.length).toBe(4)

    const res = await handleTextPreview(payload, String(id), new Request('http://localhost/files/1/text-preview'), access)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('accept-ranges')).toBe('none')
    expect((await res.text()).length).toBe(slice.totalBytes)

    // Invalid file id returns 404 to match sibling handlers
    const badIdRes = await handleTextPreview(payload, 'not-a-number', new Request('http://localhost/files/bad/text-preview'), access)
    expect(badIdRes.status).toBe(404)

    // Mismatched DB ext vs relPath must still refuse non-allowlisted code files
    const mismatchedAccess = createFileAccess({
      payload: {
        ...payload,
        findByID: async () => ({
          id: 9999,
          sourceId: '1',
          relPath: 'secret.exe',
          ext: 'gd',
          class: 'code',
          kind: 'file',
          status: 'present',
        }),
      } as unknown as Payload,
      adapter: localAdapter,
    })
    await expect(mismatchedAccess.readTextPreviewSlice!(9999, 64)).rejects.toBeInstanceOf(CodeFileExcludedError)

    const truncatedRes = await handleTextPreview(
      payload,
      String(id),
      new Request('http://localhost/files/1/text-preview'),
      {
        ...access,
        async readTextPreviewSlice(fid) {
          const s = await access.readTextPreviewSlice!(fid, 4)
          return s
        },
      },
    )
    expect(truncatedRes.status).toBe(206)
    expect(truncatedRes.headers.get('content-range')).toBe(`bytes 0-3/${slice.totalBytes}`)
  })

  it('refuses records that are not present, and unknown ids', async () => {
    const id = ids['gone.png']
    await expect(access.get(id)).rejects.toBeInstanceOf(FileNotFoundError)
    await expect(access.readBytes(id)).rejects.toBeInstanceOf(FileNotFoundError)
    await expect(access.readBytes(999999)).rejects.toBeInstanceOf(FileNotFoundError)
  })

  it('resolves siblings, decoding the reference', async () => {
    const hero = ids['models/hero.gltf']
    expect((await access.resolveSibling(hero, 'hero.bin'))?.relPath).toBe('models/hero.bin')
    expect((await access.resolveSibling(hero, 'My%20Tex.png'))?.relPath).toBe('models/My Tex.png')
    expect((await access.resolveSibling(hero, '../top.png'))?.relPath).toBe('top.png')
    expect((await access.resolveSibling(hero, '%C3%BCn%C3%AF.png'))?.relPath).toBe('models/ünï.png')
  })

  it('returns null for unindexed or missing siblings', async () => {
    const hero = ids['models/hero.gltf']
    expect(await access.resolveSibling(hero, 'nope.bin')).toBeNull()
    expect(await access.resolveSibling(hero, '../gone.png')).toBeNull()
  })

  it('never resolves a sibling outside the root, even when the target exists on disk', async () => {
    const hero = ids['models/hero.gltf']
    for (const ref of ['../../outside/secret.png', '/etc/passwd', 'file:///etc/passwd', '..%2f..%2foutside%2fsecret.png', 'C:\\x.png']) {
      await expect(access.resolveSibling(hero, ref), ref).rejects.toBeInstanceOf(OffLimitsRefError)
    }
  })

  it('does not hand out a code file as a sibling', async () => {
    await expect(access.resolveSibling(ids['models/hero.gltf'], 'shader.hlsl')).rejects.toBeInstanceOf(CodeFileExcludedError)
  })

  it('refuses to resolve from a code or missing base', async () => {
    await expect(access.resolveSibling(ids['models/shader.hlsl'], 'hero.bin')).rejects.toBeInstanceOf(CodeFileExcludedError)
    await expect(access.resolveSibling(ids['gone.png'], 'hero.bin')).rejects.toBeInstanceOf(FileNotFoundError)
  })
})
