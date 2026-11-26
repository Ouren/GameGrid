// Builds the app icon from the brand mark:   npm run icons
//   assets/brand/icon.png   256 px, for the README
//   assets/brand/icon.ico   the Windows icon of the exe and the window
// The results are committed; run this again only when the mark changes. The brand files are not under the
// MIT license (assets/brand/LICENSE).
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

export const MARK = 'assets/brand/gamegrid-mark.svg'
export const SIZES = [16, 24, 32, 48, 64, 128, 256]

/** An .ico whose images are PNG files, which Windows reads at every size. */
export function toIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(images.length, 4)
  let offset = header.length + 16 * images.length
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size % 256, 0) // 0 means 256
    entry.writeUInt8(size % 256, 1)
    entry.writeUInt16LE(1, 4) // colour planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    return entry
  })
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)])
}

async function main() {
  const { default: sharp } = await import('sharp')
  const mark = fs.readFileSync(MARK)
  const render = (size) => sharp(mark).resize(size, size).ensureAlpha().png({ compressionLevel: 9 }).toBuffer()
  const images = await Promise.all(SIZES.map(async (size) => ({ size, png: await render(size) })))
  fs.writeFileSync('assets/brand/icon.png', images.at(-1).png)
  fs.writeFileSync('assets/brand/icon.ico', toIco(images))
  console.log(`icons: wrote assets/brand/icon.png and icon.ico (${SIZES.join(', ')} px)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
