import { describe, expect, it } from 'vitest'

import { isOpenable } from '../../electron/openable'

// "Open with the default app" must never hand a file that can run code to the OS. The review found
// the old denylist missed Windows script hosts; this is now an allowlist of asset/document types.
describe('isOpenable (Open with default app allowlist)', () => {
  it.each(['hero.glb', '/art/Hero.FBX', '/art/tex.png', 'scene.tscn', 'Mesh.uasset', 'notes.md', 'clip.mp4', 'maps/testmap1.map'])('allows %s', (p) => {
    expect(isOpenable(p)).toBe(true)
  })

  // A drive-letter path only occurs on Windows. Elsewhere a backslash is an ordinary character, so the "C:" is refused.
  it.runIf(process.platform === 'win32')('allows a Windows path', () => {
    expect(isOpenable('C:\\Art\\Hero.FBX')).toBe(true)
  })

  it.each([
    'readme.hta', 'fix.reg', 'tool.cpl', 'console.msc', 'run.wsf', 'a.jse', 'a.vbe', 'a.pif', 'short.url', 'x.scf',
    'app.appref-ms', 'setup.exe', 'run.bat', 'run.cmd', 'x.ps1', 'x.psm1', 'x.js', 'x.vbs', 'x.msi', 'x.lnk', 'x.scr',
    'x.jar', 'x.com', 'x.chm', 'x.inf', 'x.desktop', 'x.command', 'player.gd', 'obj_x.gml', 'tool.py', 'progs.qc', 'defs.qh',
  ])('refuses %s', (p) => {
    expect(isOpenable(p)).toBe(false)
  })

  it('refuses tricks: trailing dots and spaces, double extensions, data streams, no extension', () => {
    expect(isOpenable('evil.exe.')).toBe(false)
    expect(isOpenable('evil.exe . .')).toBe(false)
    expect(isOpenable('texture.png.exe')).toBe(false)
    expect(isOpenable('C:\\art\\a.png:evil.exe')).toBe(false)
    expect(isOpenable('Makefile')).toBe(false)
    expect(isOpenable('.png')).toBe(false)
  })

  it('treats a trailing-dot asset name as its real extension', () => {
    expect(isOpenable('hero.glb.')).toBe(true)
  })
})
