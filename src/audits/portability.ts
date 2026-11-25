/** A2: what breaks on another OS, a console or a case-sensitive file system? Paths only. */
import { z } from 'zod'

import type { Audit, AuditFile, Finding } from './types'
import { yieldNow } from './util'

export const MAX_FULL_PATH = 260
export const MAX_SEGMENT_BYTES = 255
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i
const INVALID = /[<>:"\\|?*\u0000-\u001f\u007f]/
const NON_ASCII = /[^\u0000-\u007f]/

/** A file or a folder somewhere in a project, seen once however many files sit under it. */
interface Entry {
  sourceId: string
  parent: string
  name: string
  path: string
  fileId?: number
}

function segmentProblems(name: string): Omit<Finding, 'path'>[] {
  const out: Omit<Finding, 'path'>[] = []
  const stem = name.split('.')[0].trimEnd()
  if (RESERVED.test(stem)) out.push({ severity: 'error', code: 'reserved-name', message: `"${stem}" is a reserved name on Windows, with any extension` })
  if (/[. ]$/.test(name)) out.push({ severity: 'error', code: 'trailing-dot-space', message: 'the name ends in a dot or a space, which Windows removes' })
  if (INVALID.test(name)) out.push({ severity: 'error', code: 'invalid-char', message: 'the name has a character Windows does not allow (< > : " \\ | ? * or a control character)' })
  const bytes = Buffer.byteLength(name, 'utf8')
  if (bytes > MAX_SEGMENT_BYTES) out.push({ severity: 'error', code: 'segment-too-long', message: `the name is ${bytes} bytes long; many file systems stop at ${MAX_SEGMENT_BYTES}` })
  if (NON_ASCII.test(name)) out.push({ severity: 'info', code: 'non-ascii', message: 'the name has non-ASCII characters, which some tools and consoles mishandle' })
  return out
}

async function entriesOf(files: readonly AuditFile[], signal: AbortSignal): Promise<Entry[]> {
  const entries = new Map<string, Entry>()
  let done = 0
  for (const file of files) {
    if (++done % 1000 === 0) await yieldNow(signal)
    const segments = file.relPath.split('/')
    let parent = ''
    segments.forEach((name, i) => {
      const path = parent ? `${parent}/${name}` : name
      const key = `${file.sourceId}\0${path}`
      if (!entries.has(key)) entries.set(key, { sourceId: file.sourceId, parent, name, path, ...(i === segments.length - 1 ? { fileId: file.id } : {}) })
      parent = path
    })
  }
  return [...entries.values()]
}

const about = (e: Entry) => ({ sourceId: e.sourceId, path: e.path, ...(e.fileId !== undefined ? { fileId: e.fileId } : {}) })

export const portabilityAudit: Audit<Record<string, never>> = {
  id: 'portability',
  title: 'Portability',
  question: 'What breaks on another operating system, a console or a case-sensitive file system?',
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const files = await ctx.files()
    const entries = await entriesOf(files, ctx.signal)
    const siblings = new Map<string, Entry[]>()
    let i = 0
    for (const e of entries) {
      if (++i % 1000 === 0) await yieldNow(ctx.signal)
      const key = `${e.sourceId}\0${e.parent}\0${e.name.normalize('NFC').toLowerCase()}`
      const list = siblings.get(key)
      if (list) list.push(e)
      else siblings.set(key, [e])
      for (const problem of segmentProblems(e.name)) yield { ...about(e), ...problem }
    }
    for (const group of siblings.values()) {
      if (++i % 2000 === 0) await yieldNow(ctx.signal)
      if (group.length < 2) continue
      for (const e of group) {
        const others = group.filter((o) => o !== e).map((o) => o.name)
        yield {
          ...about(e),
          severity: 'error',
          code: 'case-collision',
          message: `differs only in letter case from ${others.slice(0, 3).map((n) => `"${n}"`).join(', ')} in the same folder; Windows and macOS keep only one`,
          data: { others: others.slice(0, 20) },
        }
      }
    }
    // The length Windows sees: where the folder is on this computer, plus the path inside it.
    const rootLength = new Map(ctx.sources.map((s) => [s.id, s.rootPath.replace(/[\\/]+$/, '').length]))
    for (const file of files) {
      if (++i % 2000 === 0) await yieldNow(ctx.signal)
      const root = rootLength.get(file.sourceId) ?? 0
      const length = (root ? root + 1 : 0) + file.relPath.length
      if (length <= MAX_FULL_PATH) continue
      yield {
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'path-too-long',
        message: `the full path is ${length} characters long on this computer; many Windows tools stop at ${MAX_FULL_PATH}`,
        data: { length },
      }
    }
  },
}
