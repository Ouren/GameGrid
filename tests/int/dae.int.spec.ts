/**
 * COLLADA (.dae): our XML scanner (src/engine/mesh/dae.ts), the analyzer and its image lookups, the
 * preview source and the image URI policy. Byte-built fixtures only.
 */
import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { daeAnalyzer, daeImageCandidates } from '@/analysis/dae'
import type { FileDoc } from '@/analysis'
import { MeshParseError, scanDae } from '@/engine/mesh'
import { getPreviewSource } from '@/preview'
import { isPosterable } from '@/preview/poster'
import { mapDaeUri } from '@/preview/uri'

const enc = (t: string) => new TextEncoder().encode(t)

const DOC = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE COLLADA [ <!ENTITY boom "&boom;&boom;"> ]>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset>
    <contributor><authoring_tool>Blender 4.2 &amp; friends</authoring_tool></contributor>
    <unit name="centimeter" meter="0.01"/>
    <up_axis>Z_UP</up_axis>
  </asset>
  <!-- <geometry> in a comment does not count -->
  <library_images>
    <image id="img0"><init_from>file:///C:/Users/artist/tex%20a.png</init_from></image>
    <image id="img1"><init_from>maps/b.tga</init_from></image>
    <image id="img2"><init_from>gone.png</init_from></image>
  </library_images>
  <library_effects>
    <effect id="fx0"><profile_COMMON><newparam sid="s"><surface type="2D"><init_from>img0</init_from></surface></newparam></profile_COMMON></effect>
  </library_effects>
  <library_materials>
    <material id="m0" name="Skin"/>
    <material id="m1"/>
  </library_materials>
  <library_geometries>
    <geometry id="g0">
      <mesh>
        <source id="g0-pos">
          <float_array id="g0-pos-array" count="12">0 0 0  4 0 0  0 2 0  -1 5 3</float_array>
          <technique_common><accessor source="#g0-pos-array" count="4" stride="3"/></technique_common>
        </source>
        <vertices id="g0-v"><input semantic="POSITION" source="#g0-pos"/></vertices>
        <triangles count="1000"><input semantic="VERTEX" source="#g0-v" offset="0"/><p>0 1 2</p></triangles>
        <polylist count="2"><input semantic="VERTEX" source="#g0-v" offset="0"/><vcount>4 3</vcount><p>0 1 2 3 0 1 2</p></polylist>
        <polygons count="1"><input semantic="VERTEX" source="#g0-v" offset="0"/><input semantic="NORMAL" source="#n" offset="1"/><p>0 0 1 0 2 0 3 0 1 0</p></polygons>
        <lines count="1"><input semantic="VERTEX" source="#g0-v" offset="0"/><p>0 1</p></lines>
      </mesh>
    </geometry>
  </library_geometries>
  <library_controllers>
    <controller id="c0"><skin source="#g0"/></controller>
    <controller id="c1"><morph source="#g0"><source id="targets"><IDREF_array id="t-array" count="2">g1 g2</IDREF_array></source><targets><input semantic="MORPH_TARGET" source="#targets"/></targets></morph></controller>
  </library_controllers>
  <library_animations>
    <animation id="a0"><animation id="a0-sub"><channel source="#s" target="j0/transform"/></animation></animation>
  </library_animations>
  <library_animation_clips><animation_clip id="clip0" name="Walk"/></library_animation_clips>
  <library_visual_scenes>
    <visual_scene id="s0">
      <node id="root"><node id="j0" type="JOINT"><node id="j1" type="JOINT"/></node></node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#s0"/></scene>
</COLLADA>`

describe('scanDae', () => {
  it('counts geometry, materials, rigging and animation, and reads the asset facts', () => {
    const s = scanDae(enc(DOC))
    expect(s).toMatchObject({
      version: '1.4.1',
      authoringTool: 'Blender 4.2 & friends',
      upAxis: 'Z_UP',
      unit: { meter: 0.01, name: 'centimeter' },
      geometries: 1,
      meshes: 1,
      primitives: 4,
      vertices: 4,
      materials: 2,
      materialNames: ['Skin', 'm1'],
      effects: 1,
      controllers: 2,
      skins: 1,
      morphs: 1,
      morphTargets: 2,
      joints: 2,
      nodes: 3,
      animations: 1,
      channels: 1,
      clips: ['Walk'],
    })
    // triangles: 1 (the declared 1000 is cut to the indices there are) + polylist (2 + 1) + polygon (5 - 2) = 7
    expect(s.triangles).toBe(7)
    expect(s.bounds).toEqual({ min: [-1, 0, 0], max: [4, 5, 3] })
  })

  it('lists image references as written, not the effect surfaces that name them', () => {
    expect(scanDae(enc(DOC)).images).toEqual(['file:///C:/Users/artist/tex%20a.png', 'maps/b.tga', 'gone.png'])
  })

  it('reads COLLADA 1.5 image refs, CDATA, and stride-4 accessors', () => {
    const doc = `<COLLADA version="1.5.0"><library_images><image id="i"><init_from><ref>t/c.png</ref></init_from></image>
      <image id="e"><init_from><hex format="PNG">00</hex></init_from></image></library_images>
      <library_geometries><geometry><mesh><source id="p"><float_array id="pa" count="8">1 2 3 9 -1 -2 -3 9</float_array>
      <technique_common><accessor source="#pa" count="2" stride="4"/></technique_common></source>
      <vertices id="v"><input semantic="POSITION" source="#p"/></vertices><![CDATA[ <triangles count="5"> ]]></mesh></geometry></library_geometries></COLLADA>`
    const s = scanDae(enc(doc))
    expect(s.version).toBe('1.5.0')
    expect(s.images).toEqual(['t/c.png'])
    expect(s.embeddedImages).toBe(1)
    expect(s.vertices).toBe(2)
    expect(s.triangles).toBe(0)
    expect(s.bounds).toEqual({ min: [-1, -2, -3], max: [1, 2, 3] })
  })

  it('never counts more positions than the array holds', () => {
    const doc = `<COLLADA><library_geometries><geometry><mesh><source id="p"><float_array id="pa" count="999">0 0 0 1 1</float_array>
      <technique_common><accessor source="#pa" count="333" stride="3"/></technique_common></source>
      <vertices id="v"><input semantic="POSITION" source="#p"/></vertices></mesh></geometry></library_geometries></COLLADA>`
    const s = scanDae(enc(doc))
    expect(s.vertices).toBe(1)
    expect(s.bounds).toEqual({ min: [0, 0, 0], max: [0, 0, 0] })
  })

  it('refuses documents that are not COLLADA, or broken', () => {
    expect(() => scanDae(enc('<?xml version="1.0"?><svg/>'))).toThrow(MeshParseError)
    expect(() => scanDae(enc(''))).toThrow(MeshParseError)
    expect(() => scanDae(enc('<COLLADA><asset'))).toThrow(/not closed/)
    expect(() => scanDae(enc('<COLLADA>' + '<node>'.repeat(300)))).toThrow(/nested too deeply/)
  })

  it('reads UTF-16 files with a byte order mark', () => {
    const text = '<COLLADA version="1.4.1"><library_materials><material id="m"/></library_materials></COLLADA>'
    const bytes = new Uint8Array(2 + text.length * 2)
    bytes[0] = 0xff
    bytes[1] = 0xfe
    for (let i = 0; i < text.length; i++) bytes[2 + i * 2] = text.charCodeAt(i)
    expect(scanDae(bytes).materials).toBe(1)
  })
})

describe('daeImageCandidates', () => {
  it('looks up absolute and file: paths by base name only, and relative ones as written first', () => {
    const abs = daeImageCandidates('file:///C:/Users/artist/tex%20a.png')
    expect(abs.asWritten).toBe(false)
    expect(abs.candidates[0]).toBe('tex a.png')
    expect(abs.candidates.every((c) => !c.includes('Users'))).toBe(true)
    expect(daeImageCandidates('D:\\art\\x.tga').candidates[0]).toBe('x.tga')
    const rel = daeImageCandidates('./maps/b.tga')
    expect(rel).toMatchObject({ asWritten: true })
    expect(rel.candidates.slice(0, 2)).toEqual(['maps/b.tga', 'b.tga'])
    expect(daeImageCandidates('http://example.com/a.png').candidates).toEqual([])
    expect(daeImageCandidates('data:image/png;base64,AAAA').candidates).toEqual([])
  })
})

/** In-memory FileAccess: files keyed by root-relative path; siblings resolve against the model's folder. */
function fakeAccess(files: Record<string, Uint8Array>, self: string) {
  const dir = self.includes('/') ? self.slice(0, self.lastIndexOf('/')) : ''
  const resolve = (ref: string) => {
    const out: string[] = dir ? dir.split('/') : []
    for (const seg of ref.split('/')) {
      if (seg === '..') {
        if (!out.length) return null
        out.pop()
      } else if (seg && seg !== '.') out.push(seg)
    }
    const key = out.join('/')
    return Object.hasOwn(files, key) && key !== self ? { id: key } : null
  }
  return {
    async readBytes(id: string | number) {
      return files[String(id)]
    },
    async resolveSiblings(_id: string | number, refs: string[]) {
      return refs.map(resolve)
    },
  } as never
}

describe('daeAnalyzer', () => {
  it('accepts .dae only', () => {
    expect(daeAnalyzer.accepts({ ext: 'dae' } as FileDoc)).toBe(true)
    expect(daeAnalyzer.accepts({ ext: '.DAE' } as FileDoc)).toBe(true)
    expect(daeAnalyzer.accepts({ ext: 'xml' } as FileDoc)).toBe(false)
  })

  it('stores facts and tags, and resolves images beside the model', async () => {
    const files = { 'models/hero.dae': enc(DOC), 'models/textures/tex a.png': enc('x'), 'models/maps/b.tga': enc('x') }
    const r = await daeAnalyzer.analyze({ file: { id: 'models/hero.dae', ext: 'dae' } as unknown as FileDoc, access: fakeAccess(files, 'models/hero.dae') })
    expect(r.tags.sort()).toEqual(['animated', 'collada', 'missing-textures', 'morph-targets', 'skinned', 'textured'])
    expect(r.metadata).toMatchObject({ version: '1.4.1', upAxis: 'Z_UP', unitMeter: 0.01, triangles: 7, vertices: 4, joints: 2, animationNames: ['Walk'] })
    expect(r.metadata.textures).toEqual([
      { ref: 'file:///C:/Users/artist/tex%20a.png', fileRecordId: 'models/textures/tex a.png', viaBasename: true },
      { ref: 'maps/b.tga', fileRecordId: 'models/maps/b.tga' },
      { ref: 'gone.png', fileRecordId: null },
    ])
  })

  it('fails on a file that is not COLLADA', async () => {
    const files = { 'a.dae': enc('<html></html>') }
    await expect(daeAnalyzer.analyze({ file: { id: 'a.dae', ext: 'dae' } as unknown as FileDoc, access: fakeAccess(files, 'a.dae') })).rejects.toThrow(MeshParseError)
  })
})

describe('DAE preview', () => {
  const payload = (size: number, status = 'present', cls = 'asset'): Payload =>
    ({
      async find(args: { collection: string }) {
        return args.collection === 'files' ? { docs: [{ id: 7, name: 'a.dae', ext: 'dae', class: cls, status, size }] } : { docs: [] }
      },
    }) as unknown as Payload

  it('gives a dae model source with the sibling route, and none when too large', async () => {
    expect(await getPreviewSource(payload(10), 7)).toEqual({ kind: 'dae', url: '/files/7/raw', resolveBase: '/files/7/sibling?ref=', fileRecordId: 7 })
    expect((await getPreviewSource(payload(129 * 1024 * 1024), 7)).kind).toBe('none')
    expect(isPosterable({ kind: 'dae', url: '', resolveBase: 'x', fileRecordId: 1 })).toBe(true)
  })

  it('maps file: image URIs to their base name beside the model and blocks other schemes', () => {
    const base = '/files/7/sibling?ref='
    expect(mapDaeUri('file:///C:/Users/artist/tex%20a.png', base, '/files/7/raw')).toBe(base + encodeURIComponent('tex a.png'))
    expect(mapDaeUri('file:///home/me/a.tga', base, '/files/7/raw')).toBe(base + 'a.tga')
    expect(mapDaeUri('maps/b.png', base, '/files/7/raw')).toBe(base + encodeURIComponent('maps/b.png'))
    expect(mapDaeUri('http://example.com/a.png', base, '/files/7/raw')).toBeNull()
    expect(mapDaeUri('file:///C:/x/a.png', '', '/files/7/raw')).toBeNull()
  })
})
