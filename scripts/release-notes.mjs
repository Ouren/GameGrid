// The notes of a release, and the checks that make a tag releasable. See docs/ci.md, "Releases".
//   node scripts/release-notes.mjs <tag> [--out <file>]
// Fails unless package.json has the tag's version and CHANGELOG.md has a section for it. No dependencies: CI runs
// it before anything slow.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const WARNING =
  '**The installer is unsigned.** Windows SmartScreen warns about it ("unknown publisher"): choose **More info**, then **Run anyway**.'

/** The text under "## 1.2.0", "## v1.2.0" or "## [1.2.0] - date", up to the next "## " heading. */
export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/)
  const heading = (line) => /^## +\[?v?(\d+\.\d+\.\d+)(?=$|[\]\s(:])/.exec(line)?.[1]
  const start = lines.findIndex((line) => heading(line) === version)
  if (start === -1) return null
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '))
  return lines.slice(start + 1, end === -1 ? lines.length : end).join('\n').trim() || null
}

export function releaseNotes({ tag, packageVersion, changelog }) {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1]
  if (!version) throw new Error(`"${tag}" is not a version tag such as v1.0.0`)
  if (packageVersion !== version) throw new Error(`package.json has version ${packageVersion}, but the tag is ${tag}`)
  const section = changelog === null ? null : changelogSection(changelog, version)
  if (!section) throw new Error(`CHANGELOG.md has no text under a "## ${version}" heading`)
  return `${section}\n\n---\n\n${WARNING}\n`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, flag, out, ...rest] = process.argv.slice(2)
  if (!tag || rest.length || (flag !== undefined && (flag !== '--out' || !out))) {
    console.error('usage: node scripts/release-notes.mjs <tag> [--out <file>]')
    process.exit(2)
  }
  try {
    const notes = releaseNotes({
      tag,
      packageVersion: JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
      changelog: fs.existsSync('CHANGELOG.md') ? fs.readFileSync('CHANGELOG.md', 'utf8') : null,
    })
    if (out) {
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(out, notes)
    } else process.stdout.write(notes)
  } catch (e) {
    console.error(`release-notes: ${e.message}`)
    process.exit(1)
  }
}
