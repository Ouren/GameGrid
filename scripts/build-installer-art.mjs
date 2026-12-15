// Builds the 2000s-style NSIS installer bitmaps from the brand mark:   npm run installer:art
//   assets/brand/installer-sidebar.bmp   164x314, 24-bit BMP for MUI Welcome / Finish pages
//   assets/brand/installer-header.bmp    150x57, 24-bit BMP for MUI interior page headers
// The results are committed; run again only when the mark or installer art changes.
// Brand files under assets/brand/ are governed by assets/brand/CREDITS.md and LICENSE.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

export const MARK = 'assets/brand/gamegrid-mark.svg'
export const SIDEBAR_PATH = 'assets/brand/installer-sidebar.bmp'
export const HEADER_PATH = 'assets/brand/installer-header.bmp'
export const SIDEBAR_SIZE = { width: 164, height: 314 }
export const HEADER_SIZE = { width: 150, height: 57 }

/**
 * Encodes tightly packed RGB pixel rows (top-to-bottom, 3 bytes per pixel) into an
 * uncompressed 24-bit bottom-up Windows BMP buffer readable by NSIS LoadImage.
 */
export function toBmp24(rgb, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Invalid BMP dimensions: ${width}x${height}`)
  }
  const expected = width * height * 3
  if (rgb.length !== expected) {
    throw new RangeError(`Expected ${expected} RGB bytes for ${width}x${height}, got ${rgb.length}`)
  }
  const headerSize = 54
  const rowStride = (width * 3 + 3) & ~3
  const pixelSize = rowStride * height
  const out = Buffer.alloc(headerSize + pixelSize)

  // BITMAPFILEHEADER (14 bytes)
  out.write('BM', 0, 'ascii')
  out.writeUInt32LE(out.length, 2)
  out.writeUInt32LE(headerSize, 10)

  // BITMAPINFOHEADER (40 bytes)
  out.writeUInt32LE(40, 14)
  out.writeInt32LE(width, 18)
  out.writeInt32LE(height, 22) // positive => standard bottom-up scanlines
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(24, 28)
  out.writeUInt32LE(0, 30) // BI_RGB
  out.writeUInt32LE(pixelSize, 34)
  out.writeInt32LE(2835, 38)
  out.writeInt32LE(2835, 42)

  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 3
    const dstRow = headerSize + y * rowStride
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * 3
      const d = dstRow + x * 3
      out[d] = rgb[s + 2] // B
      out[d + 1] = rgb[s + 1] // G
      out[d + 2] = rgb[s] // R
    }
  }
  return out
}

function sidebarSvg() {
  const { width: w, height: h } = SIDEBAR_SIZE
  const gridLines = []
  for (let i = -120; i <= 240; i += 28) {
    gridLines.push(`<line x1="${i}" y1="150" x2="${w / 2 + (i - w / 2) * 0.28}" y2="320" stroke="#7dd3fc" stroke-opacity="0.16" stroke-width="1"/>`)
  }
  for (const y of [175, 198, 224, 254, 288]) {
    gridLines.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#7dd3fc" stroke-opacity="0.16" stroke-width="1"/>`)
  }
  return Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0b2242"/>
      <stop offset="52%" stop-color="#194d78"/>
      <stop offset="100%" stop-color="#0e2c4a"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="28%" r="45%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#6ea8fe"/>
      <stop offset="50%" stop-color="#9ec5fe"/>
      <stop offset="100%" stop-color="#3b82f6"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>
  <g>${gridLines.join('')}</g>
  <rect x="26" y="34" width="112" height="112" rx="4" fill="#ffffff" fill-opacity="0.12" stroke="#b9d8f8" stroke-opacity="0.55" stroke-width="1"/>
  <rect x="30" y="38" width="104" height="104" rx="2" fill="#ffffff"/>
  <rect x="24" y="168" width="116" height="2" fill="url(#accent)"/>
  <text x="82" y="196" text-anchor="middle" font-family="Tahoma, Segoe UI, Arial, sans-serif" font-size="18" font-weight="700" fill="#ffffff">GameGrid</text>
  <text x="82" y="216" text-anchor="middle" font-family="Tahoma, Segoe UI, Arial, sans-serif" font-size="11" font-weight="400" fill="#d9ecff">Setup Wizard</text>
  <text x="82" y="294" text-anchor="middle" font-family="Tahoma, Segoe UI, Arial, sans-serif" font-size="10" fill="#b9d8f8">Local-First Tracker</text>
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" fill="none" stroke="#8cb6e3" stroke-opacity="0.65"/>
</svg>`)
}

function headerSvg() {
  const { width: w, height: h } = HEADER_SIZE
  const gridLines = []
  for (let x = 36; x <= w; x += 20) {
    const opacity = x < 56 ? '0.08' : '0.16'
    gridLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#7dd3fc" stroke-opacity="${opacity}" stroke-width="1"/>`)
  }
  for (const y of [14, 28, 42]) {
    gridLines.push(`<line x1="32" y1="${y}" x2="${w}" y2="${y}" stroke="#7dd3fc" stroke-opacity="0.14" stroke-width="1"/>`)
  }
  return Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="hdr" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#0b2242"/>
      <stop offset="22%" stop-color="#0b2242"/>
      <stop offset="65%" stop-color="#194d78"/>
      <stop offset="100%" stop-color="#0e2c4a"/>
    </linearGradient>
    <radialGradient id="hdr-glow" cx="78%" cy="50%" r="36%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#hdr)"/>
  <rect width="${w}" height="${h}" fill="url(#hdr-glow)"/>
  <g>${gridLines.join('')}</g>
  <rect x="93" y="4" width="49" height="49" rx="3" fill="#ffffff" fill-opacity="0.12" stroke="#b9d8f8" stroke-opacity="0.55" stroke-width="1"/>
  <rect x="96" y="7" width="43" height="43" rx="2" fill="#ffffff"/>
</svg>`)
}

export async function generateInstallerArt() {
  const { default: sharp } = await import('sharp')
  const mark = fs.readFileSync(MARK)

  const [sidebarMark, headerMark] = await Promise.all([
    sharp(mark).resize(88, 88).ensureAlpha().png().toBuffer(),
    sharp(mark).resize(37, 37).ensureAlpha().png().toBuffer(),
  ])

  const [sidebarRaw, headerRaw] = await Promise.all([
    sharp(sidebarSvg())
      .composite([{ input: sidebarMark, left: 38, top: 46 }])
      .flatten({ background: '#0b2242' })
      .removeAlpha()
      .raw()
      .toBuffer(),
    sharp(headerSvg())
      .composite([{ input: headerMark, left: 99, top: 10 }])
      .flatten({ background: '#0b2242' })
      .removeAlpha()
      .raw()
      .toBuffer(),
  ])

  fs.writeFileSync(SIDEBAR_PATH, toBmp24(sidebarRaw, SIDEBAR_SIZE.width, SIDEBAR_SIZE.height))
  fs.writeFileSync(HEADER_PATH, toBmp24(headerRaw, HEADER_SIZE.width, HEADER_SIZE.height))
  return { sidebar: SIDEBAR_PATH, header: HEADER_PATH }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = await generateInstallerArt()
  console.log(`installer-art: wrote ${out.sidebar} (${SIDEBAR_SIZE.width}x${SIDEBAR_SIZE.height}) and ${out.header} (${HEADER_SIZE.width}x${HEADER_SIZE.height})`)
}
