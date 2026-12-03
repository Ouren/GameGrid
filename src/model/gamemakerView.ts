/**
 * What the file page shows for a GameMaker resource: plain facts, and links to the files it refers to
 * (an object's sprite and parent, a room's objects). Built from the stored `gamemaker` analysis and
 * the index only; no file is opened. The links are found by project path in the same source, so a
 * reference to a file that is not indexed (or was deleted) is shown as a name without a link.
 */
/**
 * What the file page's GameMaker card shows for a resource: plain facts, the events of an object, and
 * the counts of a room. Built from the stored `gamemaker` analysis alone: it opens no file and asks the
 * index nothing. Links (an object's sprite and parent, a room's objects) are not here: they are resolved
 * only by the reference store and shown by the Uses panel, with its states (moved, case, missing).
 */
import '../analysis/gamemakerKinds' // the wording of GameMaker's reference kinds, for the Uses and Used by panels
import { gmEventText, gmOriginText, gmSpeedText } from '../lib/gamemakerView'

export interface GmSection {
  heading: string
  items?: string[]
  /** Said when the list was cut short. */
  more?: string
}

export interface GmView {
  resourceType: string
  folder: string | null
  facts: { label: string; value: string }[]
  sections: GmSection[]
  /** Short remarks under the facts. */
  notes: string[]
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function describeGameMakerView(data: unknown): GmView | null {
  if (!isObj(data) || typeof data.resourceType !== 'string') return null
  const rt = data.resourceType
  const view: GmView = { resourceType: rt, folder: str(data.folder), facts: [], sections: [], notes: [] }
  const fact = (label: string, value: string | null) => {
    if (value) view.facts.push({ label, value })
  }

  if (rt === 'sprite') {
    const w = num(data.width)
    const h = num(data.height)
    if (w !== null && h !== null) fact('Size', `${w} × ${h} px`)
    fact('Origin', gmOriginText(data.origin, data.xorigin, data.yorigin))
    fact('Playback', gmSpeedText(data.playbackSpeed, data.playbackSpeedType))
    const frames = num(data.frames) ?? 0
    const files = Array.isArray(data.frameFiles) ? data.frameFiles.filter(isObj) : []
    const found = files.filter((f) => f.fileRecordId !== null && f.fileRecordId !== undefined).length
    fact('Frames', frames === 0 ? 'None (this sprite has no images of its own)' : found === files.length && files.length === frames ? plural(frames, 'frame') : `${plural(frames, 'frame')}, ${found} of ${files.length} images found next to the file`)
  } else if (rt === 'object') {
    // The sprite, parent and collision targets are links: the Uses panel shows them. Only their absence is a fact.
    if (!str(data.sprite)) fact('Sprite', 'No sprite')
    if (!str(data.parent)) fact('Parent object', 'No parent')
    const events = Array.isArray(data.eventList) ? data.eventList.filter(isObj) : []
    const total = num(data.events) ?? events.length
    view.sections.push({
      heading: `Events (${total})`,
      items: events.map((e) => gmEventText({ type: num(e.type) ?? -1, num: num(e.num) ?? 0, collision: str(e.collision) ?? undefined })),
      more: total > events.length ? `${total - events.length} more not listed` : undefined,
    })
  } else if (rt === 'room') {
    const w = num(data.width)
    const h = num(data.height)
    if (w !== null && h !== null) fact('Size', `${w} × ${h} px`)
    const used = (Array.isArray(data.objectsUsed) ? data.objectsUsed.filter(isObj) : []).filter((o) => str(o.name) !== null)
    const truncated = data.objectsTruncated === true
    fact('Instances', `${plural(num(data.instances) ?? 0, 'instance')} of ${truncated ? 'more than ' : ''}${plural(used.length, 'object')}`)
    const kinds = isObj(data.layerKinds) ? Object.entries(data.layerKinds).filter(([, n]) => typeof n === 'number') : []
    fact('Layers', `${num(data.layers) ?? 0}${kinds.length ? ` (${kinds.map(([k, n]) => `${String(n)} ${k.toLowerCase()}`).join(', ')})` : ''}`)
    if (truncated) view.notes.push('The room places more objects than are stored here, so the Uses list is not complete.')
  } else if (rt === 'project') {
    fact('Made with', str(data.ideVersion) ? `GameMaker ${String(data.ideVersion)}` : null)
    const resources = isObj(data.resources) ? Object.entries(data.resources).filter(([, n]) => typeof n === 'number') : []
    if (resources.length) view.sections.push({ heading: 'Resources', items: resources.map(([k, n]) => `${k}: ${String(n)}`) })
  } else {
    fact('Kind', rt)
  }
  return view
}
