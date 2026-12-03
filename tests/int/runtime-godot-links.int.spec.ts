import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { unscopedKey } from '@/model/references'
import { currentOs } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-runtime-links-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').split(path.sep).join('/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
process.env.GG_CACHE_DIR = path.join(tmp, 'cache')
delete process.env.GG_AUTOSTART

let payload: Payload
let rt: typeof import('@/runtime')

async function waitFor(fn: () => boolean | Promise<boolean>, what: string, ms = 40000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`timed out waiting for ${what}`)
}

beforeAll(async () => {
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  rt = await import('@/runtime')
})

afterAll(async () => {
  await rt?.stopRuntime()
  await payload?.destroy?.()
})

describe('runtime: what a Godot project folder and a deleted file change', () => {
  const root = path.join(tmp, 'src')
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), text)
  }
  const fileId = async (sourceId: string | number, relPath: string) =>
    (await payload.find({ collection: 'files', where: { and: [{ sourceId: { equals: String(sourceId) } }, { relPath: { equals: relPath } }] }, limit: 1, depth: 0 })).docs[0]?.id
  const keysOf = async (id: string | number) => (await payload.find({ collection: 'file-keys', where: { writerFileId: { equals: String(id) } }, limit: 10, pagination: false, depth: 0, overrideAccess: true })).docs
  const refsOf = async (id: string | number) => (await payload.find({ collection: 'file-references', where: { sourceFileId: { equals: String(id) } }, limit: 20, pagination: false, depth: 0, overrideAccess: true })).docs

  it('a project.godot that appears later re-scopes the keys of scenes and sidecars scanned before it, and a deleted scene loses its references', async () => {
    write('game/tex.png.uid', 'uid://b3x7links')
    write('game/s.tscn', '[gd_scene format=3]\n[ext_resource type="Texture2D" uid="uid://b3x7links" path="res://tex.png" id="1"]\n[node name="Root" type="Node"]\n')
    fs.writeFileSync(path.join(root, 'game', 'tex.png'), Buffer.from('not really a png'))
    const src = await payload.create({ collection: 'folder-sources', data: { name: 'L', mappings: { [currentOs()]: root }, caseSensitive: 'auto' } })
    await rt.startRuntime(payload)
    const sidecar = async () => (await fileId(src.id, 'game/tex.png.uid'))!
    await waitFor(async () => {
      const id = await fileId(src.id, 'game/tex.png.uid')
      return id !== undefined && (await keysOf(id)).length === 1
    }, 'the sidecar to be analysed')
    expect((await keysOf(await sidecar()))[0]!.key).toBe('uid://b3x7links') // no project folder yet: unscoped

    write('game/project.godot', '')
    await waitFor(async () => {
      const k = (await keysOf(await sidecar()))[0]
      return !!k && k.key !== 'uid://b3x7links' && unscopedKey(k.key) === 'uid://b3x7links'
    }, 'the sidecar key to be scoped to the project folder')
    const scene = (await fileId(src.id, 'game/s.tscn'))!
    await waitFor(async () => (await refsOf(scene)).some((r) => r.targetKey && r.targetKey !== 'uid://b3x7links'), 'the scene reference to be scoped too')
    await waitFor(async () => (await refsOf(scene)).every((r) => !r.targetKey || r.targetFileId), 'the scoped reference to resolve to its owner')

    fs.rmSync(path.join(root, 'game', 's.tscn'))
    await waitFor(async () => (await refsOf(scene)).length === 0, 'the deleted scene to lose its references')
  })
})

describe('runtime: a project.godot that moves', () => {
  const root = path.join(tmp, 'src-move')
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), text)
  }
  const fileId = async (sourceId: string | number, relPath: string) =>
    (await payload.find({ collection: 'files', where: { and: [{ sourceId: { equals: String(sourceId) } }, { relPath: { equals: relPath } }] }, limit: 1, depth: 0 })).docs[0]?.id
  const keysOf = async (id: string | number) => (await payload.find({ collection: 'file-keys', where: { writerFileId: { equals: String(id) } }, limit: 10, pagination: false, depth: 0, overrideAccess: true })).docs
  const metaOf = async (id: string | number) => (await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, limit: 10, pagination: false, depth: 0, overrideAccess: true })).docs

  it('re-scopes what was built from its old folder, and leaves the analyses of another project alone', async () => {
    for (const p of ['a', 'b']) {
      write(`${p}/project.godot`, `config_version=5 ; ${p}\n`)
      write(`${p}/t.png.uid`, 'uid://b3x7move')
      write(`${p}/s.tscn`, '[gd_scene format=3]\n[ext_resource type="Texture2D" uid="uid://b3x7move" path="res://t.png" id="1"]\n[node name="Root" type="Node"]\n')
      fs.writeFileSync(path.join(root, p, 't.png'), Buffer.from(`not really a png ${p}`))
    }
    const src = await payload.create({ collection: 'folder-sources', data: { name: 'M', mappings: { [currentOs()]: root }, caseSensitive: 'auto' } })
    const scoped = async (rel: string) => {
      const id = await fileId(src.id, rel)
      const k = id === undefined ? undefined : (await keysOf(id))[0]
      return !!k && k.key !== 'uid://b3x7move' && unscopedKey(k.key) === 'uid://b3x7move'
    }
    await waitFor(async () => (await scoped('a/t.png.uid')) && (await scoped('b/t.png.uid')), 'both sidecar keys to be scoped to their projects')
    const bIds = [(await fileId(src.id, 'b/t.png.uid'))!, (await fileId(src.id, 'b/s.tscn'))!]
    await waitFor(async () => (await Promise.all(bIds.map(async (i) => (await metaOf(i)).length))).every((n) => n > 0), 'the other project to be analysed')
    const stamp = async () => JSON.stringify((await Promise.all(bIds.map(metaOf))).flat().map((r) => [r.analyzer, r.analyzerVersion, r.analyzedAt]).sort())
    const before = await stamp()

    fs.mkdirSync(path.join(root, 'a', 'sub'))
    fs.renameSync(path.join(root, 'a', 'project.godot'), path.join(root, 'a', 'sub', 'project.godot'))
    // Nothing is under a/sub/ except the project file: the sidecar is in no project any more.
    await waitFor(async () => {
      const id = await fileId(src.id, 'a/t.png.uid')
      return id !== undefined && (await keysOf(id))[0]?.key === 'uid://b3x7move'
    }, 'the key of the first project to lose its scope')
    await new Promise((r) => setTimeout(r, 2000))
    expect(await stamp()).toBe(before) // not invalidated, not analysed again
    expect(await scoped('b/t.png.uid')).toBe(true)
  })
})
