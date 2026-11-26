// THIRD_PARTY_NOTICES.txt: name, version, license and license text of every package that ships.
//   node scripts/third-party-notices.mjs   after the build ("npm run build" ends with it)
// It writes .next/standalone/THIRD_PARTY_NOTICES.txt, which the packaged server serves at
// /runtime/third-party-notices. after-pack.mjs and check-licenses.mjs refuse a build whose file is
// missing, stale or incomplete. See docs/third-party-notices.md.
//
// Which packages: Next bundles libraries into its own chunks without listing them, so scanning what was
// built cannot find them all. The list is every installed package that package-lock.json does not mark
// as dev-only (this can name more than ships), plus whatever the Next tracer copied or esbuild bundled
// from outside that set.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const NOTICES_NAME = 'THIRD_PARTY_NOTICES.txt'
export const noticesPath = (root) => path.join(root, '.next', 'standalone', NOTICES_NAME)
/** Where the esbuild scripts leave their metafiles. */
export const bundlesDir = (root) => path.join(root, '.next', 'gg-bundles')
const TEXTS = path.join(import.meta.dirname, 'license-texts')

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright)/i
/** A file that holds license terms, as opposed to only a NOTICE or COPYRIGHT line. */
const TERMS_FILE = /^(licen[cs]e|copying)/i
const SHARP_BINARY = /^@img\/sharp-(?!libvips)/

const readText = (file) => fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n').trimEnd()
const standardText = (name) => readText(path.join(TEXTS, `${name}.txt`))

function readPackage(dir) {
  let raw
  try {
    raw = fs.readFileSync(path.join(dir, 'package.json'), 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
  const p = JSON.parse(raw)
  return p.name && p.version ? p : null // internal package.json files, such as "type" markers
}

/** Every package folder under a node_modules folder, nested ones included. */
export function* packageDirs(dir) {
  if (!fs.existsSync(dir)) return
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue
    const p = path.join(dir, name)
    if (!fs.statSync(p).isDirectory()) continue
    if (name.startsWith('@')) {
      yield* packageDirs(p)
      continue
    }
    if (fs.existsSync(path.join(p, 'package.json'))) yield p
    yield* packageDirs(path.join(p, 'node_modules'))
  }
}

export function declaredLicense(pkg) {
  const l = pkg.license ?? pkg.licenses
  if (!l) return null
  if (typeof l === 'string') return l
  if (Array.isArray(l)) return l.map((x) => (typeof x === 'string' ? x : x.type)).join(' OR ')
  return l.type ?? null
}

/** The package folder that holds a bundled input file, or null for our own sources. */
export function packageDirOf(file) {
  const parts = file.split(/[\\/]/)
  const at = parts.lastIndexOf('node_modules')
  if (at < 0) return null
  return parts.slice(0, at + (parts[at + 1]?.startsWith('@') ? 3 : 2)).join('/')
}

/** The packages esbuild put into dist-electron and the worker bundles. */
function* bundledDirs(root) {
  for (const name of ['electron.json', 'workers.json']) {
    const file = path.join(bundlesDir(root), name)
    if (!fs.existsSync(file)) throw new Error(`bundle list ${name} is missing: run "npm run build"`)
    for (const input of Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).inputs)) {
      const found = packageDirOf(input)
      if (found) yield path.resolve(root, found)
    }
  }
}

/** What the build visibly ships: traced into the standalone server, or bundled by esbuild. Keyed name@version. */
export function shippedPackages(root) {
  const standalone = path.join(root, '.next', 'standalone')
  if (!fs.existsSync(path.join(standalone, 'node_modules'))) throw new Error('.next/standalone/node_modules not found: run "npm run build"')
  const found = new Map()
  const add = (dir, pkg) => {
    if (pkg && !found.has(`${pkg.name}@${pkg.version}`)) found.set(`${pkg.name}@${pkg.version}`, { dir, pkg })
  }
  for (const d of [path.join(standalone, 'node_modules'), path.join(standalone, '.next', 'node_modules')]) {
    for (const dir of packageDirs(d)) add(dir, readPackage(dir))
  }
  for (const dir of bundledDirs(root)) {
    const pkg = readPackage(dir)
    if (!pkg) throw new Error(`a bundle names ${path.basename(dir)}, which has no readable package.json`)
    add(dir, pkg)
  }
  return found
}

/** One installed folder for each name@version under the repo's node_modules. */
function installedPackages(root) {
  const found = new Map()
  for (const dir of packageDirs(path.join(root, 'node_modules'))) {
    const pkg = readPackage(dir)
    if (pkg && !found.has(`${pkg.name}@${pkg.version}`)) found.set(`${pkg.name}@${pkg.version}`, dir)
  }
  return found
}

/** Every installed package that package-lock.json does not mark as dev-only. */
function productionPackages(root) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  const found = []
  for (const [key, entry] of Object.entries(lock.packages).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!key.startsWith('node_modules/') || entry.dev) continue
    const dir = path.join(root, key)
    const pkg = readPackage(dir) // null when not installed: a binary for another platform
    if (pkg) found.push({ dir, pkg })
  }
  return found
}

/** The license, notice and copyright files of the first folder that has license terms, else of any that has one. */
function licenseFiles(dirs) {
  const found = dirs.map((dir) =>
    fs
      .readdirSync(dir)
      .filter((n) => LICENSE_FILE.test(n) && fs.statSync(path.join(dir, n)).isFile())
      .sort()
      .map((n) => ({ name: n, text: readText(path.join(dir, n)), terms: TERMS_FILE.test(n) })),
  )
  return found.find((files) => files.some((f) => f.terms)) ?? found.find((files) => files.length) ?? []
}

const person = (a) => (typeof a === 'string' ? a : (a?.name ?? null))

/**
 * The entries, sorted. Each has the package's own license files; one without license terms of its own
 * gets the standard text of its declared license, labelled as such.
 */
export function collect(root) {
  const all = new Map()
  const add = (dir, pkg) => {
    const id = `${pkg.name}@${pkg.version}`
    const e = all.get(id)
    if (e) e.dirs.push(dir)
    else all.set(id, { id, pkg, dirs: [dir] })
  }
  // Installed copies first: the tracer drops license files from what it copies.
  for (const { dir, pkg } of productionPackages(root)) add(dir, pkg)
  let installed
  for (const [id, { dir, pkg }] of shippedPackages(root)) {
    if (!all.has(id)) {
      // Outside the production list: find the installed copy of the same name and version.
      installed ??= installedPackages(root)
      if (installed.has(id)) add(installed.get(id), pkg)
    }
    add(dir, pkg)
  }

  return [...all.values()]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ id, pkg, dirs }) => {
      const license = declaredLicense(pkg)
      const files = licenseFiles(dirs)
      let standard = null
      if (!files.some((f) => f.terms)) {
        if (!license || !fs.existsSync(path.join(TEXTS, `${license}.txt`))) {
          throw new Error(`${id} ships no license file and there is no standard text for "${license ?? 'no declared license'}" in scripts/license-texts`)
        }
        standard = { license, author: person(pkg.author), text: standardText(license) }
      }
      const repository = typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository?.url ?? null)
      return { id, name: pkg.name, license, files, standard, dirs, repository }
    })
}

export const entryHeading = (id) => `=== ${id} ===`

function entryText(e) {
  const out = [entryHeading(e.id), `License: ${e.license ?? 'not declared in package.json; see the text below'}`]
  for (const f of e.files) out.push('', `--- ${f.name} ---`, f.text)
  if (e.standard) {
    out.push(
      '',
      `--- Standard text of ${e.standard.license} (this package ships no license file) ---`,
      `Declared in its package.json: ${e.standard.license}.` + (e.standard.author ? ` Author as declared there: ${e.standard.author}.` : ''),
      '',
      e.standard.text,
    )
  }
  return out.join('\n')
}

/** libvips and the libraries inside it: LGPL (which builds on the GPL) and MPL. */
function libvipsText(sharp) {
  const read = (name) => {
    for (const d of sharp.dirs) if (fs.existsSync(path.join(d, name))) return readText(path.join(d, name))
    throw new Error(`${sharp.id}: ${name} is missing, so its libvips notice cannot be written`)
  }
  return [
    '#### libvips and the libraries built into it ####',
    '',
    `GameGrid ships the prebuilt libvips of ${sharp.id} as separate shared libraries (the libvips files`,
    'under resources/server/node_modules/@img). You may replace them with your own build of the same',
    'interface. libvips and several libraries inside it are used under the GNU Lesser General Public',
    'License version 3, which adds permissions to the GNU General Public License version 3; cairo is used',
    'under the Mozilla Public License 1.1. All three texts follow.',
    '',
    'Source code:',
    '  libvips: https://www.libvips.org/',
    '  The binary is built by the sharp-libvips project, whose address is in the list below. Its build',
    '  scripts download the source of each library at the versions listed below.',
    ...(sharp.repository ? [`  The binary package names this repository: ${sharp.repository}`] : []),
    '',
    "--- The binary package's own list of libraries and their terms ---",
    read('README.md'),
    '',
    '--- Library versions ---',
    read('versions.json'),
    '',
    '--- GNU Lesser General Public License, version 3 ---',
    standardText('LGPL-3.0'),
    '',
    '--- GNU General Public License, version 3 ---',
    standardText('GPL-3.0'),
    '',
    '--- Mozilla Public License, version 1.1 ---',
    standardText('MPL-1.1'),
  ].join('\n')
}

export function render(entries) {
  const out = [
    'THIRD-PARTY NOTICES FOR GAMEGRID',
    '',
    'GameGrid includes third-party software, each part under its own license. This list is made from the',
    'installed production dependencies and the build, so it can name packages that are only used while',
    'building.',
    '',
    'Electron and Chromium have their own notices, in LICENSE.electron.txt and LICENSES.chromium.html in',
    "the app's folder.",
    '',
    `Packages: ${entries.length}`,
  ]
  for (const sharp of entries.filter((e) => SHARP_BINARY.test(e.name))) out.push('', '', libvipsText(sharp))
  out.push('', '', '#### Packages ####')
  for (const e of entries) out.push('', '', entryText(e))
  return out.join('\n') + '\n'
}

export function generate(root) {
  const entries = collect(root)
  const text = render(entries)
  fs.writeFileSync(noticesPath(root), text)
  return { entries, text }
}

/** The section of one package in a notices file, or null. */
export function entrySection(text, id) {
  const start = text.indexOf(`\n${entryHeading(id)}\n`)
  if (start < 0) return null
  const end = text.indexOf('\n\n\n=== ', start + 1)
  return text.slice(start + 1, end < 0 ? undefined : end)
}

/** Why the notices file of this build cannot be shipped. An empty list means it can. */
export function noticeProblems(root) {
  const file = noticesPath(root)
  if (!fs.existsSync(file)) return [`${NOTICES_NAME} is missing: run "npm run build"`]
  const have = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const problems = []
  for (const id of shippedPackages(root).keys()) {
    if (!entrySection(have, id)) problems.push(`${NOTICES_NAME} has no entry for the shipped package ${id}`)
  }
  if (have !== render(collect(root))) problems.push(`${NOTICES_NAME} is stale: it does not match the installed and built packages`)
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { entries, text } = generate(process.cwd())
    const standard = entries.filter((e) => e.standard).length
    console.log(`third-party-notices: ${entries.length} packages (${standard} with a standard text), ${Buffer.byteLength(text)} bytes`)
  } catch (e) {
    console.error(`third-party-notices: ${e.message}`)
    process.exit(1)
  }
}
