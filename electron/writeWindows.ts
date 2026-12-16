/**
 * Main's two GitHub windows (design revision 7, section 5): a page bundled with the app, never served by
 * the local server, sandboxed, with its own IPC and no navigation. Closing it, Escape and Cancel
 * all cancel. A click on Send or Allow counts only as src/desktop/confirmGate.ts says.
 */
import { BrowserWindow, screen } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { SEND_DELAY_MS, createConfirmGate } from '../src/desktop/confirmGate'
import { MIN_WINDOW_HEIGHT, grantModel, windowHeight, writeModel, type ConfirmModel } from '../src/desktop/confirmModel'
import { paletteFrom, styleFrom, themeFrom, type ConfirmPalette, type ConfirmStyle, type ConfirmTheme } from '../src/desktop/confirmTheme'
import type { WriteWindows } from '../src/desktop/githubWrites'

export interface ConfirmWindowDeps {
  /** The app window the confirmation belongs to, if it is open. */
  parent(): BrowserWindow | undefined
  /** dist-electron/: the preload and the page sit here. */
  dir: string
  icon?: string
  devTools: boolean
}

/**
 * GameGrid's light or dark setting, read from the app page as one of two words. It is asked for
 * beside everything else, so a slow or hostile page can't delay the window or its buttons.
 */
function appTheme(parent: BrowserWindow | undefined): Promise<ConfirmTheme> {
  if (!parent || parent.isDestroyed()) return Promise.resolve(null)
  return parent.webContents
    .executeJavaScript('document.documentElement.getAttribute("data-mantine-color-scheme")')
    .then(themeFrom, () => null)
}

function appStyle(parent: BrowserWindow | undefined): Promise<ConfirmStyle> {
  if (!parent || parent.isDestroyed()) return Promise.resolve(null)
  return parent.webContents
    .executeJavaScript('document.documentElement.getAttribute("data-gg-theme")')
    .then(styleFrom, () => null)
}

function appPalette(parent: BrowserWindow | undefined): Promise<ConfirmPalette> {
  if (!parent || parent.isDestroyed()) return Promise.resolve(null)
  return parent.webContents
    .executeJavaScript('document.documentElement.getAttribute("data-gg-palette")')
    .then(paletteFrom, () => null)
}

/** true: the person clicked Send or Allow. Anything else, an abort included, is false. */
function show(deps: ConfirmWindowDeps, model: ConfirmModel, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false)
    const parent = deps.parent()
    const win = new BrowserWindow({
      ...(parent && !parent.isDestroyed() ? { parent, modal: true } : {}),
      width: 640,
      height: model.kind === 'write' ? 720 : 480,
      useContentSize: true,
      minWidth: 480,
      minHeight: MIN_WINDOW_HEIGHT,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      title: model.title,
      icon: deps.icon,
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: deps.devTools,
        preload: path.join(deps.dir, 'confirm-preload.cjs'),
        // Its own session, so nothing the app's pages store or intercept reaches it.
        partition: 'gamegrid-confirm',
      },
    })
    win.removeMenu()
    const gate = createConfirmGate()
    const theme = appTheme(parent)
    const style = appStyle(parent)
    const palette = appPalette(parent)
    let settled = false
    const finish = (confirmed: boolean) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(confirmed)
      if (!win.isDestroyed()) win.destroy()
    }
    const onAbort = () => finish(false)
    signal.addEventListener('abort', onAbort, { once: true })

    const page = pathToFileURL(path.join(deps.dir, 'confirm', 'confirm.html')).href
    const ownFrame = (frame: Electron.WebFrameMain | null) => frame !== null && !win.isDestroyed() && frame === win.webContents.mainFrame && frame.url === page
    win.webContents.ipc.handle('confirm:model', (event) => (ownFrame(event.senderFrame) ? model : null))
    win.webContents.ipc.handle('confirm:theme', (event) => (ownFrame(event.senderFrame) ? theme : null))
    win.webContents.ipc.handle('confirm:style', (event) => (ownFrame(event.senderFrame) ? style : null))
    win.webContents.ipc.handle('confirm:palette', (event) => (ownFrame(event.senderFrame) ? palette : null))
    win.webContents.ipc.handle('confirm:answer', (event, what: unknown) => {
      const own = ownFrame(event.senderFrame)
      if (own && what === 'cancel') {
        finish(false)
        return true
      }
      if (what !== 'confirm' || !win.isFocused() || !gate.mayConfirm(own)) return false
      finish(true)
      return true
    })
    // The keys and clicks as main receives them: what a click on Send is judged by.
    win.webContents.on('input-event', (_event, input) => {
      if (input.type === 'rawKeyDown' || input.type === 'keyDown' || input.type === 'keyUp') {
        const { key, isAutoRepeat } = input as Electron.InputEvent & { key: string; isAutoRepeat?: boolean }
        gate.key(input.type, key, isAutoRepeat === true || (input.modifiers ?? []).includes('isautorepeat'))
      } else gate.mouse(input.type, (input as Electron.MouseInputEvent).button)
    })
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('render-process-gone', () => finish(false))
    // Main tells the page when ITS gate is open, so the page's Send never looks ready before main would take a press.
    let settledTimer: ReturnType<typeof setTimeout> | undefined
    // Whether main has said 'settled' since the window last got focus. A page can ask for it (confirm:settled-now): it
    // may have missed the message, or have blurred and refocused on its own without main's focus changing.
    let settledSent = false
    win.webContents.ipc.handle('confirm:settled-now', (event) => ownFrame(event.senderFrame) && settledSent && !win.isDestroyed() && win.isFocused())
    const focusedNow = () => {
      gate.focused()
      clearTimeout(settledTimer)
      settledSent = false
      settledTimer = setTimeout(() => {
        if (!win.isDestroyed() && win.isFocused()) {
          settledSent = true
          win.webContents.send('confirm:settled')
        }
      }, SEND_DELAY_MS + 20)
    }
    win.on('focus', focusedNow)
    win.on('blur', () => {
      clearTimeout(settledTimer)
      settledSent = false
      gate.blurred()
    })
    win.once('closed', () => clearTimeout(settledTimer))
    win.on('closed', () => finish(false))
    // Shown once, at the size its content needs: nothing moves on screen afterwards. A page that
    // doesn't say is shown at its usual size shortly after it is ready.
    let fallback: ReturnType<typeof setTimeout> | undefined
    let shown = false
    const reveal = () => {
      clearTimeout(fallback)
      if (shown || win.isDestroyed()) return
      shown = true
      win.show()
      win.focus()
      if (win.isFocused()) focusedNow()
    }
    win.webContents.ipc.handle('confirm:size', (event, needed: unknown) => {
      if (!ownFrame(event.senderFrame) || shown) return
      const [width] = win.getContentSize()
      win.setContentSize(width!, windowHeight(needed, model.kind, screen.getDisplayMatching(win.getBounds()).workAreaSize.height))
      win.center()
      reveal()
    })
    win.once('ready-to-show', () => {
      fallback = setTimeout(reveal, 1000)
    })
    win.once('closed', () => clearTimeout(fallback))
    win.loadURL(page).catch(() => finish(false))
  })
}

export function createWriteWindows(deps: ConfirmWindowDeps): WriteWindows {
  return {
    confirmWrite: async (view, signal) => ((await show(deps, writeModel(view), signal)) ? 'send' : 'cancel'),
    confirmGrant: (view, signal) => show(deps, grantModel(view), signal),
  }
}
