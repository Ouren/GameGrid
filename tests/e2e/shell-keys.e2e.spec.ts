/**
 * The PACKAGED app has no default menu: Ctrl+W, Ctrl+R and Ctrl+Shift+I do nothing (W is held in the Quake
 * fly camera), text editing still works, zoom and full screen keep their keys, and the window still closes.
 * Keys are sent two ways, through the page (CDP) and through the window (Electron's input events).
 * Alt+F4 is handled by Windows itself and cannot be sent from a test; closing the window is what it does.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { writePreviewProject } from '../helpers/fixturesPreview'
import { createVersion, fileByPath } from '../helpers/reviewApi'

let tmp: string
let app: ElectronApplication
let page: Page
let base: string
let assetId: number | string
let clipboardBefore = ''
let closed = false

test.beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-keys-e2e-'))
  const projectRoot = path.join(tmp, 'project')
  writePreviewProject(projectRoot)
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData')))
  // The editing tests use the real clipboard: put its text back afterwards.
  clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText())
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'keys-fixture', projectRoot)
  await waitSettled(page, base)
  const photo = await fileByPath(page, base, 'art/photo.png')
  ;({ assetId } = await createVersion(page, [photo.id], 'keys'))
})

test.afterAll(async () => {
  if (!closed) {
    await app?.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore).catch(() => undefined)
    await app?.close().catch(() => undefined)
  }
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

type Modifier = 'control' | 'shift'

/** A key press delivered to the window itself, as Electron's input pipeline sees it. */
const windowKey = async (keyCode: string, modifiers: Modifier[] = []) => {
  const win = await app.browserWindow(page)
  await win.evaluate(
    (w, input) => {
      w.focus()
      w.webContents.focus()
      w.webContents.sendInputEvent({ type: 'keyDown', ...input })
      w.webContents.sendInputEvent({ type: 'keyUp', ...input })
    },
    { keyCode, modifiers },
  )
}

const windowState = async () => {
  const win = await app.browserWindow(page)
  return win.evaluate((w) => ({ devTools: w.webContents.isDevToolsOpened(), zoom: w.webContents.getZoomLevel(), fullScreen: w.isFullScreen() }))
}

test('there is no application menu, and DevTools cannot be opened', async () => {
  expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null)).toBe(true)
  const win = await app.browserWindow(page)
  await win.evaluate((w) => w.webContents.openDevTools({ mode: 'detach' }))
  await page.waitForTimeout(1500) // waiting for something NOT to happen
  expect((await windowState()).devTools).toBe(false)
})

test('Ctrl+W, Ctrl+R, Ctrl+Shift+R and Ctrl+Shift+I do nothing', async () => {
  await page.goto(`${base}/settings`)
  await page.evaluate(() => ((window as unknown as { ggMarker?: boolean }).ggMarker = true))
  for (const [chord, key, modifiers] of [
    ['Control+KeyW', 'W', ['control']],
    ['Control+KeyR', 'R', ['control']],
    ['Control+Shift+KeyR', 'R', ['control', 'shift']],
    ['Control+Shift+KeyI', 'I', ['control', 'shift']],
  ] as const) {
    await page.keyboard.press(chord)
    await windowKey(key, [...modifiers])
    await page.waitForTimeout(1000) // waiting for something NOT to happen
    expect(app.windows(), `${chord} left the window open`).toContain(page)
    expect(await page.evaluate(() => (window as unknown as { ggMarker?: boolean }).ggMarker), `${chord} did not reload`).toBe(true)
    expect((await windowState()).devTools, `${chord} opened no DevTools`).toBe(false)
  }
})

test('zoom and full screen keep their keys', async () => {
  await windowKey('=', ['control'])
  await expect.poll(async () => (await windowState()).zoom).toBeGreaterThan(0)
  await windowKey('0', ['control'])
  await expect.poll(async () => (await windowState()).zoom).toBe(0)
  await windowKey('-', ['control'])
  await expect.poll(async () => (await windowState()).zoom).toBeLessThan(0)
  await windowKey('0', ['control'])
  await expect.poll(async () => (await windowState()).zoom).toBe(0)
  await windowKey('F11')
  await expect.poll(async () => (await windowState()).fullScreen).toBe(true)
  await windowKey('F11')
  await expect.poll(async () => (await windowState()).fullScreen).toBe(false)
})

/** Select all, copy, cut, paste, undo and redo in a focused text field. */
async function editingWorks(field: Locator, text: () => Promise<string>, where: string) {
  await field.click()
  await page.keyboard.type('alpha')
  await page.keyboard.press('Control+KeyA')
  await page.keyboard.press('Control+KeyC')
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { message: `${where}: copy` }).toBe('alpha')
  await page.keyboard.press('Control+KeyX')
  await expect.poll(text, { message: `${where}: cut` }).toBe('')
  await page.keyboard.press('Control+KeyV')
  await page.keyboard.press('Control+KeyV')
  await expect.poll(text, { message: `${where}: paste` }).toBe('alphaalpha')
  await page.keyboard.press('Control+KeyZ')
  await expect.poll(text, { message: `${where}: undo` }).not.toBe('alphaalpha')
  await page.keyboard.press('Control+KeyY')
  await expect.poll(text, { message: `${where}: redo` }).toBe('alphaalpha')
}

test('text editing works in an input', async () => {
  await page.goto(`${base}/sources`)
  const input = page.getByTestId('add-source-name').or(page.getByLabel(/name/i)).first()
  await input.fill('')
  await editingWorks(input, () => input.inputValue(), 'input')
})

test('text editing works in the note editor', async () => {
  await page.goto(`${base}/assets/${assetId}`)
  const editor = page.getByTestId('note-new').getByTestId('note-editor')
  await expect(editor).toBeVisible({ timeout: 60_000 })
  await editingWorks(editor, async () => (await editor.innerText()).replace(/\n/g, ''), 'note editor')
})

test('closing the window still quits the app, with the hidden poster window open', async () => {
  // The 3D poster loop (electron/main.ts) keeps a hidden window of its own once it has rendered a model.
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), { timeout: 180_000, message: 'the hidden poster window to exist' })
    .toBeGreaterThan(1)
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore)
  const exited = app.waitForEvent('close', { timeout: 30_000 })
  const win = await app.browserWindow(page)
  await win.evaluate((w) => void setTimeout(() => w.close(), 100))
  await exited
  closed = true
})
