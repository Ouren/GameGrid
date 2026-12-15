/**
 * Godot's two sidecar files, the pure part (docs/engines/godot.md, "Sidecars"): the `.import` record
 * beside an imported file (INI-like ConfigFile text) and the `.uid` file beside a script or shader (one
 * `uid://` line). Only a handful of values are kept; `path=` (it points into `.godot/`) and everything
 * else is never looked at. Pure TypeScript. Every input is untrusted, every check is linear, never throws.
 */
import { capText } from '../limits'
import { isGodotUid, isResPath } from '../quake/funcgodot'

/** A sidecar is normally a few lines, though rigged 3D `.glb.import` files can reach ~100+ KiB; larger ones are not read. */
export const SIDECAR_MAX_BYTES = 1024 * 1024

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

export interface ImportRecord {
  importer: string
  type?: string
  /** Only a well-formed `uid://` value. */
  uid?: string
  /** Only a well-formed `res://` file path. */
  sourceFile?: string
  /** A value was longer than the stored limit and was cut. */
  truncated?: true
}

/** The text inside one pair of quotes; null for anything else (an escape or an inner quote is not trusted). */
function quoted(raw: string): string | null {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return null
  const inner = raw.slice(1, -1)
  return inner.includes('"') || inner.includes('\\') ? null : inner
}

/**
 * `[remap]` importer, type and uid, and `[deps]` source_file. Keys are exact (case), the last value of a
 * key wins, a section that comes again is read again. Null when there is no `[remap]` importer: then the
 * text is not an import record. The caller checks the size.
 */
export function parseImportRecord(text: string): ImportRecord | null {
  let section = ''
  let importer: string | null = null
  let type: string | null = null
  let uid: string | null = null
  let source: string | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim() // a byte order mark and a carriage return count as white space
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line
      continue
    }
    if (section !== '[remap]' && section !== '[deps]') continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const value = quoted(line.slice(eq + 1).trim())
    if (section === '[remap]') {
      if (key === 'importer') importer = value
      else if (key === 'type') type = value
      else if (key === 'uid') uid = value
    } else if (key === 'source_file') source = value
  }
  if (importer === null || importer === '') return null
  const out: ImportRecord = { importer: '' }
  let cut = false
  const text1 = (v: string): string => {
    if (v.length > 1024) cut = true
    return capText(v).replace(CONTROL, '')
  }
  out.importer = text1(importer)
  if (type !== null && type !== '') out.type = text1(type)
  if (uid !== null && isGodotUid(uid)) out.uid = uid
  if (source !== null && isResPath(source)) out.sourceFile = source
  if (cut) out.truncated = true
  return out.importer === '' ? null : out
}

/** The uid of a `.uid` file: exactly one line, `uid://...`, and nothing else. Null otherwise. */
export function parseUidFile(text: string): string | null {
  const line = text.trim() // a byte order mark, the line ending and a trailing newline are not content
  return !line.includes('\n') && isGodotUid(line) ? line : null
}
