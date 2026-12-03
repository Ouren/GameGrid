/** A8: what is over a size threshold for its kind, and which folders use the most space? */
import { z } from 'zod'

import { classesOf } from '../naming/classes'
import type { Audit } from './types'
import { folderOf, formatBytes, yieldNow } from './util'

export const SIZE_KINDS = ['image', 'texture', 'mesh', 'video', 'audio', 'other'] as const
export type SizeKind = (typeof SIZE_KINDS)[number]
/** In MB of 1024 x 1024 bytes. */
export const DEFAULT_LIMITS: Record<SizeKind, number> = { image: 50, texture: 50, mesh: 200, video: 500, audio: 100, other: 500 }
export const TOP_FOLDERS = 20

const mb = z.number().positive().max(10_000_000)
export const sizeLimitsSchema = z.strictObject({ image: mb.optional(), texture: mb.optional(), mesh: mb.optional(), video: mb.optional(), audio: mb.optional(), other: mb.optional() })
export type SizeLimits = z.infer<typeof sizeLimitsSchema>

/** Defaults, then the project's saved limits, then this run's own. A bad saved value is ignored. */
export function limitsFor(settings: Record<string, unknown>, params: SizeLimits): Record<SizeKind, number> {
  const saved = (settings.audits as { largeFiles?: Record<string, unknown> } | undefined)?.largeFiles ?? {}
  const out = { ...DEFAULT_LIMITS }
  for (const kind of SIZE_KINDS) {
    const s = mb.safeParse(saved[kind])
    if (s.success) out[kind] = s.data
    if (params[kind] !== undefined) out[kind] = params[kind]
  }
  return out
}

export function sizeKind(relPath: string, fileClass: string): SizeKind {
  const classes = classesOf(relPath, fileClass)
  return (['texture', 'image', 'mesh', 'video', 'audio'] as const).find((k) => classes.has(k)) ?? 'other'
}

export const largeFilesAudit: Audit<SizeLimits> = {
  id: 'large-files',
  title: 'Large files',
  question: "What is over a size limit for its kind, and which folders use the most space?",
  cheap: true,
  params: sizeLimitsSchema,
  async *run(ctx) {
    const limits = limitsFor(ctx.settings, ctx.params)
    const folders = new Map<string, { sourceId: string; folder: string; bytes: number; files: number }>()
    let i = 0
    for (const file of await ctx.files()) {
      if (++i % 1000 === 0) await yieldNow(ctx.signal)
      const folder = folderOf(file.relPath)
      const key = `${file.sourceId}\0${folder}`
      let entry = folders.get(key)
      if (!entry) folders.set(key, (entry = { sourceId: file.sourceId, folder, bytes: 0, files: 0 }))
      entry.bytes += file.size
      entry.files++
      const kind = sizeKind(file.relPath, file.class)
      if (file.size <= limits[kind] * 1024 * 1024) continue
      yield {
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'large-file',
        message: `${formatBytes(file.size)}, over the ${limits[kind]} MB limit for ${kind} files`,
        data: { size: file.size, kind, limitMb: limits[kind] },
      }
    }
    const top = [...folders.values()].sort((a, b) => b.bytes - a.bytes).slice(0, TOP_FOLDERS)
    for (const f of top) {
      yield {
        sourceId: f.sourceId,
        path: f.folder,
        severity: 'info',
        code: 'folder-size',
        message: `${formatBytes(f.bytes)} in ${f.files} ${f.files === 1 ? 'file' : 'files'} directly in this folder`,
        data: { bytes: f.bytes, files: f.files },
      }
    }
  },
}
