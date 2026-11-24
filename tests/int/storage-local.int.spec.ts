import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { CodeFileRefusedError, FileTooLargeError, localAdapter, NotAFileError, RootUnavailableError } from '@/storage/local'
import { currentOs, OutsideRootError } from '@/storage/paths'
import type { FileStat, FolderSource, MountedRoot, RelPath } from '@/storage/types'

const rel = (s: string) => s as RelPath

let base: string
let root: string
let outside: string
let mounted: MountedRoot
let hasLink = false

function sourceFor(dir: string): FolderSource {
  return { id: 'fixture', name: 'Fixture', caseSensitive: 'auto', mappings: { [currentOs()]: dir } }
}

beforeAll(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-storage-'))
  root = path.join(base, 'Root')
  outside = path.join(base, 'outside')
  fs.mkdirSync(path.join(root, 'chars', 'hero'), { recursive: true })
  fs.mkdirSync(path.join(root, 'scripts'))
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(root, 'readme.png'), 'PNGDATA')
  fs.writeFileSync(path.join(root, 'chars', 'hero', 'hero.glb'), Buffer.alloc(1000, 7))
  fs.writeFileSync(path.join(root, 'scripts', 'player.gd'), 'extends Node')
  fs.writeFileSync(path.join(outside, 'secret.png'), 'SECRET')
  // A link inside the root that points outside it. Junctions need no admin rights on Windows.
  try {
    fs.symlinkSync(outside, path.join(root, 'outlink'), process.platform === 'win32' ? 'junction' : 'dir')
    hasLink = true
  } catch {
    hasLink = false
  }
  mounted = await localAdapter.mount(sourceFor(root))
})

afterAll(async () => {
  await mounted?.unmount()
  fs.rmSync(base, { recursive: true, force: true })
})

async function collect(it: AsyncIterable<FileStat>): Promise<FileStat[]> {
  const out: FileStat[] = []
  for await (const s of it) out.push(s)
  return out
}

describe('mount', () => {
  it('refuses a root that does not exist', async () => {
    await expect(localAdapter.mount(sourceFor(path.join(base, 'missing')))).rejects.toThrow(RootUnavailableError)
  })

  it('refuses a root that is a file', async () => {
    await expect(localAdapter.mount(sourceFor(path.join(root, 'readme.png')))).rejects.toThrow(RootUnavailableError)
  })

  it('probes case sensitivity without writing anything', () => {
    const expected = process.platform === 'linux' ? true : false
    expect(mounted.caseSensitive).toBe(expected)
  })

  it('declares read-only capabilities and has no write methods', () => {
    expect(localAdapter.capabilities.watch).toBe(false) // watching arrives in step 3
    for (const m of ['write', 'writeFile', 'rename', 'unlink', 'delete', 'mkdir', 'rm']) {
      expect((mounted as unknown as Record<string, unknown>)[m]).toBeUndefined()
    }
  })
})

describe('list', () => {
  it('yields every file and folder as RelPaths with sizes', async () => {
    const all = await collect(mounted.list())
    const byRel = Object.fromEntries(all.map((s) => [s.rel, s]))
    expect(byRel['readme.png']).toMatchObject({ kind: 'file', size: 7 })
    expect(byRel['chars']).toMatchObject({ kind: 'dir' })
    expect(byRel['chars/hero/hero.glb']).toMatchObject({ kind: 'file', size: 1000 })
    expect(byRel['scripts/player.gd']).toMatchObject({ kind: 'file' }) // tracked, never parsed
    expect(all.every((s) => !s.rel.includes('\\') && !path.isAbsolute(s.rel))).toBe(true)
  })

  it('reports links but never descends into them', async () => {
    expect(hasLink, "fixture link (junction/symlink) must be creatable").toBe(true)
    const all = await collect(mounted.list())
    expect(all.find((s) => s.rel === 'outlink')?.kind).toBe('link')
    expect(all.some((s) => s.rel.startsWith('outlink/'))).toBe(false)
  })

  it('stops when the signal is aborted', async () => {
    const ac = new AbortController()
    const seen: FileStat[] = []
    await expect(
      (async () => {
        for await (const s of mounted.list({ signal: ac.signal })) {
          seen.push(s)
          ac.abort()
        }
      })(),
    ).rejects.toThrow(/abort/i)
    expect(seen.length).toBe(1)
  })
})

describe('stat', () => {
  it('returns a FileStat, or null when missing', async () => {
    expect(await mounted.stat(rel('chars/hero/hero.glb'))).toMatchObject({ kind: 'file', size: 1000 })
    expect(await mounted.stat(rel('nope.png'))).toBeNull()
    expect((await mounted.stat(rel('')))?.kind).toBe('dir')
  })

  it('rejects paths that try to leave the root', async () => {
    await expect(mounted.stat('../outside/secret.png' as RelPath)).rejects.toThrow()
  })
})

describe('reading', () => {
  it('reads small files whole', async () => {
    expect(Buffer.from(await mounted.readBytes(rel('readme.png'))).toString()).toBe('PNGDATA')
  })

  it('streams byte ranges', async () => {
    const stream = await mounted.openRead(rel('readme.png'), { start: 3, end: 5 })
    const chunks: Uint8Array[] = []
    for await (const c of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(c)
    expect(Buffer.concat(chunks).toString()).toBe('DAT')
  })

  it('refuses code files', async () => {
    await expect(mounted.readBytes(rel('scripts/player.gd'))).rejects.toThrow(CodeFileRefusedError)
    await expect(mounted.openRead(rel('scripts/player.gd'))).rejects.toThrow(CodeFileRefusedError)
  })

  it('refuses folders and files over the cap', async () => {
    await expect(mounted.readBytes(rel('chars'))).rejects.toThrow(NotAFileError)
    await expect(mounted.readBytes(rel('chars/hero/hero.glb'), 100)).rejects.toThrow(FileTooLargeError)
  })

  it('refuses files reached through a link that leaves the root', async () => {
    expect(hasLink, "fixture link (junction/symlink) must be creatable").toBe(true)
    await expect(mounted.readBytes(rel('outlink/secret.png'))).rejects.toThrow(OutsideRootError)
    await expect(mounted.hash(rel('outlink/secret.png'))).rejects.toThrow(OutsideRootError)
  })
})

describe('hash', () => {
  it('returns sha256 of the bytes', async () => {
    const want = createHash('sha256').update(Buffer.alloc(1000, 7)).digest('hex')
    expect(await mounted.hash(rel('chars/hero/hero.glb'))).toBe(`sha256:${want}`)
  })

  it('hashes code files (bytes only, never parsed)', async () => {
    const want = createHash('sha256').update('extends Node').digest('hex')
    expect(await mounted.hash(rel('scripts/player.gd'))).toBe(`sha256:${want}`)
  })
})
