import fs from 'fs'
import { describe, expect, it } from 'vitest'

import { changelogSection, releaseNotes, WARNING } from '../../scripts/release-notes.mjs'

const changelog = [
  '# Changelog', '', '## [1.0.0] - 2026-12-01', '', 'The first release.', '', '### Added', '- A thing', '',
  '## 0.9.0', 'Older.', '', '## v0.8.0', '## 0.7.0 (beta)', 'Beta.',
].join('\r\n')

describe('release notes', () => {
  it('takes the section of one version, with its sub-headings', () => {
    expect(changelogSection(changelog, '1.0.0')).toBe('The first release.\n\n### Added\n- A thing')
    expect(changelogSection(changelog, '0.7.0')).toBe('Beta.')
  })

  it('finds no section that is missing, empty or only a longer version', () => {
    expect(changelogSection(changelog, '2.0.0')).toBeNull()
    expect(changelogSection(changelog, '0.8.0')).toBeNull()
    expect(changelogSection('## 1.0.0.1\ntext\n## 11.0.0\ntext', '1.0.0')).toBeNull()
  })

  it('ends with the unsigned-installer warning', () => {
    const notes = releaseNotes({ tag: 'v1.0.0', packageVersion: '1.0.0', changelog })
    expect(notes.startsWith('The first release.')).toBe(true)
    expect(notes.endsWith(`${WARNING}\n`)).toBe(true)
    expect(WARNING).toContain('SmartScreen')
  })

  it('takes a patch or minor tag: the notes are the section of its own version', () => {
    const log = ['## 1.0.1', '', 'Two fixes.', '', '## 1.0.0', '', 'The first release.'].join('\n')
    expect(releaseNotes({ tag: 'v1.0.1', packageVersion: '1.0.1', changelog: log }).startsWith('Two fixes.')).toBe(true)
    expect(() => releaseNotes({ tag: 'v1.0.1', packageVersion: '1.0.0', changelog: log })).toThrow('package.json has version 1.0.0')
    expect(() => releaseNotes({ tag: 'v1.1.0', packageVersion: '1.1.0', changelog: log })).toThrow('no text under')
  })

  it.each([
    [{ tag: 'main', packageVersion: '1.0.0', changelog }, 'not a version tag'],
    [{ tag: 'v1.0.0', packageVersion: '0.1.0', changelog }, 'package.json has version 0.1.0'],
    [{ tag: 'v2.0.0', packageVersion: '2.0.0', changelog }, 'no text under'],
    [{ tag: 'v1.0.0', packageVersion: '1.0.0', changelog: null }, 'no text under'],
  ])('refuses a tag that is not ready: %#', (input, message) => {
    expect(() => releaseNotes(input)).toThrow(message)
  })
})

describe('the release jobs in CI', () => {
  const workflow = fs.readFileSync('.github/workflows/build.yml', 'utf8').replace(/\r\n/g, '\n')
  const between = (from: string, to: string) => workflow.slice(workflow.indexOf(`\n  ${from}:\n`), workflow.indexOf(`\n  ${to}:\n`))
  const installer = between('windows-installer', 'release-draft')
  const draft = between('release-draft', 'untested-platforms')

  it('builds the installer only for a release whose earlier jobs all passed', () => {
    expect(installer).toContain('needs: [plan, windows-checks, windows-unit, windows-build, windows-e2e-full]')
    for (const job of [installer, draft]) {
      expect(job).toContain("if: ${{ needs.plan.outputs.release == 'true' }}")
      expect(job).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)|continue-on-error/)
    }
    expect(draft).toContain('needs: [plan, windows-installer]')
  })

  it('uploads only the Windows installer, Windows zip and release notes, never loose source archives or build metadata', () => {
    expect(installer).toContain('npm run package:installer')
    expect(installer).toContain('release/installer/GameGrid-Setup-*.exe')
    expect(installer).toContain('release/installer/GameGrid-*-win.zip')
    expect(installer).toContain('release/release-notes.md')
    expect(installer).toContain('if-no-files-found: error')
    expect(workflow).not.toMatch(/lgpl-sources|\.blockmap|latest\.yml|builder-debug\.yml/)
    expect(fs.readdirSync('.github/workflows').sort()).toEqual(['build.yml'])
  })

  it('may write only in the draft job, which runs no repo or npm code', () => {
    expect(workflow.match(/: write\b/g)).toHaveLength(1)
    expect(draft).toContain('contents: write')
    expect(draft).not.toMatch(/actions\/checkout|uses: \.\/|\bnpm\b|\bnpx\b|\bnode\b/)
    expect(workflow).not.toContain('secrets.')
  })

  it('only ever makes a draft and refuses any unexpected file beside the installer .exe and Windows .zip', () => {
    expect(draft).toContain('INSTALLER="files/installer/GameGrid-Setup-${TAG#v}.exe"')
    expect(draft).toContain('ZIP="files/installer/GameGrid-${TAG#v}-win.zip"')
    expect(draft).toContain('EXTRA=$(find files -type f ! -path "$INSTALLER" ! -path "$ZIP" ! -path "files/release-notes.md")')
    expect(draft).toContain('gh release create "$TAG" "$INSTALLER" "$ZIP" --draft --verify-tag')
    expect(workflow).not.toMatch(/gh release (edit|upload)|--draft=false|--publish (always|onTag)/)
  })

  it('keeps matrix expressions out of job display names so skipped jobs never show raw ${{ matrix.* }} text', () => {
    const jobNames = [...workflow.matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1]!)
    expect(jobNames.filter((n) => n.includes('matrix.'))).toEqual([])
  })

  it('pins every action by commit', () => {
    const used = [...workflow.matchAll(/uses: (\S+)/g)].map((m) => m[1]!).filter((u) => !u.startsWith('./'))
    expect(used.filter((u) => !/@[0-9a-f]{40}$/.test(u))).toEqual([])
  })
})
