/**
 * Privileged OS file/folder launcher for the Electron main process.
 * Centralizes `os-path` token fetches, `isOpenable` checks, script-capable confirmation
 * (`script-file-ack.json` via `src/storage/userDataFiles.ts`), and `GG_TEST_SHELL=record`.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { readJsonFile, writeJsonFile } from '../src/storage/userDataFiles'
import { isOpenable, isScriptCapable } from './openable'
import { buildLaunchArgs, readTools } from './toolsStore'

export const SCRIPT_ACK_MAX = 200
export const SCRIPT_ACK_FILE = 'script-file-ack.json'
export const SHELL_CALLS_FILE = 'shell-calls.json'

export type ShellLaunchResult = { ok: true } | { ok: false; reason: string }

export interface ShellLauncherDeps<TWindow = unknown> {
  getServerBase: () => string
  mainToken: string
  getUserDataDir: () => string
  shouldRecordShell: () => boolean
  bypassScriptConfirm?: () => boolean
  platform?: NodeJS.Platform
  fetch?: typeof fetch
  openPath: (targetPath: string) => Promise<string>
  showItemInFolder: (targetPath: string) => void
  confirmDialog: (win: TWindow, filePath: string) => Promise<boolean>
  readTools?: typeof readTools
  existsSync?: (p: string) => boolean
  mkdirSync?: (p: string, opts: { recursive: boolean }) => void
  spawn?: typeof spawn
}

/** Creates a single shell-launch coordinator for open, reveal, open-with-tool, and open-log-folder. */
export function createShellLauncher<TWindow = unknown>(deps: ShellLauncherDeps<TWindow>) {
  const doFetch = deps.fetch ?? globalThis.fetch
  const doReadTools = deps.readTools ?? readTools
  const existsSync = deps.existsSync ?? fs.existsSync
  const mkdirSync = deps.mkdirSync ?? fs.mkdirSync
  const doSpawn = deps.spawn ?? spawn
  const platform = deps.platform ?? process.platform

  let scriptAck: string[] | null = null

  const scriptAckPath = () => path.join(deps.getUserDataDir(), SCRIPT_ACK_FILE)

  function loadScriptAck(): string[] {
    if (scriptAck) return scriptAck
    const raw = readJsonFile(scriptAckPath())
    scriptAck = Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string').slice(-SCRIPT_ACK_MAX) : []
    return scriptAck
  }

  async function confirmScriptCapableOpen(win: TWindow, filePath: string): Promise<boolean> {
    if (deps.bypassScriptConfirm?.()) return true
    const folder = path.dirname(filePath)
    const key = platform === 'linux' ? folder : folder.toLowerCase()
    const known = loadScriptAck()
    if (known.includes(key)) return true
    const agreed = await deps.confirmDialog(win, filePath)
    if (!agreed) return false
    known.push(key)
    if (known.length > SCRIPT_ACK_MAX) known.splice(0, known.length - SCRIPT_ACK_MAX)
    writeJsonFile(scriptAckPath(), known, { pretty: false })
    return true
  }

  function recordShellCall(entry: Record<string, unknown>): void {
    const log = path.join(deps.getUserDataDir(), SHELL_CALLS_FILE)
    const existing = readJsonFile(log)
    const calls = Array.isArray(existing) ? existing : []
    calls.push(entry)
    writeJsonFile(log, calls)
  }

  async function fetchOsPath(
    fileId: unknown,
    purpose: 'open' | 'reveal',
  ): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
    if (typeof fileId !== 'string' && typeof fileId !== 'number') return { ok: false, reason: 'bad-id' }
    let p: string
    try {
      const res = await doFetch(`${deps.getServerBase()}/files/${encodeURIComponent(String(fileId))}/os-path?purpose=${purpose}`, {
        headers: { 'x-gg-main-token': deps.mainToken },
      })
      if (res.status === 403) return { ok: false, reason: 'code-file' }
      if (!res.ok) return { ok: false, reason: 'not-found' }
      p = String(((await res.json()) as { path?: unknown }).path ?? '')
    } catch {
      return { ok: false, reason: 'server' }
    }
    if (!p || !path.isAbsolute(p)) return { ok: false, reason: 'not-found' }
    if (purpose === 'open' && !isOpenable(p)) return { ok: false, reason: 'not-openable' }
    return { ok: true, path: p }
  }

  async function shellAction(win: TWindow, fileId: unknown, purpose: 'open' | 'reveal'): Promise<ShellLaunchResult> {
    const resolved = await fetchOsPath(fileId, purpose)
    if (!resolved.ok) return resolved
    const p = resolved.path

    if (deps.shouldRecordShell()) {
      recordShellCall({ purpose, path: p })
      return { ok: true }
    }
    if (purpose === 'reveal') {
      deps.showItemInFolder(p)
      return { ok: true }
    }
    if (isScriptCapable(p) && !(await confirmScriptCapableOpen(win, p))) return { ok: false, reason: 'cancelled' }
    const err = await deps.openPath(p)
    return err ? { ok: false, reason: 'no-app' } : { ok: true }
  }

  async function openFileWithTool(win: TWindow, fileId: unknown, toolId: unknown): Promise<ShellLaunchResult> {
    if ((typeof fileId !== 'string' && typeof fileId !== 'number') || typeof toolId !== 'string' || !toolId.trim()) {
      return { ok: false, reason: 'bad-id' }
    }
    const tool = doReadTools(deps.getUserDataDir()).find((t) => t.id === toolId && t.enabled)
    if (!tool) return { ok: false, reason: 'tool-not-found' }

    const resolved = await fetchOsPath(fileId, 'open')
    if (!resolved.ok) return resolved
    const p = resolved.path

    if (deps.shouldRecordShell()) {
      recordShellCall({ purpose: 'tool', toolId: tool.id, execPath: tool.execPath, path: p })
      return { ok: true }
    }
    if (!existsSync(tool.execPath)) return { ok: false, reason: 'tool-missing' }
    if (isScriptCapable(p) && !(await confirmScriptCapableOpen(win, p))) return { ok: false, reason: 'cancelled' }

    try {
      const child = doSpawn(tool.execPath, buildLaunchArgs(tool.argsTemplate, p), {
        shell: false,
        detached: true,
        stdio: 'ignore',
      })
      child.unref()
      return { ok: true }
    } catch {
      return { ok: false, reason: 'launch-failed' }
    }
  }

  async function openLogFolder(): Promise<ShellLaunchResult> {
    const dir = path.join(deps.getUserDataDir(), 'logs')
    mkdirSync(dir, { recursive: true })
    if (deps.shouldRecordShell()) {
      recordShellCall({ purpose: 'logs', path: dir })
      return { ok: true }
    }
    const err = await deps.openPath(dir)
    return err ? { ok: false, reason: 'no-app' } : { ok: true }
  }

  return {
    openFile: (win: TWindow, fileId: unknown) => shellAction(win, fileId, 'open'),
    revealFile: (win: TWindow, fileId: unknown) => shellAction(win, fileId, 'reveal'),
    openFileWithTool,
    openLogFolder,
  }
}
