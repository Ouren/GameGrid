import { describe, expect, it } from 'vitest'

import { AUDIO_EXTS } from '@/analysis/audio'

import { isOpenable, isScriptCapable } from '../../electron/openable'

// "Open with the default app" must never hand a file that can run code to the OS. The review found
// the old denylist missed Windows script hosts; this is now an allowlist of asset/document types.
describe('isOpenable (Open with default app allowlist)', () => {
  it.each([
    'hero.glb', '/art/Hero.FBX', '/art/tex.png', 'scene.tscn', 'Mesh.uasset', 'notes.md', 'clip.mp4', 'maps/testmap1.map',
    'config.json', 'settings.jsonc', 'pipeline.yml', 'build.yaml', 'cargo.toml', 'engine.ini',
    'autoexec.cfg', 'server.conf', 'items.csv', 'strings.tsv', 'output.log', 'MyGame.uproject', 'level.tmx',
    'world.ldtk', 'hero.png.meta',
  ])('allows %s', (p) => {
    expect(isOpenable(p)).toBe(true)
  })

  // A drive-letter path only occurs on Windows. Elsewhere a backslash is an ordinary character, so the "C:" is refused.
  it.runIf(process.platform === 'win32')('allows a Windows path', () => {
    expect(isOpenable('C:\\Art\\Hero.FBX')).toBe(true)
  })

  it.each([
    'readme.hta', 'fix.reg', 'tool.cpl', 'console.msc', 'run.wsf', 'a.jse', 'a.vbe', 'a.pif', 'short.url', 'x.scf',
    'app.appref-ms', 'setup.exe', 'run.bat', 'run.cmd', 'x.ps1', 'x.psm1', 'x.js', 'x.vbs', 'x.msi', 'x.lnk', 'x.scr',
    'x.jar', 'x.svg', 'x.SVG', 'x.svgz', 'x.com', 'x.chm', 'x.inf', 'x.desktop', 'x.command', 'player.gd', 'obj_x.gml', 'tool.py', 'progs.qc', 'defs.qh',
    'index.html', 'page.htm', 'app.tsx', 'script.ts', 'mod.jsx', 'manifest.xml', 'schema.xsd', 'style.xsl', 'transform.xslt',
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

  it('allows every audio type the audio analyzer reads (1.1.1), and nothing executable alongside it', () => {
    for (const ext of AUDIO_EXTS) expect(isOpenable(`sfx/Hit.${ext}`), ext).toBe(true)
    for (const name of ['Hit.OPUS', 'Hit.Wave', 'pad.aifc', 'theme.m4a']) expect(isOpenable(name), name).toBe(true)
    for (const name of ['theme.m4a.exe', 'theme.m4p', 'theme.m3u', 'theme.pls', 'theme.asx', 'theme.wpl']) expect(isOpenable(name), name).toBe(false)
  })

  it('treats a trailing-dot asset name as its real extension', () => {
    expect(isOpenable('hero.glb.')).toBe(true)
  })

  it('does not open SVG or XML: browsers and Office handlers can run scripts or macros from file://', () => {
    expect(isOpenable('logo.svg')).toBe(false)
    expect(isOpenable('C:\\art\\Logo.SVG')).toBe(false)
    expect(isOpenable('manifest.xml')).toBe(false)
    expect(isOpenable('style.xsl')).toBe(false)
    expect(isOpenable('transform.xslt')).toBe(false)
  })

  it('names the DCC and engine project files that can carry scripts, and only those', () => {
    for (const name of ['scene.blend', 'Rig.MA', 'rig.mb', 'level.max', 'scene.blend.', 'MyGame.uproject', 'MyPlugin.uplugin', 'project.godot']) {
      expect(isScriptCapable(name), name).toBe(true)
    }
    for (const name of ['hero.glb', 'tex.png', 'a.fbx', 'a.c4d', 'clip.wav', 'notes.md', 'blend', 'scene.blend.exe', '.blend']) expect(isScriptCapable(name), name).toBe(false)
    // Each one is still openable (after the question).
    for (const name of ['scene.blend', 'rig.ma', 'rig.mb', 'level.max', 'MyGame.uproject', 'MyPlugin.uplugin', 'project.godot']) {
      expect(isOpenable(name), name).toBe(true)
    }
  })
})
