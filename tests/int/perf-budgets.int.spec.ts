import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseUnrealLocres } from '@/analysis/localization'
import { buildGraphAdjacency, computeImpactChain } from '@/components/app/dependencyGraphLayout'
import { tonemapHdrToRgba } from '@/components/preview/hdrTonemap'
import { parseUsdaText } from '@/engine/usd/parse'
import { loadWorkspaceGraphIndex, type DependencyGraphResult } from '@/model/dependencyGraph'
import { computeAudioBufferMetrics } from '@/preview/audioWaveform'
import { clearPosterPolicyCache } from '@/preview/posterPolicy'
import { findTextMatches, tokenizeText } from '@/preview/textDocument'
import { handlePostersPending } from '@/runtime/posters'
import { captureVaultBlob, writePublishVaultConfig } from '@/storage/publishVault'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-perf-bench-')

const RUNS = 3

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b)
  const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!
  return { avg, p95, raw: sorted.map((n) => Number(n.toFixed(2))) }
}

function measure3(label: string, fn: () => void) {
  const samples: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now()
    fn()
    samples.push(performance.now() - t0)
  }
  const s = stats(samples)
  console.log(`[PERF] ${label}: avg=${s.avg.toFixed(2)}ms p95=${s.p95.toFixed(2)}ms runs=[${s.raw.join(', ')}]`)
  return s
}

function buildSyntheticLocres(count: number): Uint8Array {
  const magic = [0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc, 0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b]
  const sample = 'Localized text entry value\0'
  const strBytesLen = 4 + sample.length + 4 // int32 len + ascii+\0 + refCount
  const strOffset = 25 + 4 + 4 // magic(16)+ver(1)+offset(8) + totalEntries(4) + nsCount(4)
  const totalLen = strOffset + 4 + count * strBytesLen
  const buf = new Uint8Array(totalLen)
  const dv = new DataView(buf.buffer)
  buf.set(magic, 0)
  buf[16] = 2 // version 2
  dv.setUint32(17, strOffset, true)
  dv.setUint32(21, 0, true)
  dv.setUint32(25, count, true)
  dv.setUint32(29, 0, true)
  let pos = strOffset
  dv.setInt32(pos, count, true)
  pos += 4
  const encoded = new TextEncoder().encode(sample)
  for (let i = 0; i < count; i++) {
    dv.setInt32(pos, encoded.length, true)
    pos += 4
    buf.set(encoded, pos)
    pos += encoded.length
    dv.setUint32(pos, 1, true)
    pos += 4
  }
  return buf
}

function buildSyntheticUsda(vertexLines: number): string {
  const parts: string[] = [
    '#usda 1.0',
    '(',
    '  upAxis = "Y"',
    '  metersPerUnit = 0.01',
    '  defaultPrim = "Root"',
    ')',
    'def Xform "Root" {',
    '  def Mesh "Hero" {',
    '    point3f[] points = [',
  ]
  for (let i = 0; i < vertexLines; i++) {
    parts.push(`      (${(i * 0.1).toFixed(2)}, ${(i * 0.2).toFixed(2)}, ${(i * 0.3).toFixed(2)}),`)
  }
  parts.push('    ]', '  }', '}')
  return parts.join('\n')
}

function buildSyntheticGraph(nodeCount: number, edgeCount: number): DependencyGraphResult {
  const nodes = Array.from({ length: nodeCount }, (_, i) => ({
    id: String(i + 1),
    fileId: String(i + 1),
    name: `file_${i}.tres`,
    relPath: `assets/file_${i}.tres`,
    assetType: 'data',
    kind: 'other' as const,
    depth: i % 5,
    missing: false,
    ambiguous: false,
  }))
  const edges = Array.from({ length: edgeCount }, (_, i) => {
    const fromIdx = i % nodeCount
    const toIdx = (fromIdx + 1 + (i % 7)) % nodeCount
    return {
      id: `e${i}`,
      from: String(fromIdx + 1),
      to: String(toIdx + 1),
      kind: 'res',
      kindLabel: 'Resource',
      via: 'path',
      ambiguous: false,
    }
  })
  return {
    rootId: '1',
    direction: 'both',
    maxDepth: 5,
    nodes,
    edges,
    upstreamCount: nodeCount,
    downstreamCount: nodeCount,
    missingCount: 0,
    truncated: false,
  }
}

let payload: Payload
let vaultDir: string

beforeAll(async () => {
  payload = await boot()
  vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-perf-vault-'))
})

afterAll(async () => {
  await payload?.destroy?.()
  fs.rmSync(vaultDir, { recursive: true, force: true })
})

describe('performance sweep benchmarks', () => {
  it('1. tonemapHdrToRgba (2048x1024 RGBA Float32, aces, flipY) + LUT accuracy & out reuse', () => {
    const w = 2048
    const h = 1024
    const src = new Float32Array(w * h * 4)
    for (let i = 0; i < src.length; i += 4) {
      src[i] = ((i / 4) % w) / 512
      src[i + 1] = 0.45
      src[i + 2] = 0.12
      src[i + 3] = 1
    }
    const reused = new Uint8ClampedArray(w * h * 4)
    const res = measure3('tonemapHdrToRgba 2048x1024 Float32', () => {
      const out = tonemapHdrToRgba(src, w, h, 4, { exposureEv: 0.5, mode: 'aces', flipY: true, out: reused })
      expect(out).toBe(reused)
    })
    // Verify LUT matches exact linear->sRGB transfer within ±1/255 across the full [0, 1] ramp.
    const ramp = new Float32Array(256 * 4)
    for (let i = 0; i < 256; i++) {
      const v = i / 255
      ramp[i * 4] = v
      ramp[i * 4 + 1] = v
      ramp[i * 4 + 2] = v
      ramp[i * 4 + 3] = 1
    }
    const rampOut = tonemapHdrToRgba(ramp, 256, 1, 4, { exposureEv: 0, mode: 'linear', flipY: false })
    for (let i = 0; i < 256; i++) {
      const c = i / 255
      const exact = Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255)
      expect(Math.abs(rampOut[i * 4]! - exact)).toBeLessThanOrEqual(1)
    }
    expect(rampOut[0]).toBe(0)
    expect(rampOut[255 * 4]).toBe(255)
    expect(res.avg).toBeLessThan(200)
  })

  it('2. computeAudioBufferMetrics (10 min 44.1kHz stereo, 128 bins)', () => {
    const frames = 44_100 * 600 // 26.46M frames (~10 min)
    const ch0 = new Float32Array(frames)
    const ch1 = new Float32Array(frames)
    for (let i = 0; i < frames; i += 1024) {
      ch0[i] = 0.5
      ch1[i] = -0.35
    }
    const res = measure3('computeAudioBufferMetrics 10m stereo', () => {
      computeAudioBufferMetrics([ch0, ch1], 128)
    })
    expect(res.avg).toBeGreaterThan(0)
  })

  it('3. tokenizeText + 20x findTextMatches (4000 lines JS)', () => {
    const line = 'export function updateEntity(state: GameState, dt: number): number { return state.speed * dt + 42 }'
    const text = Array.from({ length: 4000 }, (_, i) => `// line ${i}\n${line}`).slice(0, 4000).join('\n')
    let tokenized = tokenizeText(text, 'javascript', 4000)
    const tokRes = measure3('tokenizeText 4000 lines JS', () => {
      tokenized = tokenizeText(text, 'javascript', 4000)
    })
    const searchRes = measure3('findTextMatches 20x on 4000 lines', () => {
      for (const q of ['state', 'stat', 'sta', 'update', 'entity', 'number', 'return', 'speed', 'game', 'line']) {
        findTextMatches(tokenized.lines, q, { caseSensitive: false })
        findTextMatches(tokenized.lines, q.toUpperCase(), { caseSensitive: false })
      }
    })
    expect(tokRes.avg).toBeGreaterThan(0)
    expect(searchRes.avg).toBeGreaterThan(0)
  })

  it('4. computeImpactChain (200 nodes / 600 edges x 200 hovers with prebuilt adjacency)', () => {
    const graph = buildSyntheticGraph(200, 600)
    const adj = buildGraphAdjacency(graph.edges)
    const res = measure3('computeImpactChain 200x (prebuilt adj)', () => {
      for (let i = 1; i <= 200; i++) {
        computeImpactChain(graph, String(i), adj)
      }
    })
    expect(res.avg).toBeLessThan(120)
  })

  it('5. parseUsdaText (60,000-line .usda mesh)', () => {
    const usda = buildSyntheticUsda(60_000)
    const res = measure3('parseUsdaText 60k lines', () => {
      parseUsdaText(usda)
    })
    expect(res.avg).toBeGreaterThan(0)
  })

  it('6. parseUnrealLocres (50,000 strings)', () => {
    const locres = buildSyntheticLocres(50_000)
    const res = measure3('parseUnrealLocres 50k strings', () => {
      parseUnrealLocres(locres)
    })
    expect(res.avg).toBeGreaterThan(0)
  })

  it('7. captureVaultBlob eviction (evict ~40 of 60 entries)', () => {
    const samples: number[] = []
    for (let run = 0; run < RUNS; run++) {
      const subDir = fs.mkdtempSync(path.join(vaultDir, 'run-'))
      try {
        writePublishVaultConfig({ enabled: true, maxBytes: 64 * 1024 * 1024 }, subDir)
        const blobSize = 1_500_000
        const entries = []
        const blobsDir = path.join(subDir, 'publish-vault', 'blobs')
        const buf = Buffer.alloc(blobSize, 0x41)
        for (let i = 0; i < 60; i++) {
          buf.writeInt32LE(i, 0)
          const sha = createHash('sha256').update(buf).digest('hex')
          const dir = path.join(blobsDir, sha.slice(0, 2))
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(path.join(dir, sha), buf)
          entries.push({
            publishId: `p${i}`,
            versionId: `v${i}`,
            fileId: `f${i}`,
            sourceId: 's1',
            relPath: `art/file_${i}.png`,
            fileName: `file_${i}.png`,
            sha256: sha,
            sizeBytes: blobSize,
            capturedAt: new Date(1000 + i * 1000).toISOString(),
            lastAccessedAt: new Date(1000 + i * 1000).toISOString(),
          })
        }
        fs.writeFileSync(
          path.join(subDir, 'publish-vault', 'index.json'),
          JSON.stringify({ version: 1, entries }),
        )
        const trigger = Buffer.alloc(4 * 1024 * 1024, 0x55)
        const sha = createHash('sha256').update(trigger).digest('hex')
        const t0 = performance.now()
        const out = captureVaultBlob(
          {
            publishId: 'p-trigger',
            versionId: 'v-trigger',
            fileId: 'f-trigger',
            sourceId: 's1',
            relPath: 'art/trigger.png',
            fileName: 'trigger.png',
            bytes: trigger,
            sha256: sha,
          },
          subDir,
        )
        samples.push(performance.now() - t0)
        expect(out.captured).toBe(true)
        expect(out.evicted ?? 0).toBeGreaterThanOrEqual(15)
      } finally {
        fs.rmSync(subDir, { recursive: true, force: true })
      }
    }
    const s = stats(samples)
    console.log(`[PERF] captureVaultBlob evict 40 of 60: avg=${s.avg.toFixed(2)}ms p95=${s.p95.toFixed(2)}ms runs=[${s.raw.join(', ')}]`)
    expect(s.avg).toBeGreaterThan(0)
  })

  it('8. loadWorkspaceGraphIndex SQLite EXPLAIN QUERY PLAN & timing', async () => {
    const proj = await payload.create({ collection: 'projects', data: { name: 'PerfGraphProj' } })
    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: 'PerfGraphSrc', project: proj.id, mappings: { win32: 'C:/perf', linux: '/perf', darwin: '/perf' }, caseSensitive: 'auto' },
    })
    const client = (payload.db as unknown as { client: { execute: (q: { sql: string; args?: unknown[] } | string) => Promise<{ rows?: Record<string, unknown>[] }> } }).client

    // Bulk insert 500 files + 5,000 refs directly via SQLite for speed
    const fileIds: number[] = []
    for (let i = 0; i < 500; i++) {
      const res = await client.execute({
        sql: `INSERT INTO files (source_id, rel_path, identity_key, name, ext, asset_type, class, status, size, mtime_ms, first_seen_at, last_seen_at, checksum, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'tres', 'data', 'asset', 'present', 128, 1700000000000, datetime('now'), datetime('now'), ?, datetime('now'), datetime('now')) RETURNING id`,
        args: [String(src.id), `a/f_${i}.tres`, `a/f_${i}.tres`, `f_${i}.tres`, i.toString(16).padStart(64, '0')],
      })
      fileIds.push(Number(res.rows![0]!.id))
    }
    const batchSize = 100
    for (let b = 0; b < 5000; b += batchSize) {
      const vals: string[] = []
      const args: unknown[] = []
      for (let j = 0; j < batchSize; j++) {
        const k = b + j
        const fromId = fileIds[k % fileIds.length]!
        const toId = fileIds[(k + 1 + (k % 13)) % fileIds.length]!
        vals.push(`(?, ?, 'godot', 'res', ?, datetime('now'), datetime('now'))`)
        args.push(String(fromId), String(toId), `res://a/f_${k % 500}.tres`)
      }
      await client.execute({
        sql: `INSERT INTO file_references (source_file_id, target_file_id, analyzer, kind, target_path, created_at, updated_at) VALUES ${vals.join(',')}`,
        args,
      })
    }

    try {
      const samples: number[] = []
      for (let i = 0; i < RUNS; i++) {
        const t0 = performance.now()
        const idx = await loadWorkspaceGraphIndex(payload, proj.id)
        samples.push(performance.now() - t0)
        expect(idx.files.length).toBeGreaterThan(0)
      }
      const s = stats(samples)
      console.log(`[PERF] loadWorkspaceGraphIndex 500f/5000r: avg=${s.avg.toFixed(2)}ms p95=${s.p95.toFixed(2)}ms runs=[${s.raw.join(', ')}]`)

      // Inspect EXPLAIN QUERY PLAN for the exact join pattern used in loadWorkspaceGraphIndex
      const planCurrent = await client.execute({
        sql: `EXPLAIN QUERY PLAN SELECT r.source_file_id AS fid, COUNT(*) AS n
              FROM file_references r
              JOIN files f ON r.source_file_id = CAST(f.id AS TEXT)
              WHERE f.source_id IN (?) AND f.status = 'present' AND f.class != 'code' AND r.kind NOT IN ('sidecar')
              GROUP BY r.source_file_id`,
        args: [String(src.id)],
      })
      const planOld = await client.execute({
        sql: `EXPLAIN QUERY PLAN SELECT r.source_file_id AS fid, COUNT(*) AS n
              FROM file_references r
              JOIN files f ON f.id = CAST(r.source_file_id AS INTEGER)
                AND r.source_file_id NOT GLOB '*[^0-9]*' AND r.source_file_id != ''
              WHERE f.source_id IN (?) AND f.status = 'present' AND f.class != 'code' AND r.kind NOT IN ('sidecar')
              GROUP BY r.source_file_id`,
        args: [String(src.id)],
      })
      console.log('[PERF] EQP old (CAST r.source_file_id):', JSON.stringify(planOld.rows))
      console.log('[PERF] EQP new (CAST f.id AS TEXT):', JSON.stringify(planCurrent.rows))
      const newPlanText = JSON.stringify(planCurrent.rows)
      expect(newPlanText).toContain('SEARCH r USING INDEX')
      expect(newPlanText).not.toContain('SCAN r ')
    } finally {
      await client.execute('DELETE FROM file_references')
      await client.execute('DELETE FROM files')
    }
  })

  it('9. handlePostersPending SQLite query count on 60 ineligible Godot .tscn files', async () => {
    const client = (payload.db as unknown as { client: { execute: (q: { sql: string; args?: unknown[] } | string) => Promise<{ rows?: Record<string, unknown>[] }> } }).client
    for (let i = 0; i < 60; i++) {
      const fRes = await client.execute({
        sql: `INSERT INTO files (source_id, rel_path, identity_key, name, ext, asset_type, class, status, size, mtime_ms, first_seen_at, last_seen_at, checksum, created_at, updated_at)
              VALUES ('999', ?, ?, ?, 'tscn', 'scene', 'asset', 'present', 256, 1700000000000, datetime('now'), datetime('now'), ?, datetime('now'), datetime('now')) RETURNING id`,
        args: [`scenes/s_${i}.tscn`, `scenes/s_${i}.tscn`, `s_${i}.tscn`, `sha256:${(i + 1000).toString(16).padStart(64, '0')}`],
      })
      const fid = String(fRes.rows![0]!.id)
      await client.execute({
        sql: `INSERT INTO file_metadata (file_record_id, analyzer, analyzer_version, checksum, analyzed_at, data, created_at, updated_at)
              VALUES (?, 'godot', 1, ?, datetime('now'), ?, datetime('now'), datetime('now'))`,
        args: [fid, `sha256:${(i + 1000).toString(16).padStart(64, '0')}`, JSON.stringify({ sceneKind: '2d', nodeCount: 3 })],
      })
    }

    clearPosterPolicyCache()
    const prevCacheDir = process.env.GG_CACHE_DIR
    const cacheDir = fs.mkdtempSync(path.join(vaultDir, 'poster-cache-'))
    process.env.GG_CACHE_DIR = cacheDir

    let findCount = 0
    const origFind = payload.find.bind(payload)
    payload.find = (async (...args: Parameters<Payload['find']>) => {
      findCount++
      return origFind(...args)
    }) as Payload['find']
    try {
      const req = new Request('http://localhost/runtime/posters/pending?limit=1')
      findCount = 0
      const t0 = performance.now()
      const r1 = await handlePostersPending(payload, req)
      const ms1 = performance.now() - t0
      const q1 = findCount
      expect(r1.status).toBe(200)

      findCount = 0
      const t1 = performance.now()
      const r2 = await handlePostersPending(payload, req)
      const ms2 = performance.now() - t1
      const q2 = findCount
      expect(r2.status).toBe(200)
      console.log(`[PERF] handlePostersPending 60 .tscn: cold=${q1} finds (${ms1.toFixed(1)}ms), warm=${q2} finds (${ms2.toFixed(1)}ms)`)
      expect(q1).toBeLessThanOrEqual(3)
      expect(q2).toBeLessThanOrEqual(2)
    } finally {
      payload.find = origFind
      if (prevCacheDir === undefined) delete process.env.GG_CACHE_DIR
      else process.env.GG_CACHE_DIR = prevCacheDir
      fs.rmSync(cacheDir, { recursive: true, force: true })
    }
  })
})
