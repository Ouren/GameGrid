import fs from 'fs'
import { describe, expect, it } from 'vitest'

import { DARK, LIGHT, darkVariant } from '../../scripts/brand-variants.mjs'
import { SIZES, toIco } from '../../scripts/build-icons.mjs'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** The images of an .ico: the size its directory states, and the PNG it points at. */
function readIco(ico: Buffer) {
  expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1])
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + 16 * i
    const size = ico.readUInt8(entry) || 256
    const offset = ico.readUInt32LE(entry + 12)
    return { size, png: ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)) }
  })
}

/** Width and height from a PNG's IHDR chunk. */
const pngSize = (png: Buffer) => {
  expect(png.subarray(0, 8)).toEqual(PNG)
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

describe('the app icon', () => {
  it('is built, with a 256 px image and every smaller Windows size', () => {
    const images = readIco(fs.readFileSync('assets/brand/icon.ico'))
    expect(images.map((i) => i.size)).toEqual([16, 24, 32, 48, 64, 128, 256])
    expect(SIZES).toEqual(images.map((i) => i.size))
    // The directory must tell the truth: each image really has that size.
    for (const { size, png } of images) expect(pngSize(png)).toEqual([size, size])
  })

  it('has a 256 px PNG beside it', () => {
    expect(pngSize(fs.readFileSync('assets/brand/icon.png'))).toEqual([256, 256])
  })

  it('writes 256 as 0 in the directory, as the format asks', () => {
    const ico = toIco([{ size: 256, png: PNG }])
    expect([ico.readUInt8(6), ico.readUInt8(7), ico.length]).toEqual([0, 0, 6 + 16 + PNG.length])
  })

  it('is the icon of the exe and of the window, and ships with the app', () => {
    const build = JSON.parse(fs.readFileSync('package.json', 'utf8')).build
    expect(build.win.icon).toBe('assets/brand/icon.ico')
    expect(build.files).toContain('assets/brand/icon.ico')
    const main = fs.readFileSync('electron/main.ts', 'utf8')
    expect(main).toContain("path.join(__dirname, '..', 'assets', 'brand', 'icon.ico')")
    expect(main.slice(main.indexOf('function prepareWindow'))).toContain('icon: APP_ICON')
  })

  it('switches the README header by color scheme, and keeps a text heading', () => {
    const readme = fs.readFileSync('README.md', 'utf8')
    expect(readme).toContain(`<source media="(prefers-color-scheme: dark)" srcset="${DARK}">`)
    expect(readme).toContain(`<img alt="GameGrid" src="${LIGHT}" width="480">`)
    expect(readme).toMatch(/^# GameGrid$/m)
  })

  it('stays out of the MIT license', () => {
    const notice = 'trademarks of the GameGrid owner, all rights reserved; not covered by the MIT license; forks must replace them.'
    expect(fs.readFileSync('assets/brand/LICENSE', 'utf8')).toContain(notice)
    expect(fs.readFileSync('README.md', 'utf8')).toMatch(/assets\/brand\/.*not covered by the MIT license/)
  })
})

describe('the dark wordmark', () => {
  const light = fs.readFileSync(LIGHT, 'utf8')
  const dark = fs.readFileSync(DARK, 'utf8')
  const paths = (svg: string) => svg.match(/<path\b[^>]*\/>/g)!

  it('is what the script makes from the light one', () => {
    expect(dark).toBe(darkVariant(light))
  })

  it('changes the eight lettering paths and nothing else', () => {
    const changed = paths(light).flatMap((p, i) => (p === paths(dark)[i] ? [] : [[p, paths(dark)[i]!]]))
    expect(changed).toHaveLength(8)
    for (const [before, after] of changed) {
      expect(after).toContain('style="fill:#fff;')
      expect(after).toContain('stroke:#fff;')
      expect(after!.replace('fill:#fff;', '').replace('stroke:#fff;', 'stroke:#000;')).toBe(before)
    }
    // Outside those paths the two files are the same, byte for byte.
    const rest = (svg: string) => svg.replace(/<path\b[^>]*\/>/g, '<path/>')
    expect(rest(dark)).toBe(rest(light))
  })

  it('stops at an export it does not recognise', () => {
    expect(() => darkVariant('<svg><g><path d="M10,0z"/></g></svg>')).toThrow(/found 0/)
    expect(() => darkVariant('<svg><g><path d="M600,0z" style="fill:#f00;"/></g></svg>')).toThrow(/not styled as expected/)
  })
})
