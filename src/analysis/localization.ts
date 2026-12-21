/**
 * Clean-room bounded Localization analyzer for GNU gettext (`.po`, `.pot`) and
 * Unreal Engine binary `.locres` (`FTextLocalizationResource`) files (max 4 MiB).
 */
import type { AnalysisResult, Analyzer, FileDoc } from './types'

export const LOCALIZATION_MAX_BYTES = 4 * 1024 * 1024
const MAX_SAMPLE_ISSUES = 15
const MAX_SAMPLE_KEYS = 20

const EXTS = new Set(['po', 'pot', 'locres'])

// Standard Unreal FTextLocalizationResource Magic GUID bytes (16 bytes LE).
const LOCRES_MAGIC = [
  0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc, 0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b,
]

export interface LocalizationIssue {
  kind: 'missing' | 'fuzzy' | 'placeholder-mismatch' | 'length-overflow'
  key: string
  detail: string
}

export interface LocalizationMetadata {
  format: 'po' | 'pot' | 'locres'
  supported: boolean
  language?: string
  version?: number
  totalKeys: number
  translatedKeys: number
  missingKeys: number
  fuzzyKeys: number
  placeholderMismatches: number
  lengthOverflows: number
  longestValueLength?: number
  namespaceCount?: number
  sampleKeys: string[]
  sampleIssues: LocalizationIssue[]
  warnings: string[]
}

const PLACEHOLDER_RE = /(?:\{\d+(?:,[^}]+)?\}|\{[A-Za-z_][A-Za-z0-9_.-]*\}|%(?:\d+\$)?[-+ #0]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[sdifuxXoeEgGc])/g

function extractPlaceholders(s: string): string[] {
  const hits = s.match(PLACEHOLDER_RE)
  if (!hits) return []
  return [...hits].sort()
}

function unquotePo(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return ''
  const inner = trimmed.slice(1, -1)
  return inner
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '\r')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
}

function cleanText(s: string, maxLen = 96): string {
  const c = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return c.length > maxLen ? c.slice(0, maxLen - 1) + '…' : c
}

/** Pure parser for GNU gettext `.po` and `.pot` files. */
export function parseGettextPo(text: string, format: 'po' | 'pot'): LocalizationMetadata {
  const lines = text.split(/\r?\n/)
  let language: string | undefined
  let totalKeys = 0
  let translatedKeys = 0
  let missingKeys = 0
  let fuzzyKeys = 0
  let placeholderMismatches = 0
  let lengthOverflows = 0
  let longestValueLength = 0
  const sampleKeys: string[] = []
  const sampleIssues: LocalizationIssue[] = []
  const warnings: string[] = []

  let fuzzy = false
  let msgid = ''
  let msgstr = ''
  let pluralStrs: string[] = []
  let activeField: 'msgid' | 'msgid_plural' | 'msgstr' | 'msgstr_plural' | null = null
  let hasEntry = false

  const flush = () => {
    if (!hasEntry) return
    if (msgid === '') {
      // Header entry: look for Language metadata.
      const m = /^Language:\s*([^\r\n\\]+)/im.exec(msgstr)
      if (m && m[1]?.trim()) language = cleanText(m[1].trim(), 32)
    } else {
      totalKeys++
      const keyPreview = cleanText(msgid, 64)
      if (sampleKeys.length < MAX_SAMPLE_KEYS) sampleKeys.push(keyPreview)
      const effectiveTarget = pluralStrs.length > 0 ? pluralStrs[0] ?? '' : msgstr
      if (effectiveTarget.length > longestValueLength) longestValueLength = effectiveTarget.length

      if (fuzzy) {
        fuzzyKeys++
        if (sampleIssues.length < MAX_SAMPLE_ISSUES) {
          sampleIssues.push({ kind: 'fuzzy', key: keyPreview, detail: 'Marked fuzzy for review' })
        }
      }
      if (!effectiveTarget.trim()) {
        missingKeys++
        if (format === 'po' && sampleIssues.length < MAX_SAMPLE_ISSUES) {
          sampleIssues.push({ kind: 'missing', key: keyPreview, detail: 'Empty translation' })
        }
      } else {
        translatedKeys++
        const srcPh = extractPlaceholders(msgid)
        const tgtPh = extractPlaceholders(effectiveTarget)
        if (srcPh.join('|') !== tgtPh.join('|')) {
          placeholderMismatches++
          if (sampleIssues.length < MAX_SAMPLE_ISSUES) {
            sampleIssues.push({
              kind: 'placeholder-mismatch',
              key: keyPreview,
              detail: `Expected [${srcPh.join(', ')}] got [${tgtPh.join(', ')}]`,
            })
          }
        }
        const overflowLimit = Math.max(60, Math.ceil(msgid.length * 1.6))
        if (effectiveTarget.length > overflowLimit) {
          lengthOverflows++
          if (sampleIssues.length < MAX_SAMPLE_ISSUES) {
            sampleIssues.push({
              kind: 'length-overflow',
              key: keyPreview,
              detail: `${effectiveTarget.length} chars vs ${msgid.length} source`,
            })
          }
        }
      }
    }
    hasEntry = false
    fuzzy = false
    msgid = ''
    msgstr = ''
    pluralStrs = []
    activeField = null
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      flush()
      continue
    }
    if (line.startsWith('#')) {
      if (line.startsWith('#,') && /\bfuzzy\b/i.test(line)) fuzzy = true
      continue
    }
    if (line.startsWith('msgid_plural ')) {
      hasEntry = true
      activeField = 'msgid_plural'
      continue
    }
    if (line.startsWith('msgid ')) {
      if (hasEntry && activeField && activeField.startsWith('msgstr')) flush()
      hasEntry = true
      msgid = unquotePo(line.slice(6))
      activeField = 'msgid'
      continue
    }
    const pluralM = /^msgstr\[(\d+)\]\s+(.*)$/.exec(line)
    if (pluralM) {
      hasEntry = true
      const idx = Number(pluralM[1])
      if (Number.isInteger(idx) && idx >= 0 && idx < 16) {
        pluralStrs[idx] = unquotePo(pluralM[2] ?? '')
      }
      activeField = 'msgstr_plural'
      continue
    }
    if (line.startsWith('msgstr ')) {
      hasEntry = true
      msgstr = unquotePo(line.slice(7))
      activeField = 'msgstr'
      continue
    }
    if (line.startsWith('"') && activeField) {
      const piece = unquotePo(line)
      if (activeField === 'msgid') msgid += piece
      else if (activeField === 'msgstr') msgstr += piece
      else if (activeField === 'msgstr_plural' && pluralStrs.length > 0) {
        pluralStrs[pluralStrs.length - 1] = (pluralStrs[pluralStrs.length - 1] ?? '') + piece
      }
    }
  }
  flush()

  if (format === 'po' && missingKeys > 0) {
    warnings.push(`${missingKeys} key${missingKeys === 1 ? ' is' : 's are'} missing translations.`)
  }
  if (placeholderMismatches > 0) {
    warnings.push(`${placeholderMismatches} translation${placeholderMismatches === 1 ? '' : 's'} have mismatched format placeholders.`)
  }

  return {
    format,
    supported: true,
    ...(language ? { language } : {}),
    totalKeys,
    translatedKeys,
    missingKeys,
    fuzzyKeys,
    placeholderMismatches,
    lengthOverflows,
    longestValueLength,
    sampleKeys,
    sampleIssues,
    warnings,
  }
}

const UTF8_DECODER = new TextDecoder('utf-8')
const UTF16LE_DECODER = new TextDecoder('utf-16le')

function readFString(bytes: Uint8Array, dv: DataView, state: { pos: number }): string | null {
  if (state.pos + 4 > bytes.byteLength) return null
  const len = dv.getInt32(state.pos, true)
  state.pos += 4
  if (len === 0) return ''
  if (len > 0) {
    if (len > 65_536 || state.pos + len > bytes.byteLength) return null
    const out = UTF8_DECODER.decode(bytes.subarray(state.pos, state.pos + len - 1))
    state.pos += len
    return out
  }
  const units = -len
  if (units > 65_536 || units * 2 > bytes.byteLength - state.pos) return null
  const out = UTF16LE_DECODER.decode(bytes.subarray(state.pos, state.pos + (units - 1) * 2))
  state.pos += units * 2
  return out
}

/** Pure bounds-checked reader for Unreal Engine `.locres` (`FTextLocalizationResource`). */
export function parseUnrealLocres(bytes: Uint8Array): LocalizationMetadata {
  const empty: LocalizationMetadata = {
    format: 'locres',
    supported: false,
    totalKeys: 0,
    translatedKeys: 0,
    missingKeys: 0,
    fuzzyKeys: 0,
    placeholderMismatches: 0,
    lengthOverflows: 0,
    sampleKeys: [],
    sampleIssues: [],
    warnings: [],
  }
  if (bytes.byteLength < 25) {
    return { ...empty, warnings: ['Truncated .locres header.'] }
  }
  for (let i = 0; i < LOCRES_MAGIC.length; i++) {
    if (bytes[i] !== LOCRES_MAGIC[i]) {
      return { ...empty, warnings: ['Unrecognized Unreal .locres magic GUID.'] }
    }
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = bytes[16]!
  if (version > 3) {
    return { ...empty, version, warnings: [`Unsupported .locres version ${version}.`] }
  }

  const low = dv.getUint32(17, true)
  const high = dv.getUint32(21, true)
  const strOffset = high * 0x1_0000_0000 + low
  if (!Number.isSafeInteger(strOffset) || strOffset < 25 || strOffset + 4 > bytes.byteLength) {
    return { ...empty, version, warnings: ['Invalid localized string table offset in .locres.'] }
  }

  // Read localized string array first.
  const strState = { pos: strOffset }
  const strCount = dv.getInt32(strState.pos, true)
  strState.pos += 4
  if (strCount < 0 || strCount > 200_000) {
    return { ...empty, version, warnings: ['Invalid localized string count in .locres.'] }
  }

  let translatedKeys = 0
  let missingKeys = 0
  let longestValueLength = 0
  let strReadCount = 0
  for (let i = 0; i < strCount; i++) {
    const val = readFString(bytes, dv, strState)
    if (val === null) break
    if (version >= 2) {
      if (strState.pos + 4 > bytes.byteLength) break
      strState.pos += 4 // refCount
    }
    strReadCount++
    if (val.trim()) translatedKeys++
    else missingKeys++
    if (val.length > longestValueLength) longestValueLength = val.length
  }

  // Read namespace/key counts from header body.
  const body = { pos: 25 }
  let totalEntries = 0
  let namespaceCount = 0
  const sampleKeys: string[] = []
  if (version >= 2 && body.pos + 4 <= bytes.byteLength) {
    totalEntries = dv.getUint32(body.pos, true)
    body.pos += 4
  }
  if (body.pos + 4 <= bytes.byteLength) {
    const nsCount = dv.getUint32(body.pos, true)
    body.pos += 4
    if (nsCount <= 50_000) {
      namespaceCount = nsCount
      for (let n = 0; n < nsCount && body.pos < strOffset && sampleKeys.length < MAX_SAMPLE_KEYS; n++) {
        if (version >= 2) {
          if (body.pos + 4 > strOffset) break
          body.pos += 4 // ns hash
        }
        const nsName = readFString(bytes, dv, body)
        if (nsName === null || body.pos + 4 > strOffset) break
        const keyCount = dv.getUint32(body.pos, true)
        body.pos += 4
        for (let k = 0; k < keyCount && body.pos < strOffset; k++) {
          if (version >= 2) {
            if (body.pos + 4 > strOffset) break
            body.pos += 4 // key hash
          }
          const keyName = readFString(bytes, dv, body)
          if (keyName === null || body.pos + 8 > strOffset) break
          body.pos += 8 // sourceStringHash + localizedStringIndex
          if (sampleKeys.length < MAX_SAMPLE_KEYS) {
            sampleKeys.push(cleanText(nsName ? `${nsName}:${keyName}` : keyName, 64))
          }
        }
      }
    }
  }

  const totalKeys = totalEntries > 0 ? totalEntries : strReadCount
  const warnings: string[] = []
  if (missingKeys > 0) warnings.push(`${missingKeys} localized string${missingKeys === 1 ? ' is' : 's are'} empty.`)

  return {
    format: 'locres',
    supported: true,
    version,
    totalKeys,
    translatedKeys,
    missingKeys,
    fuzzyKeys: 0,
    placeholderMismatches: 0,
    lengthOverflows: 0,
    longestValueLength,
    namespaceCount,
    sampleKeys,
    sampleIssues: [],
    warnings,
  }
}

const extOf = (file: FileDoc): string => (file.ext ?? file.name?.split('.').pop() ?? '').toLowerCase().replace(/^\./, '')

export const localizationAnalyzer: Analyzer = {
  id: 'localization',
  version: 1,
  exts: ['po', 'pot', 'locres'],
  accepts(file) {
    return EXTS.has(extOf(file))
  },
  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    if (signal?.aborted) throw new Error('Localization analysis aborted')
    const ext = extOf(file)
    const bytes = await access.readBytes(file.id, LOCALIZATION_MAX_BYTES)
    const meta =
      ext === 'locres'
        ? parseUnrealLocres(bytes)
        : parseGettextPo(new TextDecoder('utf-8', { fatal: false }).decode(bytes), ext === 'pot' ? 'pot' : 'po')

    const tags = ['localization', `loc-${meta.format}`]
    if (meta.missingKeys > 0 && ext !== 'pot') tags.push('loc-missing-keys')
    if (meta.fuzzyKeys > 0) tags.push('loc-fuzzy')
    if (meta.placeholderMismatches > 0) tags.push('loc-placeholder-mismatch')
    return {
      tags,
      metadata: meta as unknown as Record<string, unknown>,
      references: [],
    }
  },
}
