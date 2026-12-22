/**
 * Engine-generated files (.import, .uid, Unity .meta and Library) are hidden from the Files list, its
 * counts, the Overview numbers, Recent changes and audits, and never removed from the index. A file
 * somebody attached work to stays visible. The rules are names and locations only: no file is read.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import type { Indexer } from '@/indexer'
import { createEngineClassifier, ENGINE_FILE_RULES, matchProjectRoot } from '@/lib/engineFiles'
import { engineHiddenCounts, engineHiddenIds, loadEngineClassifier } from '@/model'
import { handleRecentHistory } from '@/runtime/history'
import type { RecentPage } from '@/runtime/history'
import { localAdapter } from '@/storage'

import { bootPayload, bytes, fetchFiles, findRec, makeEnv, write } from '../helpers/indexMatchesDisk'

describe('engine file rules (pure)', () => {
  const c = createEngineClassifier([
    { sourceId: 's', relPath: 'game/project.godot' },
    { sourceId: 's', relPath: 'unity/ProjectSettings/ProjectVersion.txt' },
    { sourceId: 't', relPath: 'project.godot' },
    { sourceId: 's', relPath: 'game/addons/inner/project.godot' },
  ])
  const hidden = (sourceId: string, rel: string) => c.reasonFor(sourceId, rel)?.rule ?? null

  it('hides Godot import records and uid sidecars inside a Godot project, at any depth and case', () => {
    expect(hidden('s', 'game/icon.png.import')).toBe('godot-import')
    expect(hidden('s', 'game/a/b/c/mesh.glb.IMPORT')).toBe('godot-import')
    expect(hidden('s', 'game/a/hero.gd.uid')).toBe('godot-uid')
    expect(hidden('s', 'game/addons/inner/x.png.import')).toBe('godot-import')
  })

  it('hides Godot .gdignore markers and dotfiles inside a Godot project, leaving assets inside .gdignore folders visible', () => {
    expect(hidden('s', 'game/.gdignore')).toBe('godot-gdignore')
    expect(hidden('s', 'game/addons/imgui-godot/include/.gdignore')).toBe('godot-gdignore')
    expect(hidden('s', 'game/trenchbroom/models/.GDIGNORE')).toBe('godot-gdignore')
    expect(hidden('s', 'game/.editorconfig')).toBe('godot-dotfile')
    expect(hidden('s', 'game/.gitattributes')).toBe('godot-dotfile')
    expect(hidden('s', 'game/.gitignore')).toBe('godot-dotfile')
    expect(hidden('s', 'game/.cdb/.gitignore')).toBe('godot-dotfile')
    expect(hidden('s', 'game/.cdb/nwjs/.PLACEHOLDER_REMOVE')).toBe('godot-dotfile')
    expect(hidden('s', 'loose/.gdignore')).toBeNull()
    expect(hidden('s', 'loose/.gitignore')).toBeNull()
    expect(hidden('s', '.editorconfig')).toBeNull()
    expect(hidden('s', 'game/trenchbroom/models/crate.glb')).toBeNull()
  })

  it('hides Godot {GUID}.tres middleware proxy resources inside a Godot project only', () => {
    expect(hidden('s', 'game/{4102AEB4-3829-43CB-83EF-3C6BC6F8504C}.tres')).toBe('godot-guid-resource')
    expect(hidden('s', 'game/Wwise/resources/Event/{4063cb5b-a7b8-427e-8024-0488d84776d6}.TRES')).toBe('godot-guid-resource')
    expect(hidden('t', 'Wwise/resources/Bank/{3F75CCA5-3531-475B-B6E2-1008BC29AD04}.tres')).toBe('godot-guid-resource')
    expect(hidden('s', 'game/data/sword.tres')).toBeNull()
    expect(hidden('s', 'game/4102AEB4-3829-43CB-83EF-3C6BC6F8504C.tres')).toBeNull()
    expect(hidden('s', 'game/{4102AEB4-3829-43CB-83EF-3C6BC6F8504}.tres')).toBeNull()
    expect(hidden('s', 'game/{4102AEB4-3829-43CB-83EF-3C6BC6F8504C}.tscn')).toBeNull()
    expect(hidden('s', 'loose/{4102AEB4-3829-43CB-83EF-3C6BC6F8504C}.tres')).toBeNull()
  })

  it('needs the engine project folder above the file: a stray .import elsewhere is a normal file', () => {
    expect(hidden('s', 'loose/stray.import')).toBeNull()
    expect(hidden('s', 'icon.png.import')).toBeNull() // the project is in game/, not at the root
    expect(hidden('t', 'x/y.import')).toBe('godot-import') // a project at the source root covers the whole source
    expect(hidden('u', 'game/icon.png.import')).toBeNull() // another source has no project
  })

  it('hides Unity .meta under Assets and Packages, and Library, Temp and obj at the project root only', () => {
    expect(hidden('s', 'unity/Assets/a.fbx.meta')).toBe('unity-meta')
    expect(hidden('s', 'unity/Packages/com.x/a.meta')).toBe('unity-meta')
    expect(hidden('s', 'unity/Library/x/y.bin')).toBe('unity-library')
    expect(hidden('s', 'unity/library/x.bin')).toBe('unity-library')
    expect(hidden('s', 'unity/Temp/t.bin')).toBe('unity-temp')
    expect(hidden('s', 'unity/obj/Debug/a.dll')).toBe('unity-obj')
    // Real content in folders that only share a name stays visible.
    expect(hidden('s', 'unity/Assets/Library/models/rock.fbx')).toBeNull()
    expect(hidden('s', 'unity/Assets/obj/rock.obj')).toBeNull()
    expect(hidden('s', 'unity/ProjectSettings/Other.meta')).toBeNull()
  })

  it('GameMaker: hides leftovers and folds sprite images, never the sprite or other resources', () => {
    const g = createEngineClassifier([{ sourceId: 'g', relPath: 'bnb/Game.yyp/Game.yyp' }, { sourceId: 'g', relPath: 'plain/Other.yyp' }])
    const h = (rel: string) => g.reasonFor('g', rel)?.rule ?? null
    const guid = (n: number) => `${String(n).padStart(8, '0')}-1e72-4635-9a5a-79596bb5ab02`
    const p = 'bnb/Game.yyp/'
    for (const rel of ['Game.resource_order', 'Game_BACKUP_1744.resource_order', '.Game.resource_order.swp', 'fonts/f/f.old.yy', 'fonts/f/f.gms1.yy', 'FONTS/F/F.OLD.YY']) expect(h(p + rel), rel).toBe('gm-leftover')
    expect(h(`${p}sprites/s_a/${guid(1)}.png`)).toBe('gm-sprite-image')
    expect(h(`${p}sprites/s_a/layers/${guid(1)}/${guid(2)}.png`)).toBe('gm-sprite-image')
    expect(h('plain/sprites/s_a/' + guid(1) + '.png')).toBe('gm-sprite-image')
    for (const rel of ['Game.yyp', 'sprites/s_a/s_a.yy', 'fonts/f/f.yy', 'objects/o/o.yy', 'objects/o/Create_0.gml', 'sprites/s_a/cover.png', 'sprites/s_a/' + guid(1) + 'x.png', 'sprites/s_a/' + guid(1) + '.pngx', 'tilesets/t/' + guid(1) + '.png', 'sprites/' + guid(1) + '.png', 'datafiles/a.json']) expect(h(p + rel), rel).toBeNull()
    expect(h('elsewhere/sprites/s_a/' + guid(1) + '.png')).toBeNull() // no .yyp above it
  })

  it('Unreal: hides UE5 World Partition OFPA files and cooked split companions inside a .uproject, never real assets', () => {
    const u = createEngineClassifier([{ sourceId: 'u', relPath: 'ue/MyGame.uproject' }])
    const h = (rel: string) => u.reasonFor('u', rel)?.rule ?? null
    for (const rel of [
      'ue/Content/__ExternalActors__/Maps/Main/A/BC/1234.uasset',
      'ue/content/__externalobjects__/Maps/Main/0/1/ABCD.uasset',
      'ue/Plugins/MyPlug/Content/__ExternalActors__/Maps/Sub/0/1/5678.uasset',
    ]) {
      expect(h(rel), rel).toBe('ue-ofpa')
    }
    for (const rel of [
      'ue/Content/Meshes/SM_Rock.uexp',
      'ue/Content/Textures/T_Rock.ubulk',
      'ue/Content/Textures/T_Rock.uptnl',
      'ue/Content/Meshes/SM_Rock.upayload',
      'ue/Content/Meshes/SM_Rock.UEXP',
    ]) {
      expect(h(rel), rel).toBe('ue-cooked-companion')
    }
    for (const rel of [
      'ue/MyGame.uproject',
      'ue/Plugins/MyPlug/MyPlug.uplugin',
      'ue/Content/Meshes/SM_Rock.uasset',
      'ue/Content/Maps/Main.umap',
      'ue/Plugins/MyPlug/Content/Props/SM_Crate.uasset',
      'outside/Content/__ExternalActors__/Maps/Main/1234.uasset',
      'outside/Content/Meshes/SM_Rock.uexp',
    ]) {
      expect(h(rel), rel).toBeNull()
    }
  })

  it('never hides content files or the project markers themselves', () => {
    for (const rel of ['game/hero.tscn', 'game/a.tres', 'game/icon.png', 'game/project.godot', 'unity/Assets/a.prefab', 'unity/Assets/a.asset', 'unity/Assets/a.unity', 'unity/Assets/a.mat', 'unity/ProjectSettings/ProjectVersion.txt']) {
      expect(hidden('s', rel), rel).toBeNull()
    }
    for (const r of ENGINE_FILE_RULES) {
      expect(r.why.length, r.id).toBeGreaterThan(10)
      for (const ext of ['.tscn', '.tres', '.asset', '.prefab', '.unity', '.mat', '.png']) expect(r.test(`Assets/a${ext}`), `${r.id} ${ext}`).toBe(false)
    }
    expect(new Set(ENGINE_FILE_RULES.map((r) => r.id)).size).toBe(ENGINE_FILE_RULES.length)
  })

  it('does nothing, cheaply, when there is no engine project', () => {
    const none = createEngineClassifier([{ sourceId: 's', relPath: 'a/b.png' }])
    expect(none.any).toBe(false)
    expect(none.reasonFor('s', 'a/b.png.import')).toBeNull()
  })

  it('matchProjectRoot handles project.godot, nested ProjectSettings/ProjectVersion.txt, *.yyp, *.uproject, and *.uplugin', () => {
    expect(matchProjectRoot('project.godot')).toEqual({ engine: 'godot', root: '' })
    expect(matchProjectRoot('a/b/PROJECT.GODOT')).toEqual({ engine: 'godot', root: 'a/b' })
    expect(matchProjectRoot('ProjectSettings/ProjectVersion.txt')).toEqual({ engine: 'unity', root: '' })
    expect(matchProjectRoot('a/nested/Unity/ProjectSettings/ProjectVersion.txt')).toEqual({ engine: 'unity', root: 'a/nested/Unity' })
    expect(matchProjectRoot('Game.yyp')).toEqual({ engine: 'gamemaker', root: '' })
    expect(matchProjectRoot('gm/Sub/MyGame.yyp')).toEqual({ engine: 'gamemaker', root: 'gm/Sub' })
    expect(matchProjectRoot('MyGame.uproject')).toEqual({ engine: 'unreal', root: '' })
    expect(matchProjectRoot('ue/MyGame.uproject')).toEqual({ engine: 'unreal', root: 'ue' })
    expect(matchProjectRoot('ue/Plugins/MyPlug/MyPlug.uplugin')).toEqual({ engine: 'unreal', root: 'ue/Plugins/MyPlug' })
    expect(matchProjectRoot('myproject.godot')).toBeNull()
    expect(matchProjectRoot('FakeProjectSettings/ProjectVersion.txt')).toBeNull()
    expect(matchProjectRoot('ProjectVersion.txt')).toBeNull()
    expect(matchProjectRoot('a/.uproject')).toBeNull()
    expect(matchProjectRoot('a/.uplugin')).toBeNull()
    expect(matchProjectRoot('a/.yyp')).toBeNull()
  })
})

describe('hiding in the app (indexed folder)', () => {
  let payload: Payload
  let close: () => Promise<void>
  let env: ReturnType<typeof makeEnv>
  let indexer: Indexer
  let sourceId: string
  // Loaded after bootPayload: this module reads the payload config, which needs PAYLOAD_SECRET first.
  let browser: typeof import('@/components/app/browserActions')
  const HIDDEN = [
    'game/icon.png.import',
    'game/hero.gd.uid',
    'game/.editorconfig',
    'game/addons/pkg/.gdignore',
    'game/.gitattributes',
    'game/.gitignore',
    'game/.cdb/nwjs/.PLACEHOLDER_REMOVE',
    'unity/Assets/a.fbx.meta',
    'unity/Library/cache.bin',
  ]
  const KEPT_BY_USER = 'game/keep.tres.import'
  const VISIBLE = [
    'game/project.godot',
    'game/icon.png',
    'game/hero.tscn',
    KEPT_BY_USER,
    'unity/ProjectSettings/ProjectVersion.txt',
    'unity/Assets/a.fbx',
    'unity/Assets/Library/rock.fbx',
    'loose/stray.import',
    'loose/.gitignore',
  ]

  const recent = async (qs: string) => {
    const res = await handleRecentHistory(payload, new Request(`http://127.0.0.1/x?${qs}`))
    return { status: res.status, body: (await res.json()) as RecentPage & { error?: string } }
  }
  const pathsOf = (p: RecentPage) => p.events.map((e) => e.file?.relPath ?? '')

  beforeAll(async () => {
    ;({ payload, close } = await bootPayload())
    browser = await import('@/components/app/browserActions')
    env = makeEnv('enginefiles')
    sourceId = env.sourceId
    for (const rel of [...HIDDEN, ...VISIBLE]) write(env.root, rel, rel.endsWith('.tscn') || rel.endsWith('.godot') || rel.endsWith('.txt') ? 'x\n' : bytes(7, 20))
    indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' })
    await indexer.reconcile()
    // Somebody added a manual tag to one import record: it must stay in view.
    const kept = (await findRec(payload, sourceId, KEPT_BY_USER))!
    const tag = await payload.create({ collection: 'tags', data: { name: 'keep-me' } as never })
    await payload.create({ collection: 'tag-overrides', data: { tag: tag.id, target: { relationTo: 'files', value: Number(kept.id) }, action: 'add' } as never })
  }, 120_000)

  afterAll(async () => {
    await indexer?.stop()
    env?.cleanup()
    await close?.()
  })

  it('classifies exactly the engine files, and keeps the one with a manual tag', async () => {
    const files = await fetchFiles(payload, sourceId)
    const ids = await engineHiddenIds(payload, files, { classifier: await loadEngineClassifier(payload) })
    const names = files.filter((f) => ids.has(String(f.id))).map((f) => f.relPath).sort()
    expect(names).toEqual([...HIDDEN].sort())
  })

  it('counts hidden files per class for the Overview', async () => {
    const counts = await engineHiddenCounts(payload, sourceId)
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(HIDDEN.length)
  })

  it('leaves the files list and its counts without them, says how many, and shows them on request', async () => {
    const { browserInvalidate, browserQuery, browserTree } = browser
    await browserInvalidate()
    const total = (await fetchFiles(payload, sourceId)).length
    const plain = await browserQuery({ limit: 200 })
    const shownNames = plain.rows.map((r) => r.relPath)
    for (const h of HIDDEN) expect(shownNames, h).not.toContain(h)
    for (const v of VISIBLE) expect(shownNames, v).toContain(v)
    expect(plain.engineHidden).toBe(HIDDEN.length)
    expect(plain.total).toBe(total - HIDDEN.length)

    const all = await browserQuery({ limit: 200, showEngine: true })
    expect(all.total).toBe(total)
    expect(all.engineHidden).toBe(0)
    for (const h of HIDDEN) expect(all.rows.map((r) => r.relPath)).toContain(h)

    // Search leaves them out too, and still counts what it left out.
    const search = await browserQuery({ q: 'import', limit: 200 })
    expect(search.rows.map((r) => r.relPath).sort()).toEqual([KEPT_BY_USER, 'loose/stray.import'].sort())
    expect(search.engineHidden).toBe(1) // game/icon.png.import

    const tree = await browserTree()
    const treeAll = await browserTree({ showEngine: true })
    const dirTotal = (t: typeof tree) => t.dirs.filter((d) => d.sourceId === sourceId && !d.path.includes('/')).reduce((a, d) => a + d.count, 0)
    const topLevel = (await fetchFiles(payload, sourceId)).filter((f) => f.relPath.includes('/')).length
    expect(dirTotal(treeAll)).toBe(topLevel)
    expect(dirTotal(tree)).toBe(topLevel - HIDDEN.length)
  })

  it('keeps every engine file indexed and tracked', async () => {
    for (const h of HIDDEN) expect((await findRec(payload, sourceId, h))?.status, h).toBe('present')
  })

  it('leaves them out of Recent changes only when asked, and pages without gaps or repeats', async () => {
    const everything = await recent(`source=${sourceId}&limit=200`)
    expect(pathsOf(everything.body)).toEqual(expect.arrayContaining(HIDDEN))
    const hiding = await recent(`source=${sourceId}&limit=200&engine=hide`)
    for (const h of HIDDEN) expect(pathsOf(hiding.body), h).not.toContain(h)
    expect(pathsOf(hiding.body)).toContain(KEPT_BY_USER)
    expect(hiding.body.events.length).toBe(everything.body.events.length - HIDDEN.length)

    const seen: number[] = []
    let before = ''
    for (let i = 0; i < 30; i++) {
      const page = await recent(`source=${sourceId}&limit=2&engine=hide${before}`)
      expect(page.status).toBe(200)
      expect(page.body.events.length).toBeLessThanOrEqual(2)
      seen.push(...page.body.events.map((e) => e.id))
      if (page.body.nextBefore === null) break
      before = `&before=${page.body.nextBefore}`
    }
    expect(seen).toEqual(hiding.body.events.map((e) => e.id))

    expect((await recent('engine=sideways')).status).toBe(400)
    expect(pathsOf((await recent(`source=${sourceId}&limit=200&engine=show`)).body)).toEqual(expect.arrayContaining(HIDDEN))
  })
})
