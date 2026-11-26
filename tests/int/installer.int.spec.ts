import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { assertTestFolder, changes, OUTPUT, realEntries, TEST_NAME, TEST_PACKAGE, testEntries, testOverrides } from '../../scripts/installer.mjs'

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))

describe('the Windows installer config', () => {
  it('installs per user without admin and keeps user data on uninstall', () => {
    expect(pkg.build.nsis).toMatchObject({
      perMachine: false,
      packElevateHelper: false,
      createStartMenuShortcut: true,
      deleteAppDataOnUninstall: false,
    })
    expect(pkg.build.win.icon).toBe('assets/brand/icon.ico')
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
