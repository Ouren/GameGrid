/**
 * The Godot facts card, the Uses and Used by panels, their wording, and GET /files/:id/used-by
 * (docs/architecture/references.md). Stored data is untrusted; the panels render through
 * react-dom/server; the route runs on the real indexer, analyzers and store with files we write.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MantineProvider } from '@mantine/core'
import type { Payload } from 'payload'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { FactsCard } from '@/components/app/FactsCard'
import { formatFactsBlock } from '@/components/app/factsRegistry'
import { godotFacts } from '@/components/app/godotFactsView'
import { NOTHING_REFERS, UsedByPanel, UsesPanel } from '@/components/app/ReferencePanels'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { GODOT_REFERENCE_KINDS } from '@/model/referenceKinds'
import { referenceKindLabels, relinkUnresolved, type UsedBy, type UsesRow } from '@/model/references'
import { handleUsedBy } from '@/preview/usedBy'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { bootPayload, makeEnv } from '../helpers/indexMatchesDisk'

const row = (label: string, facts: ReturnType<typeof godotFacts>) => facts?.rows.find((r) => r.label === label)?.value
const html = (el: React.ReactElement) => renderToStaticMarkup(React.createElement(MantineProvider, null, el))

describe('godotFacts', () => {
  it('words a scene', () => {
    const f = godotFacts('godot', { kind: 'scene', nodeCount: 12, rootType: 'Node3D', nodeTypes: { Node3D: 3, MeshInstance3D: 9, A: 1 }, uid: 'uid://abc123', format: 3, embeddedCodeSkipped: 2, mapNodes: [{}, {}] })
    expect(f?.title).toBe('Godot scene')
    expect(row('Root node type', f)).toBe('Node3D')
    expect(row('Nodes', f)).toBe('12')
    expect(row('Godot uid', f)).toBe('uid://abc123')
    expect(row('File format', f)).toBe('3')
    expect(row('Embedded scripts or shaders skipped', f)).toBe('2 (never read or shown)')
    expect(row('Map nodes', f)).toBe('2')
    expect(f?.nodeTypes).toEqual(['MeshInstance3D x 9', 'Node3D x 3', 'A x 1'])
  })
  it('says Inherited scene when the root instances another scene', () => {
    expect(row('Root', godotFacts('godot', { kind: 'scene', nodeCount: 1, rootType: null, rootInstancesScene: true }))).toBe('Inherited scene')
  })
  it('summarizes 3D scene composition and handles malformed or capped scene3d safely', () => {
    const f = godotFacts('godot', {
      kind: 'scene',
      nodeCount: 6,
      rootType: 'Node3D',
      scene3d: {
        nodes: [
          { name: 'Root', type: 'Node3D', parent: -1 },
          { name: 'Floor', type: 'MeshInstance3D', parent: 0, primitive: { kind: 'box', size: [4, 1, 4] } },
          { name: 'Crate', parent: 0, instance: { extId: '1', path: 'res://models/crate.glb' } },
          { name: 'Prop', parent: 0, instance: { extId: '2', path: 'res://scenes/prop.tscn' } },
          { name: 'MeshFile', type: 'MeshInstance3D', parent: 0, meshExt: { extId: '3', path: 'res://models/rock.obj' } },
          { name: 'Sun', type: 'DirectionalLight3D', parent: 0, light: { kind: 'directional', color: [1, 1, 1], energy: 1 } },
        ],
        subMaterials: {
          Mat_1: { materialType: 'StandardMaterial3D' },
          Mat_2: { materialType: 'ORMMaterial3D' },
        },
        truncated: true,
      },
    })
    expect(row('3D composition', f)).toBe('3 meshes · 1 instanced scene · 1 light · 2 inline materials')
    expect(f?.warnings).toContain('3D scene preview was capped at the node or material limit.')

    // Singular wording and no duplicate warning when top-level truncated is already true.
    const single = godotFacts('godot', {
      kind: 'scene',
      nodeCount: 2,
      truncated: true,
      scene3d: {
        nodes: [
          { name: 'Root', parent: -1 },
          { name: 'OnlyBox', parent: 0, primitive: { kind: 'box' } },
        ],
        subMaterials: { M1: { materialType: 'StandardMaterial3D' } },
        truncated: true,
      },
    })
    expect(row('3D composition', single)).toBe('1 mesh · 1 inline material')
    expect(single?.warnings).toEqual(['Some long lists or text were shortened.'])

    // Hostile/oversized scene3d payloads are ignored or capped without throwing.
    const hostile = godotFacts('godot', {
      kind: 'scene',
      nodeCount: 1,
      scene3d: {
        nodes: [
          null,
          42,
          { name: 'BadPrim', primitive: { kind: 7 } },
          { name: 'BadInst', instance: { path: 123 } },
          { name: 'BadLight', light: 'bright' },
        ],
        subMaterials: { bad: 'not-an-object' },
      },
    })
    expect(row('3D composition', hostile)).toBeUndefined()

    const hugeNodes = Array.from({ length: 1000 }, (_, i) => ({ name: `B${i}`, parent: 0, primitive: { kind: 'box' } }))
    const hugeMats = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`M${i}`, { materialType: 'StandardMaterial3D' }]))
    const capped = godotFacts('godot', { kind: 'scene', nodeCount: 1000, scene3d: { nodes: hugeNodes, subMaterials: hugeMats } })
    expect(row('3D composition', capped)).toBe('512 meshes · 64 inline materials')
  })
  it('words a resource and an import record', () => {
    const r = godotFacts('godot', { kind: 'resource', resourceType: 'Material', uid: 'uid://m1' })
    expect(r?.title).toBe('Godot resource')
    expect(row('Resource type', r)).toBe('Material')
    expect(r?.rows.some((x) => x.label === 'Nodes')).toBe(false)
    const i = godotFacts('godot-sidecar', { kind: 'import', importer: 'texture', type: 'CompressedTexture2D', uid: 'uid://t1', sourceFile: 'res://a.png' })
    expect(i?.title).toBe('Godot import record')
    expect(i?.rows.map((x) => x.label)).toEqual(['Importer', 'Type', 'Godot uid', 'Source'])
  })
  it('gives null for hostile stored data and never throws', () => {
    for (const bad of [null, undefined, 5, 'x', [], [1], {}, { kind: 'other' }, { kind: 5 }]) {
      expect(godotFacts('godot', bad)).toBeNull()
      expect(godotFacts('godot-sidecar', bad)).toBeNull()
    }
    expect(godotFacts('quake-map', { kind: 'scene' })).toBeNull()
    const hostile = { kind: 'scene', nodeCount: 'many', rootType: { a: 1 }, nodeTypes: [1, 2], uid: 'u'.repeat(100000), format: -1, embeddedCodeSkipped: NaN, mapNodes: 'x', truncated: 'yes' }
    const f = godotFacts('godot', hostile)
    expect(f?.rows.find((x) => x.label === 'Godot uid')?.value.length).toBeLessThan(300)
    expect(f?.rows.some((x) => x.label === 'Nodes' || x.label === 'File format')).toBe(false)
    expect(f?.nodeTypes).toEqual([])
    const huge = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`T${i}`, i + 1]))
    expect(godotFacts('godot', { kind: 'scene', nodeTypes: huge })?.nodeTypes).toHaveLength(8)
    const ctl = godotFacts('godot', { kind: 'scene', rootType: 'Node\u0000\u202eX', nodeTypes: { 'A\nB': 2 } })
    expect(row('Root node type', ctl)).toBe('NodeX')
    expect(ctl?.nodeTypes).toEqual(['AB x 2'])
    expect(godotFacts('godot-sidecar', { kind: 'import', importer: 7 })).toBeNull()
  })
  it('renders markup as text', () => {
    const f = formatFactsBlock('godot', { kind: 'scene', nodeCount: 1, rootType: '<img src=x onerror=alert(1)>' })!
    const out = html(React.createElement(FactsCard, { facts: f }))
    expect(out).not.toContain('<img')
    expect(out).toContain('&lt;img')
    expect(out).toContain('data-testid="godot-facts"')
  })
})

describe('kind wording', () => {
  it('resolves the Godot kinds cleanly', () => {
    for (const [kind, labels] of Object.entries(GODOT_REFERENCE_KINDS)) expect(referenceKindLabels(kind, 'godot')).toEqual(labels)
    expect(referenceKindLabels('inherits', 'godot')).toEqual({ uses: 'Inherits from', usedBy: 'Inherited by' })
    expect(referenceKindLabels('instances', 'godot').usedBy).toBe('Instanced by')
    expect(referenceKindLabels('uses', 'godot').usedBy).toBe('Used by')
    expect(referenceKindLabels('script', 'godot').usedBy).toBe('Used as a script by')
    expect(referenceKindLabels('import-of', 'godot').usedBy).toBe('Imported by Godot')
    expect(referenceKindLabels('uid-of', 'godot').uses).toBe('Godot id file')
  })
})

const target = (id: number, rel: string) => ({ id: String(id), name: rel.split('/').pop()!, relPath: rel, assetType: 'other', status: 'present' })
const use = (id: number, kind: string, state: UsesRow['state'], t: UsesRow['target'], extra: Partial<UsesRow> = {}): UsesRow => ({ id: String(id), kind, state, via: null, ambiguous: false, target: t, targetPath: null, targetKey: null, ...extra })

describe('panels', () => {
  it('Uses: grouped, with state as text and a shape, and cut at 20 with Show all', () => {
    const many = Array.from({ length: 25 }, (_, i) => use(100 + i, 'uses', 'ok', target(i + 1, `a/f${i}.png`)))
    const rows = [
      use(1, 'instances', 'moved', target(50, 'new/m.tscn'), { via: 'key' }),
      use(2, 'uses', 'case', target(51, 'Art/B.png'), { via: 'case' }),
      use(3, 'uses', 'ambiguous', target(52, 'x/c.png'), { ambiguous: true }),
      use(4, 'script', 'missing', null, { targetPath: 'code/<b>gone</b>.gd', targetKey: 'uid://k' }),
      ...many,
    ]
    const out = html(React.createElement(UsesPanel, { rows }))
    expect(out).toContain('<h2')
    expect(out).toContain('Instances (1)')
    expect(out).toContain('Scripts (1)')
    expect(out).toContain('moved (found by id)')
    expect(out).toContain('case differs')
    expect(out).toContain('ambiguous')
    expect(out).toContain('missing')
    expect(out).toContain('aria-hidden="true"')
    expect(out).toContain('href="/files/50"')
    expect(out).toContain('Show 7 more')
    expect(out).toContain('&lt;b&gt;gone&lt;/b&gt;.gd')
    expect(out).not.toContain('<b>')
    // Missing targets are text, never links.
    expect(out).not.toContain('href="/files/undefined"')
    expect(out.match(/data-testid="uses-item"/g)?.length).toBe(29)
  })
  it('Uses: nothing when there are no rows', () => {
    expect(html(React.createElement(UsesPanel, { rows: [] }))).not.toContain('uses-panel')
  })
  it('Used by: groups, counts, at least N, and the zero wording', () => {
    const src = (id: number, rel: string) => ({ id: String(id), name: rel.split('/').pop()!, relPath: rel, assetType: 'other', status: 'present' })
    const used: UsedBy = {
      total: 5000,
      totalIsLowerBound: true,
      byKind: { instances: 3, uses: 4997 },
      rows: [
        { id: '1', kind: 'instances', via: null, ambiguous: false, source: src(7, 's/a.tscn') },
        { id: '2', kind: 'uses', via: 'key', ambiguous: true, source: src(8, 's/b.tscn') },
      ],
      nextAfterId: '2',
    }
    const out = html(React.createElement(UsedByPanel, { fileId: 3, used }))
    expect(out).toContain('Instanced by (at least 3)')
    expect(out).toContain('Used by (at least 4997)')
    expect(out).toContain('at least 5000')
    expect(out).toContain('ambiguous')
    expect(out).toContain('data-testid="used-by-show-more"')
    const zero = html(React.createElement(UsedByPanel, { fileId: 3, used: { total: 0, totalIsLowerBound: false, byKind: {}, rows: [] } }))
    expect(zero).toContain(NOTHING_REFERS)
    expect(zero.toLowerCase()).not.toContain('unused')
    expect(NOTHING_REFERS).toBe('Nothing indexed refers to this file. Code files are never read, so a script may still load it.')
  })
})

describe('GET /files/:id/used-by', () => {
  let payload: Payload
  let close: () => Promise<void>
  const cleanups: (() => void)[] = []
  beforeAll(async () => {
    const b = await bootPayload()
    payload = b.payload
    close = b.close
  })
  afterAll(async () => {
    cleanups.forEach((c) => c())
    await close?.()
  })

  const ask = async (id: string, qs = '') => {
    const r = await handleUsedBy(payload, id, new URLSearchParams(qs))
    return { status: r.status, body: (await r.json()) as Record<string, unknown> & { rows?: { id: string; kind: string }[] } }
  }

  it('refuses bad ids and params with fixed sentences, and pages', async () => {
    const env = makeEnv('godot-used-by')
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-cache-'))
    cleanups.push(env.cleanup, () => fs.rmSync(cacheDir, { recursive: true, force: true }))
    const files: Record<string, string> = {
      'game/project.godot': 'config_version=5\n',
      'game/m/model.tscn': '[gd_scene format=3 uid="uid://modeluid1"]\n[node name="M" type="Node3D"]\n',
      'game/m/model.tscn.import': '[remap]\nimporter="scene"\nuid="uid://modeluid1"\n',
    }
    for (let i = 0; i < 5; i++) {
      files[`game/s/s${i}.tscn`] = `[gd_scene format=3]\n[ext_resource type="PackedScene" path="res://m/model.tscn" id="1_a"]\n[node name="R" type="Node3D"]\n[node name="I" parent="." instance=ExtResource("1_a")]\n`
    }
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(env.root, ...rel.split('/'))
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, content)
    }
    const loose = payload as unknown as { create(a: Record<string, unknown>): Promise<{ id: string | number }>; find(a: Record<string, unknown>): Promise<{ docs: { id: string | number }[] }> }
    const doc = await loose.create({ collection: 'folder-sources', data: { name: `ub-${env.sourceId}`, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' } })
    const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
    await indexer.reconcile()
    const access = createFileAccess({ payload, adapter: localAdapter })
    cleanups.push(() => void access.close())
    await analyzePending({ payload, access, cache: createCacheStore({ dir: cacheDir }), analyzers: defaultAnalyzers }, { sourceId: String(doc.id) })
    await relinkUnresolved(payload)
    const model = String((await loose.find({ collection: 'files', where: { sourceId: { equals: String(doc.id) }, relPath: { equals: 'game/m/model.tscn' } }, depth: 0, limit: 1 })).docs[0]!.id)

    for (const bad of ['abc', '1.5', '-1', '1'.repeat(40)]) {
      const r = await ask(bad)
      expect(r.status, bad).toBe(404)
      expect(r.body).toEqual({ error: 'not found' })
    }
    expect((await ask('999999999')).status).toBe(404)
    for (const qs of ['after=x', 'after=-1', 'limit=abc', 'limit=1.5']) expect((await ask(model, qs)).status, qs).toBe(400)

    const first = await ask(model, 'limit=2')
    expect(first.status).toBe(200)
    expect(first.body.rows).toHaveLength(2)
    expect(first.body.total).toBe(5)
    expect(first.body.totalIsLowerBound).toBe(false)
    expect(first.body.byKind).toEqual({ instances: 5 })
    expect(typeof first.body.nextAfterId).toBe('string')
    // The import record's own row is not part of the answer.
    expect(JSON.stringify(first.body)).not.toContain('import-of')
    const second = await ask(model, `limit=2&after=${first.body.nextAfterId as string}`)
    const third = await ask(model, `limit=2&after=${second.body.nextAfterId as string}`)
    const ids = [...first.body.rows!, ...second.body.rows!, ...third.body.rows!].map((r) => r.id)
    expect(new Set(ids).size).toBe(5)
    expect(third.body.nextAfterId).toBeNull()
    // A limit above 100 is clamped, not refused.
    expect((await ask(model, 'limit=100000')).body.rows).toHaveLength(5)
    expect(JSON.stringify(first.body)).not.toContain(path.basename(env.root))
  })

  it('is a read-only route', () => {
    const route = fs.readFileSync(path.resolve('src/app/(frontend)/files/[id]/used-by/route.ts'), 'utf8')
    expect(route).toContain('handleUsedBy(')
    expect(route).toContain("export const dynamic = 'force-dynamic'")
    expect([...route.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1])).toEqual(['GET'])
  })
})
