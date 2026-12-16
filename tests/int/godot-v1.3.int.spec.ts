import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import { godotSidecarAnalyzer } from '@/analysis/godotSidecar'
import type { FileDoc } from '@/analysis/types'
import { godotFacts } from '@/components/app/godotFactsView'
import { parseGodotText } from '@/engine/godot/parse'
import { extractGodotScene3d } from '@/engine/godot/scene3d'
import { isPosterable } from '@/preview/poster'
import { resolveGodotSpriteFramesThumbnail } from '@/runtime/fileResponse'
import { createCacheStore, resolveRef, type FileAccess } from '@/storage'

const CSG_AND_ENV_TSCN = `[gd_scene load_steps=3 format=3]

[ext_resource type="Material" path="res://missing.tres" id="1_missing"]

[sub_resource type="Environment" id="Env_1"]
background_color = Color(0.1, 0.2, 0.3, 1)
ambient_light_color = Color(0.8, 0.7, 0.6, 1)
ambient_light_energy = 1.5

[node name="Root" type="Node3D"]

[node name="Env" type="WorldEnvironment" parent="."]
environment = SubResource("Env_1")

[node name="Floor" type="CSGBox3D" parent="."]
size = Vector3(10, 0.5, 10)
material = ExtResource("1_missing")

[node name="Orb" type="CSGSphere3D" parent="Floor"]
radius = 1.2

[node name="Pillar" type="CSGCylinder3D" parent="."]
radius = 0.4
height = 3.0
cone = true

[node name="Ring" type="CSGTorus3D" parent="."]
inner_radius = 0.5
outer_radius = 1.2

[node name="Ramp" type="CSGPolygon3D" parent="."]
polygon = PackedVector2Array(0, 0, 2, 0, 2, 1)
depth = 0.8
`

function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const access: FileAccess = {
    get: async (id) => {
      for (const [p, pid] of ids) if (pid === Number(id)) return docOf(p) as never
      return null
    },
    resolveSibling: async (fileId, ref) => {
      const from = [...ids.entries()].find(([, id]) => id === Number(fileId))?.[0]
      if (!from) return null
      const rel = resolveRef(from, ref)
      return rel && ids.has(rel) ? (docOf(rel) as never) : null
    },
    readBytes: async (fileId) => {
      const from = [...ids.entries()].find(([, id]) => id === Number(fileId))?.[0]
      return Buffer.from(files[from!] ?? '')
    },
    openRead: async () => new ReadableStream(),
    resolveSiblings: async () => [],
    osPath: async () => null,
    close: async () => undefined,
  }
  return { docOf, access }
}

describe('Godot v1.3 depth: CSG, WorldEnvironment, diagnostics, posters, and SpriteFrames thumbnails', () => {
  it('extracts CSG primitives and WorldEnvironment cues from .tscn', () => {
    const doc = parseGodotText(CSG_AND_ENV_TSCN, { keepScene3d: true })
    const scene = extractGodotScene3d(doc)
    expect(scene).not.toBeNull()
    expect(scene!.environment?.backgroundColor?.[0]).toBeCloseTo(0.1)
    expect(scene!.environment?.ambientEnergy).toBe(1.5)
    expect(scene!.nodes.find((n) => n.name === 'Floor')?.primitive).toEqual({ kind: 'box', size: [10, 0.5, 10] })
    expect(scene!.nodes.find((n) => n.name === 'Orb')?.primitive).toEqual({ kind: 'sphere', radius: 1.2, height: 2.4 })
    expect(scene!.nodes.find((n) => n.name === 'Pillar')?.primitive).toEqual({
      kind: 'cylinder',
      topRadius: 0,
      bottomRadius: 0.4,
      height: 3,
    })
    expect(scene!.nodes.find((n) => n.name === 'Ring')?.primitive).toEqual({ kind: 'torus', innerRadius: 0.5, outerRadius: 1.2 })
    expect(scene!.nodes.find((n) => n.name === 'Ramp')?.primitive).toEqual({
      kind: 'polygon',
      points: [
        [0, 0],
        [2, 0],
        [2, 1],
      ],
      depth: 0.8,
    })
    expect(
      isPosterable({
        kind: 'scene-3d',
        engine: 'godot',
        fileRecordId: 1,
        nodes: scene!.nodes,
        materials: {},
        missingAssets: [],
        stats: { nodeCount: scene!.nodes.length, meshCount: 5, lightCount: 0, subSceneCount: 0 },
      }),
    ).toBe(true)
  })

  it('emits project.godot & .import diagnostics into analyzer metadata and GodotFactsCard warnings', async () => {
    const { docOf, access } = fakeAccess({
      'orphan/level.tscn': CSG_AND_ENV_TSCN,
      'proj/project.godot': '[application]\nconfig/name="Demo"',
      'proj/level.tscn': CSG_AND_ENV_TSCN,
      'proj/icon.png': 'png',
      'proj/icon.png.import': '[remap]\nimporter="texture"\ntype="CompressedTexture2D"\n',
    })

    const orphanRes = await godotAnalyzer.analyze({ file: docOf('orphan/level.tscn'), access })
    const orphanFacts = godotFacts('godot', orphanRes.metadata)
    expect(orphanFacts?.warnings.some((w) => w.includes('project.godot'))).toBe(true)

    const projRes = await godotAnalyzer.analyze({ file: docOf('proj/level.tscn'), access })
    const projFacts = godotFacts('godot', projRes.metadata)
    expect(projFacts?.warnings.some((w) => w.includes('unresolved external reference') && w.includes('res://missing.tres'))).toBe(true)

    const sidecarRes = await godotSidecarAnalyzer.analyze({ file: docOf('proj/icon.png.import'), access })
    const sidecarFacts = godotFacts('godot-sidecar', sidecarRes.metadata)
    expect(sidecarFacts?.warnings.some((w) => w.includes('source_file'))).toBe(true)
  })

  it('delegates .tres SpriteFrames thumbnail to the first resolved frame image thumbnail in CacheStore', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-sf-thumb-'))
    try {
      const cache = createCacheStore({ dir })
      const pngChecksum = `sha256:${'a'.repeat(64)}`
      const webpBytes = new Uint8Array([82, 73, 70, 70])
      await cache.put(`thumbnails/${'a'.repeat(64)}-256.webp`, webpBytes)

      const fakePayload = {
        async find() {
          return {
            docs: [
              {
                data: {
                  resourceType: 'SpriteFrames',
                  spriteFrames: [{ name: 'walk', frames: [{ fileRecordId: 42 }] }],
                },
              },
            ],
          }
        },
      } as unknown as Payload
      const fakeFileAccess = {
        async get(id: number | string) {
          if (Number(id) === 42) {
            return { id: 42, status: 'present', class: 'asset', checksum: pngChecksum }
          }
          return null
        },
      } as unknown as FileAccess

      const res = await resolveGodotSpriteFramesThumbnail(fakePayload, fakeFileAccess, cache, {
        id: 9,
        ext: 'tres',
      } as unknown as FileDoc)
      expect(res?.bytes).toEqual(webpBytes)
      expect(res?.etag).toBe(`"${pngChecksum}-256"`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
