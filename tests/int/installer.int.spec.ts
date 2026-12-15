import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  assertTestFolder, changes, creditsText, installedNoticesProblem, noticesIn, OUTPUT, pruneInstallerOutput, realEntries,
  releaseArtifacts, TEST_NAME, TEST_PACKAGE, testEntries, testOverrides,
} from '../../scripts/installer.mjs'

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))

describe('the Windows installer config', () => {
  it('runs a per-user assisted wizard without admin and keeps user data on uninstall', () => {
    expect(pkg.build.nsis).toMatchObject({
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      packElevateHelper: false,
      allowToChangeInstallationDirectory: true,
      createStartMenuShortcut: true,
      createDesktopShortcut: false,
      deleteAppDataOnUninstall: false,
      license: 'LICENSE',
      installerSidebar: 'assets/brand/installer-sidebar.bmp',
      uninstallerSidebar: 'assets/brand/installer-sidebar.bmp',
      installerHeader: 'assets/brand/installer-header.bmp',
      include: 'build/installer.nsh',
    })
    expect(fs.existsSync('build/installer.nsh')).toBe(true)
    const readBmpInfo = (file: string) => {
      const buf = fs.readFileSync(file)
      return {
        magic: buf.toString('ascii', 0, 2),
        width: buf.readInt32LE(18),
        height: buf.readInt32LE(22),
        bpp: buf.readUInt16LE(28),
        compression: buf.readUInt32LE(30),
      }
    }
    expect(readBmpInfo('assets/brand/installer-sidebar.bmp')).toEqual({ magic: 'BM', width: 164, height: 314, bpp: 24, compression: 0 })
    expect(readBmpInfo('assets/brand/installer-header.bmp')).toEqual({ magic: 'BM', width: 150, height: 57, bpp: 24, compression: 0 })
    expect(pkg.build.win.icon).toBe('assets/brand/icon.ico')
    expect(pkg.build.win.artifactName).toBe('GameGrid-${version}-win.${ext}')
    expect(releaseArtifacts('1.3.0')).toEqual(['GameGrid-Setup-1.3.0.exe', 'GameGrid-1.3.0-win.zip'])
  })

  it('themes the NSIS installer and header bitmap with the classic workstation palette', () => {
    const nsh = fs.readFileSync('build/installer.nsh', 'utf8')
    for (const token of [
      'XPStyle off',
      'MUI_BGCOLOR "ECE9D8"',
      '0xECE9D8',
      '0x0B2242',
      '0x006A240A',
      'MUI_CUSTOMFUNCTION_GUIINIT',
      'MUI_CUSTOMFUNCTION_UNGUIINIT',
      '!ifndef BUILD_UNINSTALLER',
      '!ifndef HIDE_RUN_AFTER_FINISH',
    ]) {
      expect(nsh).toContain(token)
    }

    const header = fs.readFileSync('assets/brand/installer-header.bmp')
    const width = header.readInt32LE(18)
    const height = header.readInt32LE(22)
    const stride = (width * 3 + 3) & ~3
    const pixelRgbHex = (x: number, y: number) => {
      const offset = 54 + (height - 1 - y) * stride + x * 3
      const r = header[offset + 2]
      const g = header[offset + 1]
      const b = header[offset]
      return ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')
    }
    expect(pixelRgbHex(0, 0)).toBe('0b2242')
    expect(pixelRgbHex(0, 28)).toBe('0b2242')
    expect(pixelRgbHex(0, 56)).toBe('0b2242')
  })

  it('prunes blockmaps, metadata and unpacked intermediates so release/installer holds only the Setup .exe and Windows .zip', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-inst-prune-'))
    try {
      const expected = releaseArtifacts('1.2.0')
      expect(() => pruneInstallerOutput(dir, expected)).toThrow('was not produced')
      fs.writeFileSync(path.join(dir, 'GameGrid-Setup-1.2.0.exe'), 'exe')
      expect(() => pruneInstallerOutput(dir, expected)).toThrow('was not produced')
      fs.writeFileSync(path.join(dir, 'GameGrid-1.2.0-win.zip'), 'zip')
      fs.writeFileSync(path.join(dir, 'GameGrid-Setup-1.2.0.exe.blockmap'), 'blockmap')
      fs.writeFileSync(path.join(dir, 'latest.yml'), 'yml')
      fs.writeFileSync(path.join(dir, 'builder-debug.yml'), 'debug')
      fs.mkdirSync(path.join(dir, 'win-unpacked', 'resources'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'win-unpacked', 'GameGrid.exe'), 'unpacked')
      pruneInstallerOutput(dir, expected)
      expect(fs.readdirSync(dir).sort()).toEqual(['GameGrid-1.2.0-win.zip', 'GameGrid-Setup-1.2.0.exe'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the test-only installer variant', () => {
  const test = testOverrides(pkg.build.appId)

  it('shares no identity with the real app', () => {
    expect(test.appId).not.toBe(pkg.build.appId)
    expect(test.productName).not.toBe(pkg.build.productName)
    // The packaged package.json names the data folder and the updater folder.
    for (const name of [pkg.name, pkg.productName, pkg.build.productName].filter(Boolean)) {
      expect(test.extraMetadata.name.toLowerCase()).not.toBe(String(name).toLowerCase())
      expect(test.extraMetadata.productName.toLowerCase()).not.toBe(String(name).toLowerCase())
    }
    expect(test.nsis.shortcutName).not.toBe(pkg.build.nsis.shortcutName)
    expect(test.nsis.uninstallDisplayName).not.toBe(pkg.build.productName)
    expect(test.nsis.artifactName).not.toBe(pkg.build.nsis.artifactName)
    expect(OUTPUT.test).not.toBe(OUTPUT.real)
  })

  it('changes nothing about how the installer behaves', () => {
    for (const key of ['oneClick', 'perMachine', 'packElevateHelper', 'createStartMenuShortcut', 'deleteAppDataOnUninstall']) {
      expect(test.nsis).not.toHaveProperty(key)
    }
  })

  it('may delete only its own folders', () => {
    const roaming = path.join('C:', 'Users', 'x', 'AppData', 'Roaming')
    for (const name of [TEST_NAME, `${TEST_PACKAGE}-updater`]) {
      expect(assertTestFolder(path.join(roaming, name))).toBe(path.join(roaming, name))
    }
    for (const name of ['GameGrid', 'gamegrid', 'gamegrid-updater', '', `${TEST_NAME} 2`]) {
      expect(() => assertTestFolder(path.join(roaming, name))).toThrow('not a test folder')
    }
    expect(() => assertTestFolder(path.join(roaming, TEST_NAME, '..', 'GameGrid'))).toThrow('not a test folder')
  })
})

describe('the notices of the installed app', () => {
  let root: string
  const app = (name: string) => path.join(root, name)
  const put = (dir: string, text: string) => {
    fs.mkdirSync(path.dirname(noticesIn(dir)), { recursive: true })
    fs.writeFileSync(noticesIn(dir), text)
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-inst-notices-'))
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it('must exist and be the built file byte for byte', () => {
    const [built, installed] = [app('built'), app('installed')]
    expect(installedNoticesProblem(built, installed)).toMatch(/build has no/)
    put(built, 'notices\n')
    expect(installedNoticesProblem(built, installed)).toMatch(/installed app has no/)
    put(installed, 'notices\r\n')
    expect(installedNoticesProblem(built, installed)).toMatch(/differs/)
    put(installed, 'notices\n')
    expect(installedNoticesProblem(built, installed)).toBeNull()
    put(built, '')
    put(installed, '')
    expect(installedNoticesProblem(built, installed)).toMatch(/empty/)
  })

  const fakeApp = (page: Record<string, unknown>, log: string[]) => async (options: { executablePath: string; env: Record<string, string> }) => {
    log.push(`launched ${options.executablePath} on ${options.env.GG_USER_DATA} smoke=${options.env.GG_SMOKE_OUT ?? 'unset'}`)
    return { firstWindow: async () => page, close: async () => void log.push('closed') }
  }
  const settingsPage = (asked: string[]) => ({
    waitForURL: async () => {},
    url: () => 'http://127.0.0.1:5000/',
    goto: async (url: string) => void asked.push(url),
    getByTestId: (id: string) => ({ click: async () => void asked.push(`click ${id}`), waitFor: async () => {}, textContent: async () => 'the notices' }),
  })

  it('is read from Settings > Credits, on a data folder of its own, and the app is closed', async () => {
    const asked: string[] = []
    const log: string[] = []
    expect(await creditsText('app.exe', 'own-data', fakeApp(settingsPage(asked), log) as never)).toBe('the notices')
    expect(asked).toEqual(['http://127.0.0.1:5000/settings', 'click notices-toggle'])
    expect(log).toEqual(['launched app.exe on own-data smoke=unset', 'closed'])
  })

  it('closes the app when Credits does not load', async () => {
    const log: string[] = []
    const page = {
      ...settingsPage([]),
      goto: async () => {
        throw new Error('no settings page')
      },
    }
    await expect(creditsText('app.exe', 'own-data', fakeApp(page, log) as never)).rejects.toThrow('no settings page')
    expect(log.at(-1)).toBe('closed')
  })

  it('is checked in the smoke test while the app is installed', () => {
    const script = fs.readFileSync('scripts/installer.mjs', 'utf8')
    const smoke = script.slice(script.indexOf('async function smoke()'))
    const at = (part: string) => {
      expect(smoke).toContain(part)
      return smoke.indexOf(part)
    }
    expect(at('installedNoticesProblem(unpacked, installDir)')).toBeGreaterThan(at('the installer ran silently'))
    expect(at("creditsText(exe, path.join(tmp, 'credits-data'))")).toBeLessThan(at('the uninstaller ran silently'))
  })
})

describe('the snapshot of what is installed', () => {
  const real = ['file|C:\\AppData\\Roaming\\GameGrid\\gamegrid.db|10|1', 'folder|C:\\AppData\\Roaming\\GameGrid']
  const mine = ['folder|C:\\AppData\\Local\\gamegrid-smoketest-updater', `registry|HKEY_CURRENT_USER\\Software\\abc|InstallLocation=C:\\t\\${TEST_NAME}`]

  it('separates the test variant from everything else', () => {
    expect(realEntries([...mine, ...real])).toEqual(real)
    expect(testEntries([...mine, ...real])).toEqual(mine)
  })

  it('reports every line that went, came or changed', () => {
    const after = 'file|C:\\AppData\\Roaming\\GameGrid\\gamegrid.db|11|2'
    expect(changes(real, real)).toEqual([])
    expect(changes(real, [after, real[1]])).toEqual([`gone: ${real[0]}`, `new: ${after}`])
  })
})
