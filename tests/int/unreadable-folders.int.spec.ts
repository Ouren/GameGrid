import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { reconcileRoot } from '../../src/indexer/reconcile'
import { localAdapter } from '../../src/storage/local'
import type { FileStat, FolderSource, MountedRoot, RelPath } from '../../src/storage/types'

const tempDirs: string[] = []

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-unreadable-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('unreadable folders', () => {
  it('reports opendir errors via onError and continues listing sibling folders', async () => {
    const rootDir = makeTempDir()
    fs.mkdirSync(path.join(rootDir, 'locked'))
    fs.mkdirSync(path.join(rootDir, 'ok'))
    fs.writeFileSync(path.join(rootDir, 'ok', 'art.png'), 'png')

    const realOpendir = fs.promises.opendir.bind(fs.promises)
    vi.spyOn(fs.promises, 'opendir').mockImplementation(async (target, opts) => {
      if (String(target).endsWith(path.sep + 'locked')) {
        const err = new Error('permission denied') as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
      return realOpendir(target, opts as never)
    })

    const source: FolderSource = { id: 'src-1', name: 'Test', caseSensitive: 'auto', mappings: { win32: rootDir, darwin: rootDir, linux: rootDir } }
    const mounted = await localAdapter.mount(source)
    const errors: string[] = []
    const listed: string[] = []
    for await (const st of mounted.list({ onError: (rel: RelPath) => errors.push(rel) })) {
      listed.push(st.rel)
    }

    expect(errors).toEqual(['locked'])
    expect(listed).toContain('ok/art.png')
  })

  it('reports non-ENOENT lstat errors via onError and ignores ENOENT', async () => {
    const rootDir = makeTempDir()
    fs.writeFileSync(path.join(rootDir, 'denied.png'), 'x')
    fs.writeFileSync(path.join(rootDir, 'vanished.png'), 'x')
    fs.writeFileSync(path.join(rootDir, 'good.png'), 'x')

    const realLstat = fs.promises.lstat.bind(fs.promises)
    vi.spyOn(fs.promises, 'lstat').mockImplementation(async (target, opts) => {
      const p = String(target)
      if (p.endsWith('denied.png')) {
        const err = new Error('permission denied') as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
      if (p.endsWith('vanished.png')) {
        const err = new Error('not found') as NodeJS.ErrnoException
        err.code = 'ENOENT'
        throw err
      }
      return realLstat(target, opts as never)
    })

    const source: FolderSource = { id: 'src-1', name: 'Test', caseSensitive: 'auto', mappings: { win32: rootDir, darwin: rootDir, linux: rootDir } }
    const mounted = await localAdapter.mount(source)
    const errors: string[] = []
    const listed: string[] = []
    for await (const st of mounted.list({ onError: (rel: RelPath) => errors.push(rel) })) {
      listed.push(st.rel)
    }

    expect(errors).toEqual(['denied.png'])
    expect(listed).toEqual(['good.png'])
  })

  it('keeps DB records under unreadable folders intact and records unreadableFolders on ReconcileReport', async () => {
    const existingDocs = [
      { id: 1, sourceId: '1', identityKey: 'locked/hero.png', relPath: 'locked/hero.png', status: 'present', size: 10, mtimeMs: 100, fileId: '1:1', checksum: 'abc', class: 'asset', assetType: 'png', kind: 'file' },
      { id: 2, sourceId: '1', identityKey: 'ok/keep.png', relPath: 'ok/keep.png', status: 'present', size: 10, mtimeMs: 100, fileId: '1:2', checksum: 'def', class: 'asset', assetType: 'png', kind: 'file' },
    ]
    const updates: unknown[] = []
    const payload = {
      count: async () => ({ totalDocs: existingDocs.length }),
      find: async () => ({ docs: existingDocs, hasNextPage: false }),
      update: async (args: unknown) => {
        updates.push(args)
        return { id: 0 }
      },
      create: async () => ({ id: 0 }),
      db: { beginTransaction: async () => null, commitTransaction: async () => undefined, rollbackTransaction: async () => undefined },
    } as never

    const root: MountedRoot = {
      source: { id: '1', name: 'Test', caseSensitive: 'auto', mappings: { win32: 'C:\\fake', darwin: '/fake', linux: '/fake' } },
      caseSensitive: false,
      async *list(opts) {
        opts?.onError?.('locked' as RelPath, new Error('EACCES'))
        const st: FileStat = { rel: 'ok/keep.png' as RelPath, kind: 'file', size: 10, mtimeMs: 100, fileId: '1:2' }
        yield st
      },
      stat: async () => null,
      openRead: async () => new ReadableStream(),
      readBytes: async () => new Uint8Array(),
      hash: async () => 'def',
      watch: async () => ({ mode: 'native' as const, close: async () => undefined }),
      rootIdentity: async () => 'root-1',
      unmount: async () => undefined,
    }

    const report = await reconcileRoot({ payload, root })
    expect(report.unreadableFolders).toEqual(['locked'])
    expect(report.unreadableTotal).toBe(1)
    expect(report.removed).toBe(0)
    expect(updates).toEqual([])
  })
})
