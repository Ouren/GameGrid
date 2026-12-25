/**
 * End-to-end verification in the PACKAGED app for v1.5.5 3D & Texture formats:
 *   - MagicaVoxel (.vox): MeshViewer renders + FactsCard + idle check
 *   - Blockbench (.bbmodel): MeshViewer renders (embedded texture) + FactsCard + idle check
 *   - BC7 (.dds): TextureInspector renders via /files/:id/image
 *   - Uncompressed RGBA8 (.ktx2): Ktx2Viewer decodes and feeds TextureInspector
 *   - OpenUSD (.usda mesh): MeshViewer renders via USDLoader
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

function makeVoxFixture(): Uint8Array {
  const chunk = (id: string, content: Uint8Array, children: Uint8Array = new Uint8Array(0)) => {
    const out = new Uint8Array(12 + content.length + children.length)
    for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i)
    const dv = new DataView(out.buffer)
    dv.setUint32(4, content.length, true)
    dv.setUint32(8, children.length, true)
    out.set(content, 12)
    out.set(children, 12 + content.length)
    return out
  }
  const size = new Uint8Array(12)
  const sdv = new DataView(size.buffer)
  sdv.setUint32(0, 2, true)
  sdv.setUint32(4, 2, true)
  sdv.setUint32(8, 2, true)

  const voxels = [
    [0, 0, 0, 35],
    [1, 0, 0, 60],
    [0, 1, 0, 90],
    [0, 0, 1, 120],
  ]
  const xyzi = new Uint8Array(4 + voxels.length * 4)
  new DataView(xyzi.buffer).setUint32(0, voxels.length, true)
  voxels.forEach(([x, y, z, c], i) => {
    xyzi[4 + i * 4] = x!
    xyzi[4 + i * 4 + 1] = y!
    xyzi[4 + i * 4 + 2] = z!
    xyzi[4 + i * 4 + 3] = c!
  })

  const children = new Uint8Array(12 + size.length + 12 + xyzi.length)
  const c1 = chunk('SIZE', size)
  const c2 = chunk('XYZI', xyzi)
  children.set(c1, 0)
  children.set(c2, c1.length)
  const main = chunk('MAIN', new Uint8Array(0), children)
  const out = new Uint8Array(8 + main.length)
  out[0] = 'V'.charCodeAt(0)
  out[1] = 'O'.charCodeAt(0)
  out[2] = 'X'.charCodeAt(0)
  out[3] = ' '.charCodeAt(0)
  new DataView(out.buffer).setUint32(4, 150, true)
  out.set(main, 8)
  return out
}

function makeBbmodelFixture(): string {
  // 1x1 solid orange PNG data URI
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  return JSON.stringify({
    meta: { format_version: '4.10', model_format: 'free', box_uv: false },
    name: 'crate',
    resolution: { width: 16, height: 16 },
    elements: [
      {
        type: 'cube',
        uuid: 'cube-1',
        name: 'body',
        from: [0, 0, 0],
        to: [16, 16, 16],
        origin: [8, 8, 8],
        rotation: [0, 0, 0],
        faces: {
          north: { uv: [0, 0, 16, 16], texture: 0 },
          east: { uv: [0, 0, 16, 16], texture: 0 },
          south: { uv: [0, 0, 16, 16], texture: 0 },
          west: { uv: [0, 0, 16, 16], texture: 0 },
          up: { uv: [0, 0, 16, 16], texture: 0 },
          down: { uv: [0, 0, 16, 16], texture: 0 },
        },
      },
    ],
    outliner: ['cube-1'],
    textures: [{ name: 'orange.png', source: `data:image/png;base64,${pngB64}` }],
    animations: [{ name: 'idle' }],
  })
}

function makeBc7DdsFixture(): Uint8Array {
  // 4x4 BC7 UNORM (DXGI 98), single Mode 6 solid orange opaque block.
  const block = new Uint8Array(16)
  let bit = 0
  const write = (v: number, n: number) => {
    for (let i = 0; i < n; i++) {
      if ((v >> i) & 1) block[bit >> 3]! |= 1 << (bit & 7)
      bit++
    }
  }
  write(1 << 6, 7) // mode 6
  write(127, 7); write(127, 7) // R
  write(64, 7); write(64, 7) // G
  write(10, 7); write(10, 7) // B
  write(127, 7); write(127, 7) // A
  write(1, 1); write(1, 1) // P-bits

  const out = new Uint8Array(148 + block.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x20534444, true)
  dv.setUint32(4, 124, true)
  dv.setUint32(12, 4, true)
  dv.setUint32(16, 4, true)
  dv.setUint32(28, 1, true)
  dv.setUint32(76, 32, true)
  dv.setUint32(80, 0x4, true)
  out[84] = 'D'.charCodeAt(0)
  out[85] = 'X'.charCodeAt(0)
  out[86] = '1'.charCodeAt(0)
  out[87] = '0'.charCodeAt(0)
  dv.setUint32(128, 98, true) // BC7_UNORM
  dv.setUint32(132, 3, true)
  dv.setUint32(140, 1, true)
  out.set(block, 148)
  return out
}

function makeRgba8Ktx2Fixture(): Uint8Array {
  // Minimal valid KTX2 v2.0 4x4 VK_FORMAT_R8G8B8A8_SRGB (43), no supercompression.
  const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]
  const width = 4
  const height = 4
  const pixels = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = 40
    pixels[i * 4 + 1] = 180
    pixels[i * 4 + 2] = 240
    pixels[i * 4 + 3] = 255
  }
  const dfdByteOffset = 80 + 24 // header(80) + 1 levelIndex(24)
  const dfdByteLength = 4 + 24 + 16 * 4 // totalSize(4) + DFD header(24) + 4 RGBA samples(16 each)
  const dataOffset = dfdByteOffset + dfdByteLength
  const total = dataOffset + pixels.length

  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  magic.forEach((b, i) => (out[i] = b))
  dv.setUint32(12, 43, true) // vkFormat = VK_FORMAT_R8G8B8A8_SRGB
  dv.setUint32(16, 1, true) // typeSize
  dv.setUint32(20, width, true)
  dv.setUint32(24, height, true)
  dv.setUint32(28, 0, true) // pixelDepth
  dv.setUint32(32, 0, true) // layerCount
  dv.setUint32(36, 1, true) // faceCount
  dv.setUint32(40, 1, true) // levelCount
  dv.setUint32(44, 0, true) // supercompressionScheme = NONE
  dv.setUint32(48, dfdByteOffset, true)
  dv.setUint32(52, dfdByteLength, true)
  // levelIndex[0]
  dv.setBigUint64(80, BigInt(dataOffset), true)
  dv.setBigUint64(88, BigInt(pixels.length), true)
  dv.setBigUint64(96, BigInt(pixels.length), true)
  // Minimal Khronos basic DFD block (RGBSDA, SRGB transfer, 4 x 8-bit UNORM samples)
  dv.setUint32(dfdByteOffset, dfdByteLength, true)
  dv.setUint16(dfdByteOffset + 4, 0, true) // vendorId
  dv.setUint16(dfdByteOffset + 6, 0, true) // descriptorType
  dv.setUint16(dfdByteOffset + 8, 2, true) // versionNumber
  dv.setUint16(dfdByteOffset + 10, dfdByteLength - 4, true) // descriptorBlockSize
  out[dfdByteOffset + 12] = 1 // colorModel = RGBSDA
  out[dfdByteOffset + 13] = 1 // colorPrimaries = BT709
  out[dfdByteOffset + 14] = 2 // transferFunction = SRGB
  out[dfdByteOffset + 15] = 0 // flags
  out[dfdByteOffset + 20] = 4 // bytesPlane[0]
  const sampleBase = dfdByteOffset + 28
  for (let c = 0; c < 4; c++) {
    const s = sampleBase + c * 16
    dv.setUint16(s, c * 8, true) // bitOffset
    out[s + 2] = 7 // bitLength - 1
    out[s + 3] = c === 3 ? 15 : c // channelType (R=0, G=1, B=2, A=15)
    dv.setUint32(s + 8, 0, true) // sampleLower
    dv.setUint32(s + 12, 255, true) // sampleUpper
  }
  out.set(pixels, dataOffset)
  return out
}

function makeUsdaMeshFixture(): string {
  return `#usda 1.0
(
    defaultPrim = "Box"
    upAxis = "Y"
)

def Mesh "Box"
{
    int[] faceVertexCounts = [4, 4, 4, 4, 4, 4]
    int[] faceVertexIndices = [0, 1, 3, 2, 4, 6, 7, 5, 0, 2, 6, 4, 1, 5, 7, 3, 2, 3, 7, 6, 0, 4, 5, 1]
    point3f[] points = [(-1, -1, 1), (1, -1, 1), (-1, 1, 1), (1, 1, 1), (-1, -1, -1), (1, -1, -1), (-1, 1, -1), (1, 1, -1)]
}
`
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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-3dtex-'))
  const userData = path.join(tmp, 'userData')
  const project = path.join(tmp, 'project')
  fs.mkdirSync(project, { recursive: true })
  fs.writeFileSync(path.join(project, 'voxel.vox'), makeVoxFixture())
  fs.writeFileSync(path.join(project, 'crate.bbmodel'), makeBbmodelFixture())
  fs.writeFileSync(path.join(project, 'albedo_bc7.dds'), makeBc7DdsFixture())
  fs.writeFileSync(path.join(project, 'tile_rgba8.ktx2'), makeRgba8Ktx2Fixture())
  fs.writeFileSync(path.join(project, 'box.usda'), makeUsdaMeshFixture())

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
  await ensureProfile(page, base, '3D Texture Tester')
  await page.goto(`${base}/sources`)
  await page.getByLabel('Folder path').fill(project)
  await page.getByLabel('Name').fill('3D Texture Fixtures')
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
  for (const rel of ['voxel.vox', 'crate.bbmodel', 'albedo_bc7.dds', 'tile_rgba8.ktx2', 'box.usda']) {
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

async function openDetailsIfCollapsed() {
  const detailsBtn = page.getByRole('button', { name: 'Details' })
  if (await detailsBtn.isVisible().catch(() => false)) {
    await detailsBtn.click()
  }
}

test('MagicaVoxel .vox renders in MeshViewer with FactsCard and stays idle', async () => {
  const id = await fileId('voxel.vox')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'vox')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 * TIMEOUT_SCALE })
  await openDetailsIfCollapsed()
  await expect(page.getByTestId('vox-facts')).toBeVisible()
  await expect(page.getByTestId('vox-facts')).toContainText('MagicaVoxel v150')
  await expectCanvasIdle('voxel.vox')
})

test('Blockbench .bbmodel renders with embedded texture, FactsCard, and stays idle', async () => {
  const id = await fileId('crate.bbmodel')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'bbmodel')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 * TIMEOUT_SCALE })
  await openDetailsIfCollapsed()
  await expect(page.getByTestId('bbmodel-facts')).toBeVisible()
  await expect(page.getByTestId('bbmodel-facts')).toContainText('Blockbench')
  await expectCanvasIdle('crate.bbmodel')
})

test('BC7 DDS decodes and renders in TextureInspector', async () => {
  const id = await fileId('albedo_bc7.dds')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'image')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 30_000 * TIMEOUT_SCALE })
})

test('Uncompressed RGBA8 KTX2 decodes via Ktx2Viewer into TextureInspector', async () => {
  const id = await fileId('tile_rgba8.ktx2')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'ktx2-image')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 30_000 * TIMEOUT_SCALE })
})

test('OpenUSD .usda mesh renders in MeshViewer and stays idle', async () => {
  const id = await fileId('box.usda')
  await page.goto(`${base}/files/${id}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'usd')
  await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 * TIMEOUT_SCALE })
  await expectCanvasIdle('box.usda')
})
