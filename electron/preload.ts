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
  /** Opens GameGrid's own log folder (userData/logs) in Explorer/Finder. Takes no arguments. */
  openLogFolder: (): Promise<ShellResult> => ipcRenderer.invoke('gamegrid:open-log-folder'),
  /** Asks to use another GitHub App. The main process shows the id, and the user confirms or not. */
  githubSetClientId: (clientId: string): Promise<ShellResult> => ipcRenderer.invoke('gamegrid:github-set-client-id', clientId),
})
