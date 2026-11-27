/**
 * What the viewers say about WAD files and the palette (docs/engines/quake.md §2.5, §2.6). Pure. WAD
 * names are untrusted: the text is for React text nodes only.
 */
import { displayText } from '@/engine/quake/text'
import type { MapWadTextures, PaletteUse, WadSheet, WadState } from '@/engine/quake/wadTextures'
import type { PreviewSource, QuakePaletteFields, QuakePaletteProblem } from '@/preview/types'

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>
type PaletteSaid = Pick<QuakePaletteFields, 'paletteChoice' | 'paletteWrongSize'>

export interface WadNote {
  /** For tests and styling. */
  key: string
  text: string
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const names = (list: readonly string[]) => list.map(displayText).join(', ')

/** What happened to a WAD that was not read as it should be. */
const STATE: Record<Exclude<WadState, 'read' | 'not-needed'>, string> = {
  failed: 'could not be read, so none of its textures is shown. Rescan the folder, then reload.',
  changed: 'changed while it was read, so none of its textures is shown. Rescan the folder, then reload.',
  limit: 'was not read completely: a limit on reading was reached, so some of its textures may be missing.',
  time: 'was not read completely: reading took too long, so some of its textures may be missing.',
}

/** A .wad that gave its own sheet nothing: it stopped before its list of textures was read. */
const NEVER_OPENED: Record<Exclude<WadState, 'read' | 'not-needed'>, string> = {
  failed: `This WAD ${STATE.failed}`,
  changed: `This WAD ${STATE.changed}`,
  limit: 'Opening this WAD reached a limit on reading, so none of its textures is shown. Reload the page to try again.',
  time: 'Reading this WAD took too long, so none of its textures is shown. Reload the page to try again.',
}

const WHY: Record<QuakePaletteProblem, string> = {
  invalid: 'the saved choice is not valid',
  missing: 'the file is no longer there',
  offline: 'its folder is offline',
  changed: 'the file has changed since it was chosen',
  'wrong-size': 'the file is not exactly 768 bytes',
  'not-in-project': 'the file is not in one of this project’s folders',
  unknown: 'it could not be checked',
}

/** A note, not the banner: it is said also when another palette was found and nothing is a placeholder. */
const choiceNote = ({ paletteChoice }: PaletteSaid): WadNote[] =>
  paletteChoice?.state === 'unusable'
    ? [{ key: 'palette-choice', text: `The palette chosen for this project can’t be used: ${WHY[paletteChoice.reason]}. GameGrid searched for another instead.` }]
    : []

export function mapWadNotes(source: MapSource, report: MapWadTextures | null): WadNote[] {
  const notes: WadNote[] = choiceNote(source)
  const say = (key: string, text: string) => notes.push({ key, text })
  if (source.missingWads.length > 0) {
    say('wads-missing', `WAD files not found: ${names(source.missingWads)}. They are looked for in the map’s folder, wads/ and textures/, there and in up to 4 folders above, in the same folder source.`)
  }
  // The list holds both: names that a limit or a failure left out, and names that are never looked for.
  const leftOut = source.unsearchedWads.filter((name) => /\.wad$/i.test(name))
  const refused = source.unsearchedWads.filter((name) => !/\.wad$/i.test(name))
  if (leftOut.length > 0) say('wads-unsearched', `Not searched for: ${names(leftOut)}.`)
  if (refused.length > 0) {
    say('wads-refused', `Not searched for, as ${refused.length === 1 ? 'it is not a .wad file name' : 'they are not .wad file names'}: ${names(refused)}.`)
  }
  if (source.wadSearchStopped) say('wads-stopped', 'The search for WAD files stopped early.')
  if (!report) return notes

  report.wads.forEach((wad) => {
    const name = displayText(wad.name)
    if (wad.state !== 'read' && wad.state !== 'not-needed') say(`wad-${wad.state}`, `${name} ${STATE[wad.state]}`)
    if (wad.duplicates > 0) {
      const unlisted = wad.duplicates - wad.duplicateNames.length
      const listed = names(wad.duplicateNames) + (unlisted > 0 ? `, and ${unlisted.toLocaleString('en-US')} more` : '')
      const whose = wad.duplicates === 1 ? 'texture whose name' : 'textures whose names'
      say('wad-duplicates', `${name} holds ${wad.duplicates.toLocaleString('en-US')} ${whose} it already has, ignoring case (${listed}); the first of each name is used.`)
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
 * picture is drawn in them; `source` is the preview source's word on the palette.
 */
export function paletteBanner(use: PaletteUse, searchStopped: boolean, where: 'map' | 'WAD', placeholders: boolean, source: PaletteSaid = {}): string | null {
  if (!placeholders || (use !== 'none' && use !== 'unusable')) return null
  // A map can mix WADs, and a WAD3 has its own colours; a .wad sheet in placeholders is all of one kind.
  const so = `so ${where === 'map' ? 'some ' : ''}colours are placeholders.`
  // The chosen palette stands alone: adding another file would change nothing.
  if (use === 'unusable' && source.paletteChoice?.state === 'used') {
    return `The palette chosen for this project could not be read, ${so} No other palette was tried. Rescan the folder that holds it, then reload this page.`
  }
  const wrong = use === 'none' ? source.paletteWrongSize : undefined
  const why = wrong
    ? `A palette.lmp was found at ${displayText(wrong.relPath)}, but it is ${plural(wrong.size, 'byte')} and a palette is exactly 768`
    : use === 'unusable'
      ? 'The palette file could not be used'
      : 'No palette found'
  const stopped = use === 'none' && searchStopped ? ' The search for a palette stopped early, so reloading may find one.' : ''
  return `${why}, ${so}${stopped} For the real colours, add your game’s palette.lmp (768 bytes) to the ${where}’s folder or a gfx folder in it, or up to 4 folders above in the same folder source. Then rescan the folder and reload this page. The automatic search ignores palettes under a folder named addons.`
}

export function wadSheetNotes(sheet: WadSheet, source: PaletteSaid = {}): WadNote[] {
  const notes: WadNote[] = choiceNote(source)
  const say = (key: string, text: string) => notes.push({ key, text })
  if (sheet.state !== 'read') say(`wad-${sheet.state}`, sheet.flavour === null ? NEVER_OPENED[sheet.state] : `This WAD ${STATE[sheet.state]}`)
  if (sheet.omitted > 0) say('wad-omitted', `${plural(sheet.omitted, 'more texture is', 'more textures are')} not listed: too many in one WAD.`)
  if (sheet.otherLumps > 0) say('wad-others', `${plural(sheet.otherLumps, 'other lump')} (not a texture, or compressed) ${sheet.otherLumps === 1 ? 'is' : 'are'} not shown.`)
  const without = (problem: 'bad' | 'over-budget') => sheet.entries.filter((entry) => entry.problem === problem).length
  if (without('bad') > 0) say('wad-unusable', `${plural(without('bad'), 'texture')} could not be decoded.`)
  if (without('over-budget') > 0) say('wads-budget', `${plural(without('over-budget'), 'texture')} did not fit the memory limit for textures.`)
  return notes
}
