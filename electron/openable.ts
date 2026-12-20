import path from 'node:path'

import { openPolicyForExt } from '../src/lib/fileFormats'

/**
 * "Open with the default app" is an ALLOWLIST of asset and document types that do not execute
 * code when opened. Policies live in the unified File Format Catalog (`src/lib/fileFormats.ts`).
 * Checked on the real last extension after trimming the trailing dots and spaces Windows ignores;
 * alternate data streams ("a.png:x.exe") and names without an extension are refused.
 */
function realExtension(p: string): string | null {
  const name = path.basename(p).replace(/[. ]+$/, '')
  if (!name || name.includes(':')) return null
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  return name.slice(dot + 1).toLowerCase()
}

export function isOpenable(p: string): boolean {
  const ext = realExtension(p)
  if (!ext) return false
  const policy = openPolicyForExt(ext)
  return policy === 'safe' || policy === 'script-capable'
}

/**
 * Files that can run embedded or editor-startup scripts when launched (Blender, Maya, 3ds Max,
 * Unreal `.uproject`/`.uplugin`, Godot `.godot`). They stay openable, after the first-open prompt.
 */
export function isScriptCapable(p: string): boolean {
  const ext = realExtension(p)
  if (!ext) return false
  return openPolicyForExt(ext) === 'script-capable'
}
