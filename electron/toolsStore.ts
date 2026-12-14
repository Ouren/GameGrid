import fs from 'node:fs'
import path from 'node:path'

import { isOpenable } from './openable'

export interface ExternalTool {
  id: string
  name: string
  execPath: string
  argsTemplate: string[]
  extensions: string[]
  enabled: boolean
}

export const MAX_TOOLS = 50
const TOOLS_FILE = 'tools.json'
const CTRL_RE = /[\x00-\x1f\x7f]/

/** Normalizes user-entered extensions and keeps only asset/document types permitted by `isOpenable`. */
export function normalizeExtensions(raw: string | readonly string[]): string[] {
  const parts = Array.isArray(raw) ? raw : String(raw).split(/[\s,;]+/)
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const ext = String(part).trim().replace(/^\.+/, '').toLowerCase()
    if (!ext || seen.has(ext) || !isOpenable(`asset.${ext}`)) continue
    seen.add(ext)
    out.push(ext)
  }
  return out
}

/** Builds an argv array for `spawn(execPath, argv, { shell: false })`. Never returns a shell command string. */
export function buildLaunchArgs(argsTemplate: readonly string[], filePath: string): string[] {
  const clean = argsTemplate.map((a) => String(a).trim()).filter((a) => a.length > 0)
  if (clean.length === 0) return [filePath]
  let replaced = false
  const out = clean.map((arg) => {
    if (!arg.includes('{file}')) return arg
    replaced = true
    return arg.replaceAll('{file}', filePath)
  })
  if (!replaced) out.push(filePath)
  return out
}

/** Returns enabled tools configured to handle `ext`. */
export function matchingToolsForExt(tools: readonly ExternalTool[], ext: string | null | undefined): ExternalTool[] {
  const norm = String(ext ?? '').trim().replace(/^\.+/, '').toLowerCase()
  if (!norm || !isOpenable(`asset.${norm}`)) return []
  return tools.filter((t) => t.enabled && t.extensions.includes(norm))
}

function stableId(name: string, index = 0): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug ? `${slug}${index > 0 ? `-${index}` : ''}` : `tool-${index + 1}`
}

/** Validates one external tool entry. Returns null when name, executable path, or extensions are invalid. */
export function validateToolInput(raw: unknown, fallbackIndex = 0): ExternalTool | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const name = typeof r.name === 'string' ? r.name.trim() : ''
  if (!name || name.length > 80 || CTRL_RE.test(name)) return null

  const execPath = typeof r.execPath === 'string' ? r.execPath.trim() : ''
  if (!execPath || execPath.length > 512 || CTRL_RE.test(execPath) || !path.isAbsolute(execPath)) return null

  const rawExts = Array.isArray(r.extensions) ? r.extensions.map(String) : typeof r.extensions === 'string' ? r.extensions : []
  const extensions = normalizeExtensions(rawExts)
  if (extensions.length === 0) return null

  const rawArgs = Array.isArray(r.argsTemplate) ? r.argsTemplate : typeof r.argsTemplate === 'string' ? [r.argsTemplate] : ['{file}']
  const argsTemplate = rawArgs
    .map((a) => (typeof a === 'string' ? a.trim() : ''))
    .filter((a) => a.length > 0 && a.length <= 256 && !CTRL_RE.test(a))
  const finalArgs = argsTemplate.length > 0 ? argsTemplate : ['{file}']

  const rawId = typeof r.id === 'string' ? r.id.trim().slice(0, 80) : ''
  const id = rawId && !CTRL_RE.test(rawId) ? rawId : stableId(name, fallbackIndex)

  return {
    id,
    name,
    execPath,
    argsTemplate: finalArgs,
    extensions,
    enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
  }
}

interface ToolProbeSpec {
  name: string
  extensions: string[]
  argsTemplate?: string[]
  win32?: (env: Record<string, string | undefined>) => string[]
  darwin?: string[]
  linux?: string[]
}

const TOOL_PROBES: ToolProbeSpec[] = [
  {
    name: 'Blender',
    extensions: ['blend', 'glb', 'gltf', 'fbx', 'obj', 'dae', 'stl', 'ply'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      const versions = ['4.4', '4.3', '4.2', '4.1', '4.0', '3.6']
      return versions.map((v) => path.win32.join(pf, 'Blender Foundation', `Blender ${v}`, 'blender.exe'))
    },
    darwin: ['/Applications/Blender.app/Contents/MacOS/Blender'],
    linux: ['/usr/bin/blender', '/usr/local/bin/blender'],
  },
  {
    name: 'Godot',
    extensions: ['tscn', 'tres', 'scn', 'res', 'glb', 'gltf', 'png'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      const local = env.LOCALAPPDATA || ''
      return [
        path.win32.join(pf, 'Godot', 'Godot_win64.exe'),
        path.win32.join(pf, 'Godot', 'godot.exe'),
        ...(local ? [path.win32.join(local, 'Programs', 'Godot', 'Godot_win64.exe')] : []),
      ]
    },
    darwin: ['/Applications/Godot.app/Contents/MacOS/Godot'],
    linux: ['/usr/bin/godot', '/usr/local/bin/godot'],
  },
  {
    name: 'Aseprite',
    extensions: ['aseprite', 'png', 'gif', 'webp'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      const x86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
      return [
        path.win32.join(pf, 'Aseprite', 'Aseprite.exe'),
        path.win32.join(x86, 'Steam', 'steamapps', 'common', 'Aseprite', 'Aseprite.exe'),
      ]
    },
    darwin: ['/Applications/Aseprite.app/Contents/MacOS/aseprite'],
    linux: ['/usr/bin/aseprite', '/usr/local/bin/aseprite'],
  },
  {
    name: 'Krita',
    extensions: ['kra', 'psd', 'png', 'tga', 'exr', 'hdr'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      return [path.win32.join(pf, 'Krita (x64)', 'bin', 'krita.exe')]
    },
    darwin: ['/Applications/krita.app/Contents/MacOS/krita'],
    linux: ['/usr/bin/krita', '/usr/local/bin/krita'],
  },
  {
    name: 'GIMP',
    extensions: ['png', 'jpg', 'jpeg', 'tga', 'tiff', 'psd', 'webp'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      return [path.win32.join(pf, 'GIMP 2', 'bin', 'gimp-2.10.exe'), path.win32.join(pf, 'GIMP 3', 'bin', 'gimp-3.exe')]
    },
    darwin: ['/Applications/GIMP.app/Contents/MacOS/gimp'],
    linux: ['/usr/bin/gimp', '/usr/local/bin/gimp'],
  },
  {
    name: 'Audacity',
    extensions: ['wav', 'ogg', 'mp3', 'flac', 'aiff'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      return [path.win32.join(pf, 'Audacity', 'Audacity.exe')]
    },
    darwin: ['/Applications/Audacity.app/Contents/MacOS/Audacity'],
    linux: ['/usr/bin/audacity', '/usr/local/bin/audacity'],
  },
  {
    name: 'Inkscape',
    extensions: ['png', 'pdf'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      return [path.win32.join(pf, 'Inkscape', 'bin', 'inkscape.exe')]
    },
    darwin: ['/Applications/Inkscape.app/Contents/MacOS/inkscape'],
    linux: ['/usr/bin/inkscape', '/usr/local/bin/inkscape'],
  },
  {
    name: 'TrenchBroom',
    extensions: ['map'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      return [path.win32.join(pf, 'TrenchBroom', 'TrenchBroom.exe')]
    },
    darwin: ['/Applications/TrenchBroom.app/Contents/MacOS/TrenchBroom'],
    linux: ['/usr/bin/trenchbroom', '/usr/local/bin/trenchbroom'],
  },
  {
    name: 'Marmoset Toolbag',
    extensions: ['fbx', 'obj', 'glb', 'gltf', 'hdr', 'exr'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      return ['Toolbag 5', 'Toolbag 4'].map((v) => path.win32.join(pf, 'Marmoset', v, 'toolbag.exe'))
    },
    darwin: ['/Applications/Marmoset Toolbag 4.app/Contents/MacOS/Toolbag'],
  },
  {
    name: 'Substance 3D Painter',
    extensions: ['fbx', 'obj', 'glb', 'spp'],
    win32: (env) => {
      const pf = env.ProgramFiles || 'C:\\Program Files'
      return [path.win32.join(pf, 'Adobe', 'Adobe Substance 3D Painter', 'Adobe Substance 3D Painter.exe')]
    },
    darwin: ['/Applications/Adobe Substance 3D Painter/Adobe Substance 3D Painter.app/Contents/MacOS/Adobe Substance 3D Painter'],
  },
]

/** Scans standard OS locations for common DCC and game-engine executables. Read-only probe. */
export function detectInstalledTools(
  existsSync: (p: string) => boolean = fs.existsSync,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): Omit<ExternalTool, 'id'>[] {
  const found: Omit<ExternalTool, 'id'>[] = []
  for (const spec of TOOL_PROBES) {
    const candidates =
      platform === 'win32' ? (spec.win32 ? spec.win32(env) : []) : platform === 'darwin' ? (spec.darwin ?? []) : (spec.linux ?? [])
    const match = candidates.find((p) => {
      try {
        return existsSync(p)
      } catch {
        return false
      }
    })
    if (!match) continue
    found.push({
      name: spec.name,
      execPath: match,
      argsTemplate: spec.argsTemplate ?? ['{file}'],
      extensions: normalizeExtensions(spec.extensions),
      enabled: true,
    })
  }
  return found
}

export function sanitizeToolsList(raw: unknown): ExternalTool[] {
  if (!Array.isArray(raw)) return []
  const out: ExternalTool[] = []
  const seenIds = new Set<string>()
  for (let i = 0; i < raw.length; i++) {
    const valid = validateToolInput(raw[i], i)
    if (!valid || seenIds.has(valid.id)) continue
    seenIds.add(valid.id)
    out.push(valid)
    if (out.length >= MAX_TOOLS) break
  }
  return out
}

export function readTools(userDataDir: string): ExternalTool[] {
  const file = path.join(userDataDir, TOOLS_FILE)
  try {
    if (!fs.existsSync(file)) return []
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return sanitizeToolsList(parsed)
  } catch {
    return []
  }
}

export function writeTools(userDataDir: string, tools: unknown): ExternalTool[] {
  const clean = sanitizeToolsList(tools)
  fs.mkdirSync(userDataDir, { recursive: true })
  const file = path.join(userDataDir, TOOLS_FILE)
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2))
  fs.renameSync(tmp, file)
  return clean
}
