import { parseUnityManifest, parseUnityProjectVersion, UNITY_PROJECT_MAX_BYTES } from '@/engine/unity/project'
import { OffLimitsRefError, type FileAccess } from '@/storage/fileAccess'

import { notApplicable } from './quakeRead'
import type { Analyzer, FileDoc } from './types'

const MAX_PROJECT_CLIMB = 32
const MARKER_PATH = 'ProjectSettings/ProjectVersion.txt'

export interface UnityProjectLoc {
  /** Number of parent hops from the file to the Unity project root. */
  up: number
  /** Project root path relative to folder source root (`undefined` if at source root). */
  scope: string | undefined
}

/** Finds the nearest enclosing Unity project root (`ProjectSettings/ProjectVersion.txt`), or null. */
export async function unityProjectRoot(access: FileAccess, file: FileDoc): Promise<UnityProjectLoc | null> {
  const parts = file.relPath.replace(/\\/g, '/').split('/')
  const folders = parts.length - 1
  for (let k = 0; k <= Math.min(folders, MAX_PROJECT_CLIMB); k++) {
    try {
      if (await access.resolveSibling(file.id, '../'.repeat(k) + MARKER_PATH)) {
        const base = parts.slice(0, folders - k).join('/')
        return { up: k, scope: base || undefined }
      }
    } catch (e) {
      if (e instanceof OffLimitsRefError) return null
      throw e
    }
  }
  return null
}

/** Analyzer for Unity `ProjectSettings/ProjectVersion.txt` + sibling `Packages/manifest.json`. */
export const unityProjectAnalyzer: Analyzer = {
  id: 'unity-project',
  version: 1,
  exts: ['txt'],
  projectScoped: 'unity',
  accepts: (file) => {
    const lower = file.relPath.replace(/\\/g, '/').toLowerCase()
    return lower === 'projectsettings/projectversion.txt' || lower.endsWith('/projectsettings/projectversion.txt')
  },
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const bytes = await access.readBytes(file.id, UNITY_PROJECT_MAX_BYTES)
    const verInfo = parseUnityProjectVersion(new TextDecoder('utf-8').decode(bytes))
    if (!verInfo) return notApplicable()

    let manifestInfo: ReturnType<typeof parseUnityManifest> = null
    try {
      const sibling = await access.resolveSibling(file.id, '../Packages/manifest.json')
      if (sibling) {
        const mBytes = await access.readBytes(sibling.id, UNITY_PROJECT_MAX_BYTES)
        manifestInfo = parseUnityManifest(new TextDecoder('utf-8').decode(mBytes))
      }
    } catch {
      // Missing or oversized Packages/manifest.json is non-fatal.
    }

    const renderPipeline = manifestInfo?.renderPipeline ?? 'Built-in'
    const metadata: Record<string, unknown> = {
      renderPipeline,
      ...verInfo,
      ...(manifestInfo ? { packageCount: manifestInfo.packageCount, packages: manifestInfo.packages } : {}),
    }

    const tags = ['unity', 'unity-project']
    if (renderPipeline !== 'Built-in') tags.push(`unity-${renderPipeline.toLowerCase()}`)
    return { tags, metadata }
  },
}
