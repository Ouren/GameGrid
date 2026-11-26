/**
 * Text helpers for the Quake-family readers (docs/engines/quake.md §1.1, §6). Linear time, no
 * recursion. Nothing here throws on any byte input.
 */

/** Code points for bytes 0x80..0x9F in windows-1252. Every other byte maps to itself. */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
]

const CHUNK = 8192
/** Up to this length V8 builds a concatenated string flat, so appending costs no extra memory. */
const SHORT = 12
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true })

export function hasBom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
}

/**
 * Strict UTF-8 check (no overlong forms, surrogates or values above U+10FFFF). Checked by hand so
 * that decoding many short non-UTF-8 strings does not throw and catch once for each.
 */
function isStrictUtf8(bytes: Uint8Array): boolean {
  const n = bytes.length
  let i = 0
  while (i < n) {
    const lead = bytes[i]!
    if (lead < 0x80) {
      i++
      continue
    }
    let extra: number
    // The allowed range of the first continuation byte depends on the lead byte.
    let low = 0x80
    let high = 0xbf
    if (lead >= 0xc2 && lead <= 0xdf) {
      extra = 1
    } else if (lead >= 0xe0 && lead <= 0xef) {
      extra = 2
      if (lead === 0xe0) low = 0xa0
      else if (lead === 0xed) high = 0x9f
    } else if (lead >= 0xf0 && lead <= 0xf4) {
      extra = 3
      if (lead === 0xf0) low = 0x90
      else if (lead === 0xf4) high = 0x8f
    } else {
      return false
    }
    if (i + extra >= n) return false
    const first = bytes[i + 1]!
    if (first < low || first > high) return false
    for (let k = 2; k <= extra; k++) {
      if ((bytes[i + k]! & 0xc0) !== 0x80) return false
    }
    i += extra + 1
  }
  return true
}

const windows1252Unit = (byte: number): number => (byte >= 0x80 && byte <= 0x9f ? CP1252_HIGH[byte - 0x80]! : byte)

function decodeWindows1252(bytes: Uint8Array): string {
  // A file can hold millions of short strings: these allocate no buffers.
  if (bytes.length <= SHORT) {
    let text = ''
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(windows1252Unit(bytes[i]!))
    return text
  }
  const units = new Uint16Array(Math.min(bytes.length, CHUNK))
  const parts: string[] = []
  for (let start = 0; start < bytes.length; start += CHUNK) {
    const length = Math.min(CHUNK, bytes.length - start)
    for (let i = 0; i < length; i++) units[i] = windows1252Unit(bytes[start + i]!)
    parts.push(String.fromCharCode.apply(null, units.subarray(0, length) as unknown as number[]))
  }
  return parts.join('')
}

/** Strict UTF-8, else windows-1252. A leading U+FEFF is kept: this is for strings inside a file. */
export function decodeRawText(bytes: Uint8Array): string {
  return isStrictUtf8(bytes) ? utf8.decode(bytes) : decodeWindows1252(bytes)
}

/** Strict UTF-8, else windows-1252; strips a BOM. */
export function decodeMapText(bytes: Uint8Array): string {
  return decodeRawText(hasBom(bytes) ? bytes.subarray(3) : bytes)
}

/** Control characters replaced with a space. */
export function displayText(s: string): string {
  return s.replace(/\p{Cc}/gu, ' ')
}

const MAX_WAD_NAMES = 64
const MAX_WAD_NAME_CHARS = 255

/**
 * Strips spaces, tabs, line breaks and the other characters up to U+0020 from both ends. By hand: an
 * end-anchored regular expression can take quadratic time.
 */
function trimBlank(s: string): string {
  let start = 0
  let end = s.length
  while (start < end && s.charCodeAt(start) <= 0x20) start++
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--
  return s.slice(start, end)
}

/** File names from the worldspawn `wad` value. Folders and drive letters are never kept. */
export function wadFileNames(value: string): string[] {
  return wadList(value).names
}

/** wadFileNames, saying also whether a name or the list was cut. */
export function wadList(value: string): { names: string[]; cut: boolean } {
  const names: string[] = []
  const seen = new Set<string>()
  let cut = false
  for (const entry of value.split(';')) {
    const path = entry.replaceAll('\\', '/')
    let name = path.slice(path.lastIndexOf('/') + 1)
    // A drive-relative entry has a drive letter (a crafted one, several) and no slash.
    name = trimBlank(name.slice(name.lastIndexOf(':') + 1))
    if (name === '' || name === '.' || name === '..' || /\p{Cc}/u.test(name)) continue
    if (name.length > MAX_WAD_NAME_CHARS) {
      cut = true
      name = name.slice(0, MAX_WAD_NAME_CHARS)
      const last = name.charCodeAt(name.length - 1)
      if (last >= 0xd800 && last <= 0xdbff) name = name.slice(0, -1)
    }
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    if (names.length >= MAX_WAD_NAMES) return { names, cut: true }
    seen.add(key)
    names.push(name)
  }
  return { names, cut }
}
