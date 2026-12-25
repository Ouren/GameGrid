// Gate: artwork shipped from src/ and assets/ (icons, images, fonts) must carry its license and
// credit. npm packages are covered by check-licenses.mjs; this covers files we vendor ourselves.
//
// Rule: every folder under src/ or assets/ that contains asset files must also contain a CREDITS.md and at
// least one LICENSE* file, and CREDITS.md must name every asset file in that folder (by file name
// or by its stem, e.g. "audio" for audio.svg). Our own original assets can opt out with a CREDITS.md
// line "Original work: GameGrid contributors (MIT)".
// Decision (lead, 2026-11-24): CC BY 3.0 / CC0 artwork is acceptable next to the MIT code when its
// credit is shown in the app (Settings > Credits) and its license text ships with it.
// assets/brand/ holds the owner's logo: its LICENSE states the trademark terms, which are not MIT.
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const ASSET = /\.(svg|png|ico|webp|jpe?g|gif|ttf|otf|woff2?|hdr|exr|wasm)$/i
const failures = []
const esc = (s) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')

// Verify copied WASM decoders stay byte-identical to the installed `three` package.
const VENDORED_DECODER_PAIRS = [
  ['public/decoders/draco/gltf/draco_wasm_wrapper.js', 'node_modules/three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js'],
  ['public/decoders/draco/gltf/draco_decoder.wasm', 'node_modules/three/examples/jsm/libs/draco/gltf/draco_decoder.wasm'],
  ['public/decoders/basis/basis_transcoder.js', 'node_modules/three/examples/jsm/libs/basis/basis_transcoder.js'],
  ['public/decoders/basis/basis_transcoder.wasm', 'node_modules/three/examples/jsm/libs/basis/basis_transcoder.wasm'],
]
for (const [destRel, srcRel] of VENDORED_DECODER_PAIRS) {
  const dest = path.join(root, destRel)
  const src = path.join(root, srcRel)
  if (!fs.existsSync(src)) continue
  if (!fs.existsSync(dest)) {
    failures.push(`${destRel}: missing vendored copy of ${srcRel}`)
  } else if (!fs.readFileSync(dest).equals(fs.readFileSync(src))) {
    failures.push(`${destRel}: out of sync with ${srcRel} (re-copy after upgrading three)`)
  }
}

const walk = (dir) => {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  const assets = entries.filter((e) => e.isFile() && ASSET.test(e.name)).map((e) => e.name)
  if (assets.length) {
    const rel = path.relative(root, dir)
    const credits = path.join(dir, 'CREDITS.md')
    const hasLicense = entries.some((e) => e.isFile() && /^LICENSE/i.test(e.name))
    if (!fs.existsSync(credits)) failures.push(`${rel}: ${assets.length} asset file(s) but no CREDITS.md`)
    else {
      const text = fs.readFileSync(credits, 'utf8')
      const original = /Original work: GameGrid contributors \(MIT\)/.test(text)
      if (!hasLicense && !original) failures.push(`${rel}: no LICENSE* file next to the assets`)
      if (!original) {
        for (const a of assets) {
          const stem = a.replace(/\.[^.]+$/, '')
          if (!text.includes(a) && !new RegExp(`\\b${esc(stem)}\\b`).test(text)) failures.push(`${rel}/${a}: not named in CREDITS.md`)
        }
      }
    }
  }
  for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules') walk(path.join(dir, e.name))
}
for (const dir of ['src', 'assets', 'public']) if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir))

if (failures.length) {
  console.error('check-asset-licenses: FAIL\n  ' + failures.join('\n  '))
  process.exit(1)
}
console.log('check-asset-licenses: PASS (every vendored asset folder has CREDITS.md and a license, and names its files)')
