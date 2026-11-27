/**
 * What the Quake palette section of Settings works out and says (QuakePaletteSettings.tsx): pure, for
 * the browser. Project names, folder source names and paths are untrusted: the text is for React text
 * nodes only, and passes through displayText.
 */
import { displayText } from '@/engine/quake/text'
import type { PaletteCandidate, PaletteChoiceView, PaletteUnchecked, PaletteView } from '@/preview/quakePaletteHttp'
import { QUAKE_PALETTE_CANDIDATES } from '@/preview/types'

export type Selection = 'auto' | number

/** The page above the section has settled when the heading has not moved for this long. */
export const ARRIVAL_QUIET_MS = 800
/** Longest the arrival waits for that. */
export const ARRIVAL_MAX_MS = 6000

export const INTRO =
  'A palette is the game’s table of 256 colours. Quake’s WAD2 textures need it. In Quake it is gfx/palette.lmp, usually packed inside id1/pak0.pak. GameGrid can’t read .pak files yet: extract that file with a PAK tool.'
export const AUTOMATIC_HELP = 'Looks for a 768-byte gfx/palette.lmp or palette.lmp in each file’s folder and up to 4 folders above, in the same folder source. Folders named addons are skipped.'
export const OTHER_SOURCE = 'A palette in another folder source is used only if you choose it here.'
export const ADDON_LABEL = 'in an addons folder (may come with a Godot add-on)'
export const LOOKING = 'Looking for palette files…'
export const LOAD_FAILED = 'Could not look for palette files. Use Reload to try again.'
export const SAVE_FAILED = 'Could not save.'
export const RELOAD_TIP = 'Look for palette files again, for example after adding one'

/** The project a preview's link names (`?palette=`), or null: digits only. */
export function linkedProject(raw: string | null): number | null {
  if (raw === null || !/^\d{1,15}$/.test(raw)) return null
  const id = Number(raw)
  return id > 0 ? id : null
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A reply of /quake/palette, or null when it is something else. */
export function viewOf(body: unknown): PaletteView | null {
  if (!isObject(body) || !isObject(body.project) || typeof body.project.name !== 'string') return null
  if (!Array.isArray(body.candidates) || !Array.isArray(body.unchecked) || typeof body.hasFolders !== 'boolean' || typeof body.more !== 'boolean') return null
  if (body.choice !== null && !isObject(body.choice)) return null
  return body as unknown as PaletteView
}

export const selectableOf = (view: PaletteView): PaletteCandidate[] => view.candidates.filter((c) => c.selectable)

/** The radio that stands for the saved choice; null when the saved choice cannot be used. */
export function savedSelection(view: PaletteView): Selection | null {
  if (view.choice === null) return 'auto'
  return view.choice.state === 'ok' ? view.choice.fileRecordId : null
}

export const isListed = (view: PaletteView, selection: Selection): boolean => view.hasFolders && (selection === 'auto' || selectableOf(view).some((c) => c.fileRecordId === selection))

/** Why Save does nothing, or null. */
export function saveBlock(view: PaletteView, selection: Selection | null): string | null {
  if (selection === null) return 'Choose an option first'
  return selection === savedSelection(view) ? 'This is already the saved choice' : null
}

const count = (n: number) => n.toLocaleString('en-US')

function stillBroken(choice: PaletteChoiceView): string {
  if (choice?.state !== 'unusable') return ''
  return choice.reason === 'unknown' ? ' The chosen palette could not be checked.' : ' The chosen palette still cannot be used.'
}

/** The status line after a load. */
export function loadedStatus(view: PaletteView): string {
  const n = selectableOf(view).length
  let found: string
  if (n === 0) {
    // A file of another size was found: "none found" would be false.
    found = view.candidates.length > 0 ? 'No listed palette file can be used.' : 'No palette file found.'
    if (view.unchecked.length > 0) found += ' Some folders could not be checked.'
  } else {
    // With a cut list there may be more than are counted.
    found = `${count(n)} ${view.more ? 'listed ' : ''}palette ${n === 1 ? 'file' : 'files'} can be used.`
  }
  return found + stillBroken(view.choice)
}

/** The status line after a save, from what the server then says is chosen. */
export function savedStatus(view: PaletteView): string {
  if (view.choice === null) return `Saved. ${displayText(view.project.name)} now uses the automatic search.`
  if (view.choice.state === 'ok') return `Saved. ${displayText(view.choice.relPath)} is now used for ${displayText(view.project.name)}. Open or reload a preview to see it.`
  return `Saved.${stillBroken(view.choice)}`
}

type Unusable = Extract<PaletteChoiceView, { state: 'unusable' }>

function reasonOf(view: PaletteView, choice: Unusable): string {
  const listed = selectableOf(view).some((c) => c.relPath === choice.relPath && c.sourceName === choice.sourceName)
  switch (choice.reason) {
    case 'missing':
      return 'the file is no longer there'
    case 'offline':
      return 'its folder cannot be reached'
    case 'changed':
      return `the file has changed since you chose it${view.hasFolders && listed ? '. Choose it again to use the new version' : ''}`
    case 'wrong-size':
      return choice.size === undefined ? 'it is not 768 bytes' : `it is ${count(choice.size)} ${choice.size === 1 ? 'byte' : 'bytes'}, not 768`
    case 'not-in-project':
      return `its folder is no longer in ${displayText(view.project.name)}`
    default:
      // 'invalid' with a path: the saved value was read, and the file it names cannot be one.
      return choice.relPath === undefined ? 'the saved choice could not be read' : 'it cannot be used as a palette'
  }
}

/** The note that stays while the saved choice cannot be used, or null. */
export function chosenNote(view: PaletteView): string | null {
  const choice = view.choice
  if (choice?.state !== 'unusable') return null
  const path = choice.relPath === undefined ? null : `${displayText(choice.relPath)} (${displayText(choice.sourceName ?? '')})`
  // Without folders there are no previews and no radios: nothing more is said.
  if (choice.reason === 'unknown') {
    const said = `The chosen palette could not be checked.${path ? ` ${path}.` : ''}`
    return view.hasFolders ? `${said} A preview that cannot check it uses the automatic search instead. Use Reload to try again, or choose Automatic or another file and save.` : said
  }
  const reason = reasonOf(view, choice)
  const why = path ? `${path}: ${reason}.` : `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.`
  const said = `The chosen palette cannot be used. ${why}`
  return view.hasFolders ? `${said} Previews use the automatic search instead. To clear this, choose Automatic or another file and save.` : said
}

const WHY_UNCHECKED: Record<PaletteUnchecked['why'], string> = { offline: 'cannot be reached', scanning: 'still being indexed', error: 'failed' }

export const uncheckedNames = (unchecked: readonly PaletteUnchecked[]): string => unchecked.map((u) => `${displayText(u.name)} (${WHY_UNCHECKED[u.why]})`).join(', ')

/** Follows every sentence about adding a folder, when the section shows another project than the current one. */
export const joinsCurrent = (shown: string, current: string): string => `New folders join ${displayText(current)}; after adding it, set its Project to ${shown}.`

export function candidateLimit(view: PaletteView): string | null {
  if (!view.more) return null
  // The saved choice is listed past the cap too.
  return view.candidates.length > QUAKE_PALETTE_CANDIDATES
    ? `Only the first ${QUAKE_PALETTE_CANDIDATES} palette files and the saved choice are listed.`
    : `Only the first ${view.candidates.length} palette files are listed.`
}

export const unusableLine = (c: PaletteCandidate): string => `${displayText(c.relPath)} (${displayText(c.sourceName)}): ${count(c.size)} ${c.size === 1 ? 'byte' : 'bytes'}; a palette must be exactly 768.`
