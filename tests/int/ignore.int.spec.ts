import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildIgnoreMatcher, DEFAULT_IGNORE, loadIgnoreMatcher } from '@/storage/ignore'
import { localAdapter } from '@/storage/local'
import { currentOs } from '@/storage/paths'
import type { FolderSource, RelPath } from '@/storage/types'

const rel = (s: string) => s as RelPath

describe('built-in defaults', () => {
  const m = buildIgnoreMatcher([DEFAULT_IGNORE])
  it('ignores tooling folders and everything inside them', () => {
    expect(m(rel('.git'), 'dir')).toBe(true)
    expect(m(rel('a/node_modules/x/y.png'), 'file')).toBe(true)
    expect(m(rel('proj/.godot/imported/a.png'), 'file')).toBe(true)
    expect(m(rel('Game/Intermediate'), 'dir')).toBe(true)
  })
  it('ignores .git whether it is a folder or the file a linked worktree has', () => {
    expect(m(rel('repo/.git'), 'file')).toBe(true)
    expect(m(rel('repo-feature/.git'), 'file')).toBe(true)
    expect(m(rel('.git'), 'file')).toBe(true)
    expect(m(rel('repo/.git/HEAD'), 'file')).toBe(true)
    expect(m(rel('repo/.gitignore'), 'file')).toBe(false)
    expect(m(rel('repo/.github/x.png'), 'file')).toBe(false)
    expect(m(rel('my.git/a.png'), 'file')).toBe(false)
  })
  it('ignores OS junk and temp files', () => {
    for (const f of ['Thumbs.db', 'x/.DS_Store', 'x/._a.png', 'a.tmp', 'a.psd~', '~$doc.png', 'x.blend1']) expect(m(rel(f), 'file')).toBe(true)
  })
  it('keeps real assets', () => {
    for (const f of ['hero.glb', 'x/tex.png', 'Content/a.uasset', 'a.import']) expect(m(rel(f), 'file')).toBe(false)
  })
  it('does not hide folders that merely look like build output: OBJ, Obj, obj, Library, Temp hold real assets', () => {
    for (const name of ['OBJ', 'Obj', 'obj', 'Library', 'library', 'Temp', 'temp', 'OBJ format']) {
      expect(m(rel(name), 'dir'), name).toBe(false)
      expect(m(rel(`kit/${name}/chair.obj`), 'file'), name).toBe(false)
    }
    // and in a case-insensitive root too (Windows, macOS), where "OBJ" and "Obj" are the same folder
    const ci = buildIgnoreMatcher([DEFAULT_IGNORE], false)
    for (const name of ['OBJ', 'Obj', 'obj', 'Library', 'Temp']) expect(ci(rel(`kit/${name}/chair.obj`), 'file'), name).toBe(false)
    // the user can still add them when a project needs it
    expect(buildIgnoreMatcher([DEFAULT_IGNORE, ['Obj/']], false)(rel('kit/OBJ/chair.obj'), 'file')).toBe(true)
  })
  it('does not treat a file as a folder pattern', () => {
    expect(m(rel('Saved'), 'file')).toBe(false)
    expect(m(rel('Saved'), 'dir')).toBe(true)
  })
  it('never ignores the root', () => {
    expect(m(rel(''), 'dir')).toBe(false)
  })
})

describe('rule order and bad input', () => {
  it('later rules win, including negation', () => {
    const m = buildIgnoreMatcher([DEFAULT_IGNORE, ['*.png', '!keep.png']])
    expect(m(rel('a.png'), 'file')).toBe(true)
    expect(m(rel('keep.png'), 'file')).toBe(false)
  })
  it('skips comments and blank lines without failing', () => {
    const m = buildIgnoreMatcher([['# comment', '', '   ', 'good.png']])
    expect(m(rel('good.png'), 'file')).toBe(true)
  })
  it('is case-insensitive when asked', () => {
    expect(buildIgnoreMatcher([['Build/']], false)(rel('build'), 'dir')).toBe(true)
    expect(buildIgnoreMatcher([['Build/']], true)(rel('build'), 'dir')).toBe(false)
  })
})

describe('loadIgnoreMatcher on a real root', () => {
  let base: string
  const source = (extra: Partial<FolderSource> = {}): FolderSource => ({
    id: 'ig',
    name: 'ig',
    caseSensitive: 'auto',
    mappings: { [currentOs()]: base },
    ...extra,
  })
  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-ignore-'))
    fs.writeFileSync(path.join(base, '.gamegridignore'), '# mine\nexports/\n*.psd\r\n')
    fs.writeFileSync(path.join(base, '.gitignore'), 'fromgit.png\n')
  })
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

  it('reads .gamegridignore, and the per-source patterns after it', async () => {
    const root = await localAdapter.mount(source({ ignore: ['extra/'] }))
    const m = await loadIgnoreMatcher(root)
    expect(m(rel('exports'), 'dir')).toBe(true)
    expect(m(rel('a/b.psd'), 'file')).toBe(true)
    expect(m(rel('extra'), 'dir')).toBe(true)
    expect(m(rel('.git'), 'dir')).toBe(true)
    expect(m(rel('fromgit.png'), 'file')).toBe(false) // .gitignore is opt-in
  })
  it('honours .gitignore only when the source opts in', async () => {
    const root = await localAdapter.mount(source({ useGitignore: true }))
    expect((await loadIgnoreMatcher(root))(rel('fromgit.png'), 'file')).toBe(true)
  })
  it('works with no rule files at all', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-ignore-empty-'))
    try {
      const root = await localAdapter.mount({ id: 'e', name: 'e', caseSensitive: 'auto', mappings: { [currentOs()]: empty } })
      const m = await loadIgnoreMatcher(root)
      expect(m(rel('a.png'), 'file')).toBe(false)
      expect(m(rel('node_modules'), 'dir')).toBe(true)
    } finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
  it('the walker prunes excluded folders instead of descending', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-prune-'))
    try {
      fs.mkdirSync(path.join(dir, 'node_modules', 'deep'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'node_modules', 'deep', 'x.png'), 'x')
      fs.writeFileSync(path.join(dir, 'keep.png'), 'x')
      const root = await localAdapter.mount({ id: 'p', name: 'p', caseSensitive: 'auto', mappings: { [currentOs()]: dir } })
      const m = await loadIgnoreMatcher(root)
      const seen: string[] = []
      for await (const s of root.list({ exclude: m })) seen.push(s.rel)
      expect(seen).toEqual(['keep.png'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
