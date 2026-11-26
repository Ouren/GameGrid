/**
 * What may be stored of a string copied from a Quake-family file (docs/engines/quake.md §5). Stored
 * rows are shown on the file page and readable through the REST API, and absolute paths reveal user
 * names. So free text that holds an absolute path is not stored at all, and a name that is one is cut
 * to its last part. Every pattern here is linear.
 */
import { capText } from '../limits'
import { displayText } from './text'

/**
 * A drive letter and a slash, where the letter does not end a longer word (`http://` is not one).
 * Quake titles write line breaks as a backslash and a letter, which may sit right before the drive.
 */
const DRIVE = /(?:^|[^a-z0-9]|\\[a-z])[a-z]:[\\/]/i
/**
 * A network share or a well-known Unix root, at the start of a word or right after a literal line
 * break (see DRIVE).
 */
const ROOTED = /(?:^|[\s"'=(:;,|\[<]|\\[a-z])(?:\\\\[^\\\s]|\/(?:home|users|volumes|mnt|media|root|tmp|var|opt|private)\/)/i
/** A share written with forward slashes. Not after ':', so that a web address is not one. */
const SHARE = /(?:^|[\s"'=(;,|\[<]|\\[a-z])\/\/[^\/\s]+\/[^\/\s]/i

function holdsAbsolutePath(value: string): boolean {
  if (value.startsWith('/') && value.indexOf('/', 1) !== -1) return true
  return value.startsWith('\\\\') || DRIVE.test(value) || ROOTED.test(value) || SHARE.test(value) || /file:[\\/]/i.test(value)
}

export interface Stored {
  text: string
  /** True when the string was cut to the stored length. */
  cut: boolean
}

function stored(value: string): Stored {
  const text = capText(value)
  return { text: displayText(text), cut: text.length < value.length }
}

/**
 * A name (texture, classname) cut to what may be kept, control characters still in it: a path is cut
 * to its last part before the length cap. Cheap enough for every name in a file; run displayText only
 * on those that are stored (it is costly on long runs of control characters).
 */
export function keptName(value: string): Stored {
  let name = value
  if (holdsAbsolutePath(value)) {
    const tail = value.slice(Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1)
    name = tail.slice(tail.lastIndexOf(':') + 1) || '(path removed)'
  }
  const text = capText(name)
  return { text, cut: text.length < name.length }
}

/** A name ready to store. */
export function storedName(value: string): Stored {
  const kept = keptName(value)
  return { text: displayText(kept.text), cut: kept.cut }
}

/** Free text (title, sky, header hints). Null when absent, empty or holding an absolute path. */
export function storedFreeText(value: string | undefined): { text: string | null; cut: boolean } {
  if (value === undefined || value === '' || holdsAbsolutePath(value)) return { text: null, cut: false }
  return stored(value)
}
