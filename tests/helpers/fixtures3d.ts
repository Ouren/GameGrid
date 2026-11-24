/**
 * 3D fixtures for the step-5 gate (docs/contracts/step-5-analysis.md §6).
 *
 * Every model is built in memory with the glTF-Transform Document API: tiny, deterministic,
 * and never a real game asset. `expected` holds the exact tags and metadata the analyzer must
 * report. Bounds are mesh-local (union of POSITION accessor min/max, node transforms ignored).
 */
import { Document, NodeIO, Primitive } from '@gltf-transform/core'

export interface Fixture3d {
  /** Files to write into the temp root, relative POSIX path -> bytes. */
  files: Record<string, Uint8Array>
  /** The record whose analysis result is asserted. */
  main: string
  expected: {
    tags: string[]
    metadata: Record<string, unknown>
  }
  /** Escape fixture only: bytes to place next to (not inside) the root as `outside.bin`. */
  outside?: Uint8Array
}

const io = new NodeIO() // in-memory only: writeBinary/writeJSON never touch the disk

const TRI = [0, 0, 0, 1, 0, 0, 0, 1, 0]
const QUAD = [-1, 0, -2, 1, 0, -2, 1, 3, 2, -1, 3, 2]
const QUAD_INDICES = [0, 1, 2, 0, 2, 3]

function baseDoc() {
  const doc = new Document()
  const buffer = doc.createBuffer('main')
  const scene = doc.createScene('scene')
  const acc = (type: string, array: Float32Array | Uint16Array) =>
    doc.createAccessor().setType(type as never).setArray(array as never).setBuffer(buffer)
  return { doc, buffer, scene, acc }
}

type Ctx = ReturnType<typeof baseDoc>

function addMesh(ctx: Ctx, opts: { positions: number[]; indices?: number[]; mode?: number }) {
  const { doc, scene, acc } = ctx
  const prim = doc.createPrimitive().setAttribute('POSITION', acc('VEC3', new Float32Array(opts.positions)))
  if (opts.indices) prim.setIndices(acc('SCALAR', new Uint16Array(opts.indices)))
  if (opts.mode !== undefined) prim.setMode(opts.mode as never)
  const mesh = doc.createMesh('mesh').addPrimitive(prim)
  const node = doc.createNode('node').setMesh(mesh)
  scene.addChild(node)
  return { prim, mesh, node }
}

const bin = (doc: Document) => io.writeBinary(doc)
const utf8 = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))

export async function buildFixtures3d(): Promise<Record<string, Fixture3d>> {
  const out: Record<string, Fixture3d> = {}

  // animated: one triangle, one translation animation named "spin"
  {
    const ctx = baseDoc()
    const { node } = addMesh(ctx, { positions: TRI })
    const times = ctx.acc('SCALAR', new Float32Array([0, 1]))
    const values = ctx.acc('VEC3', new Float32Array([0, 0, 0, 0, 1, 0]))
    const sampler = ctx.doc.createAnimationSampler().setInput(times).setOutput(values).setInterpolation('LINEAR')
    const channel = ctx.doc.createAnimationChannel().setTargetNode(node).setTargetPath('translation').setSampler(sampler)
    ctx.doc.createAnimation('spin').addSampler(sampler).addChannel(channel)
    out.animated = {
      files: { '3d/animated.glb': await bin(ctx.doc) },
      main: '3d/animated.glb',
      expected: {
        tags: ['animated', 'gltf'],
        metadata: {
          animations: 1, animationNames: ['spin'], skins: 0, joints: 0, morphTargets: 0,
          materials: 0, textures: 0, meshes: 1, primitives: 1, vertices: 3, triangles: 1,
          bounds: { min: [0, 0, 0], max: [1, 1, 0] },
        },
      },
    }
  }

  // skinned: one triangle bound to two joints
  {
    const ctx = baseDoc()
    const { prim, node } = addMesh(ctx, { positions: TRI })
    prim.setAttribute('JOINTS_0', ctx.acc('VEC4', new Uint16Array([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0])))
    prim.setAttribute('WEIGHTS_0', ctx.acc('VEC4', new Float32Array([1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0])))
    const j0 = ctx.doc.createNode('joint0')
    const j1 = ctx.doc.createNode('joint1').setTranslation([0, 1, 0])
    j0.addChild(j1)
    ctx.scene.addChild(j0)
    node.setSkin(ctx.doc.createSkin('skin').addJoint(j0).addJoint(j1))
    out.skinned = {
      files: { '3d/skinned.glb': await bin(ctx.doc) },
      main: '3d/skinned.glb',
      expected: {
        tags: ['gltf', 'skinned'],
        metadata: {
          animations: 0, skins: 1, joints: 2, morphTargets: 0, meshes: 1, primitives: 1, vertices: 3, triangles: 1,
          bounds: { min: [0, 0, 0], max: [1, 1, 0] },
        },
      },
    }
  }

  // morph targets: two targets with zero deltas, so bounds stay those of the base mesh
  {
    const ctx = baseDoc()
    const { prim } = addMesh(ctx, { positions: TRI })
    for (const name of ['smile', 'blink']) {
      prim.addTarget(ctx.doc.createPrimitiveTarget(name).setAttribute('POSITION', ctx.acc('VEC3', new Float32Array(9))))
    }
    out.morph = {
      files: { '3d/morph.glb': await bin(ctx.doc) },
      main: '3d/morph.glb',
      expected: {
        tags: ['gltf', 'morph-targets'],
        metadata: {
          animations: 0, skins: 0, morphTargets: 2, meshes: 1, primitives: 1, vertices: 3, triangles: 1,
          bounds: { min: [0, 0, 0], max: [1, 1, 0] },
        },
      },
    }
  }

  // static indexed quad: 4 vertices, 6 indices = 2 triangles, asymmetric bounds
  {
    const ctx = baseDoc()
    addMesh(ctx, { positions: QUAD, indices: QUAD_INDICES })
    out.staticQuad = {
      files: { '3d/static.glb': await bin(ctx.doc) },
      main: '3d/static.glb',
      expected: {
        tags: ['gltf'],
        metadata: {
          animations: 0, skins: 0, joints: 0, morphTargets: 0, meshes: 1, primitives: 1, vertices: 4, triangles: 2,
          bounds: { min: [-1, 0, -2], max: [1, 3, 2] },
        },
      },
    }
  }

  // triangle strip: 5 vertices, no indices = 3 triangles (n - 2)
  {
    const ctx = baseDoc()
    addMesh(ctx, { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 2, 1], mode: Primitive.Mode.TRIANGLE_STRIP })
    out.strip = {
      files: { '3d/strip.glb': await bin(ctx.doc) },
      main: '3d/strip.glb',
      expected: {
        tags: ['gltf'],
        metadata: { meshes: 1, primitives: 1, vertices: 5, triangles: 3, bounds: { min: [0, 0, 0], max: [1, 2, 1] } },
      },
    }
  }

  // .gltf with an external .bin next to it
  {
    const ctx = baseDoc()
    ctx.buffer.setURI('mesh.bin')
    addMesh(ctx, { positions: QUAD, indices: QUAD_INDICES })
    const { json, resources } = await io.writeJSON(ctx.doc)
    out.externalBin = {
      files: { 'ext/mesh.gltf': utf8(json), 'ext/mesh.bin': resources['mesh.bin']! },
      main: 'ext/mesh.gltf',
      expected: {
        tags: ['gltf'],
        metadata: { meshes: 1, vertices: 4, triangles: 2, bounds: { min: [-1, 0, -2], max: [1, 3, 2] } },
      },
    }
  }

  // .gltf whose buffer points outside the root. The outside bytes are valid, so an
  // implementation that follows the uri would succeed; the gate needs it to refuse instead.
  {
    const ctx = baseDoc()
    ctx.buffer.setURI('../outside.bin')
    addMesh(ctx, { positions: TRI })
    const { json, resources } = await io.writeJSON(ctx.doc)
    out.escape = {
      files: { 'escape.gltf': utf8(json) },
      main: 'escape.gltf',
      expected: { tags: [], metadata: {} },
      outside: resources['../outside.bin']!,
    }
  }

  // truncated GLB: a valid file cut off at 60%
  {
    const ctx = baseDoc()
    addMesh(ctx, { positions: QUAD, indices: QUAD_INDICES })
    const full = await bin(ctx.doc)
    out.truncated = {
      files: { '3d/truncated.glb': full.slice(0, Math.floor(full.length * 0.6)) },
      main: '3d/truncated.glb',
      expected: { tags: [], metadata: {} },
    }
  }

  return out
}
