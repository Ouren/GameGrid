import { describe, expect, it } from 'vitest'

import { quakeFacts } from '@/components/app/quakeFactsView'
import { levelFacts } from '@/components/preview/quake/levelFacts'
import { analyzeQuakeMap } from '@/engine/quake/analyze'
import { buildViewerScene } from '@/engine/quake/viewerScene'

import { galleryMap } from '../helpers/fixturesQuakeRoom'

const bytes = (text: string) => new TextEncoder().encode(text)
const value = (facts: ReturnType<typeof quakeFacts>, label: string) => facts?.rows.find((r) => r.label === label)?.value

// A cube in the Standard format, and an empty brush.
const FACES = [
  '( 0 0 0 ) ( 0 1 0 ) ( 0 0 1 )',
  '( 0 0 0 ) ( 0 0 1 ) ( 1 0 0 )',
  '( 0 0 0 ) ( 1 0 0 ) ( 0 1 0 )',
  '( 64 64 64 ) ( 64 65 64 ) ( 65 64 64 )',
  '( 64 64 64 ) ( 65 64 64 ) ( 64 64 65 )',
  '( 64 64 64 ) ( 64 64 65 ) ( 64 65 64 )',
]
const CUBE = ['{', '"classname" "worldspawn"', '{', ...FACES.map((f) => `${f} stone 0 0 0 1 1`), '}', '{', '}', '}', ''].join('\n')

describe('Quake facts card', () => {
  it('words what the real map analyzer stores', () => {
    const facts = quakeFacts('quake-map', analyzeQuakeMap(bytes(CUBE)).metadata)
    expect(facts?.title).toBe('Quake map')
    expect(value(facts, 'Format')).toBe('Standard')
    // The map holds its world only, which "About this level" does not count.
    expect(value(facts, 'Entities')).toBe('0 entities, not counting the world, layers and groups')
    expect(value(facts, 'Brushes')).toBe('1')
    expect(value(facts, 'Faces')).toBe('6')
    expect(value(facts, 'Dropped brushes')).toBe('1: 1 with no faces')
    expect(facts?.notes.join(' ')).toContain('approximate on faces that use the Standard format: 6 here')
    expect(facts?.warnings.join(' ')).toMatch(/Empty brushes, left out: 1 \(line \d+\)/)
  })

  it('counts entities as the viewer’s "About this level" does, layers and the world left out', () => {
    const { metadata } = analyzeQuakeMap(bytes(galleryMap()))
    const scene = buildViewerScene(bytes(galleryMap()), [])
    const panel = levelFacts(scene, 'gallery.map').entities
    // The file holds more than the panel counts: the world and a layer.
    expect((metadata as { entities: number }).entities).toBeGreaterThan(panel)
    expect(value(quakeFacts('quake-map', metadata), 'Entities')).toBe(`${panel} entities, not counting the world, layers and groups`)
  })

  it('says it counts the whole file when a stored result has only that number', () => {
    const { metadata } = analyzeQuakeMap(bytes(CUBE))
    const facts = quakeFacts('quake-map', { ...metadata, pointEntities: undefined, brushEntities: undefined })
    expect(value(facts, 'Entities in the file')).toBe('1')
    expect(value(facts, 'Entities')).toBeUndefined()
  })

  it('explains the two rows that hold nothing else', () => {
    for (const key of ['tooComplex', 'tooLarge']) {
      const facts = quakeFacts('quake-map', { kind: 'quake-map', [key]: true })
      expect(facts?.rows).toEqual([])
      expect(facts?.notes).toHaveLength(1)
    }
    expect(quakeFacts('quake-map', { kind: 'quake-map', tooLarge: true })?.notes[0]).toContain('64 MB')
  })

  it('shows a WAD’s type, lumps and textures, and says when the list is partial', () => {
    const data = { kind: 'quake-wad', flavour: 'WAD2', entries: 1200, textures: [{ name: 'a' }, { name: 'b' }], texturesTruncated: true, truncated: true, unsupported: [{ reason: 'compression', count: 3 }] }
    const facts = quakeFacts('quake-wad', data)
    expect(facts?.rows).toEqual([
      { label: 'Type', value: 'WAD2' },
      { label: 'Lumps', value: '1,200' },
      { label: 'Textures', value: 'at least 2' },
    ])
    expect(facts?.notes).toEqual(['This file was only partly listed.'])
    expect(facts?.warnings).toEqual(['Lumps GameGrid could not read: 3 compressed'])
  })

  it('leaves anything it does not recognise to be shown as data', () => {
    for (const [analyzer, data] of [
      ['quake-map', null],
      ['quake-map', { kind: 'quake-map' }],
      ['quake-map', { kind: 'quake-wad', flavour: 'WAD2', entries: 1, textures: [] }],
      ['quake-wad', { kind: 'quake-wad', flavour: 'PWAD', entries: 1, textures: [] }],
      ['model', { kind: 'model' }],
    ] as const) {
      expect(quakeFacts(analyzer, data)).toBeNull()
    }
  })

  it('never prints unknown reasons or warning kinds from the stored data', () => {
    const facts = quakeFacts('quake-map', { kind: 'quake-map', format: 'valve220', entities: 1, brushes: 0, faces: 0, invalidBrushes: 2, droppedBrushes: [{ reason: '__proto__', count: 2 }], warnings: [{ kind: 'constructor', count: 1, lines: ['x'] }] })
    expect(value(facts, 'Dropped brushes')).toBe('2: 2 for another reason')
    expect(facts?.warnings).toEqual(['Another problem: 1'])
  })
})
