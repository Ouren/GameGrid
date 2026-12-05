/**
 * Unit tests for delegated GameMaker thumbnail resolution (sprite -> first frame, font -> atlas,
 * tileset -> sprite first frame, object -> direct or inherited parent sprite first frame, cycle-safe).
 */
import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { resolveGameMakerThumbnailTarget } from '@/runtime/gmThumbnail'

interface M {
  fileRecordId: string
  analyzer: string
  data: Record<string, unknown> | null
  error?: string | null
}
interface R {
  sourceFileId: string
  analyzer: string
  kind: string
  targetFileId?: string | null
}

function fake(meta: M[], refs: R[] = []): Payload {
  const matchClause = (row: Record<string, unknown>, c: Record<string, Record<string, unknown>>): boolean => {
    for (const [field, cond] of Object.entries(c)) {
      const val = row[field]
      if ('equals' in cond && String(val) !== String(cond.equals)) return false
      if ('exists' in cond && cond.exists === true && (val === null || val === undefined || val === '')) return false
    }
    return true
  }
  return {
    async find(args: { collection: string; where: Record<string, unknown> }) {
      const clauses = (args.where.and as Record<string, Record<string, unknown>>[] | undefined) ?? [args.where as Record<string, Record<string, unknown>>]
      const list = args.collection === 'file-metadata' ? (meta as unknown as Record<string, unknown>[]) : (refs as unknown as Record<string, unknown>[])
      return { docs: list.filter((row) => clauses.every((c) => matchClause(row, c))) }
    },
  } as unknown as Payload
}

describe('resolveGameMakerThumbnailTarget', () => {
  it('resolves sprite, font, tileset, and inherited object thumbnail targets safely', async () => {
    const p = fake(
      [
        { fileRecordId: '1', analyzer: 'gamemaker', data: { resourceType: 'sprite', frameFiles: [{ fileRecordId: null }, { fileRecordId: 101 }] } },
        { fileRecordId: '2', analyzer: 'gamemaker', data: { resourceType: 'font', atlasFileRecordId: 102 } },
        { fileRecordId: '3', analyzer: 'gamemaker', data: { resourceType: 'tileset' } },
        { fileRecordId: '4', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '5', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '6', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '7', analyzer: 'gamemaker', data: { resourceType: 'sound' } },
      ],
      [
        { sourceFileId: '3', analyzer: 'gamemaker', kind: 'tileset-sprite', targetFileId: '1' },
        { sourceFileId: '4', analyzer: 'gamemaker', kind: 'parent-object', targetFileId: '5' },
        { sourceFileId: '5', analyzer: 'gamemaker', kind: 'sprite', targetFileId: '1' },
        { sourceFileId: '6', analyzer: 'gamemaker', kind: 'parent-object', targetFileId: '6' }, // self-cycle
      ],
    )
    expect(await resolveGameMakerThumbnailTarget(p, 1)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 2)).toBe(102)
    expect(await resolveGameMakerThumbnailTarget(p, 3)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 4)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 6)).toBeNull()
    expect(await resolveGameMakerThumbnailTarget(p, 7)).toBeNull()
    expect(await resolveGameMakerThumbnailTarget(p, 999)).toBeNull()
  })
})
