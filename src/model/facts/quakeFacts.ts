/**
 * Facts Block formatter for Quake maps and WADs (`quake-map`, `quake-wad`).
 * Pure module using shared `sanitize.ts` helpers.
 */
import { cleanFactString, factCount, formatFactNum, isRawRecord, type RawRecord } from './sanitize'

export interface QuakeFacts {
  title: 'Quake map' | 'Quake texture file (WAD)'
  rows: { label: string; value: string }[]
  notes: string[]
  warnings: string[]
}

const FORMATS = new Map([
  ['standard', 'Standard'],
  ['valve220', 'Valve 220'],
  ['mixed', 'Mixed (Standard and Valve 220)'],
  ['none', 'No brush faces'],
])

const VARIANTS = new Map([
  ['quake2', 'Quake 2'],
  ['quake3', 'Quake 3'],
  ['hexen2', 'Hexen II'],
])

const DROPPED = new Map([
  ['non-finite', 'with unusable numbers'],
  ['collinear', 'with face points in a straight line'],
  ['out-of-bounds', 'outside the allowed space'],
  ['open', 'not closed'],
  ['too-few-faces', 'with too few faces'],
  ['too-many-faces', 'with too many faces'],
  ['empty', 'with no faces'],
])

const WARNINGS = new Map([
  ['brush-too-many-faces', 'Brushes with too many faces, left out'],
  ['brush-empty', 'Empty brushes, left out'],
  ['duplicate-key', 'Entity keys given twice'],
  ['texture-names-truncated', 'Too many texture names to keep them all'],
  ['quark-texture-positioning', 'QuArK texture positioning, so texture placement would be wrong'],
  ['unterminated-quote-recovered', 'Unfinished quotes, closed at the end of the line'],
  ['brush-primitives-skipped', 'Quake 3 brush primitives, skipped'],
  ['bad-texturing-faces', 'Faces with unusable texture numbers'],
])

const UNSUPPORTED = new Map([
  ['compression', 'compressed'],
  ['out-of-bounds', 'pointing outside the file'],
  ['short', 'cut short'],
  ['bad-size', 'with an unusable size'],
  ['too-large', 'too large'],
  ['mip-out-of-bounds', 'with picture data outside its entry'],
])

const list = (v: unknown): RawRecord[] => (Array.isArray(v) ? v.filter(isRawRecord) : [])

const reasons = (v: unknown, known: Map<string, string>) =>
  list(v)
    .flatMap((r) => {
      const n = factCount(r.count)
      return n ? [`${formatFactNum(n)} ${known.get(String(r.reason)) ?? 'for another reason'}`] : []
    })
    .join(', ')

function entityRow(all: number, point: number | null, brush: number | null): QuakeFacts['rows'][number] {
  if (point === null || brush === null) return { label: 'Entities in the file', value: formatFactNum(all) }
  const shown = point + brush
  return { label: 'Entities', value: `${formatFactNum(shown)} ${shown === 1 ? 'entity' : 'entities'}, not counting the world, layers and groups` }
}

function mapFacts(d: RawRecord): QuakeFacts | null {
  const title = 'Quake map'
  const only = (note: string): QuakeFacts => ({ title, rows: [], warnings: [], notes: [note] })
  if (d.tooLarge === true) return only('This map is over 64 MB, so GameGrid did not read it.')
  if (d.tooComplex === true) {
    return only(
      'This map was too complex to read within GameGrid’s time and memory limits. It is tried again when the file changes, or after a GameGrid update to its map reader.',
    )
  }
  const format = FORMATS.get(String(d.format))
  const entities = factCount(d.entities)
  const brushes = factCount(d.brushes)
  const faces = factCount(d.faces)
  if (!format || entities === null || brushes === null || faces === null) return null

  const variant = VARIANTS.get(String(d.variant))
  const dropped = factCount(d.invalidBrushes) ?? 0
  const why = reasons(d.droppedBrushes, DROPPED)
  const patches = factCount(d.patches) ?? 0
  const rows = [
    { label: 'Format', value: variant ? `${format}, ${variant} variant` : format },
    entityRow(entities, factCount(d.pointEntities), factCount(d.brushEntities)),
    { label: 'Brushes', value: formatFactNum(brushes) },
    { label: 'Faces', value: formatFactNum(faces) },
    ...(patches ? [{ label: 'Patches', value: formatFactNum(patches) }] : []),
    { label: 'Dropped brushes', value: dropped ? `${formatFactNum(dropped)}${why ? `: ${why}` : ''}` : 'None' },
  ]

  const notes: string[] = []
  const approximate = factCount(d.approximateUvFaces) ?? 0
  if (approximate) notes.push(`Texture placement (UVs) is approximate on faces that use the Standard format: ${formatFactNum(approximate)} here.`)
  if (d.boundsPartial === true) notes.push('The shapes were only partly built, so later brushes were not checked.')
  if (d.truncated === true) notes.push('Some long lists or text were shortened.')

  const warnings = list(d.warnings).flatMap((w) => {
    const times = factCount(w.count)
    if (!times) return []
    const lines = (Array.isArray(w.lines) ? w.lines : []).map(factCount).filter((n): n is number => n !== null)
    const shown = lines.slice(0, 5)
    const where = shown.length ? ` (${shown.length === 1 ? 'line' : 'lines'} ${shown.join(', ')}${times > shown.length ? ' and more' : ''})` : ''
    return [`${WARNINGS.get(cleanFactString(w.kind)) ?? 'Another problem'}: ${formatFactNum(times)}${where}`]
  })
  return { title, rows, notes, warnings }
}

function wadFacts(d: RawRecord): QuakeFacts | null {
  const flavour = d.flavour === 'WAD2' || d.flavour === 'WAD3' ? d.flavour : null
  const lumps = factCount(d.entries)
  if (!flavour || lumps === null || !Array.isArray(d.textures)) return null
  const rows = [
    { label: 'Type', value: flavour },
    { label: 'Lumps', value: formatFactNum(lumps) },
    { label: 'Textures', value: d.texturesTruncated === true ? `at least ${formatFactNum(d.textures.length)}` : formatFactNum(d.textures.length) },
  ]
  const notes = d.truncated === true ? ['This file was only partly listed.'] : []
  const left = reasons(d.unsupported, UNSUPPORTED)
  return { title: 'Quake texture file (WAD)', rows, notes, warnings: left ? [`Lumps GameGrid could not read: ${left}`] : [] }
}

/** The card for one analyzer's stored result, or null to show it as data. */
export function quakeFacts(analyzer: string, data: unknown): QuakeFacts | null {
  if (!isRawRecord(data) || data.kind !== analyzer) return null
  if (analyzer === 'quake-map') return mapFacts(data)
  if (analyzer === 'quake-wad') return wadFacts(data)
  return null
}
