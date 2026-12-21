/**
 * Persistent opt-in agent access toggle (`<userData>/agent-access.json`) and ephemeral per-launch
 * endpoint discovery file (`<userData>/agent-endpoint.json`). Kept under `src/storage/` to honor
 * the repo's fs boundary.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { validateLoopbackOrigin } from '@/agent/loopback'

import { resolveUserDataDir } from './setupState'

export const AGENT_ACCESS_FILE = 'agent-access.json'
export const AGENT_ENDPOINT_FILE = 'agent-endpoint.json'

export interface AgentAccessConfig {
  version: 1
  enabled: boolean
  allowWrites?: boolean
  updatedAt?: string
}

export interface AgentEndpointInfo {
  version: 1
  url: string
  token: string
  pid: number
  startedAt: string
}

function defaultOsUserDataDirs(): string[] {
  const dirs: string[] = []
  const envUserData = resolveUserDataDir()
  if (envUserData) dirs.push(envUserData)
  const home = os.homedir()
  if (process.platform === 'win32') {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'GameGrid'))
    dirs.push(path.join(home, 'AppData', 'Roaming', 'GameGrid'))
  } else if (process.platform === 'darwin') {
    dirs.push(path.join(home, 'Library', 'Application Support', 'GameGrid'))
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
    dirs.push(path.join(xdg, 'GameGrid'))
  }
  return [...new Set(dirs)]
}

export function agentAccessPath(userDataDir?: string): string {
  const dir = resolveUserDataDir(userDataDir)
  return dir ? path.join(dir, AGENT_ACCESS_FILE) : ''
}

export function agentEndpointPath(userDataDir?: string): string {
  const override = !userDataDir ? (process.env.GG_AGENT_ENDPOINT_FILE ?? '').trim() : ''
  if (override) return path.resolve(override)
  const dir = resolveUserDataDir(userDataDir)
  return dir ? path.join(dir, AGENT_ENDPOINT_FILE) : ''
}

function atomicWrite(file: string, content: string, mode?: number): boolean {
  const dir = path.dirname(file)
  const tmp = path.join(dir, `${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp, content, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8')
    try {
      fs.renameSync(tmp, file)
    } catch {
      fs.writeFileSync(file, content, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8')
    }
    return true
  } catch {
    return false
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    } catch {
      // ignore temp cleanup errors
    }
  }
}

/** Reads `<userData>/agent-access.json`. Defaults to disabled (opt-in only). */
export function readAgentAccess(userDataDir?: string): AgentAccessConfig {
  const file = agentAccessPath(userDataDir)
  if (!file || !fs.existsSync(file)) return { version: 1, enabled: false }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { version: 1, enabled: false }
    const obj = raw as Record<string, unknown>
    if (obj.version !== 1 || typeof obj.enabled !== 'boolean') return { version: 1, enabled: false }
    return {
      version: 1,
      enabled: obj.enabled,
      allowWrites: obj.enabled && obj.allowWrites === true,
      ...(typeof obj.updatedAt === 'string' ? { updatedAt: obj.updatedAt } : {}),
    }
  } catch {
    return { version: 1, enabled: false }
  }
}

/** Atomically writes `<userData>/agent-access.json`. Turning access off always disables writes. */
export function writeAgentAccess(
  enabled: boolean,
  userDataDir?: string,
  opts?: { allowWrites?: boolean },
): { written: boolean; config: AgentAccessConfig } {
  const prev = readAgentAccess(userDataDir)
  const nextEnabled = Boolean(enabled)
  const nextWrites = nextEnabled ? (opts?.allowWrites !== undefined ? Boolean(opts.allowWrites) : Boolean(prev.allowWrites)) : false
  const config: AgentAccessConfig = {
    version: 1,
    enabled: nextEnabled,
    allowWrites: nextWrites,
    updatedAt: new Date().toISOString(),
  }
  const file = agentAccessPath(userDataDir)
  if (!file) return { written: false, config }
  return { written: atomicWrite(file, `${JSON.stringify(config, null, 2)}\n`), config }
}

/** True when local read-only agent access is explicitly enabled (or forced in tests). */
export function isAgentAccessEnabled(userDataDir?: string): boolean {
  if (process.env.GG_AGENT_ACCESS_FORCE === '1') return true
  if (process.env.GG_AGENT_ACCESS_FORCE === '0') return false
  return readAgentAccess(userDataDir).enabled
}

/** True when opt-in scoped agent writes (MCP Phase 2) are explicitly enabled. */
export function isAgentWritesEnabled(userDataDir?: string): boolean {
  if (process.env.GG_AGENT_WRITES_FORCE === '1') return true
  if (process.env.GG_AGENT_WRITES_FORCE === '0') return false
  const cfg = readAgentAccess(userDataDir)
  return cfg.enabled && cfg.allowWrites === true
}

/** Atomically writes `<userData>/agent-endpoint.json` with restrictive permissions (0600 on POSIX). */
export function writeAgentEndpoint(info: AgentEndpointInfo, userDataDir?: string): boolean {
  const file = agentEndpointPath(userDataDir)
  if (!file) return false
  return atomicWrite(file, `${JSON.stringify(info, null, 2)}\n`, 0o600)
}

/** Removes `<userData>/agent-endpoint.json` if present. */
export function removeAgentEndpoint(userDataDir?: string): void {
  const file = agentEndpointPath(userDataDir)
  if (!file) return
  try {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true })
  } catch {
    // ignore cleanup failures during shutdown
  }
}

function parseEndpoint(file: string): AgentEndpointInfo | null {
  if (!file || !fs.existsSync(file)) return null
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const obj = raw as Record<string, unknown>
    if (
      obj.version !== 1 ||
      typeof obj.url !== 'string' ||
      typeof obj.token !== 'string' ||
      !obj.token ||
      typeof obj.pid !== 'number' ||
      typeof obj.startedAt !== 'string'
    ) {
      return null
    }
    let origin: string
    try {
      origin = validateLoopbackOrigin(obj.url)
    } catch {
      return null
    }
    return {
      version: 1,
      url: origin,
      token: obj.token,
      pid: obj.pid,
      startedAt: obj.startedAt,
    }
  } catch {
    return null
  }
}

/** Reads and validates the active agent endpoint discovery file, checking explicit override and default OS paths. */
export function readAgentEndpoint(userDataDir?: string): AgentEndpointInfo | null {
  if (userDataDir) return parseEndpoint(agentEndpointPath(userDataDir))
  const explicit = (process.env.GG_AGENT_ENDPOINT_FILE ?? '').trim()
  if (explicit) return parseEndpoint(path.resolve(explicit))
  for (const dir of defaultOsUserDataDirs()) {
    const found = parseEndpoint(path.join(dir, AGENT_ENDPOINT_FILE))
    if (found) return found
  }
  return null
}
