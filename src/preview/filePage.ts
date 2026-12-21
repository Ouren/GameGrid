/**
 * What the file page needs from the preview side: the preview source, with file access of its own,
 * and what to show about the file's Godot links.
 *
 * The page must not create or use the process-wide FileAccess (src/runtime/shared.ts). In the built
 * app, pages and download routes can hold different copies of the storage error classes, and the
 * routes tell a refusal from a failure with `instanceof`: a shared instance created by a page made a
 * refused code file answer 500 instead of 403. Mounting a folder is cheap, and a mount that lives for
 * one request also never outlives a change of the folder's path.
 */
import type { Payload } from 'payload'

import type { FuncGodotJoin } from '@/analysis/quakeFuncGodot'
import { createFileAccess, localAdapter } from '@/storage'

import { getPreviewSource, type PreviewDeps } from './index'
import { filePageQuakeLinks, type FilePageQuakeLinks, type LinkedFile } from './quakeLinks'
import type { PreviewSource } from './types'

export async function getFilePagePreview(payload: Payload, fileRecordId: string | number, deps: Pick<PreviewDeps, 'onSceneJoin'> = {}): Promise<PreviewSource> {
  const access = createFileAccess({ payload, adapter: localAdapter })
  try {
    return await getPreviewSource(payload, fileRecordId, { ...deps, access })
  } finally {
    // Not awaited: closing waits for every folder still being opened, and one on a dead share never is.
    void access.close().catch(() => undefined)
  }
}

/**
 * Resolves preview sources for several file records using a single request-scoped FileAccess.
 * Keeps `src/storage` and the process-wide `sharedFileAccess` out of `src/app` pages.
 */
export async function getFilePreviews(
  payload: Payload,
  fileRecordIds: readonly (string | number)[],
  deps: { inCompare?: boolean } = {},
): Promise<Map<number, PreviewSource>> {
  const unique = [...new Set(fileRecordIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))]
  const out = new Map<number, PreviewSource>()
  if (!unique.length) return out
  const access = createFileAccess({ payload, adapter: localAdapter })
  try {
    const entries = await Promise.all(
      unique.map(async (id) => [id, await getPreviewSource(payload, id, { access, inCompare: deps.inCompare })] as const),
    )
    for (const [id, src] of entries) out.set(id, src)
    return out
  } finally {
    void access.close().catch(() => undefined)
  }
}

/**
 * The preview source (null for a code file) and the links. Nothing here waits for a search of its
 * own for the links: they are the preview's search when it ran to its end, and otherwise the browser
 * asks for them once it has the page. The search's result lives only as long as this call.
 */
export async function getFilePageWithLinks(payload: Payload, file: LinkedFile): Promise<{ source: PreviewSource | null; links: FilePageQuakeLinks }> {
  if (file.class === 'code') {
    const source = await getPreviewSource(payload, file.id)
    return { source: source.kind === 'none' ? null : source, links: null }
  }
  const joins: FuncGodotJoin[] = []
  const source = await getFilePagePreview(payload, file.id, { onSceneJoin: (join) => void joins.push(join) })
  return { source, links: await filePageQuakeLinks(payload, file, joins[0] ?? null) }
}
