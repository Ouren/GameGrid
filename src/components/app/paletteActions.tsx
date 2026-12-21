'use server'

/** Server action backing the Ctrl+K Command Palette search across the active project. */
import { getAppPayload } from '@/lib/getAppPayload'
import { searchProjectPalette, type PaletteHit } from '@/model/palette'

import { getRequestProject } from '@/runtime/workspaceContext'

export async function searchPaletteAction(query: string): Promise<PaletteHit[]> {
  try {
    const payload = await getAppPayload()
    const project = await getRequestProject(payload)
    return await searchProjectPalette(payload, project.id, String(query ?? ''))
  } catch {
    return []
  }
}
