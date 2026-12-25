/**
 * End-to-end verification in the PACKAGED app for v1.5.5 2D production & indie formats:
 *   - Photoshop (.psd): decoded composite renders in TextureInspector + psd-facts
 *   - Aseprite (.aseprite): 2-frame animated sprite decodes in AsepriteViewer + aseprite-facts
 *   - Tiled (.tmj): renders in TiledMapViewer + tiled-facts + idle check (0 extra frames)
 *   - LDtk (.ldtk): renders in LdtkViewer + ldtk-facts + idle check (0 extra frames)
 *   - Spine (.json): renders in SpineViewer + spine-facts + paused idle check (0 extra frames)
 *
 * Also asserts zero page errors and zero Content-Security-Policy violations.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureProfile, waitForAppWindow } from '../helpers/e2eApp'
import { ACTION_TIMEOUT_MS, displayEnv, launchArgs, TIMEOUT_SCALE } from '../helpers/e2eCi'

function packagedExecutable(): string {
  const latest = path.resolve('release', 'latest.txt')
  const release = fs.existsSync(latest) ? fs.readFileSync(latest, 'utf8').trim() : path.resolve('release')
  const exe = {
    win32: () => path.join(release, 'win-unpacked', 'GameGrid.exe'),
    darwin: () => {
      const dir = fs.readdirSync(release).find((d) => d.startsWith('mac'))
      return path.join(release, dir ?? 'mac', 'GameGrid.app', 'Contents', 'MacOS', 'GameGrid')
    },
    linux: () => path.join(release, 'linux-unpacked', 'gamegrid'),
  }[process.platform as 'win32' | 'darwin' | 'linux']?.()
  if (!exe || !fs.existsSync(exe)) {
    throw new Error(`Packaged app not found at ${exe}. Run "npm run package:dir" first.`)
  }
  return exe
}

function makePsdFixture(): Uint8Array {
  // 2x2 raw RGB PSD v1 with one named layer ("Diffuse").
  const width = 2
  const height = 2
  const header = new Uint8Array(26)
  const hdv = new DataView(header.buffer)
  header.set([0x38, 0x42, 0x50, 0x53])
  hdv.setUint16(4, 1, false)
  hdv.setUint16(12, 3, false)
  hdv.setUint32(14, height, false)
  hdv.setUint32(18, width, false)
  hdv.setUint16(22, 8, false)
  hdv.setUint16(24, 3, false)

  const cmdBlock = new Uint8Array(4)
  const imgResBlock = new Uint8Array(4)

  const nameBytes = new TextEncoder().encode('Diffuse')
  const extraLen = 4 + 4 + 1 + nameBytes.length
  const rec = new Uint8Array(18 + 16 + extraLen)
  const rdv = new DataView(rec.buffer)
  rdv.setInt32(8, height, false)
  rdv.setInt32(12, width, false)
  rec.set([0x38, 0x42, 0x49, 0x4d, 0x6e, 0x6f, 0x72, 0x6d], 18)
  rec[26] = 255
  rdv.setUint32(30, extraLen, false)
  rec[42] = nameBytes.length
  rec.set(nameBytes, 43)

  const layerInfoLen = 2 + rec.length
  const layerBlock = new Uint8Array(4 + 4 + layerInfoLen)
  const ldv = new DataView(layerBlock.buffer)
  ldv.setUint32(0, 4 + layerInfoLen, false)
  ldv.setUint32(4, layerInfoLen, false)
  ldv.setInt16(8, 1, false)
  layerBlock.set(rec, 10)

  const planes = [
    new Uint8Array([255, 40, 40, 255]),
    new Uint8Array([120, 220, 80, 180]),
    new Uint8Array([40, 120, 255, 60]),
  ]
  const imgData = new Uint8Array(2 + 12)
  new DataView(imgData.buffer).setUint16(0, 0, false)
  imgData.set(planes[0]!, 2)
  imgData.set(planes[1]!, 6)
  imgData.set(planes[2]!, 10)

  const parts = [header, cmdBlock, imgResBlock, layerBlock, imgData]
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

function makeAsepriteFixture(): Uint8Array {
  const aseStr = (s: string) => {
    const b = new TextEncoder().encode(s)
    const out = new Uint8Array(2 + b.length)
    new DataView(out.buffer).setUint16(0, b.length, true)
    out.set(b, 2)
    return out
  }
  const chunk = (type: number, body: Uint8Array) => {
    const out = new Uint8Array(6 + body.length)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, out.length, true)
    dv.setUint16(4, type, true)
    out.set(body, 6)
    return out
  }
  const frame = (durationMs: number, chunks: Uint8Array[]) => {
    const total = 16 + chunks.reduce((s, c) => s + c.length, 0)
    const out = new Uint8Array(total)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, total, true)
    dv.setUint16(4, 0xf1fa, true)
    dv.setUint16(6, chunks.length, true)
    dv.setUint16(8, durationMs, true)
    dv.setUint32(12, chunks.length, true)
    let p = 16
    for (const c of chunks) {
      out.set(c, p)
      p += c.length
    }
    return out
  }
  const layerName = aseStr('Body')
  const layerBody = new Uint8Array(16 + layerName.length)
  new DataView(layerBody.buffer).setUint16(0, 1, true)
  layerBody[12] = 255
  layerBody.set(layerName, 16)

  const tagName = aseStr('idle')
  const tagEntry = new Uint8Array(17 + tagName.length)
  const tdv = new DataView(tagEntry.buffer)
  tdv.setUint16(0, 0, true)
  tdv.setUint16(2, 1, true)
  tagEntry.set(tagName, 17)
  const tagsBody = new Uint8Array(10 + tagEntry.length)
  new DataView(tagsBody.buffer).setUint16(0, 1, true)
  tagsBody.set(tagEntry, 10)

  const cel = (rgba: Uint8Array) => {
    const body = new Uint8Array(20 + rgba.length)
    const dv = new DataView(body.buffer)
    dv.setUint16(0, 0, true)
    body[6] = 255
    dv.setUint16(7, 0, true)
    dv.setUint16(16, 2, true)
    dv.setUint16(18, 2, true)
    body.set(rgba, 20)
    return chunk(0x2005, body)
  }

  const f0 = frame(120, [
    chunk(0x2004, layerBody),
    chunk(0x2018, tagsBody),
    cel(new Uint8Array([255, 80, 40, 255, 255, 80, 40, 255, 40, 80, 255, 255, 40, 80, 255, 255])),
  ])
  const f1 = frame(120, [
    cel(new Uint8Array([40, 200, 120, 255, 40, 200, 120, 255, 255, 200, 40, 255, 255, 200, 40, 255])),
  ])
  const total = 128 + f0.length + f1.length
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, total, true)
  dv.setUint16(4, 0xa5e0, true)
  dv.setUint16(6, 2, true)
  dv.setUint16(8, 2, true)
  dv.setUint16(10, 2, true)
  dv.setUint16(12, 32, true)
  out.set(f0, 128)
  out.set(f1, 128 + f0.length)
  return out
}

function makeTiledMapFixture(): string {
  return JSON.stringify({
    type: 'map',
    orientation: 'orthogonal',
    width: 4,
    height: 3,
    tilewidth: 16,
    tileheight: 16,
    tilesets: [],
    layers: [
      {
        id: 1,
        name: 'Ground',
        type: 'tilelayer',
        width: 4,
        height: 3,
        visible: true,
        opacity: 1,
        data: [1, 2, 1, 2, 2, 3, 2, 3, 1, 2, 3, 4],
      },
      {
        id: 2,
        name: 'Spawns',
        type: 'objectgroup',
        visible: true,
        opacity: 1,
        objects: [{ id: 1, name: 'Start', type: 'spawn', x: 16, y: 16, width: 16, height: 16 }],
      },
    ],
  })
}

function makeLdtkFixture(): string {
  return JSON.stringify({
    jsonVersion: '1.5.3',
    worldLayout: 'Free',
    defaultGridSize: 16,
    bgColor: '#1f2329',
    defs: {
      tilesets: [],
      entities: [{ identifier: 'Hero', color: '#74c0fc' }],
      layers: [{ identifier: 'Walls', intGridValues: [{ value: 1, color: '#ff922b' }] }],
      enums: [],
    },
    levels: [
      {
        identifier: 'Level_0',
        pxWid: 64,
        pxHei: 64,
        worldX: 0,
        worldY: 0,
        layerInstances: [
          {
            __identifier: 'Entities',
            __type: 'Entities',
            __cWid: 4,
            __cHei: 4,
            __gridSize: 16,
            __opacity: 1,
            visible: true,
            entityInstances: [{ __identifier: 'Hero', px: [16, 16], width: 16, height: 16 }],
          },
          {
            __identifier: 'Walls',
            __type: 'IntGrid',
            __cWid: 4,
            __cHei: 4,
            __gridSize: 16,
            __opacity: 1,
            visible: true,
            intGridCsv: [1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1],
          },
        ],
      },
    ],
  })
}

function makeSpineJsonFixture(): string {
  return JSON.stringify({
    skeleton: { spine: '4.1.24', x: -40, y: 0, width: 80, height: 160, fps: 30 },
    bones: [
      { name: 'root' },
      { name: 'torso', parent: 'root', length: 60, y: 20, rotation: 90 },
      { name: 'head', parent: 'torso', length: 30, x: 60, rotation: 0 },
    ],
    slots: [{ name: 'body', bone: 'torso' }],
    skins: [{ name: 'default' }],
    animations: {
      idle: {
        bones: {
          torso: {
            rotate: [
              { time: 0, value: 0 },
              { time: 0.5, value: 8 },
              { time: 1.0, value: 0 },
            ],
          },
        },
      },
    },
  })
}

test.describe.configure({ mode: 'default' })

let app: ElectronApplication
let page: Page
let base: string
let tmp: string
let anyFailed = false
const pageErrors: string[] = []
const cspViolations: string[] = []

const api = async (p: string) => {
  const res = await page.request.get(`${base}${p}`)
  expect(res.ok(), `GET ${p}`).toBe(true)
  return res.json()
}

async function fileId(relPath: string): Promise<string | number> {
  const body = await api(`/api/files?where[relPath][equals]=${encodeURIComponent(relPath)}&limit=1&depth=0`)
  const doc = body.docs?.[0]
  expect(doc, `a files record for ${relPath}`).toBeTruthy()
  return doc.id
}

async function openDetailsIfCollapsed() {
  const detailsBtn = page.getByRole('button', { name: 'Details' })
  if (await detailsBtn.isVisible().catch(() => false)) {
    await detailsBtn.click()
  }
}

async function expectCanvasIdle(label: string) {
  const canvas = page.locator('[data-testid="preview"] canvas').first()
  await expect(canvas, `${label}: canvas visible`).toBeVisible({ timeout: 30_000 * TIMEOUT_SCALE })
  await page.waitForTimeout(500 * TIMEOUT_SCALE)
  const before = Number((await canvas.getAttribute('data-frames')) ?? '0')
  await page.waitForTimeout(2_000)
  const after = Number((await canvas.getAttribute('data-frames')) ?? '0')
  expect(after, `${label}: canvas should stop drawing when idle`).toBe(before)
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  const exe = packagedExecutable()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-2dindie-'))
  const userData = path.join(tmp, 'userData')
  const project = path.join(tmp, 'project')
  fs.mkdirSync(project, { recursive: true })
  fs.writeFileSync(path.join(project, 'banner.psd'), makePsdFixture())
  fs.writeFileSync(path.join(project, 'hero.aseprite'), makeAsepriteFixture())
  fs.writeFileSync(path.join(project, 'level1.tmj'), makeTiledMapFixture())
  fs.writeFileSync(path.join(project, 'world.ldtk'), makeLdtkFixture())
  fs.writeFileSync(path.join(project, 'rig.json'), makeSpineJsonFixture())

  app = await electron.launch({
    executablePath: exe,
    args: launchArgs(),
    env: { ...process.env, ...displayEnv(), GG_USER_DATA: userData, GG_PORT: '0', GG_NO_POSTERS: '1' },
    timeout: 120_000,
  })
  page = await waitForAppWindow(app, 120_000)
  page.setDefaultTimeout(ACTION_TIMEOUT_MS)
  page.on('pageerror', (e) => pageErrors.push(e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /content security policy|csp/i.test(msg.text())) cspViolations.push(msg.text())
  })
  base = new URL(page.url()).origin
  await ensureProfile(page, base, '2D Indie Tester')
  await page.goto(`${base}/sources`)
  await page.getByLabel('Folder path').fill(project)
  await page.getByLabel('Name').fill('2D Indie Fixtures')
  await page.getByRole('button', { name: 'Add folder' }).click()

  await expect
    .poll(
      async () => {
        const status = await api('/runtime/status')
        const s = status.sources?.[0]
        return !!s && s.state === 'watching' && !!s.lastReconcile && s.pendingAnalysis === 0
      },
      { timeout: 120_000 * TIMEOUT_SCALE, intervals: [500, 1000] },
    )
    .toBe(true)

  for (const rel of ['banner.psd', 'hero.aseprite', 'level1.tmj', 'world.ldtk', 'rig.json']) {
    const id = await fileId(rel)
    await expect
      .poll(async () => (await api(`/api/file-metadata?where[fileRecordId][equals]=${id}&limit=5&depth=0`)).docs?.length ?? 0, {
        timeout: 60_000 * TIMEOUT_SCALE,
        message: `analysis rows for ${rel}`,
      })
      .toBeGreaterThan(0)
  }
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (!anyFailed && tmp) fs.rmSync(tmp, { recursive: true, force: true })
  expect(pageErrors, 'unexpected pageerror events').toEqual([])
  expect(cspViolations, 'unexpected CSP violations').toEqual([])
})

test.afterEach(({}, info) => {
  if (info.status !== info.expectedStatus) anyFailed = true
})

test('Photoshop .psd decodes composite preview and shows psd-facts', async () => {
  const id = await fileId('banner.psd')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'image')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 30_000 * TIMEOUT_SCALE })
  await openDetailsIfCollapsed()
  await expect(page.getByTestId('psd-facts')).toBeVisible()
  await expect(page.getByTestId('psd-facts')).toContainText('Diffuse')
})

test('Aseprite .aseprite decodes animated frames and shows aseprite-facts', async () => {
  const id = await fileId('hero.aseprite')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'aseprite')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 30_000 * TIMEOUT_SCALE })
  await openDetailsIfCollapsed()
  await expect(page.getByTestId('aseprite-facts')).toBeVisible()
  await expect(page.getByTestId('aseprite-facts')).toContainText('idle')
})

test('Tiled .tmj renders in TiledMapViewer with tiled-facts and stays idle', async () => {
  const id = await fileId('level1.tmj')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'tiled-map')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 30_000 * TIMEOUT_SCALE })
  await openDetailsIfCollapsed()
  await expect(page.getByTestId('tiled-facts')).toBeVisible()
  await expect(page.getByTestId('tiled-facts')).toContainText('4 × 3 tiles')
  await expectCanvasIdle('level1.tmj')
})

test('LDtk .ldtk renders in LdtkViewer with ldtk-facts and stays idle', async () => {
  const id = await fileId('world.ldtk')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'ldtk')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 30_000 * TIMEOUT_SCALE })
  await openDetailsIfCollapsed()
  await expect(page.getByTestId('ldtk-facts')).toBeVisible()
  await expect(page.getByTestId('ldtk-facts')).toContainText('Level_0')
  await expectCanvasIdle('world.ldtk')
})

test('Spine .json renders in SpineViewer with spine-facts and stays idle when paused', async () => {
  const id = await fileId('rig.json')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'spine')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 30_000 * TIMEOUT_SCALE })
  await openDetailsIfCollapsed()
  await expect(page.getByTestId('spine-facts')).toBeVisible()
  await expect(page.getByTestId('spine-facts')).toContainText('idle')
  await expectCanvasIdle('rig.json')
})
