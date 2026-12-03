import { spawnSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import { builtinModules } from 'module'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { handleThirdPartyNotices } from '../../src/runtime/notices'
import afterPack from '../../scripts/after-pack.mjs'
import { checkedSources, downloadSources, gitSource } from '../../scripts/lgpl-sources.mjs'
import {
  bundlesDir, collect, entrySection, generate, copyleftComponents, electronSources, electronVersion, FFMPEG_REPO, nextOgImports, nextOgProblems, noticeProblems, PAYLOAD_OG_ROUTE, noticesPath, packageDirOf, shippedPackages,
} from '../../scripts/third-party-notices.mjs'

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person.'
let root: string

const REV = 'ab'.repeat(20)
const electron = (version = '9.9.9') => ({
  version, chromium: '1.2.3.4', ffmpegRevision: REV, dllSha256: 'cd'.repeat(32),
  items: [
    { key: 'ffmpeg', file: `chromium-ffmpeg-${REV.slice(0, 12)}.tar.gz`, git: FFMPEG_REPO, commit: REV },
    { key: 'electron-patch', file: 'p.patch', sha256: 'ef'.repeat(32), url: 'https://example.invalid/p' },
    { key: 'electron-args', file: 'all.gn', sha256: 'ef'.repeat(32), url: 'https://example.invalid/a' },
    { key: 'electron-deps', file: 'DEPS', sha256: 'ef'.repeat(32), url: 'https://example.invalid/d' },
    { key: 'chromium-deps', file: 'CDEPS', sha256: 'ef'.repeat(32), url: 'https://example.invalid/c' },
  ],
})

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), text)
}
function addPackage(dir: string, pkg: Record<string, unknown>, files: Record<string, string> = {}) {
  write(`${dir}/package.json`, JSON.stringify(pkg))
  for (const [name, text] of Object.entries(files)) write(`${dir}/${name}`, text)
}
function bundles(electron: string[] = [], workers: string[] = []) {
  for (const [name, inputs] of [['electron', electron], ['workers', workers]] as const) {
    write(path.relative(root, path.join(bundlesDir(root), `${name}.json`)), JSON.stringify({ inputs: Object.fromEntries(inputs.map((i) => [i, {}])) }))
  }
}

/** A built project: a traced package without its license file, a bundled one, an untraced one and a dev tool. */
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-notices-'))
  addPackage('node_modules/traced', { name: 'traced', version: '1.0.0', license: 'MIT' }, { LICENSE: `${MIT}\nCopyright Traced`, NOTICE: 'Traced notice' })
  addPackage('node_modules/client-lib', { name: 'client-lib', version: '2.0.0', license: 'MIT', author: { name: 'Ann Author' } })
  addPackage('node_modules/bundled', { name: 'bundled', version: '3.0.0', license: 'MIT' }, { 'license.md': `${MIT}\nCopyright Bundled` })
  addPackage('node_modules/devtool', { name: 'devtool', version: '9.0.0', license: 'MIT' }, { LICENSE: MIT })
  write('package-lock.json', JSON.stringify({ packages: {
    '': {}, 'node_modules/traced': {}, 'node_modules/client-lib': {}, 'node_modules/bundled': { dev: true },
    'node_modules/devtool': { dev: true }, 'node_modules/other-platform': { optional: true },
  } }))
  write('.next/standalone/server.js', '')
  addPackage('.next/standalone/node_modules/traced', { name: 'traced', version: '1.0.0', license: 'MIT' })
  bundles(['node_modules/bundled/index.js', 'electron/main.ts'])
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('third-party notices', () => {
  it('lists every production, traced and bundled package with its license text, and no dev tool', () => {
    const { text, entries } = generate(root)
    expect(entries.map((e) => e.id)).toEqual(['bundled@3.0.0', 'client-lib@2.0.0', 'traced@1.0.0'])
    // The traced copy has no license file: the installed copy's text is used, with its notice.
    expect(entrySection(text, 'traced@1.0.0')).toContain('Copyright Traced')
    expect(entrySection(text, 'traced@1.0.0')).toContain('Traced notice')
    expect(entrySection(text, 'bundled@3.0.0')).toContain('Copyright Bundled')
    expect(text).not.toContain('devtool')
    expect(text).not.toContain(root)
  })

  it('labels the standard text it uses for a package without a license file', () => {
    const section = entrySection(generate(root).text, 'client-lib@2.0.0')!
    expect(section).toContain('Standard text of MIT (this package ships no license file)')
    expect(section).toContain('Author as declared there: Ann Author.')
    expect(section).toContain('Permission is hereby granted')
  })

  it('refuses a package with no license file and no standard text for it', () => {
    addPackage('node_modules/client-lib', { name: 'client-lib', version: '2.0.0', license: 'Custom-1.0' })
    expect(() => collect(root)).toThrow('client-lib@2.0.0 ships no license file')
  })

  it('refuses to guess what was bundled when a bundle list is missing', () => {
    fs.rmSync(path.join(bundlesDir(root), 'workers.json'))
    expect(() => generate(root)).toThrow('bundle list workers.json is missing')
  })

  const sharpBinary = (versions: string) =>
    addPackage('.next/standalone/node_modules/@img/sharp-win32-x64', { name: '@img/sharp-win32-x64', version: '1.0.0', license: 'Apache-2.0 AND LGPL-3.0-or-later' }, {
      LICENSE: 'Apache License',
      'README.md': '| cairo | Mozilla Public License 1.1 |\n| expat | MIT License |\n| glib | LGPLv3 |\n| libvips       | LGPLv3  |',
      'versions.json': versions,
    })
  const sourceList = (glib = '2.0.0', cairo = true, electronSection: unknown = electron()) => {
    write('package.json', JSON.stringify({ devDependencies: { electron: '9.9.9' } }))
    write('.github/lgpl-sources.json', JSON.stringify({
      electron: electronSection,
      package: '@img/sharp-win32-x64@1.0.0', sharpLibvipsTag: 'v9.9.9', buildTag: 'v8.0.0',
      components: [
        ...(cairo ? [{ key: 'cairo', version: '1.2.0', file: 'cairo-1.2.0.tar.xz' }] : []),
        { key: 'glib', version: glib, file: `glib-${glib}.tar.xz` },
        { key: 'vips', version: '8.0.0', file: 'vips-8.0.0.tar.xz' },
      ],
      recipes: [{ file: 'build-scripts.tar.gz' }],
    }))
  }

  const VERSIONS = '{"cairo":"1.2.0","glib":"2.0.0","vips":"8.0.0"}'

  it('writes the full LGPL, GPL and MPL texts for the libvips that sharp ships, and where its source is', () => {
    sharpBinary(VERSIONS)
    sourceList()
    const { text } = generate(root)
    expect(text).toContain('| cairo | Mozilla Public License 1.1 |')
    expect(text).toContain(VERSIONS)
    expect(text).toContain('sharp-libvips release v9.9.9')
    expect(text).toContain('attached to the same GitHub Release as the GameGrid installer')
    expect(text).toContain(
      '  cairo 1.2.0 (Mozilla Public License 1.1): cairo-1.2.0.tar.xz\n  glib 2.0.0 (LGPLv3): glib-2.0.0.tar.xz\n  libvips 8.0.0 (LGPLv3): vips-8.0.0.tar.xz',
    )
    expect(text).toContain('  build-scripts.tar.gz')
    expect(text).toContain('You may replace them with your own build')
    // A line from the end of each, so that a cut-off text fails.
    expect(text).toContain('permanent authorization for you to choose that version')
    expect(text).toContain('END OF TERMS AND CONDITIONS')
    expect(text).toContain('why-not-lgpl.html')
    expect(text).toContain('EXHIBIT A -Mozilla Public License.')
  })

  it('stops when the source list names another version of a copyleft library than the one that ships', () => {
    sharpBinary(VERSIONS)
    sourceList('1.9.0')
    expect(() => generate(root)).toThrow('has no source for glib 2.0.0')
    sharpBinary('{"cairo":"1.2.0","vips":"8.0.0"}')
    expect(() => generate(root)).toThrow('names no version for the copyleft library glib')
  })

  it('stops when an MPL library has no source entry', () => {
    sharpBinary(VERSIONS)
    sourceList('2.0.0', false)
    expect(() => generate(root)).toThrow('has no source for cairo 1.2.0 (Mozilla Public License 1.1)')
  })

  const row = (terms: string) => `| Library | Used under the terms of |\n|---|---|\n| planted | ${terms} |\n| libvips | LGPLv3 |`
  const vipsOnly = { components: [{ key: 'vips', version: '8.0.0', file: 'vips.tar.xz' }] }

  it.each(['MPL 2.0', 'Mozilla Public License 1.1', 'GPLv2', 'LGPL 2.1', 'AGPLv3', 'EPL-2.0', 'Eclipse Public License 2.0', 'CDDL 1.1', 'MIT License + GPLv3'])(
    'needs a source for a planted copyleft row: %s',
    (terms) => {
      expect(() => copyleftComponents(row(terms), { planted: '1.0', vips: '8.0.0' }, vipsOnly)).toThrow('has no source for planted 1.0')
    },
  )

  it('stops on terms it does not know, and accepts the permissive ones', () => {
    for (const terms of ['Server Side Public License', 'MIT License + Commons Clause', '[Custom](https://example.invalid/l) (BSD-like)']) {
      expect(() => copyleftComponents(row(terms), { vips: '8.0.0' }, vipsOnly)).toThrow('terms this build does not know')
    }
    const fine = row('[zlib License, IJG License, BSD 3-Clause](https://example.invalid/l)')
    expect(copyleftComponents(fine, { vips: '8.0.0' }, vipsOnly).map((c) => c.name)).toEqual(['libvips'])
  })

  describe('a package carried inside another one', () => {
    const SHIPPED = '.next/standalone/node_modules/traced/dist/compiled/inner'
    const plant = (license: string) => {
      // As in next/dist/compiled: no version, and the shipped copy has lost its license file.
      addPackage('node_modules/traced/dist/compiled/inner', { name: 'inner', license }, { LICENSE: `${MIT}\nCopyright Inner` })
      addPackage(SHIPPED, { name: 'inner', license })
      write('.next/standalone/node_modules/traced/dist/esm/package.json', '{"type":"module"}')
    }

    it('is listed under its host, with the license file of the installed copy', () => {
      plant('MIT')
      const { text } = generate(root)
      expect(entrySection(text, 'traced/dist/compiled/inner@1.0.0')).toContain('Copyright Inner')
      expect([...shippedPackages(root).keys()]).toEqual(['traced@1.0.0', 'traced/dist/compiled/inner@1.0.0', 'bundled@3.0.0'])
    })

    it('fails the check when the notices lack it', () => {
      generate(root)
      plant('MIT')
      expect(noticeProblems(root)).toContainEqual('THIRD_PARTY_NOTICES.txt has no entry for the shipped package traced/dist/compiled/inner@1.0.0')
    })

    it('is held to the license allowlist', () => {
      plant('MPL-2.0')
      generate(root)
      write('scripts/license-exceptions.json', '[]')
      const r = spawnSync(process.execPath, [path.resolve('scripts/check-licenses.mjs')], { cwd: root, encoding: 'utf8' })
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('traced/dist/compiled/inner@1.0.0: license "MPL-2.0" is not on the allowlist')
    })
  })

  it('finds the package folder of a bundled file', () => {
    expect(packageDirOf('node_modules/zod/v4/core.js')).toBe('node_modules/zod')
    expect(packageDirOf('node_modules\\a\\node_modules\\@s\\b\\x.js')).toBe('node_modules/a/node_modules/@s/b')
    expect(packageDirOf('src/model/notes.ts')).toBeNull()
  })

  it('stops the build and the release when Electron changes and the list does not, or the list is incomplete', () => {
    sharpBinary(VERSIONS)
    sourceList()
    expect(generate(root).text).toContain('#### FFmpeg inside Electron ####')
    write('package.json', JSON.stringify({ devDependencies: { electron: '9.9.10' } }))
    expect(() => generate(root)).toThrow('is for Electron 9.9.9, but package.json has 9.9.10')
    write('package.json', JSON.stringify({ devDependencies: { electron: '^9.9.9' } }))
    expect(() => generate(root)).toThrow('pin electron to an exact version')
    sourceList('2.0.0', true, null)
    expect(() => generate(root)).toThrow('has no "electron" section')
    sourceList('2.0.0', true, { ...electron(), items: electron().items.filter((i) => i.key !== 'electron-patch') })
    expect(() => generate(root)).toThrow('lists no electron-patch file')
    sourceList('2.0.0', true, { ...electron(), ffmpegRevision: 'ba'.repeat(20) })
    expect(() => generate(root)).toThrow('must be the commit ffmpegRevision names')
  })

  it('says in the notices which FFmpeg ships, its source files with their checksums, and the right to replace the DLL', () => {
    sharpBinary(VERSIONS)
    sourceList('2.0.0', true, electron('9.9.9'))
    const { text } = generate(root)
    expect(text).toContain('GameGrid ships the ffmpeg.dll of Electron 9.9.9, unchanged')
    expect(text).toContain(`commit ${REV}`)
    expect(text).toContain(`chromium-ffmpeg-${REV.slice(0, 12)}.tar.gz  (made by the release from that commit`)
    expect(text).toContain(FFMPEG_REPO)
    expect(text).toContain('p.patch  ' + 'ef'.repeat(32))
    expect(text).toContain('You may replace ffmpeg.dll with your own build')
    expect(text).toContain('Lesser General Public License version 2.1 or later')
  })
})

describe('the gate on the notices', () => {
  const checkLicenses = () =>
    spawnSync(process.execPath, [path.resolve('scripts/check-licenses.mjs')], { cwd: root, encoding: 'utf8' })
  beforeEach(() => write('scripts/license-exceptions.json', '[]'))

  it('passes a current file', () => {
    // client-lib ships no license file, but nothing visibly ships it, so the allowlist check does not look at it.
    generate(root)
    expect(noticeProblems(root)).toEqual([])
    const r = checkLicenses()
    expect(r.stderr).toBe('')
    expect(r.stdout).toContain('2 shipped packages scanned; the notices list 3')
    expect(r.status).toBe(0)
  })

  it('fails when the file is missing', () => {
    expect(noticeProblems(root)).toEqual([expect.stringContaining('is missing')])
    const r = checkLicenses()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('THIRD_PARTY_NOTICES.txt is missing')
  })

  it('fails when a shipped package has no entry, bundled ones included', () => {
    bundles()
    generate(root)
    bundles(['node_modules/devtool/index.js'])
    expect(noticeProblems(root)).toContainEqual('THIRD_PARTY_NOTICES.txt has no entry for the shipped package devtool@9.0.0')
    expect(checkLicenses().status).toBe(1)
  })

  it('fails when the file is stale', () => {
    generate(root)
    write('node_modules/traced/LICENSE', `${MIT}\nCopyright Changed`)
    expect(noticeProblems(root)).toEqual([expect.stringContaining('is stale')])
    expect(checkLicenses().status).toBe(1)
  })

  it('fails when the file was cut short', () => {
    const { text } = generate(root)
    fs.writeFileSync(noticesPath(root), text.slice(0, -40))
    expect(checkLicenses().stderr).toContain('is stale')
  })

  it('still holds a bundled package to the license allowlist', () => {
    addPackage('node_modules/bundled', { name: 'bundled', version: '3.0.0', license: 'GPL-3.0-only' }, { LICENSE: 'GNU GENERAL PUBLIC LICENSE' })
    generate(root)
    const r = checkLicenses()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('bundled@3.0.0: license "GPL-3.0-only" is not on the allowlist')
  })

  it('still fails a shipped package that has no license file of its own', () => {
    bundles(['node_modules/client-lib/index.js'])
    generate(root)
    expect(checkLicenses().stderr).toContain('client-lib@2.0.0: declares MIT but ships no LICENSE/COPYING file')
  })

  it.each(["import { ImageResponse } from 'next/og'", "const og = await import('next/og')", "require('@vercel/og')"])(
    'fails when a source imports next/og: %s',
    (line) => {
      generate(root)
      write('src/app/icon.tsx', `${line}\n`)
      expect(noticeProblems(root)).toEqual(['src/app/icon.tsx imports next/og, which the build removes (docs/third-party-notices.md)'])
      expect(checkLicenses().status).toBe(1)
    },
  )

  it('has no next/og import in the app', () => {
    expect(nextOgImports(process.cwd())).toEqual([])
  })

  describe('next/og in what ships', () => {
    const ROUTE = `import { ImageResponse } from 'next/og.js';\nif (config.admin.meta.defaultOGImageType === 'off') {}`
    const CHUNK = '.next/standalone/.next/server/chunks/og.js'
    const config = (line: string) => write('src/payload.config.ts', `export default { admin: {\n${line}\n} }\n`)
    const payload = (route = ROUTE) => {
      addPackage('node_modules/@payloadcms/next', { name: '@payloadcms/next', version: '1.0.0', license: 'MIT', peerDependencies: { next: '*' } }, { LICENSE: MIT })
      write(`node_modules/${PAYLOAD_OG_ROUTE}`, route)
      write('package-lock.json', JSON.stringify({ packages: { 'node_modules/@payloadcms/next': {}, 'node_modules/traced': {} } }))
      write(CHUNK, 'e.y("next/dist/compiled/@vercel/og/index.node.js")')
    }

    it("accepts Payload's route while it is turned off", () => {
      payload()
      config("  meta: { defaultOGImageType: 'off' },")
      expect(nextOgProblems(root)).toEqual([])
    })

    it.each(['', "  // meta: { defaultOGImageType: 'off' },", "  meta: { defaultOGImageType: 'dynamic' },"])('fails while it is not off: %j', (line) => {
      payload()
      config(line)
      expect(nextOgProblems(root)).toEqual([
        expect.stringContaining("Payload's /api/og imports next/og and is not off"),
        expect.stringContaining('the shipped server refers to next/og (.next/standalone/.next/server/chunks/og.js)'),
      ])
    })

    it('fails when a Payload upgrade stops obeying the setting', () => {
      payload("import { ImageResponse } from 'next/og.js';")
      config("  meta: { defaultOGImageType: 'off' },")
      expect(nextOgProblems(root)).toHaveLength(2)
    })

    it('fails on any other dependency that imports it, even with the route off', () => {
      payload()
      config("  meta: { defaultOGImageType: 'off' },")
      write('node_modules/@payloadcms/next/dist/other.js', "const og = await import('next/og')")
      expect(nextOgProblems(root)).toEqual(['the dependency file @payloadcms/next/dist/other.js imports next/og, which the build removes'])
    })

    it('fails on a shipped reference that nothing disables, but not on an error message that only quotes next/og', () => {
      write(CHUNK, `throw Error('ImageResponse moved to "next/og", import from "next/og" instead')`)
      expect(nextOgProblems(root)).toEqual([])
      write('.next/standalone/node_modules/traced/index.js', "require('next/og')")
      expect(nextOgProblems(root)).toEqual([expect.stringContaining('the shipped server refers to next/og')])
    })

    it("holds for this app: Payload's route is off in the config", () => {
      expect(nextOgProblems(process.cwd()).filter((p) => !p.startsWith('the shipped server'))).toEqual([])
    })
  })

  it('counts traced and bundled packages as shipped', () => {
    expect([...shippedPackages(root).keys()]).toEqual(['traced@1.0.0', 'bundled@3.0.0'])
  })

  it('stops packaging before anything is copied, so no installer can be made without the file', async () => {
    addPackage('node_modules/next', { name: 'next', version: '1.0.0', license: 'MIT' }, { LICENSE: MIT })
    addPackage('.next/standalone/node_modules/next', { name: 'next', version: '1.0.0', license: 'MIT' })
    const appOutDir = path.join(root, 'out')
    const context = { packager: { projectDir: root }, electronPlatformName: 'win32', appOutDir }
    await expect(afterPack(context)).rejects.toThrow('THIRD_PARTY_NOTICES.txt is missing')
    expect(fs.existsSync(appOutDir)).toBe(false)
    // With a current file it goes into the packaged server.
    generate(root)
    await afterPack(context)
    expect(fs.existsSync(path.join(appOutDir, 'resources', 'server', 'THIRD_PARTY_NOTICES.txt'))).toBe(true)
  })

  it('is part of every build that packaging and the release job run', () => {
    const { scripts, build } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    expect(scripts.build).toMatch(/build:electron && node scripts\/third-party-notices\.mjs$/)
    expect(scripts['package:installer']).toMatch(/^npm run build && /)
    expect(scripts['package:dir']).toMatch(/^npm run build && /)
    expect(build.afterPack).toBe('scripts/after-pack.mjs')
  })
})

describe('the copyleft sources of the release', () => {
  const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))
  const SHARP = 'node_modules/@img/sharp-win32-x64'

  it.skipIf(!fs.existsSync(SHARP))('names a source, at the shipped version, for every copyleft library of the installed sharp', () => {
    const versions = readJson(`${SHARP}/versions.json`)
    const found = copyleftComponents(fs.readFileSync(`${SHARP}/README.md`, 'utf8'), versions, readJson('.github/lgpl-sources.json'))
    expect(found.map((c) => c.name).sort()).toEqual(['cairo', 'fribidi', 'glib', 'libexif', 'libheif', 'librsvg', 'libvips', 'pango', 'proxy-libintl'])
    for (const c of found) expect(c.file).toContain(c.version)
    expect(checkedSources(process.cwd()).components).toHaveLength(found.length)
  })

  it('states a checksum for every library, and every address names its file or version', () => {
    const { components } = readJson('.github/lgpl-sources.json')
    for (const c of components) {
      expect(c.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(c.url).toContain(c.version)
    }
  })

  const bytes = Buffer.from('source')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const get = async () => new Response(bytes)
  const list = (sum: string, recipe = sha256) => ({
    components: [{ file: 'lib.tar.xz', url: 'https://example.invalid/lib.tar.xz', sha256: sum }],
    recipes: [{ file: 'recipe.tar.gz', url: 'https://example.invalid/r', sha256: recipe }],
  })

  it('pins every recipe to a commit, never a branch', () => {
    const { recipes } = readJson('.github/lgpl-sources.json')
    expect(recipes.length).toBeGreaterThan(0)
    for (const r of recipes) expect(r.url).toMatch(/\/archive\/[0-9a-f]{40}\.tar\.gz$/)
  })

  it('writes the archives and their checksums', async () => {
    const out = path.join(root, 'sources')
    await downloadSources(list(sha256), out, get)
    expect(fs.readdirSync(out).sort()).toEqual(['SHA256SUMS.txt', 'lib.tar.xz', 'recipe.tar.gz'])
    expect(fs.readFileSync(path.join(out, 'SHA256SUMS.txt'), 'utf8')).toBe(`${sha256}  lib.tar.xz\n${sha256}  recipe.tar.gz\n`)
  })

  it('fails on a wrong checksum without writing that archive, on a missing one, and on a failed download', async () => {
    const out = path.join(root, 'sources')
    await expect(downloadSources(list('0'.repeat(64)), out, get)).rejects.toThrow('lib.tar.xz: checksum')
    expect(fs.readdirSync(out)).toEqual(['recipe.tar.gz'])
    await expect(downloadSources(list(sha256, '0'.repeat(64)), out, get)).rejects.toThrow('recipe.tar.gz: checksum')
    // A release needs every checksum, the recipes' included.
    await expect(downloadSources(list(sha256, ''), out, get)).rejects.toThrow('recipe.tar.gz: the source list has no checksum')
    await expect(downloadSources(list(''), out, get, { record: true })).rejects.toThrow('lib.tar.xz: the source list has no checksum')
    await expect(downloadSources(list(sha256, '0'.repeat(64)), out, get, { record: true })).rejects.toThrow('recipe.tar.gz: checksum')
    await expect(downloadSources(list(sha256), out, async () => new Response('', { status: 404 }))).rejects.toThrow('404')
  })

  it('reports the checksum of an unrecorded recipe when verifying', async () => {
    const { unrecorded } = await downloadSources(list(sha256, ''), path.join(root, 'sources'), get, { record: true })
    expect(unrecorded).toEqual([`${sha256}  recipe.tar.gz`])
  })

  it('lists the exact FFmpeg source of the Electron the build uses, with a checksum for everything that can have one', () => {
    const list = readJson('.github/lgpl-sources.json')
    const pin = readJson('package.json').devDependencies.electron
    expect(() => electronSources(list, pin)).not.toThrow()
    expect(list.electron.version).toBe(pin)
    for (const i of list.electron.items) {
      if (i.key === 'ffmpeg') {
        // Made from the commit, from Chromium's own repository, with no stated checksum: the commit is the proof.
        expect(i).toMatchObject({ git: FFMPEG_REPO, commit: list.electron.ffmpegRevision })
        expect(i.sha256).toBeUndefined()
        expect(i.url).toBeUndefined()
      } else {
        expect(i.url).toMatch(/^https:\/\//)
        expect(i.sha256, i.file).toMatch(/^[0-9a-f]{64}$/)
      }
    }
    expect(list.electron.dllSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(electronVersion(process.cwd())).toBe(pin)
  })

  it('makes the FFmpeg source from its commit instead of downloading it, and lists its checksum without comparing it', async () => {
    const sources = { ...list(sha256), electron: { ...electron('9.9.9'), items: electron('9.9.9').items.map((i) => ({ ...i, sha256: i.key === 'ffmpeg' ? undefined : sha256 })) } }
    const out = path.join(root, 'sources')
    const made = Buffer.from('made from git')
    const asked: string[] = []
    const build = (item: { commit: string }) => (asked.push(item.commit), made)
    const madeSum = createHash('sha256').update(made).digest('hex')
    for (const record of [false, true]) {
      asked.length = 0
      const { sums, unrecorded } = await downloadSources(sources, out, get, { record, build })
      expect(asked).toEqual([REV])
      expect(sums).toContain(`${madeSum}  chromium-ffmpeg-${REV.slice(0, 12)}.tar.gz`)
      expect(unrecorded).toEqual([])
    }
    expect(fs.readFileSync(path.join(out, 'SHA256SUMS.txt'), 'utf8')).toContain(`${madeSum}  chromium-ffmpeg-`)
    expect(fs.existsSync(path.join(out, 'p.patch'))).toBe(true)
    // Everything else still needs its checksum, even for the verify run.
    const noPatchSum = { ...sources, electron: { ...sources.electron, items: sources.electron.items.map((i) => (i.key === 'electron-patch' ? { ...i, sha256: '' } : i)) } }
    await expect(downloadSources(noPatchSum, out, get, { record: true, build })).rejects.toThrow('p.patch: the source list has no checksum')
    await expect(downloadSources(sources, out, get, { build: () => { throw new Error('HEAD is wrong') } })).rejects.toThrow('chromium-ffmpeg-' + REV.slice(0, 12) + '.tar.gz: HEAD is wrong')
  })

  describe('the FFmpeg tarball built from git', () => {
    const item = { key: 'ffmpeg', file: 'f.tar.gz', git: FFMPEG_REPO, commit: REV }
    const fake = (head: string = REV) => {
      const calls: string[][] = []
      const run = (args: string[]) => {
        calls.push(args)
        if (args[0] === 'rev-parse') return Buffer.from(head + '\n')
        if (args[0] === 'archive') return Buffer.from('TAR-OF-THE-TREE')
        return Buffer.from('')
      }
      return { calls, run }
    }

    it('fetches only the pinned commit from the own repository of Chromium, with no remote, then archives HEAD', () => {
      const { calls, run } = fake()
      const gz = gitSource(item, run)
      expect(zlib.gunzipSync(gz).toString()).toBe('TAR-OF-THE-TREE')
      expect(calls.map((c) => c[0])).toEqual(['init', 'fetch', 'checkout', 'rev-parse', 'archive'])
      expect(calls[1]).toEqual(['fetch', '-q', '--depth', '1', '--no-tags', FFMPEG_REPO, REV])
      expect(calls.flat()).not.toContain('remote')
      expect(calls[4]).toEqual(['archive', '--format=tar', `--prefix=ffmpeg-${REV.slice(0, 12)}/`, REV])
    })

    it('is the same bytes for the same tree, whatever the time', () => {
      expect(gitSource(item, fake().run).equals(gitSource(item, fake().run))).toBe(true)
    })

    it('refuses a HEAD that is not the pinned commit, and writes nothing', () => {
      const { calls, run } = fake('cd'.repeat(20))
      expect(() => gitSource(item, run)).toThrow(`not the pinned commit ${REV}`)
      expect(calls.map((c) => c[0])).not.toContain('archive')
    })

    it('refuses any other repository and a commit that is not 40 digits', () => {
      const { calls, run } = fake()
      expect(() => gitSource({ ...item, git: 'https://example.invalid/ffmpeg.git' }, run)).toThrow('must come from')
      expect(() => gitSource({ ...item, commit: 'main' }, run)).toThrow('40-digit commit')
      expect(calls).toEqual([])
    })
  })

  it('has a manual workflow that only downloads and checks: no build, no release, no write access', () => {
    const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    const workflow = read('.github/workflows/verify-lgpl-sources.yml')
    expect(workflow).toMatch(/\non:\n {2}workflow_dispatch:\n\n/)
    expect(workflow).toContain('node scripts/lgpl-sources.mjs --out release/lgpl-sources --record')
    expect(workflow).not.toMatch(/: write\b|secrets\.|gh release|npm run (build|package)|upload-artifact/)
    const used = [...workflow.matchAll(/uses: (\S+)/g)].map((m) => m[1]!).filter((u) => !u.startsWith('./'))
    expect(used.filter((u) => !/@[0-9a-f]{40}$/.test(u))).toEqual([])
    // The release itself never accepts an unrecorded checksum.
    expect(read('.github/workflows/build.yml')).not.toContain('--record')
  })

  it('downloads nothing outside GitHub Actions', () => {
    const env = { ...process.env, GITHUB_ACTIONS: '' }
    const r = spawnSync(process.execPath, [path.resolve('scripts/lgpl-sources.mjs'), '--out', path.join(root, 'none')], { env, encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('runs only in GitHub Actions')
    expect(fs.existsSync(path.join(root, 'none'))).toBe(false)
  })
})

describe('GET /runtime/third-party-notices', () => {
  it('serves the whole file as plain text', async () => {
    write('THIRD_PARTY_NOTICES.txt', 'notices <b>text</b>\n')
    const res = await handleThirdPartyNotices(root)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await res.text()).toBe('notices <b>text</b>\n')
  })

  it('answers 404 when the file was not generated, without naming a path', async () => {
    const res = await handleThirdPartyNotices(root)
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('not available')
  })

  it('names no path when the file cannot be read', async () => {
    fs.mkdirSync(path.join(root, 'THIRD_PARTY_NOTICES.txt'))
    const res = await handleThirdPartyNotices(root)
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('not available')
  })
})

describe('what the app imports is a production dependency', () => {
  // The notices list the production dependencies. Next bundles imports into its own chunks, so an
  // import of a dev dependency would ship without a notice.
  const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { dev?: boolean }> }
  const sources = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      return e.isDirectory() ? sources(p) : /\.(ts|tsx|js|mjs|cjs)$/.test(e.name) ? [p] : []
    })

  it('holds for src/ and electron/', () => {
    // Electron has its own notice files.
    const listed = (name: string) => name === 'electron' || lock.packages[`node_modules/${name}`]?.dev !== true && !!lock.packages[`node_modules/${name}`]
    const missing = new Set<string>()
    for (const file of [...sources('src'), ...sources('electron')]) {
      const code = fs.readFileSync(file, 'utf8')
      // Runtime imports only: "import type" is erased before bundling.
      const found = code.matchAll(/^\s*(?:import|export)(?!\s+type\b)[^'"`;]*?\sfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]|\b(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/gm)
      for (const m of found) {
        const spec = (m[1] ?? m[2] ?? m[3])!
        if (/^(\.|node:|@\/|@payload-config)/.test(spec) || builtinModules.includes(spec)) continue
        const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')
        if (!listed(name))missing.add(`${name} (${file.split(path.sep).join('/')})`)
      }
    }
    expect([...missing]).toEqual([])
  })
})
