/**
 * What the Godot parser and analyzer keep for FuncGodot (docs/contracts/step-6-engine.md §2,
 * docs/engines/quake.md §2.9): a few named values, validated, and nothing else.
 */
import v8 from 'node:v8'
import vm from 'node:vm'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import type { FileDoc } from '@/analysis/types'
import { EngineParseError } from '@/engine/errors'
import { parseGodotText } from '@/engine/godot/parse'
import { isGodotUid, isMapFileRef, isResPath } from '@/engine/quake/funcgodot'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

const MARKER = 'SECRET_MARKER_funcgodot_71c2'
const KEYS = ['local_map_file', 'global_map_file', 'map_settings'] as const
const DIR_KEYS = ['base_texture_dir', 'base_material_dir'] as const

/** An in-memory FileAccess over relPath -> content. resolveSibling uses the real ref rules. */
function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const pathOf = (id: string | number) => [...ids].find(([, v]) => v === id)![0]
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const readBytes = vi.fn(async (id: string | number) => new TextEncoder().encode(files[pathOf(id)]))
  const resolveSibling = vi.fn(async (id: string | number, ref: string): Promise<FileDoc | null> => {
    const rel = resolveRef(pathOf(id), ref)
    return ids.has(rel) ? docOf(rel) : null
  })
  const openRead = vi.fn()
  const access = { readBytes, openRead, resolveSibling } as unknown as FileAccess
  return { access, readBytes, openRead, resolveSibling, docOf, ids }
}

interface MapNode {
  name: string
  localMapFile?: string
  globalMapFile?: string
  globalOverride?: boolean
  settingsPath?: string
  settingsFileRecordId?: string | number
  settingsUnresolved?: boolean
  unusable?: boolean
}

async function analyze(scene: string, extra: Record<string, string> = {}) {
  const fake = fakeAccess({ 'p/project.godot': 'x', 'p/s.tscn': scene, ...extra })
  const result = await godotAnalyzer.analyze({ file: fake.docOf('p/s.tscn'), access: fake.access })
  return { ...fake, result, meta: result.metadata, mapNodes: result.metadata.mapNodes as MapNode[] | undefined }
}

const HEAD = '[gd_scene format=3]\n'
const SETTINGS_EXT = '[ext_resource type="Resource" path="res://fg/settings.tres" id="2_set"]\n'
const node = (name: string, lines: string[]) => `[node name="${name}" type="Node3D" parent="."]\n${lines.join('\n')}\n`

describe('parser: what is kept', () => {
  it('keeps the three keys of node sections', () => {
    const d = parseGodotText(HEAD + node('Map', ['local_map_file = "uid://abc"', 'global_map_file = ""', 'map_settings = ExtResource("2_set")']))
    expect(d.nodes[0]!.mapFile).toEqual({ localMap: { value: 'uid://abc' }, globalMap: { value: '' }, settings: { ext: '2_set' } })
  })

  it('leaves a node without these keys as it was', () => {
    const d = parseGodotText(HEAD + node('A', ['transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0)', 'other_map_file = "res://x.map"']))
    expect(d.nodes[0]).toEqual({ name: 'A', type: 'Node3D', parent: '.' })
  })

  it.each(['GDScript', 'Shader', 'CSharpScript', 'ShaderInclude', 'StandardMaterial3D', 'Resource'])(
    'takes nothing from a %s sub_resource that holds these keys',
    (type) => {
      const body = [...KEYS, ...DIR_KEYS].map((k) => `${k} = "res://${MARKER}/${k}"`).join('\n')
      const d = parseGodotText(`[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[sub_resource type="${type}" id="1"]\nscript/source = "${MARKER}"\n${body}\n[resource]\n`)
      expect(JSON.stringify(d)).not.toContain(MARKER)
      expect(d.funcGodot).toBeUndefined()
      expect(d.nodes).toEqual([])
    },
  )

  it('keeps script_class only from a gd_resource header, and only an identifier', () => {
    const scriptClass = (header: string) => parseGodotText(header + '\n').scriptClass
    expect(scriptClass('[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]')).toBe('FuncGodotMapSettings')
    for (const bad of ['"My Class"', '"a.b"', '"C:/Users/x/a"', '""', '"1abc"', '5', 'null', '["A"]']) {
      expect(scriptClass(`[gd_resource type="Resource" script_class=${bad} format=3]`)).toBeUndefined()
    }
    expect(scriptClass('[gd_scene script_class="FuncGodotMapSettings" format=3]')).toBeUndefined()
  })

  const settingsDoc = (scriptClass: string, section = 'resource') =>
    `[gd_resource type="Resource" script_class="${scriptClass}" format=3]\n[${section}]\nbase_texture_dir = "res://textures"\nbase_material_dir = "res://"\nlocal_map_file = "uid://no"\n`

  it('keeps the two folders only in [resource] of a FuncGodotMapSettings resource', () => {
    const d = parseGodotText(settingsDoc('FuncGodotMapSettings'))
    expect(d.funcGodot).toEqual({ baseTextureDir: { value: 'res://textures' }, baseMaterialDir: { value: 'res://' } })
    expect(parseGodotText(settingsDoc('FuncGodotMapSettingsX')).funcGodot).toBeUndefined()
    expect(parseGodotText(settingsDoc('funcgodotmapsettings')).funcGodot).toBeUndefined()
    expect(parseGodotText(HEAD + node('A', ['base_texture_dir = "res://textures"'])).funcGodot).toBeUndefined()
    expect(parseGodotText('[gd_scene format=3]\n[resource]\nbase_texture_dir = "res://t"\n').funcGodot).toBeUndefined()
  })
})

describe('parser: nothing else is built', () => {
  afterEach(() => vi.restoreAllMocks())

  // Every decoded \\u escape calls String.fromCharCode once; a skipped string never does.
  const escapes = (n: number) => '\\u0041'.repeat(n)
  const HUGE = 200_000
  const shapes: [string, string][] = [
    ['a huge string', `"${escapes(HUGE)}"`],
    ['a string just over the cap', `"${escapes(171)}"`],
    ['a huge StringName', `&"${escapes(HUGE)}"`],
    ['an array', `["${escapes(HUGE)}", ["${escapes(5)}"]]`],
    ['a dictionary', `{"${escapes(5)}": "${escapes(HUGE)}"}`],
    ['a SubResource', `SubResource("${escapes(HUGE)}")`],
    ['an Object(...)', `Object(Node, "a": "${escapes(HUGE)}")`],
    ['an ExtResource with a huge id', `ExtResource("${escapes(HUGE)}")`],
  ]

  it('the spy does see a decoded value', () => {
    const spy = vi.spyOn(String, 'fromCharCode')
    parseGodotText(HEAD + node('M', [`local_map_file = "${escapes(3)}"`]))
    expect(spy).toHaveBeenCalledTimes(3)
  })

  it.each(shapes)('%s is not decoded or stored on any node key', (_label, shape) => {
    for (const key of KEYS) {
      const spy = vi.spyOn(String, 'fromCharCode')
      const d = parseGodotText(HEAD + node('M', [`${key} = ${shape}`]))
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
      expect(JSON.stringify(d).length).toBeLessThan(1000)
      const field = key === 'local_map_file' ? 'localMap' : key === 'global_map_file' ? 'globalMap' : 'settings'
      const kept = (d.nodes[0]!.mapFile as Record<string, unknown>)[field]
      expect(Object.keys(kept as object)).toEqual(['rejected'])
    }
  })

  it.each(shapes)('%s is not decoded or stored on a settings folder key', (_label, shape) => {
    for (const key of DIR_KEYS) {
      const spy = vi.spyOn(String, 'fromCharCode')
      const d = parseGodotText(`[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[resource]\n${key} = ${shape}\n`)
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
      expect(JSON.stringify(d).length).toBeLessThan(1000)
    }
  })

  it('does not decode the id of a resource reference in a value it only consumes', () => {
    const spy = vi.spyOn(String, 'fromCharCode')
    parseGodotText(HEAD + node('M', [`mesh = ExtResource("${escapes(20)}")`, `x = [SubResource("${escapes(20)}")]`]))
    expect(spy).not.toHaveBeenCalled()
  })

  it('an ExtResource is accepted only for map_settings', () => {
    const d = parseGodotText(HEAD + node('M', ['local_map_file = ExtResource("1")', 'map_settings = "res://s.tres"']))
    expect(d.nodes[0]!.mapFile).toEqual({ localMap: { rejected: 'type' }, settings: { rejected: 'type' } })
    expect(parseGodotText(HEAD + node('M', ['map_settings = ExtResource( 7 )'])).nodes[0]!.mapFile).toEqual({ settings: { ext: '7' } })
  })

  it.each(['ExtResource', 'ExtResource(', 'ExtResource("a"', 'ExtResource()', 'ExtResource("a" 1)', 'ExtResource[int]', '"open'])(
    'still refuses broken text on an allowed key: %s',
    (value) => {
      expect(() => parseGodotText(`${HEAD}[node name="m"]\nmap_settings = ${value}`)).toThrow(EngineParseError)
    },
  )

  it('the last duplicate key wins, and a later invalid value clears the earlier one', () => {
    const d = parseGodotText(
      HEAD +
        node('A', ['local_map_file = "uid://one"', 'local_map_file = "uid://two"', 'map_settings = ExtResource("1")', 'map_settings = SubResource("2")']) +
        node('B', ['local_map_file = "uid://one"', 'local_map_file = [1]', 'global_map_file = 5', 'global_map_file = "res://b.map"']),
    )
    expect(d.nodes[0]!.mapFile).toEqual({ localMap: { value: 'uid://two' }, settings: { rejected: 'type' } })
    expect(d.nodes[1]!.mapFile).toEqual({ localMap: { rejected: 'type' }, globalMap: { value: 'res://b.map' } })
  })
})

describe('the one validator', () => {
  it('accepts short alphanumeric uids only', () => {
    for (const good of ['uid://a', 'uid://bq3k7m2x9abcd']) expect(isGodotUid(good)).toBe(true)
    for (const bad of ['uid://', 'uid://a/b', 'uid://a b', 'uid://a%20', 'UID://a', 'uid://' + 'a'.repeat(33), 'res://a', 'a', ' uid://a', 'uid://a\n']) {
      expect(isGodotUid(bad)).toBe(false)
    }
  })

  it('accepts well-formed res:// paths, with % and spaces', () => {
    for (const good of ['res://a.map', 'res://maps/100% done.map', 'res://a%2e%2e/b', 'res://my maps/a..b.map']) {
      expect(isResPath(good)).toBe(true)
      expect(isMapFileRef(good)).toBe(true)
    }
    for (const bad of [
      'res://',
      'res:///etc/x',
      'res://C:/Users/x',
      'res://a:b',
      'res://a\\b',
      'res://../a',
      'res://a/../b',
      'res://a/..',
      'res://a\u0000',
      'res://a\nb',
      'res://a\u007f',
      'res://a\u0085',
      'C:/Users/x.map',
      '/home/x.map',
      'maps/a.map',
      'user://a',
      'RES://a',
      'res://' + 'a'.repeat(1100),
    ]) {
      expect(isResPath(bad), JSON.stringify(bad.slice(0, 40))).toBe(false)
    }
    expect(isResPath('res://', { directory: true })).toBe(true)
    expect(isResPath('res://../a', { directory: true })).toBe(false)
  })
})

describe('godot analyzer: FuncGodot metadata', () => {
  it('is version 7 (2 added map nodes, 5 materials, 6 SpriteFrames, 7 3D scene) and stores map nodes with their settings', async () => {
    expect(godotAnalyzer.version).toBe(10)
    const { mapNodes, ids, result } = await analyze(HEAD + SETTINGS_EXT + node('Map', ['local_map_file = "uid://abc"', 'map_settings = ExtResource("2_set")']), {
      'p/fg/settings.tres': 'x',
    })
    expect(mapNodes).toEqual([
      { name: 'Map', localMapFile: 'uid://abc', settingsPath: 'res://fg/settings.tres', settingsFileRecordId: ids.get('p/fg/settings.tres') },
    ])
    expect(result.metadata.truncated).toBeUndefined()
    expect(result.tags).toEqual(['godot', 'godot-scene'])
  })

  it('adds nothing to a file without FuncGodot data', async () => {
    const { meta } = await analyze(HEAD + SETTINGS_EXT + node('A', ['map_settings = ExtResource("2_set")', 'x = 1']) + node('B', ['local_map_file = ""']))
    expect(Object.keys(meta).sort()).toEqual(['diagnostics', 'embeddedCodeSkipped', 'extResources', 'format', 'kind', 'nodeCount', 'nodeTypes', 'rootType', 'subResourceTypes'])
  })

  it('stores a scriptClass and the settings folders', async () => {
    const { meta } = await analyze('[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[resource]\nbase_texture_dir = "res://textures"\nbase_material_dir = "res://"\n')
    expect(meta.scriptClass).toBe('FuncGodotMapSettings')
    expect(meta.funcGodot).toEqual({ baseTextureDir: 'res://textures', baseMaterialDir: 'res://' })
  })

  it('invents no folders for a settings file without them', async () => {
    const { meta } = await analyze('[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[resource]\nscale = 32.0\nbase_texture_dir = ""\n')
    expect(meta.scriptClass).toBe('FuncGodotMapSettings')
    expect(meta.funcGodot).toBeUndefined()
    expect(meta.truncated).toBeUndefined()
  })

  it.each([
    ['an absolute folder', `"C:/Users/${MARKER}/textures"`],
    ['an over-long folder', `"res://${'a'.repeat(2000)}"`],
    ['a folder of the wrong type', `["res://${MARKER}"]`],
    ['a uid folder', '"uid://abc"'],
    ['a folder that climbs out', '"res://../x"'],
  ])('drops %s, whole, says so, and names the folder it dropped', async (_label, value) => {
    const { meta, result } = await analyze(`[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[resource]\nbase_texture_dir = ${value}\nbase_material_dir = "res://m"\n`)
    // A dropped folder is not an unset one: whoever applies defaults later must be able to tell.
    expect(meta.funcGodot).toEqual({ baseMaterialDir: 'res://m', rejected: ['baseTextureDir'] })
    expect(meta.truncated).toBe(true)
    expect(JSON.stringify(result)).not.toContain(MARKER)
    expect(JSON.stringify(result)).not.toContain('aaaaaaaa')
  })

  it('keeps the dropped folders even when neither could be kept', async () => {
    const { meta } = await analyze('[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[resource]\nbase_texture_dir = 5\nbase_material_dir = "/etc/x"\n')
    expect(meta.funcGodot).toEqual({ rejected: ['baseTextureDir', 'baseMaterialDir'] })
    expect(meta.truncated).toBe(true)
  })

  it('says a settings id too long to keep was cut, without distrusting the map path', async () => {
    const { mapNodes, meta } = await analyze(HEAD + SETTINGS_EXT + node('Map', ['local_map_file = "uid://abc"', `map_settings = ExtResource("${'x'.repeat(2000)}")`]))
    expect(mapNodes).toEqual([{ name: 'Map', localMapFile: 'uid://abc', settingsUnresolved: true }])
    expect(meta.truncated).toBe(true)
  })

  it.each([
    ['an OS path', `"C:/Users/${MARKER}/map.map"`],
    ['a backslash OS path', `"C:\\\\Users\\\\${MARKER}\\\\map.map"`],
    ['a Unix path', `"/home/${MARKER}/map.map"`],
    ['an over-long path', `"res://${MARKER}${'a'.repeat(2000)}"`],
    ['a value of the wrong type', `["${MARKER}"]`],
  ])('never stores a rejected global_map_file (%s), and marks the override', async (_label, value) => {
    const { mapNodes, result } = await analyze(HEAD + node('Map', ['local_map_file = "uid://abc"', `global_map_file = ${value}`]))
    expect(mapNodes).toEqual([{ name: 'Map', localMapFile: 'uid://abc', globalOverride: true, unusable: true }])
    expect(result.metadata.truncated).toBe(true)
    expect(JSON.stringify(result)).not.toContain(MARKER)
  })

  it('keeps a well-formed global_map_file beside the local one', async () => {
    const { mapNodes } = await analyze(HEAD + node('Map', ['local_map_file = "uid://abc"', 'global_map_file = "res://maps/b.map"']))
    expect(mapNodes).toEqual([{ name: 'Map', localMapFile: 'uid://abc', globalMapFile: 'res://maps/b.map' }])
  })

  it('treats an empty string as unset', async () => {
    const { mapNodes, meta } = await analyze(HEAD + node('Map', ['local_map_file = "uid://abc"', 'global_map_file = ""']) + node('Empty', ['local_map_file = ""', 'global_map_file = ""']))
    expect(mapNodes).toEqual([{ name: 'Map', localMapFile: 'uid://abc' }])
    expect(meta.truncated).toBeUndefined()
  })

  it.each([
    ['an over-long uid', `"uid://${'a'.repeat(100)}"`],
    ['an over-long res path', `"res://${'a'.repeat(1100)}"`],
    ['an absolute path', `"D:/${MARKER}.map"`],
    ['a wrong type', '5'],
  ])('drops %s in local_map_file, never cutting it', async (_label, value) => {
    const { mapNodes, meta, result } = await analyze(HEAD + node('Map', [`local_map_file = ${value}`]))
    expect(mapNodes).toEqual([{ name: 'Map', unusable: true }])
    expect(meta.truncated).toBe(true)
    expect(JSON.stringify(result)).not.toContain(MARKER)
    expect(JSON.stringify(result)).not.toContain('aaaaaaaa')
  })

  it.each([
    ['a SubResource', 'SubResource("2_set")', SETTINGS_EXT],
    ['an unknown id', 'ExtResource("nope")', SETTINGS_EXT],
    ['a duplicate id', 'ExtResource("2_set")', SETTINGS_EXT + '[ext_resource type="Resource" path="res://fg/other.tres" id="2_set"]\n'],
    ['a string', '"res://fg/settings.tres"', SETTINGS_EXT],
  ])('says the settings are unresolved for %s', async (_label, value, exts) => {
    const { mapNodes, meta } = await analyze(HEAD + exts + node('Map', ['local_map_file = "uid://abc"', `map_settings = ${value}`]), {
      'p/fg/settings.tres': 'x',
      'p/fg/other.tres': 'x',
    })
    expect(mapNodes).toEqual([{ name: 'Map', localMapFile: 'uid://abc', settingsUnresolved: true }])
    expect(meta.truncated).toBeUndefined()
  })

  it.each([
    ['over-long', `res://${MARKER}${'a'.repeat(1100)}`],
    ['absolute', `C:/Users/${MARKER}/s.tres`],
  ])('drops an %s settings path', async (_label, path) => {
    const { mapNodes, meta } = await analyze(HEAD + `[ext_resource type="Resource" path="${path}" id="9"]\n` + node('Map', ['local_map_file = "uid://abc"', 'map_settings = ExtResource("9")']))
    expect(mapNodes).toEqual([{ name: 'Map', localMapFile: 'uid://abc', settingsUnresolved: true, unusable: true }])
    expect(meta.truncated).toBe(true)
    // The existing extResources list is as it was; the new field holds none of it.
    expect(JSON.stringify(mapNodes)).not.toContain(MARKER)
  })

  it('keeps the settings path when no file record answers it', async () => {
    const { mapNodes } = await analyze(HEAD + SETTINGS_EXT + node('Map', ['local_map_file = "uid://abc"', 'map_settings = ExtResource("2_set")']))
    expect(mapNodes).toEqual([{ name: 'Map', localMapFile: 'uid://abc', settingsPath: 'res://fg/settings.tres' }])
  })

  it('resolves a settings file with %, ?, # or a space in its name, as a literal name', async () => {
    const name = 'fg/100% my#set.tres'
    const { mapNodes, ids } = await analyze(HEAD + `[ext_resource type="Resource" path="res://${name}" id="9"]\n` + node('Map', ['local_map_file = "uid://abc"', 'map_settings = ExtResource("9")']), {
      [`p/${name}`]: 'x',
    })
    expect(mapNodes![0]!.settingsFileRecordId).toBe(ids.get(`p/${name}`))
  })

  it('resolves settings listed after the 500 lookups and the 1,000 listed resources', async () => {
    const many = Array.from({ length: 1500 }, (_, i) => `[ext_resource type="Texture2D" path="res://t/${i}.png" id="t${i}"]\n`).join('')
    const { mapNodes, meta, ids } = await analyze(HEAD + many + SETTINGS_EXT + node('Map', ['local_map_file = "uid://abc"', 'map_settings = ExtResource("2_set")']), {
      'p/fg/settings.tres': 'x',
    })
    expect(meta.extResourcesTotal).toBe(1501)
    expect(mapNodes![0]!.settingsFileRecordId).toBe(ids.get('p/fg/settings.tres'))
  })

  it('looks one settings path up once, however many nodes name it', async () => {
    const nodes = Array.from({ length: 60 }, (_, i) => node(`M${i}`, ['local_map_file = "uid://abc"', 'map_settings = ExtResource("2_set")'])).join('')
    const { resolveSibling, mapNodes } = await analyze(HEAD + SETTINGS_EXT + nodes, { 'p/fg/settings.tres': 'x' })
    expect(mapNodes).toHaveLength(60)
    // One project.godot lookup, one for the listed ext resource, one for the settings.
    expect(resolveSibling.mock.calls.filter((c) => c[1].endsWith('settings.tres'))).toHaveLength(2)
  })

  it('lists at most 100 map nodes, counted after filtering', async () => {
    const plain = Array.from({ length: 150 }, (_, i) => node(`plain${i}`, ['x = 1'])).join('')
    const maps = (n: number) => Array.from({ length: n }, (_, i) => node(`map${i}`, [`local_map_file = "uid://m${i}"`])).join('')
    const exact = await analyze(HEAD + plain + maps(100))
    expect(exact.mapNodes).toHaveLength(100)
    expect(exact.meta.truncated).toBeUndefined()
    const over = await analyze(HEAD + plain + maps(101))
    expect(over.mapNodes).toHaveLength(100)
    expect(over.mapNodes![99]!.name).toBe('map99')
    expect(over.meta.truncated).toBe(true)
  })

  it('lists a map node of any type, with or without a script', async () => {
    const { mapNodes } = await analyze(HEAD + '[node name="Odd" parent="."]\nlocal_map_file = "res://maps/a.map"\n')
    expect(mapNodes).toEqual([{ name: 'Odd', localMapFile: 'res://maps/a.map' }])
  })

  it('strips control characters from the node name and caps it', async () => {
    const { mapNodes, meta } = await analyze(HEAD + node('a\\n\\u0001b\\u0085c' + 'z'.repeat(3000), ['local_map_file = "uid://abc"']))
    expect(mapNodes![0]!.name.startsWith('abc')).toBe(true)
    expect(mapNodes![0]!.name.length).toBeLessThanOrEqual(1024)
    expect(meta.truncated).toBe(true)
  })

  it('stops when the run is cancelled during the settings lookup', async () => {
    const files = { 'p/project.godot': 'x', 'p/s.tscn': HEAD + SETTINGS_EXT + node('M', ['local_map_file = "uid://a"', 'map_settings = ExtResource("2_set")']) }
    const fake = fakeAccess(files)
    const controller = new AbortController()
    fake.resolveSibling.mockImplementation(async (_id, ref) => {
      if (ref.endsWith('project.godot')) return fake.docOf('p/project.godot')
      controller.abort()
      return null
    })
    // The first settings.tres lookup is the extResources one; the run must stop before the next.
    await expect(godotAnalyzer.analyze({ file: fake.docOf('p/s.tscn'), access: fake.access, signal: controller.signal })).rejects.toThrow()
  })

  it('fails the run when a settings lookup fails for another reason', async () => {
    const many = Array.from({ length: 600 }, (_, i) => `[ext_resource type="Texture2D" path="res://t/${i}.png" id="t${i}"]\n`).join('')
    const files = { 'p/project.godot': 'x', 'p/s.tscn': HEAD + many + SETTINGS_EXT + node('M', ['local_map_file = "uid://a"', 'map_settings = ExtResource("2_set")']) }
    const fake = fakeAccess(files)
    fake.resolveSibling.mockImplementation(async (_id, ref) => {
      if (ref.endsWith('project.godot')) return fake.docOf('p/project.godot')
      if (ref.endsWith('settings.tres')) throw new Error('database is down')
      return null
    })
    await expect(godotAnalyzer.analyze({ file: fake.docOf('p/s.tscn'), access: fake.access })).rejects.toThrow('database is down')
  })

  it('reads the scene only: never a script file, and keeps nothing of an embedded script', async () => {
    const scene =
      HEAD +
      '[ext_resource type="Script" path="res://addons/map.gd" id="1_s"]\n' +
      SETTINGS_EXT +
      `[sub_resource type="GDScript" id="G"]\nscript/source = "extends Node\n# ${MARKER}\n"\nlocal_map_file = "res://${MARKER}.map"\n` +
      node('Map', ['script = ExtResource("1_s")', 'local_map_file = "uid://abc"', 'map_settings = ExtResource("2_set")'])
    const { readBytes, openRead, ids, result } = await analyze(scene, { 'p/addons/map.gd': MARKER, 'p/fg/settings.tres': 'x' })
    expect(readBytes.mock.calls.map((c) => c[0])).toEqual([ids.get('p/s.tscn')])
    expect(openRead).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain(MARKER)
    expect(result.metadata.embeddedCodeSkipped).toBe(1)
  })
})

describe('fuzz: FuncGodot-shaped scene text', () => {
  const random = (seed: number) => () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff

  const VALUES = [
    '"uid://abc"', '"res://maps/a.map"', '""', `"C:/Users/${MARKER}/a.map"`, `"/home/${MARKER}"`, 'ExtResource("2_set")', 'ExtResource(2)', 'SubResource("x")',
    '[ExtResource("2_set")]', '{"a": "b"}', 'Object(Node)', 'null', 'true', '-1.5e9', `"res://${'q'.repeat(1500)}"`, '"res://../../x"', '"uid://"', 'Array[String]([])',
    '"res://a\\u0000b"', '"res://a%00"', '&"res://x"',
  ]
  const NOISE = ['"', '\\', '[', ']', '(', ')', '{', '}', '=', '\n', ';', 'ExtResource', '[node name="n"]', '[resource]', '[sub_resource type="GDScript" id="g"]', '\u0000']

  it('parses or refuses every case, and stores only well-formed references', async () => {
    const rnd = random(20261126)
    const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]!
    let parsed = 0
    let refused = 0
    for (let n = 0; n < 400; n++) {
      const isResource = rnd() < 0.3
      let text = isResource ? '[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n' : HEAD
      text += SETTINGS_EXT
      if (isResource) text += '[resource]\n' + Array.from({ length: 4 }, () => `${pick(DIR_KEYS)} = ${pick(VALUES)}\n`).join('')
      else {
        for (let k = 0; k < 6; k++) text += node(`n${k}`, Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => `${pick(KEYS)} = ${pick(VALUES)}`))
      }
      const mutations = n % 2 === 0 ? 0 : 1 + Math.floor(rnd() * 4)
      for (let m = 0; m < mutations; m++) {
        const at = Math.floor(rnd() * text.length)
        const kind = rnd()
        if (kind < 0.4) text = text.slice(0, at) + pick(NOISE) + text.slice(at)
        else if (kind < 0.8) text = text.slice(0, at) + text.slice(at + 1 + Math.floor(rnd() * 12))
        else text = text.slice(0, at)
      }
      const started = Date.now()
      try {
        const { meta, mapNodes } = await analyze(text)
        parsed++
        for (const m of mapNodes ?? []) {
          for (const ref of [m.localMapFile, m.globalMapFile]) if (ref !== undefined) expect(isMapFileRef(ref)).toBe(true)
          if (m.settingsPath !== undefined) expect(isResPath(m.settingsPath)).toBe(true)
        }
        const { rejected = [], ...folders } = (meta.funcGodot ?? {}) as { rejected?: string[]; baseTextureDir?: string; baseMaterialDir?: string }
        for (const dir of Object.values(folders)) expect(isResPath(dir, { directory: true })).toBe(true)
        for (const key of rejected) expect(['baseTextureDir', 'baseMaterialDir']).toContain(key)
        expect(JSON.stringify([mapNodes ?? [], meta.funcGodot ?? {}])).not.toContain(MARKER)
      } catch (e) {
        expect(e).toBeInstanceOf(EngineParseError)
        refused++
      }
      expect(Date.now() - started).toBeLessThan(2000)
    }
    expect(parsed).toBeGreaterThan(150)
    expect(refused).toBeGreaterThan(20)
  })
})

describe('the FuncGodot change costs ordinary parsing nothing', () => {
  it('a very long numeric id in a node header parses as it always did', () => {
    const doc = parseGodotText('[gd_scene format=3]\n[node name="a" instance=ExtResource(' + '0'.repeat(1100) + '1)]\n')
    expect(doc.nodes[0]!.instance).toBe('1')
  })

  it('kept map strings take about their own size, not many times it', () => {
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc') as () => void
    const used = () => {
      gc()
      gc()
      return process.memoryUsage().heapUsed
    }
    const long = 'res://' + 'a'.repeat(1000)
    const node = (i: number) => '[node name="n' + i + '" type="Node3D"]\nlocal_map_file = "' + long + '"\nglobal_map_file = "' + long + '"\n'
    const text = '[gd_scene format=3]\n' + Array.from({ length: 4000 }, (_, i) => node(i)).join('')
    const before = used()
    const doc = parseGodotText(text)
    const after = used()
    expect(doc.nodes).toHaveLength(4000)
    // 8 million characters kept; a string built one character at a time took about 25 times that.
    expect(after - before).toBeLessThan(40 * 1024 * 1024)
  }, 60_000)
})
