/**
 * What the file page's GameMaker card shows for a resource: plain facts, the events of an object, and
 * the counts of a room. Built from the stored `gamemaker` analysis alone: it opens no file and asks the
 * index nothing. Links (an object's sprite and parent, a room's objects) are resolved only by the reference
 * store and shown by the Uses panel, with its states (moved, case, missing). The one exception is a name whose
 * path cannot be resolved (so the analyzer stored no reference): that name is shown here as plain text.
 */
import '../analysis/gamemakerKinds' // the wording of GameMaker's reference kinds, for the Uses and Used by panels
import { gmEventText, gmOriginText, gmResolveProjectPath, gmSpeedText } from '../lib/gamemakerView'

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

export function describeGameMakerView(relPath: string, data: unknown): GmView | null {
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
    // A name whose path resolves is a link: the Uses panel shows it. Without a resolvable path the analyzer
    // stored no reference, so the name is shown here as plain text rather than lost.
    const plain = (label: string, name: unknown, path: unknown, none: string | null) => {
      const n = str(name)
      if (n === null) fact(label, none)
      else if (gmResolveProjectPath(relPath, path) === null) fact(label, n)
    }
    plain('Sprite', data.sprite, data.spritePath, 'No sprite')
    plain('Parent object', data.parent, data.parentPath, 'No parent')
    plain('Collision mask', data.mask, data.maskPath, null)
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
    const loose = used.filter((o) => gmResolveProjectPath(relPath, o.path) === null)
    fact('Instances', `${plural(num(data.instances) ?? 0, 'instance')} of ${truncated ? 'more than ' : ''}${plural(used.length, 'object')}`)
    const kinds = isObj(data.layerKinds) ? Object.entries(data.layerKinds).filter(([, n]) => typeof n === 'number') : []
    fact('Layers', `${num(data.layers) ?? 0}${kinds.length ? ` (${kinds.map(([k, n]) => `${String(n)} ${k.toLowerCase()}`).join(', ')})` : ''}`)
    if (loose.length) view.sections.push({ heading: `Objects without a usable path (${loose.length})`, items: loose.map((o) => `${String(o.name)} ×${num(o.count) ?? 1}`) })
    if (truncated) view.notes.push('GameGrid stopped at 500 different objects in this room, so more are placed than are counted or listed.')
  } else if (rt === 'project') {
    fact('Made with', str(data.ideVersion) ? `GameMaker ${String(data.ideVersion)}` : null)
    const resources = isObj(data.resources) ? Object.entries(data.resources).filter(([, n]) => typeof n === 'number') : []
    if (resources.length) view.sections.push({ heading: 'Resources', items: resources.map(([k, n]) => `${k}: ${String(n)}`) })
  } else {
    fact('Kind', rt)
  }
  return view
}
