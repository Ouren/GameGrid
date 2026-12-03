/**
 * What the file page shows for a GameMaker resource: plain facts, and links to the files it refers to
 * (an object's sprite and parent, a room's objects). Built from the stored `gamemaker` analysis and
 * the index only; no file is opened. The links are found by project path in the same source, so a
 * reference to a file that is not indexed (or was deleted) is shown as a name without a link.
 */
import type { Payload } from 'payload'

import '../analysis/gamemakerKinds' // the wording of GameMaker's reference kinds, for the panels
import { gmEventText, gmOriginText, gmResolveProjectPath, gmSpeedText } from '../lib/gamemakerView'

export interface GmRefView {
  name: string
  /** The file record to link to, or null when the referenced file is not in the index. */
  fileId: number | null
  /** "×3": how many times a room places the object. */
  note?: string
}

export interface GmSection {
  heading: string
  refs?: GmRefView[]
  items?: string[]
  /** Said when the list was cut short. */
  more?: string
}

export interface GmView {
  resourceType: string
  folder: string | null
  facts: { label: string; value: string }[]
  sections: GmSection[]
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** File ids by relPath, for the paths asked for, in one source. */
async function idsByPath(payload: Payload, sourceId: string, relPaths: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const unique = [...new Set(relPaths)]
  for (let i = 0; i < unique.length; i += 400) {
    const res = await payload.find({
      collection: 'files',
      where: { and: [{ sourceId: { equals: sourceId } }, { relPath: { in: unique.slice(i, i + 400) } }, { status: { not_equals: 'missing' } }] },
      select: { relPath: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const d of res.docs) out.set(String(d.relPath), Number(d.id))
  }
  return out
}

export async function loadGameMakerView(payload: Payload, file: { sourceId: string; relPath: string }, data: unknown): Promise<GmView | null> {
  if (!isObj(data) || typeof data.resourceType !== 'string') return null
  const rt = data.resourceType
  const view: GmView = { resourceType: rt, folder: str(data.folder), facts: [], sections: [] }
  const fact = (label: string, value: string | null) => {
    if (value) view.facts.push({ label, value })
  }
  const pathOf = (ref: unknown) => gmResolveProjectPath(file.relPath, ref)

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
    const sprite = str(data.sprite)
    const parent = str(data.parent)
    const mask = str(data.mask)
    const wanted = [pathOf(data.spritePath), pathOf(data.parentPath)].filter((p): p is string => p !== null)
    const ids = await idsByPath(payload, file.sourceId, wanted)
    const ref = (name: string, p: unknown): GmRefView => ({ name, fileId: ids.get(pathOf(p) ?? '') ?? null })
    view.sections.push({ heading: 'Sprite', refs: sprite ? [ref(sprite, data.spritePath)] : [], items: sprite ? undefined : ['No sprite'] })
    view.sections.push({ heading: 'Parent object', refs: parent ? [ref(parent, data.parentPath)] : [], items: parent ? undefined : ['No parent'] })
    if (mask) fact('Collision mask', mask)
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
    fact('Instances', String(num(data.instances) ?? 0))
    const kinds = isObj(data.layerKinds) ? Object.entries(data.layerKinds).filter(([, n]) => typeof n === 'number') : []
    fact('Layers', `${num(data.layers) ?? 0}${kinds.length ? ` (${kinds.map(([k, n]) => `${String(n)} ${k.toLowerCase()}`).join(', ')})` : ''}`)
    const used = (Array.isArray(data.objectsUsed) ? data.objectsUsed.filter(isObj) : []).filter((o) => str(o.name) !== null)
    const ids = await idsByPath(payload, file.sourceId, used.map((o) => pathOf(o.path)).filter((p): p is string => p !== null))
    view.sections.push({
      heading: `Objects placed (${used.length})`,
      refs: used.map((o) => ({ name: String(o.name), fileId: ids.get(pathOf(o.path) ?? '') ?? null, note: `×${num(o.count) ?? 1}` })),
      more: data.objectsTruncated === true ? 'More objects than are listed' : undefined,
    })
  } else if (rt === 'project') {
    fact('Made with', str(data.ideVersion) ? `GameMaker ${String(data.ideVersion)}` : null)
    const resources = isObj(data.resources) ? Object.entries(data.resources).filter(([, n]) => typeof n === 'number') : []
    if (resources.length) view.sections.push({ heading: 'Resources', items: resources.map(([k, n]) => `${k}: ${String(n)}`) })
  } else {
    fact('Kind', rt)
  }
  return view
}
