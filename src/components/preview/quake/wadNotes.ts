/**
 * What the viewers say about WAD files and the palette (docs/engines/quake.md §2.5, §2.6). Pure. WAD
 * names are untrusted: the text is for React text nodes only.
 */
import { displayText } from '@/engine/quake/text'
import type { MapWadTextures, PaletteUse, WadSheet, WadState } from '@/engine/quake/wadTextures'
import type { PreviewSource, QuakePaletteFields } from '@/preview/types'

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>
type PaletteSaid = Pick<QuakePaletteFields, 'paletteChoice' | 'paletteWrongSize' | 'paletteProject'>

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

export function mapWadNotes(source: MapSource, report: MapWadTextures | null): WadNote[] {
  const notes: WadNote[] = []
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

// ------------------------------------------------------------------ the palette (UX design, section 4)

/** A piece of what is said of the palette: text, or a plain link to a page of the app. */
export type PaletteTextPart = string | { text: string; href: string }

/** 'box': the banner over the pictures. 'line': a quiet line in its place, when all is as chosen. */
export interface PaletteMessage {
  kind: 'box' | 'line'
  parts: PaletteTextPart[]
}

export const messageText = (message: PaletteMessage): string => message.parts.map((part) => (typeof part === 'string' ? part : part.text)).join('')

/** Only digits go into an address: the id comes from the server, but nothing else may be built in. */
const PROJECT_ID = /^\d{1,15}$/

/** The project that applies, as it is said: its name, and the address of its palette setting. */
function ownerOf({ paletteProject }: PaletteSaid): { name: string; href: string | null } | null {
  if (!paletteProject) return null
  const id = String(paletteProject.id)
  return { name: displayText(paletteProject.name), href: PROJECT_ID.test(id) ? `/settings?palette=${id}#h-quake-palette` : null }
}

const PAK = 'The game’s palette.lmp is usually packed inside id1/pak0.pak.'
const theFile = (where: 'map' | 'WAD') =>
  `the file in the ${where}’s folder or a gfx folder in it, or up to 4 folders above in the same folder source, and reload this page once GameGrid has indexed it (if it does not appear, use Rescan on the Sources page). Palettes under a folder named addons are not found automatically.`
const RESCAN = ' Rescan its folder, then reload this page.'

const box = (...parts: PaletteTextPart[]): PaletteMessage => ({ kind: 'box', parts: parts.filter((part) => part !== '') })

/**
 * What is said of the palette above the pictures, or null. It speaks only when an outside palette was
 * needed (`use`: a WAD2 texture was read). `placeholders` says whether any picture is drawn in
 * placeholder colours: nothing that says so is shown without one. `source` is the preview source's
 * word on the palette; without `paletteProject` nothing is said of a project.
 */
export function paletteBanner(use: PaletteUse, searchStopped: boolean, where: 'map' | 'WAD', placeholders: boolean, source: PaletteSaid = {}): PaletteMessage | null {
  if (use === 'not-needed') return null
  const choice = source.paletteChoice
  const owner = ownerOf(source)
  const link = (words: string): PaletteTextPart | null => (owner?.href ? { text: words, href: owner.href } : null)
  const chosen = `The palette chosen for ${owner?.name ?? 'this project'}`
  // A check that did not finish does not say that the palette is no good.
  const refused = choice?.state === 'unusable' ? `${chosen} ${choice.reason === 'unknown' ? 'could not be checked' : 'cannot be used'}` : ''
  // After a check that did not finish, the same choice may well be fine, and the picker would not save
  // it again: the way on is a reload.
  const unchecked = choice?.state === 'unusable' && choice.reason === 'unknown'
  const again = link(unchecked ? `Check ${owner?.name}’s palette setting` : `Choose ${owner?.name}’s palette again`)
  /** A refused choice: what is said, then the way on. */
  const andOn = (said: string) => {
    const full = unchecked ? `${said} Reload this page to try again.` : said
    return again ? box(`${full} `, again) : box(full)
  }

  if (use === 'used') {
    if (choice?.state === 'used') {
      const change = link(`Change ${owner?.name}’s palette`)
      return { kind: 'line', parts: [`Colours for Quake (WAD2) textures use the palette chosen for ${owner?.name ?? 'this project'}: ${displayText(choice.relPath)} (${displayText(choice.sourceName)}).${change ? ' ' : ''}`, ...(change ? [change] : [])] }
    }
    if (!refused) return null
    return andOn(`${refused}, so the one found automatically is used.`)
  }

  if (!placeholders) return null
  // A map can mix WADs, and a WAD3 has its own colours; a .wad sheet in placeholders is all of one kind.
  const so = `so ${where === 'map' ? 'some ' : ''}colours are placeholders.`
  const stopped = use === 'none' && searchStopped ? ' The search for a palette stopped early, so reloading may find one.' : ''

  // The chosen palette stands alone: adding another file would change nothing.
  if (use === 'unusable' && choice?.state === 'used') {
    const said = `${chosen} could not be read, ${so} No other palette was tried. Reload this page. If it still fails, rescan the palette’s folder`
    const another = link(`choose another palette for ${owner?.name}`)
    return another ? box(`${said} or `, another, '.') : box(`${said}.`)
  }
  if (refused && use === 'none') {
    return andOn(`${refused} and no other was found, ${so}${stopped}`)
  }

  const wrong = use === 'none' && !refused && source.paletteWrongSize ? ' A palette.lmp was found, but it is not 768 bytes.' : ''
  const first = use === 'none' ? `No palette found, ${so}${wrong}${stopped}` : `${refused ? `${refused}. ` : ''}The palette file found automatically could not be used, ${so}`
  if (source.paletteProject === null) {
    return box(`${first} ${PAK} Put ${theFile(where)} This folder belongs to no project, so no chosen palette applies. `, { text: 'Set its project on the Sources page', href: '/sources' })
  }
  const choose = link(`Choose a palette for ${owner?.name}`)
  if (use === 'unusable') return choose ? box(`${first}${RESCAN} `, choose) : box(`${first}${RESCAN}`)
  return choose ? box(`${first} ${PAK} `, choose, ` (that page explains how to get one), or put ${theFile(where)}`) : box(`${first} ${PAK} Put ${theFile(where)}`)
}

export function wadSheetNotes(sheet: WadSheet): WadNote[] {
  const notes: WadNote[] = []
  const say = (key: string, text: string) => notes.push({ key, text })
  if (sheet.state !== 'read') say(`wad-${sheet.state}`, sheet.flavour === null ? NEVER_OPENED[sheet.state] : `This WAD ${STATE[sheet.state]}`)
  if (sheet.omitted > 0) say('wad-omitted', `${plural(sheet.omitted, 'more texture is', 'more textures are')} not listed: too many in one WAD.`)
  if (sheet.otherLumps > 0) say('wad-others', `${plural(sheet.otherLumps, 'other lump')} (not a texture, or compressed) ${sheet.otherLumps === 1 ? 'is' : 'are'} not shown.`)
  const without = (problem: 'bad' | 'over-budget') => sheet.entries.filter((entry) => entry.problem === problem).length
  if (without('bad') > 0) say('wad-unusable', `${plural(without('bad'), 'texture')} could not be decoded.`)
  if (without('over-budget') > 0) say('wads-budget', `${plural(without('over-budget'), 'texture')} did not fit the memory limit for textures.`)
  return notes
}
