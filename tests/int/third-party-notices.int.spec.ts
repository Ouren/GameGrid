import { spawnSync } from 'child_process'
import fs from 'fs'
import { builtinModules } from 'module'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { handleThirdPartyNotices } from '../../src/runtime/notices'
import afterPack from '../../scripts/after-pack.mjs'
import {
  bundlesDir, collect, entrySection, generate, noticeProblems, noticesPath, packageDirOf, shippedPackages,
} from '../../scripts/third-party-notices.mjs'

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person.'
let root: string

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

  it('writes the full LGPL, GPL and MPL texts for the libvips that sharp ships', () => {
    addPackage('.next/standalone/node_modules/@img/sharp-win32-x64', { name: '@img/sharp-win32-x64', version: '1.0.0', license: 'Apache-2.0 AND LGPL-3.0-or-later', repository: { url: 'git+https://example.invalid/sharp.git' } }, {
      LICENSE: 'Apache License', 'README.md': '| cairo | Mozilla Public License 1.1 |', 'versions.json': '{"vips":"8.0.0"}',
    })
    const { text } = generate(root)
    expect(text).toContain('| cairo | Mozilla Public License 1.1 |')
    expect(text).toContain('{"vips":"8.0.0"}')
    expect(text).toContain('https://www.libvips.org/')
    expect(text).toContain('The binary package names this repository: git+https://example.invalid/sharp.git')
    // A line from the end of each, so that a cut-off text fails.
    expect(text).toContain('permanent authorization for you to choose that version')
    expect(text).toContain('END OF TERMS AND CONDITIONS')
    expect(text).toContain('why-not-lgpl.html')
    expect(text).toContain('EXHIBIT A -Mozilla Public License.')
  })

  it('finds the package folder of a bundled file', () => {
    expect(packageDirOf('node_modules/zod/v4/core.js')).toBe('node_modules/zod')
    expect(packageDirOf('node_modules\\a\\node_modules\\@s\\b\\x.js')).toBe('node_modules/a/node_modules/@s/b')
    expect(packageDirOf('src/model/notes.ts')).toBeNull()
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
