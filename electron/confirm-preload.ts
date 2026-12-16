/**
 * Preload for main's GitHub confirmation window (sandboxed, context-isolated): the page can read
 * what to show and say which button was clicked. Main decides whether the click counts.
 */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('confirmApi', {
  model: (): Promise<unknown> => ipcRenderer.invoke('confirm:model'),
  theme: (): Promise<unknown> => ipcRenderer.invoke('confirm:theme'),
  style: (): Promise<unknown> => ipcRenderer.invoke('confirm:style'),
  palette: (): Promise<unknown> => ipcRenderer.invoke('confirm:palette'),
  /** The height the content needs, once it is on the page. */
  size: (height: number): Promise<unknown> => ipcRenderer.invoke('confirm:size', height),
  answer: (what: 'confirm' | 'cancel'): Promise<boolean> => ipcRenderer.invoke('confirm:answer', what),
  /** Whether main's gate is open right now: for a page that came up, or came back, after main's message. */
  settledNow: (): Promise<boolean> => ipcRenderer.invoke('confirm:settled-now'),
  /** Main says its own gate is open (the window has had focus for a second by main's clock). Takes a plain function. */
  onSettled: (callback: () => void): void => {
    ipcRenderer.on('confirm:settled', () => callback())
  },
})
