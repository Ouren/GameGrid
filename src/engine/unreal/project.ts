/**
 * Pure JSON reader for Unreal Engine `.uproject` and `.uplugin` descriptor files.
 * Extracts only safe allowlisted project/plugin metadata (engine association, enabled plugins,
 * module names/types). Never touches `Source/` or parses code. Untrusted input: bounded by size
 * and length caps; malformed input throws EngineParseError('unreal', ...).
 */
import { EngineParseError } from '../errors'

export const UNREAL_PROJECT_MAX_BYTES = 256 * 1024
const MAX_MODULES = 100
const MAX_PLUGINS = 500
const MAX_SHORT = 128
const MAX_DESC = 512

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

export interface UnrealModuleInfo {
  name: string
  type?: string
  loadingPhase?: string
}

export interface UnrealPluginRef {
  name: string
  enabled: boolean
}

export interface UnrealProjectSummary {
  kind: 'uproject' | 'uplugin'
  fileVersion: number | null
  engineAssociation: string | null
  friendlyName: string | null
  versionName: string | null
  category: string | null
  description: string | null
  canContainContent: boolean | null
  isBetaVersion: boolean | null
  modules: UnrealModuleInfo[]
  plugins: UnrealPluginRef[]
  truncated?: true
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function cleanStr(v: unknown, maxLen: number, onCut: () => void): string | null {
  if (typeof v !== 'string') return null
  const s = v.replace(CONTROL_CHARS, '').trim()
  if (!s) return null
  if (s.length > maxLen) {
    onCut()
    return s.slice(0, maxLen)
  }
  return s
}

function cleanInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && Number.isFinite(v) && v >= 0 && v <= 1000 ? v : null
}

function cleanBool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

export function parseUnrealProject(text: string, kind: 'uproject' | 'uplugin'): UnrealProjectSummary {
  if (text.length > UNREAL_PROJECT_MAX_BYTES) {
    throw new EngineParseError('unreal', 'project descriptor is too large')
  }
  const stripped = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  let raw: unknown
  try {
    raw = JSON.parse(stripped)
  } catch {
    throw new EngineParseError('unreal', 'invalid project JSON')
  }
  if (!isRecord(raw)) {
    throw new EngineParseError('unreal', 'project descriptor must be a JSON object')
  }

  let truncated = false
  const cut = () => {
    truncated = true
  }

  const fileVersion = cleanInt(raw.FileVersion)
  const engineAssociation =
    kind === 'uproject' ? cleanStr(raw.EngineAssociation, MAX_SHORT, cut) : cleanStr(raw.EngineVersion, MAX_SHORT, cut)
  const friendlyName = cleanStr(raw.FriendlyName, MAX_SHORT, cut)
  const versionName = cleanStr(raw.VersionName, MAX_SHORT, cut)
  const category = cleanStr(raw.Category, MAX_SHORT, cut)
  const description = cleanStr(raw.Description, MAX_DESC, cut)
  const canContainContent = kind === 'uplugin' ? cleanBool(raw.CanContainContent) : null
  const isBetaVersion = kind === 'uplugin' ? cleanBool(raw.IsBetaVersion) : null

  const modules: UnrealModuleInfo[] = []
  if (Array.isArray(raw.Modules)) {
    if (raw.Modules.length > MAX_MODULES) cut()
    for (const item of raw.Modules.slice(0, MAX_MODULES)) {
      if (!isRecord(item)) continue
      const name = cleanStr(item.Name, MAX_SHORT, cut)
      if (!name) continue
      const mod: UnrealModuleInfo = { name }
      const type = cleanStr(item.Type, MAX_SHORT, cut)
      if (type) mod.type = type
      const phase = cleanStr(item.LoadingPhase, MAX_SHORT, cut)
      if (phase) mod.loadingPhase = phase
      modules.push(mod)
    }
  }

  const plugins: UnrealPluginRef[] = []
  const seenPlugins = new Set<string>()
  if (Array.isArray(raw.Plugins)) {
    if (raw.Plugins.length > MAX_PLUGINS) cut()
    for (const item of raw.Plugins.slice(0, MAX_PLUGINS)) {
      if (!isRecord(item)) continue
      const name = cleanStr(item.Name, MAX_SHORT, cut)
      if (!name || seenPlugins.has(name)) continue
      seenPlugins.add(name)
      plugins.push({ name, enabled: item.Enabled !== false })
    }
  }

  const out: UnrealProjectSummary = {
    kind,
    fileVersion,
    engineAssociation,
    friendlyName,
    versionName,
    category,
    description,
    canContainContent,
    isBetaVersion,
    modules,
    plugins,
  }
  if (truncated) out.truncated = true
  return out
}
