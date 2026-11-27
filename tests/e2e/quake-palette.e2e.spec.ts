/**
 * The palette chosen for a project, in the PACKAGED app (docs/engines/quake.md "As built (1b-4)"), on
 * files we write. There is no picker yet, so the choice is made through the route, from inside the
 * app's own page. Checked: another project's file is refused, the project's own file is stored and
 * listed, and a .wad page that had placeholder colours then draws in the chosen palette's colours
 * with no banner. The rules are covered one by one in tests/int/quake-palette-choice.int.spec.ts.
 * Every palette here is made up: computed from the index.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { placeholderPalette } from '../../src/engine/quake/palette'
import { ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import { madeUpPaletteLmp, madeUpRgb, textureWad } from '../helpers/fixturesWad'
import { listFiles, postJson } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

const INDEX = 200
const OWN_COLOUR = madeUpRgb(INDEX)
const PLACEHOLDER = [...placeholderPalette('wadfloor').rgb.subarray(INDEX * 3, INDEX * 3 + 3)]
const WAD = 'wads/floors.wad'
/** Not a name or a place that the automatic search looks at. */
const OWN_PALETTE = 'art/mine.lmp'
const THEIR_PALETTE = 'art/theirs.lmp'

let tmp: string
let app: ElectronApplication
let page: Page
let base: string
const errors: string[] = []
let ours: number
let theirs: number

const preview = () => page.getByTestId('preview')
const tile = () => page.getByTestId('quake-texture').filter({ hasText: 'wadfloor' })
const pixel = () => tile().locator('canvas').evaluate((el) => [...(el as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1).data])

const fileId = async (relPath: string): Promise<number> => {
  const found = (await listFiles(page, base)).find((f) => f.relPath === relPath)
  if (!found) throw new Error(`no files record for ${relPath}`)
  return Number(found.id)
}

async function openSheet(): Promise<void> {
  await page.goto(`${base}/files/${await fileId(WAD)}`)
  await expect(preview()).toHaveAttribute('data-kind', 'quake-wad')
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 * TIMEOUT_SCALE })
}

interface PaletteReply {
  error?: string
  choice?: { state: string; fileRecordId?: number; relPath?: string } | null
  candidates?: { fileRecordId: number; relPath: string; selectable: boolean }[]
}

/** From inside the page, as the app would: the server refuses a write without the browser's Origin. */
const putPalette = (project: number, id: number | null) =>
  page.evaluate(
    async ([url, body]) => {
      const r = await fetch(url!, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: body! })
      return { status: r.status, text: await r.text() }
    },
    [`/quake/palette?project=${project}`, JSON.stringify({ fileRecordId: id })] as const,
  )

const getPalette = async (project: number): Promise<PaletteReply> => (await (await page.request.get(`${base}/quake/palette?project=${project}`)).json()) as PaletteReply

/** A project of its own, with one folder. */
async function addProject(name: string, folder: string): Promise<number> {
  const project = await postJson(page, '/api/projects', { name })
  const id = Number((project.body.doc as { id: number }).id)
  const source = await postJson(page, '/api/folder-sources', { name: `${name}-folder`, project: id, mappings: { [process.platform]: folder } })
  expect(source.status).toBe(201)
  return id
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-e2e-quake-palette-'))
  const write = (rel: string, data: Uint8Array) => {
    const abs = path.join(tmp, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, data)
  }
  write(`ours/${WAD}`, textureWad('WAD2', [{ name: 'wadfloor', width: 64, height: 64, index: INDEX }]))
  write(`ours/${OWN_PALETTE}`, madeUpPaletteLmp())
  write(`theirs/${THEIR_PALETTE}`, madeUpPaletteLmp())
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData')))
  await ensureProfile(page, base, 'Tester')
  ours = await addProject('e2e-palette-ours', path.join(tmp, 'ours'))
  theirs = await addProject('e2e-palette-theirs', path.join(tmp, 'theirs'))
  await waitSettled(page, base)
  page.on('pageerror', (e) => errors.push(String(e)))
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('without a choice the .wad sheet is in placeholder colours', async () => {
  await openSheet()
  await expect(page.getByTestId('quake-palette-banner')).toContainText('No palette found, so colours are placeholders.')
  await expect.poll(pixel).toEqual([...PLACEHOLDER, 255])
})

test('another project’s file is refused, and nothing is stored', async () => {
  const refused = await putPalette(ours, await fileId(THEIR_PALETTE))
  expect(refused.status).toBe(409)
  expect(JSON.parse(refused.text)).toEqual({ error: 'that file is not in one of this project’s folders' })
  expect((await getPalette(ours)).choice).toBeNull()
  expect((await getPalette(theirs)).choice).toBeNull()
})

test('the project’s own file is chosen and listed, with no folder of this machine in the answer', async () => {
  const id = await fileId(OWN_PALETTE)
  const chosen = await putPalette(ours, id)
  expect(chosen.status).toBe(200)
  expect(chosen.text).not.toContain(path.basename(tmp))
  expect(chosen.text).not.toContain('mappings')
  const got = await getPalette(ours)
  expect(got.choice).toMatchObject({ state: 'ok', fileRecordId: id, relPath: OWN_PALETTE })
  expect(got.candidates).toEqual([expect.objectContaining({ fileRecordId: id, relPath: OWN_PALETTE, selectable: true })])
})

test('the .wad sheet then draws in the chosen colours, with no placeholder banner', async () => {
  await openSheet()
  await expect.poll(pixel, { timeout: 20_000 * TIMEOUT_SCALE }).toEqual([...OWN_COLOUR, 255])
  await expect(page.getByTestId('quake-palette-banner')).toHaveCount(0)
  await expect(page.getByTestId('quake-wad-viewer')).not.toContainText('can’t be used')
})

test('clearing the choice brings the placeholders back, with no page error on the way', async () => {
  expect((await putPalette(ours, null)).status).toBe(200)
  await openSheet()
  await expect.poll(pixel).toEqual([...PLACEHOLDER, 255])
  expect(errors).toEqual([])
})
