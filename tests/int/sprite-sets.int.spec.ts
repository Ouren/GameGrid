/**
 * Unit tests for view-level loose image sequence and named strip/sheet grouping (src/lib/spriteSets.ts).
 */
import { describe, expect, it } from 'vitest'

import { groupSpriteSets, parseNamedStripOrSheet, parseSequenceName, type SpriteSetFile } from '@/lib/spriteSets'

const mk = (id: number, relPath: string, over: Partial<SpriteSetFile> = {}): SpriteSetFile => {
  const name = relPath.split('/').pop()!
  const ext = name.includes('.') ? name.split('.').pop()! : ''
  return { id, sourceId: 's1', relPath, name, ext, status: 'present', size: 100, mtimeMs: 1000 + id, ...over }
}

describe('parseNamedStripOrSheet', () => {
  it('recognizes named horizontal strips and explicit grid sheets', () => {
    expect(parseNamedStripOrSheet('hero_run_strip8.png')).toEqual({ label: 'hero_run', kind: 'strip', cols: 8, rows: 1, frameCount: 8 })
    expect(parseNamedStripOrSheet('coin-strip12.webp')).toEqual({ label: 'coin', kind: 'strip', cols: 12, rows: 1, frameCount: 12 })
    expect(parseNamedStripOrSheet('slime_4x2_sheet.png')).toEqual({ label: 'slime', kind: 'sheet', cols: 4, rows: 2, frameCount: 8 })
    expect(parseNamedStripOrSheet('boss_spritesheet_6x2.png')).toEqual({ label: 'boss', kind: 'sheet', cols: 6, rows: 2, frameCount: 12 })
    expect(parseNamedStripOrSheet('walk_grid_8x1.png')).toEqual({ label: 'walk', kind: 'sheet', cols: 8, rows: 1, frameCount: 8 })
  })

  it('never misclassifies pixel resolutions, single frames, GUIDs, or non-images', () => {
    for (const bad of ['wall_512x512.png', 'tile_16x16.png', 'hero_strip1.png', 'hero_strip999.png', 'audio_strip8.wav', '80d217b7-1e72-4635-9a5a-79596bb5ab02.png']) {
      expect(parseNamedStripOrSheet(bad), bad).toBeNull()
    }
  })
})

describe('parseSequenceName', () => {
  it('parses common frame sequence naming patterns', () => {
    expect(parseSequenceName('hero_run_01.png')).toEqual({ base: 'hero_run', sep: '_', index: 1, ext: 'png' })
    expect(parseSequenceName('hero_run-10.png')).toEqual({ base: 'hero_run', sep: '-', index: 10, ext: 'png' })
    expect(parseSequenceName('walk03.webp')).toEqual({ base: 'walk', sep: '', index: 3, ext: 'webp' })
    expect(parseSequenceName('idle.0004.png')).toEqual({ base: 'idle', sep: '.', index: 4, ext: 'png' })
  })

  it('rejects GUIDs, version suffixes, scale suffixes, pixel sizes, and non-images', () => {
    for (const bad of [
      '80d217b7-1e72-4635-9a5a-79596bb5ab02.png',
      'hero_v1.png',
      'hero-v2.png',
      'icon@2x.png',
      'tile_16x16.png',
      '0001.png',
      'hero_run_strip8.png',
      'sfx_01.wav',
    ]) {
      expect(parseSequenceName(bad), bad).toBeNull()
    }
  })
})

describe('groupSpriteSets', () => {
  it('collapses a numbered sequence in one folder into one numerically ordered set and expands inline on demand', () => {
    const input = [
      mk(1, 'art/bg.png', { size: 500 }),
      mk(2, 'art/hero_run_10.png', { size: 100, mtimeMs: 5000 }),
      mk(3, 'art/hero_run_02.png', { size: 120, mtimeMs: 3000 }),
      mk(4, 'art/hero_run_01.png', { size: 110, mtimeMs: 2000 }),
      mk(5, 'other/hero_run_01.png', { size: 90 }),
      mk(6, 'art/coin_strip8.png', { size: 250 }),
    ]

    const collapsed = groupSpriteSets(input)
    expect(collapsed.collapsedCount).toBe(2)
    expect(collapsed.rows.map((r) => [r.id, r.spriteSet?.label ?? r.name, r.spriteSet?.frameCount ?? null])).toEqual([
      [1, 'bg.png', null],
      [4, 'hero_run', 3],
      [5, 'hero_run_01.png', null], // different folder: single image stays ungrouped
      [6, 'coin', 8],
    ])

    const seqRow = collapsed.rows[1]!
    expect(seqRow.spriteSet).toMatchObject({ kind: 'sequence', label: 'hero_run', frameCount: 3, memberIds: [4, 3, 2] })
    expect(seqRow.size).toBe(330)
    expect(seqRow.mtimeMs).toBe(5000)

    const sheetRow = collapsed.rows[3]!
    expect(sheetRow.spriteSet).toMatchObject({ kind: 'strip', label: 'coin', frameCount: 8, memberIds: [6], grid: { cols: 8, rows: 1 } })

    const expanded = groupSpriteSets(input, { expanded: new Set([seqRow.spriteSet!.key]) })
    expect(expanded.collapsedCount).toBe(0)
    expect(expanded.rows.map((r) => [r.id, Boolean(r.spriteSet), Boolean(r.spriteSetChildOf)])).toEqual([
      [1, false, false],
      [4, true, false], // parent header row
      [4, false, true], // frame 01
      [3, false, true], // frame 02
      [2, false, true], // frame 10
      [5, false, false],
      [6, true, false],
    ])
  })

  it('keeps sources, separators, extensions, missing files, and versioned files separate', () => {
    const input = [
      mk(1, 'art/hero_v1.png'),
      mk(2, 'art/hero_v2.png'),
      mk(3, 'art/walk-1.png', { sourceId: 's1' }),
      mk(4, 'art/walk-2.png', { sourceId: 's2' }),
      mk(5, 'art/jump_1.png'),
      mk(6, 'art/jump_2.png', { status: 'missing' }),
      mk(7, 'sprites/s_a/80d217b7-1e72-4635-9a5a-79596bb5ab02.png'),
      mk(8, 'sprites/s_a/80d217b7-1e72-4635-9a5a-79596bb5ab03.png'),
    ]
    const res = groupSpriteSets(input)
    expect(res.collapsedCount).toBe(0)
    expect(res.rows.every((r) => r.spriteSet === undefined)).toBe(true)
  })
})
