/**
 * Resolves the underlying image file record ID whose cached 256px WebP thumbnail represents a
 * GameMaker .yy resource (sprite -> first resolved frame PNG, font -> atlas PNG, tileset/object ->
 * referenced sprite's first frame PNG, walking parent objects safely up to MAX_PARENT_HOPS).
 *
 * Delegating rather than duplicating keeps cache usage minimal and automatically reflects edits to
 * frame PNGs without waiting for the .yy checksum to change.
 */
import type { Payload } from 'payload'

const MAX_PARENT_HOPS = 8

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const validId = (v: unknown): string | number | null => (typeof v === 'string' && v.length > 0 ? v : typeof v === 'number' && Number.isFinite(v) ? v : null)

async function gmMetaOf(payload: Payload, fileId: string | number): Promise<Record<string, unknown> | null> {
  const res = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(fileId) } }, { analyzer: { equals: 'gamemaker' } }] },
    select: { data: true, error: true },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  const row = res.docs[0] as unknown as { data?: unknown; error?: string | null } | undefined
  if (!row || row.error || !isObj(row.data)) return null
  return row.data
}

async function firstResolvedRefTarget(payload: Payload, sourceFileId: string | number, kind: string): Promise<string | null> {
  const res = await payload.find({
    collection: 'file-references',
    where: {
      and: [
        { sourceFileId: { equals: String(sourceFileId) } },
        { analyzer: { equals: 'gamemaker' } },
        { kind: { equals: kind } },
        { targetFileId: { exists: true } },
      ],
    },
    select: { targetFileId: true },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  const row = res.docs[0] as unknown as { targetFileId?: string | null } | undefined
  return typeof row?.targetFileId === 'string' && row.targetFileId.length > 0 ? row.targetFileId : null
}

function firstFrameIdFromSpriteMeta(meta: Record<string, unknown>): string | number | null {
  if (!Array.isArray(meta.frameFiles)) return null
  for (const entry of meta.frameFiles) {
    if (!isObj(entry)) continue
    const id = validId(entry.fileRecordId)
    if (id !== null) return id
  }
  return null
}

async function firstFrameOfSpriteFile(payload: Payload, spriteFileId: string): Promise<string | number | null> {
  const meta = await gmMetaOf(payload, spriteFileId)
  if (!meta || meta.resourceType !== 'sprite') return null
  return firstFrameIdFromSpriteMeta(meta)
}

/**
 * Returns the fileRecordId of the image file whose thumbnail should be served for a GameMaker `.yy`
 * file, or null when no visual thumbnail target exists.
 */
export async function resolveGameMakerThumbnailTarget(payload: Payload, fileId: string | number): Promise<string | number | null> {
  const meta = await gmMetaOf(payload, fileId)
  if (!meta || typeof meta.resourceType !== 'string') return null

  switch (meta.resourceType) {
    case 'sprite':
      return firstFrameIdFromSpriteMeta(meta)
    case 'font':
      return validId(meta.atlasFileRecordId)
    case 'tileset': {
      const spriteFileId = await firstResolvedRefTarget(payload, fileId, 'tileset-sprite')
      return spriteFileId ? firstFrameOfSpriteFile(payload, spriteFileId) : null
    }
    case 'object': {
      let cur = String(fileId)
      const visited = new Set<string>([cur])
      for (let hop = 0; hop <= MAX_PARENT_HOPS; hop++) {
        const spriteFileId = await firstResolvedRefTarget(payload, cur, 'sprite')
        if (spriteFileId) {
          const frameId = await firstFrameOfSpriteFile(payload, spriteFileId)
          if (frameId !== null) return frameId
        }
        const parentFileId = await firstResolvedRefTarget(payload, cur, 'parent-object')
        if (!parentFileId || visited.has(parentFileId)) break
        visited.add(parentFileId)
        cur = parentFileId
      }
      return null
    }
    default:
      return null
  }
}
