import { parseUnityMaterialYaml, parseUnityScene3dYaml } from '@/engine/unity/scene3d'
import { isUnityYamlText, parseUnityYaml, UNITY_YAML_EXTS, UNITY_YAML_MAX_BYTES, unityAssetKindForExt } from '@/engine/unity/yaml'

import { notApplicable } from './quakeRead'
import { readRange } from './readRange'
import type { Analyzer, FileDoc, ReferenceOut } from './types'
import { unityProjectRoot } from './unityProject'

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/**
 * Unity YAML / binary asset analyzer (`.unity`, `.prefab`, `.mat`, `.asset`, `.anim`, `.controller`, ...).
 * Resolves GUID references strictly against indexed Unity `.meta` keys; never opens script or shader code files.
 */
export const unityAnalyzer: Analyzer = {
  id: 'unity',
  version: 2,
  exts: [...UNITY_YAML_EXTS],
  projectScoped: 'unity',
  accepts: (file) => UNITY_YAML_EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file)
    const root = await unityProjectRoot(access, file)

    const head =
      typeof access.openRead === 'function'
        ? await readRange(access, file.id, 0, Math.min(file.size || 64, 64), signal)
        : (await access.readBytes(file.id, UNITY_YAML_MAX_BYTES)).subarray(0, 64)
    const isYaml = isUnityYamlText(head)

    // `.mat` is also MATLAB data: outside a Unity project only accept it if its header is `%YAML 1.`.
    if (ext === 'mat' && !root && !isYaml) return notApplicable()
    if (!root && !isYaml) return notApplicable()

    const assetKind = unityAssetKindForExt(ext)
    if (!isYaml) {
      return {
        tags: ['unity', `unity-${assetKind}`, 'unity-binary'],
        metadata: { assetKind, serialized: 'binary', objectCount: 0 },
      }
    }

    if (typeof file.size === 'number' && file.size > UNITY_YAML_MAX_BYTES) {
      return {
        tags: ['unity', `unity-${assetKind}`],
        metadata: { assetKind, serialized: 'text', objectCount: 0, truncated: true },
      }
    }

    const bytes = await access.readBytes(file.id, UNITY_YAML_MAX_BYTES)
    const yamlText = new TextDecoder('utf-8').decode(bytes)
    const yamlLines = yamlText.split(/\r?\n/)
    const info = parseUnityYaml(yamlText, ext, yamlLines)

    const metadata: Record<string, unknown> = {
      assetKind: info.assetKind,
      serialized: info.serialized,
      objectCount: info.objectCount,
    }
    if (info.gameObjects !== undefined) metadata.gameObjects = info.gameObjects
    if (info.prefabInstances !== undefined) metadata.prefabInstances = info.prefabInstances
    if (info.meshRenderers !== undefined) metadata.meshRenderers = info.meshRenderers
    if (info.skinnedMeshRenderers !== undefined) metadata.skinnedMeshRenderers = info.skinnedMeshRenderers
    if (info.lights !== undefined) metadata.lights = info.lights
    if (info.cameras !== undefined) metadata.cameras = info.cameras
    if (info.animators !== undefined) metadata.animators = info.animators
    if (info.audioSources !== undefined) metadata.audioSources = info.audioSources
    if (info.colliders !== undefined) metadata.colliders = info.colliders
    if (info.monoBehaviours !== undefined) metadata.monoBehaviours = info.monoBehaviours
    if (info.name) metadata.name = info.name
    if (info.sampleRate !== undefined) metadata.sampleRate = info.sampleRate
    if (info.durationS !== undefined) metadata.durationS = info.durationS
    if (info.textureSlotCount !== undefined) metadata.textureSlotCount = info.textureSlotCount
    if (info.truncated) metadata.truncated = true

    if (ext === 'unity' || ext === 'prefab') {
      const scene3d = parseUnityScene3dYaml(yamlText, yamlLines)
      if (scene3d) metadata.scene3d = scene3d
    } else if (ext === 'mat') {
      const pbrMaterial = parseUnityMaterialYaml(yamlText)
      if (pbrMaterial) metadata.pbrMaterial = pbrMaterial
    }

    const references: ReferenceOut[] = info.references.map((r) => ({
      kind: r.kind,
      targetKey: r.guid,
      ...(root?.scope ? { scope: root.scope } : {}),
    }))

    const tags = ['unity', `unity-${info.assetKind}`]
    if ((info.meshRenderers ?? 0) > 0 || (info.skinnedMeshRenderers ?? 0) > 0) tags.push('has-mesh')
    if ((info.animators ?? 0) > 0) tags.push('has-animator')

    return { tags, metadata, references }
  },
}
