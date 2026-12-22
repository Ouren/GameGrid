/**
 * Pure, zero-`sharp`, zero-Payload thumbnail cache key and visual-resource helpers.
 * Safe to import from any layer (`analysis`, `model`, `runtime`, `preview`, `lib`).
 */

export const THUMBNAIL_SIZE = 256

const SHA256_CHECKSUM_RE = /^sha256:([0-9a-f]{64})$/

/** Extracts the 64-char lowercase SHA-256 hex digest from a `sha256:<hex>` checksum, or null. */
export function sha256HexOf(checksum: string | null | undefined): string | null {
  if (!checksum) return null
  const m = SHA256_CHECKSUM_RE.exec(checksum)
  return m ? m[1]! : null
}

/** Canonical CacheStore key for a file's 256px WebP thumbnail (`thumbnails/<sha256>-256.webp`). */
export function thumbnailKeyFor(checksum: string | null | undefined): string | null {
  const hex = sha256HexOf(checksum)
  return hex ? `thumbnails/${hex}-${THUMBNAIL_SIZE}.webp` : null
}

/** Canonical CacheStore key using `fallbackId` only when the checksum has no SHA-256 hex digest. */
export function thumbnailKeyOrId(checksum: string | null | undefined, fallbackId: string | number): string {
  return `thumbnails/${sha256HexOf(checksum) || String(fallbackId)}-${THUMBNAIL_SIZE}.webp`
}

/** GameMaker `.yy` resource types that can produce a real 256px thumbnail. */
export const GM_THUMBNAIL_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'sprite',
  'font',
  'tileset',
  'object',
  'room',
])

/** True when a GameMaker `gamemaker.resourceType` value represents a visual thumbnail-capable asset. */
export function isVisualGmResourceType(resourceType: unknown): boolean {
  return typeof resourceType === 'string' && GM_THUMBNAIL_RESOURCE_TYPES.has(resourceType)
}
