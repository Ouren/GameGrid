// Builds the dark-theme wordmark from the light one:   npm run brand:variants
// Only the "GameGrid" lettering turns white; the square badge stays as drawn. Run it again after a new export.
// The brand files are not under the MIT license (assets/brand/LICENSE).
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

export const LIGHT = 'assets/brand/gamegrid-wordmark-light.svg'
export const DARK = 'assets/brand/gamegrid-wordmark-dark.svg'
// The badge is the square at the left; the lettering starts to the right of it.
const BADGE_WIDTH = 448

const PATH_GROUP = /<g>(?:<path\b[^>]*\/>)+<\/g>/g
const PATH = /<path\b[^>]*\/>/g
const startX = (path) => Number(/\sd="M\s*(-?[\d.]+)/.exec(path)?.[1])

/**
 * The lettering is the one group made only of paths that all start right of the badge. The badge has a group of
 * paths too (its stripes), which starts inside the square. Anything unexpected stops the script: a new export
 * must be looked at, not guessed at.
 */
export function darkVariant(svg) {
  const groups = (svg.match(PATH_GROUP) ?? []).filter((g) => g.match(PATH).every((p) => startX(p) > BADGE_WIDTH))
  if (groups.length !== 1) throw new Error(`expected one group of lettering paths, found ${groups.length}`)
  const white = groups[0].replace(PATH, (path) => {
    const style = /\sstyle="([^"]*)"/.exec(path)?.[1]
    if (style === undefined || /(?:^|;)\s*fill\s*:/.test(style) || /\sfill=/.test(path)) {
      throw new Error('a lettering path is not styled as expected (a style without its own fill)')
    }
    // The letters are thickened by a black stroke, which must turn white with them.
    const next = `fill:#fff;${style.replace(/stroke:#000(?:000)?(?=;|$)/, 'stroke:#fff')}`
    if (/stroke:(?!#fff;|#fff$|none)[#a-z]/.test(next)) throw new Error('a lettering path has a stroke of another colour')
    return path.replace(/\sstyle="[^"]*"/, ` style="${next}"`)
  })
  return svg.replace(groups[0], () => white)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fs.writeFileSync(DARK, darkVariant(fs.readFileSync(LIGHT, 'utf8')))
  console.log(`brand-variants: wrote ${DARK}`)
}
