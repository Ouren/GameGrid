/**
 * Preload for main's GitHub confirmation window (sandboxed, context-isolated): the page can read
 * what to show and say which button was clicked. Main decides whether the click counts.
 */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('confirmApi', {
  model: (): Promise<unknown> => ipcRenderer.invoke('confirm:model'),
  theme: (): Promise<unknown> => ipcRenderer.invoke('confirm:theme'),
  answer: (what: 'confirm' | 'cancel'): Promise<boolean> => ipcRenderer.invoke('confirm:answer', what),
})
