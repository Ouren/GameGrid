/**
 * What the viewer's screen reader status says (docs/engines/quake.md §4.5). Pure. `count` goes up
 * with every announcement, and the status replaces its node when it does, so that the same words
 * twice (a second reset to the same player start) are a change and can be spoken again. After a lost
 * graphics context nothing here says to press Enter: it does nothing until Reload preview.
 */
import type { FlyEvent, FlyMode } from './flyController'

export const ANNOUNCE: Record<FlyMode, string> = {
  orbit: 'Orbit view.',
  'fly-paused': 'Fly camera, paused. Press Enter on the 3D view to look around with the mouse.',
  'fly-locked': 'Fly camera, looking with the mouse. Press Escape to release the pointer.',
}
export const REFUSED_TEXT = 'The mouse could not be captured. Try again in a moment.'

export interface Said {
  text: string
  count: number
  /** No picture: the graphics context is lost. */
  suspended: boolean
}

export const SILENT: Said = { text: '', count: 0, suspended: false }

export const sayText = (said: Said, text: string): Said => ({ ...said, text, count: said.count + 1 })

const modeText = (said: Said, mode: FlyMode): string => (said.suspended && mode !== 'orbit' ? '' : ANNOUNCE[mode])

/** One text for an action that may change the mode too: of two updates only the last would be spoken. */
const entering = (said: Said, entered: boolean, text: string): string => [entered ? modeText(said, 'fly-paused') : '', text].filter(Boolean).join(' ')

export function announceFly(said: Said, event: FlyEvent): Said {
  switch (event.type) {
    case 'mode':
      return sayText(said, modeText(said, event.mode))
    case 'spawn':
      return sayText(said, entering(said, event.entered, `At player start ${event.index + 1} of ${event.count}.`))
    case 'goto':
      return sayText(said, entering(said, event.entered, [`Looking at ${event.name}.`, event.note].filter(Boolean).join(' ')))
    case 'place':
      return sayText(said, entering(said, event.entered, 'At the place picked on the overview.'))
    case 'unavailable':
      return sayText(said, 'The preview is paused: use Reload preview.')
    case 'refused':
      if (event.refused) return sayText(said, REFUSED_TEXT)
      // Taken back when a new request starts.
      return said.text === REFUSED_TEXT ? sayText(said, '') : said
    case 'suspended':
      // The lost context has an alert of its own: the status is only emptied.
      if (event.suspended) return sayText({ ...said, suspended: true }, '')
      return sayText({ ...said, suspended: false }, ANNOUNCE[event.mode])
    default:
      return said
  }
}
