// License gate, run after a build. First: THIRD_PARTY_NOTICES.txt must exist, be current and have an entry
// for every shipped package. Then every package the build visibly ships (traced into the Next standalone
// server, or bundled by esbuild) is checked: its declared license AND the text the notices file carries
// for it, which must come from the package's own LICENSE/COPYING file. It fails on:
//   - a declared license outside the allowlist (GPL, AGPL, LGPL, MPL, SSPL, BUSL, custom, ...)
//   - no declared license, or no license file whose text matches the declared license
// unless the package is listed in scripts/license-exceptions.json with an owner decision.
import fs from 'node:fs'
import path from 'node:path'

import { collect, declaredLicense, entrySection, noticeProblems, noticesPath, shippedPackages } from './third-party-notices.mjs'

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
const fail = (lines, hint) => {
  console.error(`\nFAIL (${lines.length}):\n  ` + lines.join('\n  '))
  console.error(`\n${hint}`)
  process.exit(1)
}
let shipped, entries
try {
  const problems = noticeProblems(root)
  if (problems.length) fail(problems, 'Build again ("npm run build"). See docs/third-party-notices.md.')
  shipped = shippedPackages(root)
  entries = new Map(collect(root).map((e) => [e.id, e]))
} catch (e) {
  console.error(`check-licenses: ${e.message}`)
  process.exit(1)
}
const notices = fs.readFileSync(noticesPath(root), 'utf8').replace(/\r\n/g, '\n')
const exceptions = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'license-exceptions.json'), 'utf8'))

/** SPDX expression check: OR needs one allowed term, AND needs all. Returns the license to verify, or null. */
function allowedTerm(expr) {
  const e = expr.replace(/[()]/g, '').trim()
  if (/ OR /i.test(e)) return e.split(/ OR /i).map((s) => s.trim()).find((t) => ALLOW.has(t)) ?? null
  if (/ AND /i.test(e)) return e.split(/ AND /i).every((t) => ALLOW.has(t.trim())) ? e.split(/ AND /i)[0].trim() : null
  return ALLOW.has(e) ? e : null
}

const failures = []
const counts = {}
for (const [id, { pkg }] of shipped) {
  const lic = declaredLicense(pkg)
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
  const section = entrySection(notices, id)
  if (entries.get(id).standard) {
    failures.push(`${id}: declares ${lic} but ships no LICENSE/COPYING file`)
  } else if (TEXT_HINT[term] && !TEXT_HINT[term].test(section.slice(section.indexOf('\n--- ')))) {
    failures.push(`${id}: declares ${lic} but its license file does not read like ${term}`)
  }
}

console.log(`check-licenses: ${shipped.size} shipped packages scanned; the notices list ${entries.size}`)
console.log(Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${v}\t${k}`).join('\n'))
if (failures.length) fail(failures, 'Fix the dependency, or record an owner-approved exception in scripts/license-exceptions.json.')
console.log('PASS: the notices are current and complete; every shipped package has an allowed license and a matching license file (or an approved exception).')
