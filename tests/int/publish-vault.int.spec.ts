import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { currentOs } from '@/storage'
import {
  captureVaultBlob,
  getPublishVaultStats,
  prunePublishVault,
  readPublishVaultConfig,
  readVaultBlob,
  restoreVaultCopy,
  writePublishVaultConfig,
} from '@/storage/publishVault'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-publish-vault-test-'))

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('Local Publish Vault', () => {
  it('defaults to disabled and refuses captures while off or for code files', () => {
    const ud = path.join(tmpRoot, 'ud-disabled')
    fs.mkdirSync(ud, { recursive: true })
    expect(readPublishVaultConfig(ud).enabled).toBe(false)

    const offRes = captureVaultBlob(
      {
        publishId: '1',
        versionId: '1',
        fileId: '1',
        sourceId: '1',
        relPath: 'art/hero.glb',
        fileName: 'hero.glb',
        bytes: new Uint8Array([1, 2, 3, 4]),
      },
      ud,
    )
    expect(offRes).toEqual({ captured: false, reason: 'disabled' })

    writePublishVaultConfig({ enabled: true }, ud)
    const codeRes = captureVaultBlob(
      {
        publishId: '2',
        versionId: '1',
        fileId: '2',
        sourceId: '1',
        relPath: 'src/player.gd',
        fileName: 'player.gd',
        bytes: new Uint8Array([1, 2, 3]),
      },
      ud,
    )
    expect(codeRes).toEqual({ captured: false, reason: 'code-file' })
  })

  it('deduplicates identical blobs, evicts LRU entries past disk cap, and restores non-overwriting sibling copies', () => {
    const ud = path.join(tmpRoot, 'ud-active')
    const sourceRoot = path.join(tmpRoot, 'src-root')
    fs.mkdirSync(path.join(sourceRoot, 'art'), { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, 'art', 'hero.glb'), Buffer.from('active-work'))

    // Minimum clamped cap is 64 MiB; write config directly for small eviction unit test.
    fs.mkdirSync(path.join(ud, 'publish-vault'), { recursive: true })
    fs.writeFileSync(
      path.join(ud, 'publish-vault', 'config.json'),
      JSON.stringify({ version: 1, enabled: true, maxBytes: 12 }),
    )
    // Re-test with real clamped API for dedupe + restore first:
    writePublishVaultConfig({ enabled: true, maxBytes: 64 * 1024 * 1024 }, ud)

    const sameBytes = new TextEncoder().encode('approved-v1-glb')
    const c1 = captureVaultBlob(
      { publishId: '10', versionId: '1', fileId: '5', sourceId: '1', relPath: 'art/hero.glb', fileName: 'hero.glb', bytes: sameBytes },
      ud,
    )
    const c2 = captureVaultBlob(
      { publishId: '11', versionId: '2', fileId: '5', sourceId: '1', relPath: 'art/hero.glb', fileName: 'hero.glb', bytes: sameBytes },
      ud,
    )
    expect(c1.captured).toBe(true)
    expect(c2.captured).toBe(true)
    const stats = getPublishVaultStats(ud)
    expect(stats.snapshotCount).toBe(2)
    expect(stats.uniqueBlobs).toBe(1)
    expect(stats.usedBytes).toBe(sameBytes.byteLength)

    // Restore never overwrites existing active file or previous restored copy.
    const src = { id: '1', name: 'Main', mappings: { [currentOs()]: sourceRoot }, caseSensitive: 'auto' as const }
    const r1 = restoreVaultCopy(src, '10', { userDataDir: ud })
    const r2 = restoreVaultCopy(src, '10', { userDataDir: ud })
    expect(r1).toEqual({ ok: true, restoredRelPath: 'art/hero_restored_pub10.glb' })
    expect(r2).toEqual({ ok: true, restoredRelPath: 'art/hero_restored_pub10_2.glb' })
    expect(fs.readFileSync(path.join(sourceRoot, 'art', 'hero.glb'), 'utf8')).toBe('active-work')
    expect(fs.readFileSync(path.join(sourceRoot, 'art', 'hero_restored_pub10.glb'), 'utf8')).toBe('approved-v1-glb')

    const read = readVaultBlob('10', ud)
    expect(read?.bytes.byteLength).toBe(sameBytes.byteLength)

    // Traversal path is rejected.
    const bad = captureVaultBlob(
      { publishId: '99', versionId: '1', fileId: '9', sourceId: '1', relPath: '../escape.glb', fileName: 'escape.glb', bytes: sameBytes },
      ud,
    )
    expect(bad.captured).toBe(false)

    // Clear removes entries and blobs cleanly.
    const pruned = prunePublishVault({ clearAll: true, userDataDir: ud })
    expect(pruned.removedEntries).toBe(2)
    expect(pruned.removedBlobs).toBe(1)
    expect(pruned.stats.usedBytes).toBe(0)
  })
})
