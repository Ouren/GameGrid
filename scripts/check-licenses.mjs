// License gate. Checks every package that ships in the app: the Next standalone server's
// node_modules (everything the packaged server can load). For each package it reads the
// declared license AND the actual LICENSE/COPYING file on disk. It fails on:
//   - a declared license outside the allowlist (GPL, AGPL, LGPL, MPL, SSPL, BUSL, custom, ...)
//   - no declared license, or no license file whose text matches the declared license
// unless the package is listed in scripts/license-exceptions.json with an owner decision.
import fs from 'node:fs'
import path from 'node:path'

const ALLOW = new Set([
  'MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'BlueOak-1.0.0',
  'CC0-1.0', 'Unlicense', 'Python-2.0', 'Zlib', 'CC-BY-4.0',
])
// Words the license file must contain for each declared license (a sanity check, not a parser).
const TEXT_HINT = {
  MIT: /permission is hereby granted|\bMIT\b/i,
  ISC: /permission to use, copy, modify|\bISC\b/i,
  'BSD-2-Clause': /redistribution and use/i,
  'BSD-3-Clause': /redistribution and use/i,
  'Apache-2.0': /apache license/i,
  '0BSD': /permission to use, copy, modify/i,
  'BlueOak-1.0.0': /blue oak/i,
  'CC0-1.0': /CC0|creative commons/i,
  Unlicense: /unlicense|public domain/i,
  'Python-2.0': /python/i,
  Zlib: /zlib|altered source versions/i,
  'CC-BY-4.0': /creative commons|attribution/i,
}

const root = process.cwd()
const scanRoot = path.join(root, '.next', 'standalone', 'node_modules')
if (!fs.existsSync(scanRoot)) {
  console.error('check-licenses: .next/standalone/node_modules not found. Run "npm run build" first.')
  process.exit(1)
}
const exceptions = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'license-exceptions.json'), 'utf8'))

function* packages(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.')) continue
    const p = path.join(dir, name)
    if (!fs.statSync(p).isDirectory()) continue
    if (name.startsWith('@')) {
      yield* packages(p)
      continue
    }
    if (fs.existsSync(path.join(p, 'package.json'))) yield p
    const nested = path.join(p, 'node_modules')
    if (fs.existsSync(nested)) yield* packages(nested)
  }
}

function declared(pkg) {
  const l = pkg.license ?? pkg.licenses
  if (!l) return null
  if (typeof l === 'string') return l
  if (Array.isArray(l)) return l.map((x) => (typeof x === 'string' ? x : x.type)).join(' OR ')
  return l.type ?? null
}

/** SPDX expression check: OR needs one allowed term, AND needs all. Returns the license to verify, or null. */
function allowedTerm(expr) {
  const e = expr.replace(/[()]/g, '').trim()
  if (/ OR /i.test(e)) return e.split(/ OR /i).map((s) => s.trim()).find((t) => ALLOW.has(t)) ?? null
  if (/ AND /i.test(e)) return e.split(/ AND /i).every((t) => ALLOW.has(t.trim())) ? e.split(/ AND /i)[0].trim() : null
  return ALLOW.has(e) ? e : null
}

// Next's output tracing copies only the files the server loads, so LICENSE files are usually
// missing from .next/standalone. Read the license file from the same package (same name and
// version) in the installed node_modules tree instead.
const installed = new Map()
for (const dir of packages(path.join(root, 'node_modules'))) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    if (p.name && p.version && !installed.has(`${p.name}@${p.version}`)) installed.set(`${p.name}@${p.version}`, dir)
  } catch {
    // unreadable package.json: the shipped copy is still checked on its own
  }
}

function licenseText(dir, id) {
  for (const d of [dir, installed.get(id)].filter(Boolean)) {
    const f = fs.readdirSync(d).find((n) => /^(licen[cs]e|copying)/i.test(n))
    if (f) return fs.readFileSync(path.join(d, f), 'utf8')
  }
  return null
}

const failures = []
const counts = {}
let n = 0
for (const dir of packages(scanRoot)) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  if (!pkg.name || !pkg.version) continue // internal package.json files (e.g. "type": "module" markers)
  n++
  const id = `${pkg.name}@${pkg.version}`
  const lic = declared(pkg)
  counts[lic ?? 'NONE'] = (counts[lic ?? 'NONE'] ?? 0) + 1
  const exc = exceptions.find((x) => (x.package === pkg.name || new RegExp(`^${x.package}$`).test(pkg.name)))
  if (exc) {
    // An exception covers only the license it was reviewed for, and only once it has a decision.
    if (exc.license !== lic) failures.push(`${id}: declares "${lic}" but its exception was reviewed for "${exc.license}"`)
    else if (!exc.decision || /^PENDING/i.test(exc.decision)) failures.push(`${id}: exception awaits a decision: ${exc.decision ?? 'none'}`)
    continue
  }
  if (!lic) {
    failures.push(`${id}: no declared license`)
    continue
  }
  const term = allowedTerm(lic)
  if (!term) {
    failures.push(`${id}: license "${lic}" is not on the allowlist`)
    continue
  }
  const text = licenseText(dir, id)
  if (!text) {
    failures.push(`${id}: declares ${lic} but ships no LICENSE/COPYING file`)
  } else if (TEXT_HINT[term] && !TEXT_HINT[term].test(text)) {
    failures.push(`${id}: declares ${lic} but its license file does not read like ${term}`)
  }
}

console.log(`check-licenses: ${n} shipped packages scanned`)
console.log(Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${v}\t${k}`).join('\n'))
if (failures.length) {
  console.error(`\nFAIL (${failures.length}):\n  ` + failures.join('\n  '))
  console.error('\nFix the dependency, or record an owner-approved exception in scripts/license-exceptions.json.')
  process.exit(1)
}
console.log('PASS: every shipped package has an allowed license and a matching license file (or an approved exception).')
