import { describe, expect, it } from 'vitest'

import {
  assertRelPath,
  identityKey,
  NoMappingError,
  OutsideRootError,
  rootFor,
  toAbs,
  toRel,
  windowsNameIssues,
} from '@/storage/paths'
import type { FolderSource } from '@/storage/types'

const src: FolderSource = {
  id: 'art',
  name: 'Main art repo',
  caseSensitive: 'auto',
  mappings: { win32: 'D:\\Art\\', darwin: '/Volumes/Art', linux: '/mnt/art/' },
}

describe('rootFor', () => {
  it('picks the mapping for the requested OS and drops trailing separators', () => {
    expect(rootFor(src, 'win32')).toBe('D:\\Art')
    expect(rootFor(src, 'darwin')).toBe('/Volumes/Art')
    expect(rootFor(src, 'linux')).toBe('/mnt/art')
  })

  it('throws NoMappingError when the OS has no mapping', () => {
    const only = { ...src, mappings: { win32: 'D:\\Art' } }
    expect(() => rootFor(only, 'linux')).toThrow(NoMappingError)
  })

  it('rejects relative mappings', () => {
    expect(() => rootFor({ ...src, mappings: { linux: 'art' } }, 'linux')).toThrow(/absolute/)
    expect(() => rootFor({ ...src, mappings: { win32: 'Art' } }, 'win32')).toThrow(/absolute/)
  })

  it('accepts UNC roots and strips the \\\\?\\ long-path prefix', () => {
    expect(rootFor({ ...src, mappings: { win32: '\\\\server\\share\\art' } }, 'win32')).toBe('\\\\server\\share\\art')
    expect(rootFor({ ...src, mappings: { win32: '\\\\?\\D:\\Art' } }, 'win32')).toBe('D:\\Art')
    expect(rootFor({ ...src, mappings: { win32: '\\\\?\\UNC\\server\\share' } }, 'win32')).toBe('\\\\server\\share')
  })
})

describe('toRel', () => {
  it('maps the same file on every OS to the same RelPath', () => {
    expect(toRel(src, 'D:\\Art\\chars\\hero.glb', 'win32')).toBe('chars/hero.glb')
    expect(toRel(src, '/Volumes/Art/chars/hero.glb', 'darwin')).toBe('chars/hero.glb')
    expect(toRel(src, '/mnt/art/chars/hero.glb', 'linux')).toBe('chars/hero.glb')
  })

  it('maps the root itself to the empty RelPath', () => {
    expect(toRel(src, 'D:\\Art', 'win32')).toBe('')
    expect(toRel(src, '/mnt/art/', 'linux')).toBe('')
  })

  it('is case-insensitive about the root on Windows only', () => {
    expect(toRel(src, 'd:\\art\\Hero.glb', 'win32')).toBe('Hero.glb')
    expect(() => toRel(src, '/mnt/ART/hero.glb', 'linux')).toThrow(OutsideRootError)
  })

  it('normalizes . and .. inside the root, and refuses paths that leave it', () => {
    expect(toRel(src, '/mnt/art/a/./b/../hero.glb', 'linux')).toBe('a/hero.glb')
    expect(() => toRel(src, '/mnt/art/../secret.txt', 'linux')).toThrow(OutsideRootError)
    expect(() => toRel(src, '/mnt/artwork/hero.glb', 'linux')).toThrow(OutsideRootError)
    expect(() => toRel(src, 'E:\\Art\\hero.glb', 'win32')).toThrow(OutsideRootError)
  })

  it('works with UNC roots and whole-drive roots', () => {
    const unc = { ...src, mappings: { win32: '\\\\server\\share' } }
    expect(toRel(unc, '\\\\server\\share\\chars\\a.png', 'win32')).toBe('chars/a.png')
    expect(() => toRel(unc, '\\\\server\\other\\a.png', 'win32')).toThrow(OutsideRootError)
    const drive = { ...src, mappings: { win32: 'D:\\', linux: '/' } }
    expect(rootFor(drive, 'win32')).toBe('D:\\')
    expect(toRel(drive, 'D:\\x\\y.png', 'win32')).toBe('x/y.png')
    expect(toAbs(drive, 'x/y.png', 'win32')).toBe('D:\\x\\y.png')
    expect(toRel(drive, '/x/y.png', 'linux')).toBe('x/y.png')
  })

  it('handles long-path prefixed files under a normal root', () => {
    expect(toRel(src, '\\\\?\\D:\\Art\\deep\\file.png', 'win32')).toBe('deep/file.png')
  })

  it('keeps the real on-disk name; identityKey makes NFD and NFC spellings match', () => {
    const nfd = '/Volumes/Art/Cafe\u0301.png' // e + combining acute
    const rel = toRel(src, nfd, 'darwin')
    expect(rel).toBe('Cafe\u0301.png')
    expect(identityKey(rel, true)).toBe(identityKey('Caf\u00e9.png', true))
    expect(identityKey(rel, false)).toBe(identityKey('CAF\u00c9.png', false))
  })
})

describe('toAbs', () => {
  it('maps a RelPath to each OS', () => {
    expect(toAbs(src, 'chars/hero.glb', 'win32')).toBe('D:\\Art\\chars\\hero.glb')
    expect(toAbs(src, 'chars/hero.glb', 'darwin')).toBe('/Volumes/Art/chars/hero.glb')
    expect(toAbs(src, '', 'linux')).toBe('/mnt/art')
  })

  it('round-trips with toRel', () => {
    for (const os of ['win32', 'darwin', 'linux'] as const) {
      expect(toRel(src, toAbs(src, 'a/b/c.tres', os), os)).toBe('a/b/c.tres')
    }
  })
})

describe('assertRelPath', () => {
  it.each([
    ['../x'],
    ['a/../../x'],
    ['/abs'],
    ['a\\b'],
    ['C:/x'],
    ['a//b'],
    ['a/./b'],
    ['a/'],
    ['a\u0000b'],
  ])('rejects %j', (bad) => {
    expect(() => assertRelPath(bad)).toThrow()
  })

  it('accepts normal paths and the root', () => {
    expect(assertRelPath('chars/hero.glb')).toBe('chars/hero.glb')
    expect(assertRelPath('')).toBe('')
  })
})

describe('identityKey', () => {
  it('folds case on case-insensitive roots and keeps it otherwise', () => {
    expect(identityKey('Chars/Hero.GLB', false)).toBe('chars/hero.glb')
    expect(identityKey('Chars/Hero.GLB', true)).toBe('Chars/Hero.GLB')
  })
})

describe('windowsNameIssues', () => {
  it('flags reserved names and trailing dots or spaces', () => {
    expect(windowsNameIssues('CON')).toContain('reserved')
    expect(windowsNameIssues('nul.txt')).toContain('reserved')
    expect(windowsNameIssues('COM1.png')).toContain('reserved')
    expect(windowsNameIssues('hero.')).toContain('trailing-dot-or-space')
    expect(windowsNameIssues('hero ')).toContain('trailing-dot-or-space')
    expect(windowsNameIssues('a:b')).toContain('invalid-char')
    expect(windowsNameIssues('hero.glb')).toEqual([])
    expect(windowsNameIssues('console.png')).toEqual([])
  })
})
