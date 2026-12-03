/**
 * GameMaker analyzer (.yy, .yyp). Reads the JSON-like text through FileAccess and resolves sprite
 * frame PNGs next to the .yy through resolveSibling. Event code lives in script files, which are
 * never read. Contract: docs/contracts/step-6-engine.md §3.
 */
import { EngineParseError } from '@/engine/errors'
import { describeYy } from '@/engine/gamemaker/model'
import { parseYy } from '@/engine/gamemaker/yy'
import { capText, LIMITS } from '@/engine/limits'
import { gmResolveProjectPath } from '@/lib/gamemakerView'
import { windowsNameIssues } from '@/storage/paths'

import type { FileAccess } from '@/storage/fileAccess'

import './gamemakerKinds'
import { notApplicable } from './quakeRead'
import type { Analyzer, FileDoc } from './types'

const EXTS = new Set(['yy', 'yyp'])
const MAX_FRAMES_LISTED = 1024

/** A frame name is a plain file name: no separators, drive letters, encodings or dot names. */
const PLAIN_NAME = /^[^/\\:*?"<>|%\u0000-\u001f]+$/

/** Whether the first non-blank byte (after an optional BOM) is `{`: otherwise the .yy is not GameMaker JSON (e.g. a Bison grammar, which is code). */
function startsLikeJson(head: Uint8Array): boolean {
  let i = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d)) i++
  return head[i] === 0x7b
}

/**
 * The first `n` bytes. The stream is read to its natural end (the range already limits it) and is
 * never cancelled: cancelling a file stream mid-read crashed the Node process on Windows.
 */
async function readHead(access: FileAccess, id: string | number, n: number): Promise<Uint8Array> {
  const reader = (await access.openRead(id, { start: 0, end: n })).getReader()
  const out = new Uint8Array(n)
  let len = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const take = Math.min(value.length, n - len)
    if (take > 0) out.set(value.subarray(0, take), len)
    len += take
  }
  return out.subarray(0, len)
}

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

export const gamemakerAnalyzer: Analyzer = {
  id: 'gamemaker',
  // 2: a .yy that is not GameMaker JSON stores nothing. The new version removes the rows version 1 stored.
  // 3: IDE folder, object references and events, room layer kinds and objects used, IDE version.
  // 4: references (an object's sprite, mask, parent and collisions; a room's objects, backgrounds and tilesets).
  // 5: an object also stores its mask's path, so the page can tell a mask it could not link from one it did.
  version: 5,
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    if (extOf(file) === 'yy' && !startsLikeJson(await readHead(access, file.id, 64))) {
      return notApplicable()
    }
    const bytes = await access.readBytes(file.id, LIMITS.textBytes + 1)
    if (bytes.byteLength > LIMITS.textBytes) throw new EngineParseError('gamemaker', 'file is too large')
    const res = describeYy(parseYy(new TextDecoder('utf-8').decode(bytes)), extOf(file))

    const tags = ['gamemaker']
    const references: { kind: string; targetPath: string }[] = []
    const refsOf = (list: { kind: string; path: string }[]) => {
      for (const r of list) {
        const targetPath = gmResolveProjectPath(file.relPath, r.path)
        if (targetPath !== null) references.push({ kind: r.kind, targetPath })
      }
    }
    let truncated = false
    const cap = (s: string | null): string | null => {
      if (s !== null && s.length > LIMITS.storedString) truncated = true
      return s === null ? null : capText(s)
    }
    const metadata: Record<string, unknown> = { name: cap(res.name) }
    if ('folder' in res && res.folder !== undefined) metadata.folder = cap(res.folder)
    switch (res.type) {
      case 'sprite': {
        metadata.resourceType = 'sprite'
        metadata.frames = res.frameCount
        const frameFiles: { ref: string; fileRecordId: string | number | null }[] = []
        for (const n of res.frameNames.slice(0, MAX_FRAMES_LISTED)) {
          signal?.throwIfAborted()
          const ref = `${n}.png`
          if (ref.length > LIMITS.storedString) truncated = true
          let id: string | number | null = null
          try {
            if (!PLAIN_NAME.test(n) || n === '.' || n === '..' || windowsNameIssues(n).length || windowsNameIssues(ref).length) throw new Error('not a plain file name')
            id = (await access.resolveSibling(file.id, ref))?.id ?? null
          } catch {
            id = null // a frame name that escapes the folder or is malformed stays unresolved
          }
          frameFiles.push({ ref: capText(ref), fileRecordId: id })
        }
        metadata.frameFiles = frameFiles
        if (res.frameNames.length > MAX_FRAMES_LISTED) truncated = true
        if (res.framesSkipped > 0) metadata.framesSkipped = res.framesSkipped
        if (res.playbackSpeedType !== undefined) metadata.playbackSpeedType = typeof res.playbackSpeedType === 'string' ? cap(res.playbackSpeedType) : res.playbackSpeedType
        for (const k of ['width', 'height', 'playbackSpeed', 'origin', 'xorigin', 'yorigin'] as const) {
          if (res[k] !== undefined) metadata[k] = res[k]
        }
        tags.push('gm-sprite')
        if (res.frameCount > 1) tags.push('animated')
        break
      }
      case 'room':
        metadata.resourceType = 'room'
        if (res.width !== undefined) metadata.width = res.width
        if (res.height !== undefined) metadata.height = res.height
        metadata.layers = res.layers
        metadata.instances = res.instances
        metadata.layerKinds = Object.fromEntries(Object.entries(res.layerKinds).slice(0, LIMITS.storedKeys))
        metadata.objectsUsed = res.objectsUsed.map((o) => ({ name: capText(o.name), path: cap(o.path), count: o.count }))
        if (res.objectsTruncated) {
          metadata.objectsTruncated = true
          truncated = true
        }
        refsOf(res.refs)
        tags.push('gm-room')
        break
      case 'object':
        metadata.resourceType = 'object'
        metadata.sprite = cap(res.sprite)
        metadata.spritePath = cap(res.spritePath)
        metadata.parent = cap(res.parent)
        metadata.parentPath = cap(res.parentPath)
        metadata.mask = cap(res.mask)
        metadata.maskPath = cap(res.maskPath)
        metadata.events = res.events
        metadata.eventList = res.eventList.map((e) => (e.collision === undefined ? { type: e.type, num: e.num } : { type: e.type, num: e.num, collision: capText(e.collision) }))
        if (res.events > res.eventList.length) truncated = true
        refsOf(res.refs)
        tags.push('gm-object')
        break
      case 'project':
        metadata.resourceType = 'project'
        {
          const entries = Object.entries(res.resources)
          if (entries.length > LIMITS.storedKeys) truncated = true
          metadata.resources = Object.fromEntries(entries.slice(0, LIMITS.storedKeys))
        }
        if (res.ideVersion !== undefined) metadata.ideVersion = res.ideVersion
        tags.push('gm-project')
        break
      default:
        metadata.resourceType = res.resourceType
    }
    if (truncated) metadata.truncated = true
    // Always a list (empty for other resources) so that rows of an older version are retired.
    return { tags, metadata, references }
  },
}
