/**
 * What the viewers say about WAD files and the palette (docs/engines/quake.md §2.5, §2.6). Pure. WAD
 * names are untrusted: the text is for React text nodes only.
 */
import { displayText } from '@/engine/quake/text'
import type { MapWadTextures, PaletteUse, WadSheet, WadState } from '@/engine/quake/wadTextures'
import type { PreviewSource } from '@/preview/types'

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>

export interface WadNote {
  /** For tests and styling. */
  key: string
  text: string
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const names = (list: readonly string[]) => list.map(displayText).join(', ')

/** What happened to a WAD that was not read as it should be. */
const STATE: Record<Exclude<WadState, 'read' | 'not-needed'>, string> = {
  failed: 'could not be read, so none of its textures is shown.',
  changed: 'changed while it was read, so none of its textures is shown. Rescan the folder, then reload.',
  limit: 'was not read completely: a limit on reading was reached, so some of its textures may be missing.',
  time: 'was not read completely: reading took too long, so some of its textures may be missing.',
}

export function mapWadNotes(source: MapSource, report: MapWadTextures | null): WadNote[] {
  const notes: WadNote[] = []
  const say = (key: string, text: string) => notes.push({ key, text })
  if (source.missingWads.length > 0) {
    say('wads-missing', `WAD files not found: ${names(source.missingWads)}. They are looked for in the map’s folder, wads/ and textures/, there and in up to 4 folders above, in the same folder source.`)
  }
  if (source.unsearchedWads.length > 0) say('wads-unsearched', `Not searched for: ${names(source.unsearchedWads)}.`)
  if (source.wadSearchStopped) say('wads-stopped', 'The search for WAD files stopped early.')
  if (!report) return notes

  report.wads.forEach((wad) => {
    const name = displayText(wad.name)
    if (wad.state !== 'read' && wad.state !== 'not-needed') say(`wad-${wad.state}`, `${name} ${STATE[wad.state]}`)
    if (wad.duplicates > 0) {
      say('wad-duplicates', `${name} holds ${plural(wad.duplicates, 'texture')} under a name it already has, ignoring case (${names(wad.duplicateNames)}); the first of each name is used.`)
    }
    if (wad.unusable > 0) say('wad-unusable', `${plural(wad.unusable, 'texture')} in ${name} could not be decoded.`)
  })
  if (report.overBudget.length > 0) say('wads-budget', `${plural(report.overBudget.length, 'WAD texture')} did not fit the memory limit for textures.`)

  // The first WAD in list order that may hold something that nobody looked at.
  const gap = report.wads.findIndex((wad) => wad.state !== 'read' && wad.state !== 'not-needed')
  const uncertain = report.textures.some((t) => source.wads[t.wad]?.afterUnsearched || (gap >= 0 && t.wad > gap))
  if (uncertain) say('wads-order', 'An earlier WAD in the map’s list was not fully searched, so a texture shown here may not be the one a compiler would take.')
  return notes
}

/**
 * The banner over pictures drawn in placeholder colours, or null. `placeholders` says whether any
 * picture is drawn in them.
 */
export function paletteBanner(use: PaletteUse, searchStopped: boolean, where: 'map' | 'WAD', placeholders: boolean): string | null {
  if (!placeholders || (use !== 'none' && use !== 'unusable')) return null
  const how = `To see the real colours, put your game’s palette file, named palette.lmp or gfx/palette.lmp (exactly 768 bytes), in the ${where}’s folder or up to 4 folders above it, in the same folder source, rescan and reload. A palette under a folder named addons is not used. Choosing a palette in Settings is not possible yet.`
  if (use === 'unusable') return `The palette file could not be used: colours are placeholders. ${how}`
  return `No palette found: colours are placeholders. ${searchStopped ? 'The search for a palette stopped early, so reloading may find one. ' : ''}${how}`
}

export function wadSheetNotes(sheet: WadSheet): WadNote[] {
  const notes: WadNote[] = []
  const say = (key: string, text: string) => notes.push({ key, text })
  if (sheet.state !== 'read') say(`wad-${sheet.state}`, `This WAD ${STATE[sheet.state]}`)
  if (sheet.omitted > 0) say('wad-omitted', `${plural(sheet.omitted, 'more texture is', 'more textures are')} not listed: too many in one WAD.`)
  if (sheet.otherLumps > 0) say('wad-others', `${plural(sheet.otherLumps, 'other lump')} (not a texture, or compressed) are not shown.`)
  return notes
}
