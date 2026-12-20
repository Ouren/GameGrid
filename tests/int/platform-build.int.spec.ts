import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { defaultArchFor, parseBuildArgs, releaseArtifacts } from '../../scripts/installer.mjs'
import { bundlesDir, generate } from '../../scripts/third-party-notices.mjs'

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))

describe('cross-platform package configuration', () => {
  it('exposes gamegrid-cli and gamegrid-mcp bins and build/package scripts', () => {
    expect(pkg.bin).toEqual({
      'gamegrid-cli': './dist-cli/gamegrid-cli.cjs',
      'gamegrid-mcp': './dist-cli/gamegrid-mcp.cjs',
    })
    expect(pkg.scripts['build:cli']).toBe('node scripts/build-cli.mjs')
    expect(pkg.scripts.cli).toBe('node dist-cli/gamegrid-cli.cjs')
    expect(pkg.scripts.mcp).toBe('node dist-cli/gamegrid-mcp.cjs')
    expect(pkg.scripts['package:installer:mac']).toBe('npm run build && node scripts/installer.mjs build --platform mac')
    expect(pkg.scripts['package:installer:linux']).toBe('npm run build && node scripts/installer.mjs build --platform linux')
    expect(pkg.scripts.build).toMatch(/npm run build:cli && node scripts\/third-party-notices\.mjs$/)
    expect(pkg.build.files).toContain('assets/brand/icon.png')
    expect(pkg.build.mac).toMatchObject({
      icon: 'assets/brand/icon.png',
      category: 'public.app-category.developer-tools',
      artifactName: 'GameGrid-${version}-mac-${arch}.${ext}',
      hardenedRuntime: false,
      gatekeeperAssess: false,
    })
    expect(pkg.build.linux).toMatchObject({
      icon: 'assets/brand/icon.png',
      category: 'Development',
      artifactName: 'GameGrid-${version}-linux-${arch}.${ext}',
    })
  })

  it('computes expected release artifacts for win, mac (arm64 & x64), and linux', () => {
    expect(releaseArtifacts('1.5.0')).toEqual(['GameGrid-Setup-1.5.0.exe', 'GameGrid-1.5.0-win.zip'])
    expect(releaseArtifacts('1.5.0', 'win', 'x64')).toEqual(['GameGrid-Setup-1.5.0.exe', 'GameGrid-1.5.0-win.zip'])
    expect(releaseArtifacts('1.5.0', 'mac', 'arm64')).toEqual(['GameGrid-1.5.0-mac-arm64.dmg', 'GameGrid-1.5.0-mac-arm64.zip'])
    expect(releaseArtifacts('1.5.0', 'mac', 'x64')).toEqual(['GameGrid-1.5.0-mac-x64.dmg', 'GameGrid-1.5.0-mac-x64.zip'])
    expect(releaseArtifacts('1.5.0', 'linux', 'x64')).toEqual(['GameGrid-1.5.0-linux-x64.AppImage', 'GameGrid-1.5.0-linux-x64.tar.gz'])
    expect(() => releaseArtifacts('1.5.0', 'bsd', 'x64')).toThrow(/unsupported platform/)
    expect(() => releaseArtifacts('1.5.0', 'linux', 'riscv64')).toThrow(/unsupported arch/)
  })

  it('parses installer build flags while preserving Windows defaults', () => {
    expect(parseBuildArgs([])).toEqual({ smokeTest: false, platform: 'win', arch: 'x64' })
    expect(parseBuildArgs(['--smoke-test'])).toEqual({ smokeTest: true, platform: 'win', arch: 'x64' })
    expect(parseBuildArgs(['--platform', 'mac'])).toEqual({ smokeTest: false, platform: 'mac', arch: defaultArchFor('mac') })
    expect(parseBuildArgs(['--platform=mac', '--arch=arm64'])).toEqual({ smokeTest: false, platform: 'mac', arch: 'arm64' })
    expect(parseBuildArgs(['--platform', 'linux', '--arch', 'x64'])).toEqual({ smokeTest: false, platform: 'linux', arch: 'x64' })
    expect(parseBuildArgs(['--smoke-test', '--platform', 'mac'])).toBeNull()
    expect(parseBuildArgs(['--platform', 'invalid'])).toBeNull()
    expect(parseBuildArgs(['--arch', 'ia32'])).toBeNull()
    expect(parseBuildArgs(['--unknown'])).toBeNull()
  })
})

describe('third-party notices self-build libvips fallback and cli.json bundle list', () => {
  let root: string

  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-platform-notices-'))
    write(
      'node_modules/traced/package.json',
      JSON.stringify({ name: 'traced', version: '1.0.0', license: 'MIT' }),
    )
    write('node_modules/traced/LICENSE', 'MIT License\n\nCopyright Traced')
    write(
      'package-lock.json',
      JSON.stringify({ packages: { '': {}, 'node_modules/traced': {} } }),
    )
    write('.next/standalone/server.js', '')
    write(
      '.next/standalone/node_modules/traced/package.json',
      JSON.stringify({ name: 'traced', version: '1.0.0', license: 'MIT' }),
    )
    for (const name of ['electron.json', 'workers.json', 'cli.json']) {
      write(path.relative(root, path.join(bundlesDir(root), name)), JSON.stringify({ inputs: {} }))
    }
  })

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it('requires cli.json alongside electron.json and workers.json', () => {
    fs.rmSync(path.join(bundlesDir(root), 'cli.json'))
    expect(() => generate(root)).toThrow('bundle list cli.json is missing')
  })

  it('emits a self-build libvips notice for non-Windows sharp binaries without requiring Windows lgpl-sources.json matching', () => {
    write(
      '.next/standalone/node_modules/@img/sharp-darwin-arm64/package.json',
      JSON.stringify({ name: '@img/sharp-darwin-arm64', version: '0.35.5', license: 'Apache-2.0 AND LGPL-3.0-or-later' }),
    )
    write('.next/standalone/node_modules/@img/sharp-darwin-arm64/LICENSE', 'Apache License')
    write('.next/standalone/node_modules/@img/sharp-darwin-arm64/README.md', '| libvips | LGPLv3 |\n| cairo | Mozilla Public License 1.1 |')
    write('.next/standalone/node_modules/@img/sharp-darwin-arm64/versions.json', '{"vips":"8.16.0","cairo":"1.18.0"}')
    write('package.json', JSON.stringify({ devDependencies: { electron: '45.4.1' } }))

    const { text } = generate(root)
    expect(text).toContain('#### libvips and the libraries built into it (self-build) ####')
    expect(text).toContain('Non-Windows self-build notice:')
    expect(text).toContain('@img/sharp-darwin-arm64@0.35.5')
    expect(text).toContain('| libvips | LGPLv3 |')
    expect(text).toContain('{"vips":"8.16.0","cairo":"1.18.0"}')
    expect(text).toContain('GNU Lesser General Public License, version 3')
    expect(text).toContain('GNU General Public License, version 3')
    expect(text).toContain('Mozilla Public License, version 1.1')
  })
})
