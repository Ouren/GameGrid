/**
 * Preload for the GameGrid window (sandboxed, context-isolated). Exposes a tiny, fixed API on
 * `window.gamegrid`; nothing else from Node or Electron reaches the page.
 *
 *   window.gamegrid.pickFolder(): Promise<{ path: string } | null>
 *     Opens the OS folder picker. Returns the chosen absolute folder path, or null if cancelled.
 *     The page sends that path to the server as a folder-source mapping; it is the user's own
 *     choice, typed or picked, so it is allowed to cross into the page.
 */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('gamegrid', {
  pickFolder: (): Promise<{ path: string } | null> => ipcRenderer.invoke('gamegrid:pick-folder'),
})
