/**
 * Preload for the GameGrid window (sandboxed, context-isolated). Exposes a tiny, fixed API on
 * `window.gamegrid`; nothing else from Node or Electron reaches the page.
 *
 *   window.gamegrid.pickFolder(): Promise<{ path: string } | null>
 *     Opens the OS folder picker. Returns the chosen absolute folder path, or null if cancelled.
 *     The page sends that path to the server as a folder-source mapping; it is the user's own
 *     choice, typed or picked, so it is allowed to cross into the page.
 *
 *   window.gamegrid.openFile(id) / revealFile(id): Promise<{ ok, reason? }>
 *     The page passes a file id only; the main process resolves the path itself.
 */
import { contextBridge, ipcRenderer } from 'electron'

type ShellResult = { ok: boolean; reason?: string }

contextBridge.exposeInMainWorld('gamegrid', {
  pickFolder: (): Promise<{ path: string } | null> => ipcRenderer.invoke('gamegrid:pick-folder'),
  /** Opens the file with the OS default app. Refused for code, scripts and executables. */
  openFile: (fileId: string | number): Promise<ShellResult> => ipcRenderer.invoke('gamegrid:open-file', fileId),
  /** Shows the file in Explorer/Finder. */
  revealFile: (fileId: string | number): Promise<ShellResult> => ipcRenderer.invoke('gamegrid:reveal-file', fileId),
  /** Reads, saves and detects user-configured external applications in userData/tools.json. */
  listTools: (): Promise<unknown[]> => ipcRenderer.invoke('gamegrid:tools-list'),
  saveTools: (tools: unknown): Promise<{ ok: boolean; reason?: string; tools: unknown[] }> => ipcRenderer.invoke('gamegrid:tools-save', tools),
  detectTools: (): Promise<unknown[]> => ipcRenderer.invoke('gamegrid:tools-detect'),
  pickExecutable: (): Promise<{ path: string } | null> => ipcRenderer.invoke('gamegrid:pick-executable'),
  openFileWithTool: (fileId: string | number, toolId: string): Promise<ShellResult> => ipcRenderer.invoke('gamegrid:open-file-with-tool', fileId, toolId),
  /** Opens GameGrid's own log folder (userData/logs) in Explorer/Finder. Takes no arguments. */
  openLogFolder: (): Promise<ShellResult> => ipcRenderer.invoke('gamegrid:open-log-folder'),
  /** Persists the current UI style/theme words so the boot splash matches on the next launch. */
  rememberAppearance: (appearance: { style?: string; theme?: string; palette?: string }): Promise<void> =>
    ipcRenderer.invoke('gamegrid:remember-appearance', appearance),
  /** Reads and updates the opt-in read-only local agent (MCP) access toggle. */
  getAgentStatus: (): Promise<{ enabled: boolean; url: string | null; mcpScriptPath: string }> =>
    ipcRenderer.invoke('gamegrid:agent-status'),
  setAgentEnabled: (enabled: boolean): Promise<{ enabled: boolean; url: string | null; mcpScriptPath: string }> =>
    ipcRenderer.invoke('gamegrid:agent-set-enabled', enabled),
  /** Asks to use another GitHub App. The main process shows the id, and the user confirms or not. */
  githubSetClientId: (clientId: string): Promise<ShellResult> => ipcRenderer.invoke('gamegrid:github-set-client-id', clientId),
  /**
   * The Send or Create click calls this FIRST, before its own save: main checks that a real click or key just
   * happened and arms the next GitHub write for 30 s. Takes no arguments; answers { ok: true } or why not.
   */
  armGithubSend: (): Promise<{ ok: true } | { ok: false; reason: 'no-input' | 'cooling-down' | 'busy'; retryAt?: string }> => ipcRenderer.invoke('gamegrid:arm-github-send'),
})
