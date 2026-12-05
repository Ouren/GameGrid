/**
 * Regression checks for Phase 0 performance & stability fixes:
 * - Indexer passes ignore rules to root.watch() so .git/node_modules/.godot/Intermediate are excluded.
 * - runAnalysis reads file-metadata once per file across all analyzers instead of re-querying per analyzer.
 * - switchProfile flushes pending debounced preferences before posting the profile switch.
 */
import { describe, expect, it, vi } from 'vitest'

import { runAnalysis } from '@/analysis/runner'
import type { Analyzer } from '@/analysis/types'
import { createIndexer } from '@/indexer'
import type { MountedRoot, RelPath, StorageAdapter, WatchOptions } from '@/storage'
import { switchProfile } from '@/components/app/profileApi'

describe('Phase 0 performance & stability regressions', () => {
  it('createIndexer passes an exclude matcher to root.watch() that ignores VCS and engine cache dirs', async () => {
    let watchOpts: WatchOptions | undefined
    const root: MountedRoot = {
      source: { id: 's1', name: 'S1', caseSensitive: true, mappings: { win32: 'C:\\fake', darwin: '/fake', linux: '/fake' } },
      caseSensitive: true,
      async *list() {
        // empty
      },
      stat: async () => null,
      openRead: async () => {
        throw new Error('unused')
      },
      readBytes: async () => {
        throw new Error('ENOENT')
      },
      hash: async () => 'sha256:0',
      osPath: async () => 'C:\\fake',
      rootIdentity: async () => '1:1',
      watch: async (_cb, opts) => {
        watchOpts = opts
        return { mode: opts.mode, close: async () => undefined }
      },
      unmount: async () => undefined,
    }
    const adapter: StorageAdapter = {
      kind: 'local',
      capabilities: { watch: true, fileIds: true, rangeReads: true },
      mount: async () => root,
    }
    const payload = {
      count: async () => ({ totalDocs: 0 }),
      find: async () => ({ docs: [], hasNextPage: false }),
    } as never

    const indexer = createIndexer({ payload, adapter, source: root.source, watchMode: 'native', debounceMs: 50, healthIntervalMs: 60_000 })
    await indexer.start()

    try {
      expect(watchOpts?.exclude).toBeTypeOf('function')
      expect(watchOpts!.exclude!('.git' as RelPath, 'dir')).toBe(true)
      expect(watchOpts!.exclude!('.git/HEAD' as RelPath, 'file')).toBe(true)
      expect(watchOpts!.exclude!('node_modules' as RelPath, 'dir')).toBe(true)
      expect(watchOpts!.exclude!('.godot' as RelPath, 'dir')).toBe(true)
      expect(watchOpts!.exclude!('Intermediate' as RelPath, 'dir')).toBe(true)
      expect(watchOpts!.exclude!('assets/hero.png' as RelPath, 'file')).toBe(false)
    } finally {
      await indexer.stop()
    }
  })

  it('runAnalysis fetches file-metadata at most once per file across many analyzers', async () => {
    const metadataFindCalls: unknown[] = []
    const payload = {
      findByID: async () => ({ id: 10, sourceId: '1', name: 'hero.png', relPath: 'hero.png', ext: 'png', class: 'asset', status: 'present', checksum: 'sha256:abc', size: 100 }),
      find: async (args: { collection: string }) => {
        if (args.collection === 'file-metadata') {
          metadataFindCalls.push(args)
          return { docs: [{ id: 1, analyzer: 'a1', checksum: 'sha256:abc', analyzerVersion: 1, error: null, data: {} }] }
        }
        return { docs: [] }
      },
    }
    const analyzers: Analyzer[] = [
      { id: 'a0', version: 1, accepts: () => false, analyze: vi.fn() },
      { id: 'a1', version: 1, accepts: () => true, analyze: vi.fn() },
      { id: 'a2', version: 1, accepts: () => false, analyze: vi.fn() },
      { id: 'a3', version: 1, accepts: () => false, analyze: vi.fn() },
    ]
    const report = await runAnalysis({ payload, access: {}, cache: {}, analyzers } as never, 10)
    expect(report.skipped).toEqual(['a1'])
    expect(metadataFindCalls).toHaveLength(1)
  })

  it('switchProfile flushes pending preferences before calling /profiles/current', async () => {
    const order: string[] = []
    const origWindow = globalThis.window
    const origFetch = globalThis.fetch
    try {
      ;(globalThis as { window: unknown }).window = {
        ggFlushPrefs: async () => {
          order.push('flush')
        },
      }
      globalThis.fetch = vi.fn(async () => {
        order.push('fetch')
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }) as typeof fetch

      const ok = await switchProfile(2)
      expect(ok).toBe(true)
      expect(order).toEqual(['flush', 'fetch'])
    } finally {
      ;(globalThis as { window: unknown }).window = origWindow
      globalThis.fetch = origFetch
    }
  })
})
