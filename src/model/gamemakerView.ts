/**
 * What the file page's GameMaker card shows for a resource: plain facts, events, counts, and
 * structured sections. Built from the stored `gamemaker` analysis alone: it opens no file and asks
 * the index nothing. Links are resolved by the reference store and shown by the Uses panel; any
 * named reference whose path cannot be resolved is shown here as plain text rather than lost.
 */
import '../analysis/gamemakerKinds' // the wording of GameMaker's reference kinds, for the Uses and Used by panels
import {
  gmBboxModeText,
  gmCurveFunctionText,
  gmEventText,
  gmOriginText,
  gmPathKindText,
  gmPlaybackText,
  gmResolveProjectPath,
  gmShaderTypeText,
  gmSoundChannelText,
  gmSoundCompressionText,
  gmSpeedText,
  gmSpriteTypeText,
} from '../lib/gamemakerView'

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
    const st = num(data.spriteType)
    if (st !== null && st !== 0) fact('Kind', gmSpriteTypeText(st))
    fact('Origin', gmOriginText(data.origin, data.xorigin, data.yorigin))
    const speed = gmSpeedText(data.playbackSpeed, data.playbackSpeedType)
    const mode = gmPlaybackText(data.playback)
    fact('Playback', speed && mode ? `${speed} (${mode.toLowerCase()})` : speed ?? mode)
    const frames = num(data.frames) ?? 0
    const files = Array.isArray(data.frameFiles) ? data.frameFiles.filter(isObj) : []
    const found = files.filter((f) => f.fileRecordId !== null && f.fileRecordId !== undefined).length
    const fromLayer = files.filter((f) => f.fromLayer === true).length
    if (st === 1 || st === 2) {
      fact('Frames', st === 1 ? 'Vector (SWF)' : 'Skeletal (Spine)')
    } else {
      const base =
        frames === 0
          ? 'None (this sprite has no images of its own)'
          : found === files.length && files.length === frames
            ? plural(frames, 'frame')
            : `${plural(frames, 'frame')}, ${found} of ${files.length} images found next to the file`
      fact('Frames', fromLayer > 0 ? `${base} (${fromLayer} from layer fallback)` : base)
    }
    if (Array.isArray(data.layers) && data.layers.length > 0) {
      const layers = data.layers.filter(isObj)
      if (layers.length > 1) fact('Layers', plural(layers.length, 'layer'))
    }
    if (isObj(data.bbox)) {
      const l = num(data.bbox.left)
      const t = num(data.bbox.top)
      const r = num(data.bbox.right)
      const b = num(data.bbox.bottom)
      if (l !== null && t !== null && r !== null && b !== null) {
        const modeTxt = gmBboxModeText(data.bboxMode)
        fact('Collision box', `${r - l + 1} × ${b - t + 1} px (${l},${t} to ${r},${b})${modeTxt ? ` · ${modeTxt}` : ''}`)
      }
    }
    if (isObj(data.nineSlice) && data.nineSlice.enabled === true) {
      fact('9-slice', `L ${num(data.nineSlice.left) ?? 0} · T ${num(data.nineSlice.top) ?? 0} · R ${num(data.nineSlice.right) ?? 0} · B ${num(data.nineSlice.bottom) ?? 0}`)
    }
    fact('Texture group', str(data.textureGroup))
  } else if (rt === 'object') {
    const plain = (label: string, name: unknown, path: unknown, none: string | null) => {
      const n = str(name)
      if (n === null) fact(label, none)
      else if (gmResolveProjectPath(relPath, path) === null) fact(label, n)
    }
    plain('Sprite', data.sprite, data.spritePath, 'No sprite')
    plain('Parent object', data.parent, data.parentPath, 'No parent')
    plain('Collision mask', data.mask, data.maskPath, null)
    const flags: string[] = []
    if (data.visible === false) flags.push('Invisible')
    if (data.solid === true) flags.push('Solid')
    if (data.persistent === true) flags.push('Persistent')
    if (data.physicsObject === true) flags.push('Physics')
    if (flags.length) fact('Flags', flags.join(' · '))
    const events = Array.isArray(data.eventList) ? data.eventList.filter(isObj) : []
    const total = num(data.events) ?? events.length
    view.sections.push({
      heading: `Events (${total})`,
      items: events.map((e) => gmEventText({ type: num(e.type) ?? -1, num: num(e.num) ?? 0, collision: str(e.collision) ?? undefined })),
      more: total > events.length ? `${total - events.length} more not listed` : undefined,
    })
    const props = Array.isArray(data.properties) ? data.properties.filter(isObj) : []
    if (props.length) {
      view.sections.push({
        heading: `Variables (${props.length})`,
        items: props.map((p) => {
          const n = str(p.name) ?? '(unnamed)'
          const v = str(p.value)
          return v !== null ? `${n} = ${v}` : n
        }),
      })
    }
  } else if (rt === 'room') {
    const w = num(data.width)
    const h = num(data.height)
    if (w !== null && h !== null) fact('Size', `${w} × ${h} px`)
    if (data.persistent === true) fact('Persistent', 'Yes')
    if (str(data.parentRoom) && gmResolveProjectPath(relPath, data.parentRoomPath) === null) fact('Parent room', str(data.parentRoom))
    const used = (Array.isArray(data.objectsUsed) ? data.objectsUsed.filter(isObj) : []).filter((o) => str(o.name) !== null)
    const truncated = data.objectsTruncated === true
    const loose = used.filter((o) => gmResolveProjectPath(relPath, o.path) === null)
    fact('Instances', `${plural(num(data.instances) ?? 0, 'instance')} of ${truncated ? 'more than ' : ''}${plural(used.length, 'object')}`)
    const kinds = isObj(data.layerKinds) ? Object.entries(data.layerKinds).filter(([, n]) => typeof n === 'number') : []
    fact('Layers', `${num(data.layers) ?? 0}${kinds.length ? ` (${kinds.map(([k, n]) => `${String(n)} ${k.toLowerCase()}`).join(', ')})` : ''}`)
    if (Array.isArray(data.views)) {
      const active = data.views.filter((v) => isObj(v) && v.visible === true)
      if (data.enableViews === true || active.length > 0) {
        fact('Views', active.length ? `${plural(active.length, 'active view')}` : 'Views enabled (none active)')
      }
    }
    if (data.hasCreationCode === true) fact('Creation code', 'Present (not read)')
    if (loose.length) view.sections.push({ heading: `Objects without a usable path (${loose.length})`, items: loose.map((o) => `${String(o.name)} ×${num(o.count) ?? 1}`) })
    if (truncated) view.notes.push('GameGrid stopped at 500 different objects in this room, so more are placed than are counted or listed.')
  } else if (rt === 'project') {
    fact('Made with', str(data.ideVersion) ? `GameMaker ${String(data.ideVersion)}` : null)
    const tgs = Array.isArray(data.textureGroups) ? data.textureGroups.filter((x): x is string => typeof x === 'string') : []
    if (tgs.length) fact('Texture groups', tgs.join(', '))
    const ags = Array.isArray(data.audioGroups) ? data.audioGroups.filter((x): x is string => typeof x === 'string') : []
    if (ags.length) fact('Audio groups', ags.join(', '))
    const inc = num(data.includedFiles)
    if (inc !== null && inc > 0) fact('Included files', String(inc))
    const cfgs = Array.isArray(data.configs) ? data.configs.filter((x): x is string => typeof x === 'string') : []
    if (cfgs.length) fact('Configs', cfgs.join(', '))
    const resources = isObj(data.resources) ? Object.entries(data.resources).filter(([, n]) => typeof n === 'number') : []
    if (resources.length) view.sections.push({ heading: 'Resources', items: resources.map(([k, n]) => `${k}: ${String(n)}`) })
    const order = Array.isArray(data.roomOrder) ? data.roomOrder.filter(isObj) : []
    if (order.length) view.sections.push({ heading: `Room order (${order.length})`, items: order.map((r, i) => `${i + 1}. ${str(r.name) ?? '(unnamed)'}`) })
  } else if (rt === 'tileset') {
    const tw = num(data.tileWidth)
    const th = num(data.tileHeight)
    if (tw !== null && th !== null) fact('Tile size', `${tw} × ${th} px`)
    const tc = num(data.tileCount)
    if (tc !== null) fact('Tiles', plural(tc, 'tile'))
    const xoff = num(data.tilexoff) ?? 0
    const yoff = num(data.tileyoff) ?? 0
    const hsep = num(data.tilehsep) ?? 0
    const vsep = num(data.tilevsep) ?? 0
    if (xoff || yoff || hsep || vsep) fact('Offset / separation', `offset (${xoff}, ${yoff}), gap (${hsep}, ${vsep}) px`)
    if (str(data.sprite) && gmResolveProjectPath(relPath, data.spritePath) === null) fact('Sprite', str(data.sprite))
    const anims = Array.isArray(data.animations) ? data.animations.filter(isObj) : []
    if (anims.length) fact('Tile animations', `${plural(anims.length, 'animation')}${num(data.animationSpeed) !== null ? ` · ${num(data.animationSpeed)} fps` : ''}`)
    const auto = num(data.autoTileSets)
    if (auto !== null && auto > 0) fact('Auto-tile sets', String(auto))
  } else if (rt === 'sound') {
    fact('Audio file', str(data.soundFile))
    fact('Compression', gmSoundCompressionText(data.compression))
    fact('Channels', gmSoundChannelText(data.channelType))
    const sr = num(data.sampleRate)
    if (sr !== null) fact('Sample rate', `${(sr / 1000).toFixed(1).replace(/\.0$/, '')} kHz`)
    const br = num(data.bitRate)
    if (br !== null) fact('Bitrate', `${br} kbps`)
    const vol = num(data.volume)
    if (vol !== null) fact('Volume', `${Math.round(vol * 100)}%`)
    const dur = num(data.duration)
    if (dur !== null && dur > 0) fact('Duration', `${dur.toFixed(2)} s`)
    fact('Audio group', str(data.audioGroup))
  } else if (rt === 'font') {
    fact('Font family', str(data.fontName))
    const sz = num(data.size)
    const styles = [data.bold === true ? 'bold' : null, data.italic === true ? 'italic' : null].filter(Boolean).join(', ')
    if (sz !== null) fact('Size', `${sz} pt${styles ? ` (${styles})` : ''}`)
    if (data.usesSDF === true) fact('Rendering', `SDF${num(data.sdfSpread) !== null ? ` (spread ${num(data.sdfSpread)})` : ''}`)
    const gc = num(data.glyphCount)
    if (gc !== null) fact('Glyphs', plural(gc, 'glyph'))
    fact('Texture group', str(data.textureGroup))
  } else if (rt === 'path') {
    fact('Curve', gmPathKindText(data.kind))
    fact('Closed loop', data.closed === true ? 'Yes' : 'No')
    if (data.kind === 1 && num(data.precision) !== null) fact('Precision', String(num(data.precision)))
    const pc = num(data.pointCount)
    if (pc !== null) fact('Points', plural(pc, 'point'))
  } else if (rt === 'animcurve') {
    fact('Interpolation', gmCurveFunctionText(data.curveFunction))
    const chs = Array.isArray(data.channels) ? data.channels.filter(isObj) : []
    fact('Channels', plural(chs.length, 'channel'))
    if (chs.length) {
      view.sections.push({
        heading: `Channels (${chs.length})`,
        items: chs.map((c) => `${str(c.name) ?? 'channel'} (${Array.isArray(c.points) ? c.points.length : 0} points)`),
      })
    }
  } else if (rt === 'sequence') {
    const len = num(data.length)
    if (len !== null) fact('Length', plural(len, 'frame'))
    const speed = gmSpeedText(data.playbackSpeed, data.playbackSpeedType)
    const mode = gmPlaybackText(data.playback)
    fact('Playback', speed && mode ? `${speed} (${mode.toLowerCase()})` : speed ?? mode)
    const kinds = isObj(data.trackKinds) ? Object.entries(data.trackKinds).filter(([, n]) => typeof n === 'number') : []
    fact('Tracks', `${num(data.trackCount) ?? 0}${kinds.length ? ` (${kinds.map(([k, n]) => `${String(n)} ${k.toLowerCase()}`).join(', ')})` : ''}`)
  } else if (rt === 'particles') {
    const ec = num(data.emitterCount) ?? 0
    fact('Emitters', plural(ec, 'emitter'))
    const emitters = Array.isArray(data.emitters) ? data.emitters.filter((x): x is string => typeof x === 'string') : []
    if (emitters.length) view.sections.push({ heading: `Emitters (${emitters.length})`, items: emitters })
  } else if (rt === 'shader') {
    fact('Language', gmShaderTypeText(data.shaderType))
    view.notes.push('Shader source files are tracked as code and never read or previewed.')
  } else if (rt === 'timeline') {
    const mc = num(data.momentCount) ?? 0
    fact('Moments', plural(mc, 'moment'))
    const moments = Array.isArray(data.moments) ? data.moments.filter((x): x is number => typeof x === 'number') : []
    if (moments.length) view.sections.push({ heading: `Steps (${moments.length})`, items: moments.map((m) => `Step ${m}`) })
  } else if (rt === 'script') {
    if (data.isDnD === true) fact('Style', 'GML Visual (DnD)')
    else if (data.isCompatibility === true) fact('Style', 'Compatibility script')
    view.notes.push('Script source code is never read or previewed.')
  } else if (rt === 'note') {
    fact('Kind', 'Note')
  } else if (rt === 'extension') {
    fact('Version', str(data.extensionVersion))
    const fc = num(data.fileCount)
    if (fc !== null) fact('Files', plural(fc, 'file'))
  } else {
    fact('Kind', rt)
  }
  return view
}
