/**
 * Clean-room readers for Unity `ProjectSettings/ProjectVersion.txt` and `Packages/manifest.json`.
 * Browser-safe and server-safe (no Node `fs`).
 */

export const UNITY_PROJECT_MAX_BYTES = 256 * 1024
const MAX_PACKAGES = 32

export interface UnityProjectInfo {
  editorVersion?: string
  editorRevision?: string
  renderPipeline: 'URP' | 'HDRP' | 'Built-in'
  packageCount?: number
  packages?: string[]
}

const cleanScalar = (raw: string, max = 128): string | undefined => {
  const s = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)
  return s || undefined
}

/** Parses `ProjectSettings/ProjectVersion.txt`. Returns null when neither key is present. */
export function parseUnityProjectVersion(text: string): { editorVersion?: string; editorRevision?: string } | null {
  let editorVersion: string | undefined
  let editorRevision: string | undefined
  for (const line of text.split(/\r?\n/).slice(0, 64)) {
    const ev = /^m_EditorVersion:\s*(.+)$/.exec(line.trim())
    if (ev) {
      editorVersion = cleanScalar(ev[1]!, 64)
      continue
    }
    const rev = /^m_EditorVersionWithRevision:\s*(.+)$/.exec(line.trim())
    if (rev) editorRevision = cleanScalar(rev[1]!, 128)
  }
  if (!editorVersion && !editorRevision) return null
  return {
    ...(editorVersion ? { editorVersion } : {}),
    ...(editorRevision ? { editorRevision } : {}),
  }
}

/** Parses Unity `Packages/manifest.json` dependencies safely to detect render pipeline & packages. */
export function parseUnityManifest(
  text: string,
): { renderPipeline: 'URP' | 'HDRP' | 'Built-in'; packageCount: number; packages: string[] } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const deps = (parsed as Record<string, unknown>).dependencies
  if (!deps || typeof deps !== 'object' || Array.isArray(deps)) return null

  const keys = Object.keys(deps)
    .map((k) => cleanScalar(k, 128))
    .filter((k): k is string => Boolean(k))
    .sort()

  const hasUrp = keys.includes('com.unity.render-pipelines.universal')
  const hasHdrp = keys.includes('com.unity.render-pipelines.high-definition')
  const renderPipeline: 'URP' | 'HDRP' | 'Built-in' = hasHdrp ? 'HDRP' : hasUrp ? 'URP' : 'Built-in'

  return {
    renderPipeline,
    packageCount: keys.length,
    packages: keys.slice(0, MAX_PACKAGES),
  }
}
