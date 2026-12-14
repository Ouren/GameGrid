import { EngineParseError } from '@/engine/errors'
import { parseUnityMeta, UNITY_META_MAX_BYTES } from '@/engine/unity/meta'

import { notApplicable } from './quakeRead'
import type { Analyzer, FileDoc } from './types'
import './unityKinds'
import { unityProjectRoot } from './unityProject'

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

const ownerOf = (relPath: string): string | null => {
  if (!relPath.toLowerCase().endsWith('.meta')) return null
  const owner = relPath.slice(0, relPath.length - '.meta'.length)
  const name = owner.slice(owner.lastIndexOf('/') + 1)
  return name === '' ? null : owner
}

/**
 * Unity `.meta` sidecar analyzer: indexes the 32-hex GUID as a project-scoped lookup key so YAML
 * scenes/prefabs/materials resolve to their targets even after moves/renames, without modifying files.
 */
export const unityMetaAnalyzer: Analyzer = {
  id: 'unity-meta',
  version: 1,
  exts: ['meta'],
  projectScoped: 'unity',
  accepts: (file) => extOf(file) === 'meta',
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const owner = ownerOf(file.relPath)
    if (!owner) return notApplicable()

    const root = await unityProjectRoot(access, file)
    if (!root) return notApplicable()

    const bytes = await access.readBytes(file.id, UNITY_META_MAX_BYTES + 1)
    if (bytes.byteLength > UNITY_META_MAX_BYTES) throw new EngineParseError('unity', 'meta file exceeds 64 KB cap')
    const info = parseUnityMeta(new TextDecoder('utf-8').decode(bytes))
    if (!info) return notApplicable()

    const metadata: Record<string, unknown> = { ...info }
    const key = {
      key: info.guid,
      ownerPath: owner,
      ...(root.scope ? { scope: root.scope } : {}),
    }

    return {
      tags: [],
      metadata,
      keys: [key],
      references: [{ kind: 'meta-of', targetPath: owner }],
    }
  },
}
