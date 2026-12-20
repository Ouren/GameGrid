// The installer/package builder (Windows NSIS + portable zip, and self-build targets for macOS/Linux) and Windows smoke test.
// See docs/installer.md and README.md.
//   node scripts/installer.mjs build [--smoke-test] [--platform win|mac|linux] [--arch x64|arm64]   after "npm run build"
//   node scripts/installer.mjs smoke                                                                after "build --smoke-test"
//
// The smoke test installs a TEST-ONLY variant: its own app id, product name and data folder, so its install
// folder, uninstall entry, Start menu shortcut and data can never be those of a real GameGrid.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { NOTICES_NAME } from './third-party-notices.mjs'

export const TEST_NAME = 'GameGrid Smoke Test'
export const TEST_PACKAGE = 'gamegrid-smoketest'
export const OUTPUT = { real: path.join('release', 'installer'), test: path.join('release', 'installer-smoke-test') }

/** What the test variant changes. Everything else is the real installer, so the test covers it. */
export const testOverrides = (appId) => ({
  appId: `${appId}.smoketest`,
  productName: TEST_NAME,
  // The packaged package.json: Electron names the data folder after its productName.
  extraMetadata: { name: TEST_PACKAGE, productName: TEST_NAME },
  nsis: { shortcutName: TEST_NAME, uninstallDisplayName: TEST_NAME, artifactName: 'GameGrid-SmokeTest-Setup.exe', runAfterFinish: false },
})

const packageJson = () => JSON.parse(fs.readFileSync('package.json', 'utf8'))

// ---- build -------------------------------------------------------------------------------------------------

const PLATFORMS = new Set(['win', 'mac', 'linux'])
const ARCHES = new Set(['x64', 'arm64'])

export function defaultArchFor(platform) {
  if (platform === 'mac') return process.arch === 'arm64' ? 'arm64' : 'x64'
  return 'x64'
}

export function releaseArtifacts(version, platform = 'win', arch = 'x64') {
  if (!PLATFORMS.has(platform)) throw new Error(`unsupported platform "${platform}": expected win, mac or linux`)
  if (!ARCHES.has(arch)) throw new Error(`unsupported arch "${arch}": expected x64 or arm64`)
  if (platform === 'win') return [`GameGrid-Setup-${version}.exe`, `GameGrid-${version}-win.zip`]
  if (platform === 'mac') return [`GameGrid-${version}-mac-${arch}.dmg`, `GameGrid-${version}-mac-${arch}.zip`]
  return [`GameGrid-${version}-linux-${arch}.AppImage`, `GameGrid-${version}-linux-${arch}.tar.gz`]
}

export function parseBuildArgs(flags) {
  let smokeTest = false
  let platform = 'win'
  let arch = null
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]
    if (flag === '--smoke-test') {
      smokeTest = true
    } else if (flag === '--platform') {
      const value = flags[++i]
      if (!value || !PLATFORMS.has(value)) return null
      platform = value
    } else if (flag.startsWith('--platform=')) {
      const value = flag.slice('--platform='.length)
      if (!PLATFORMS.has(value)) return null
      platform = value
    } else if (flag === '--arch') {
      const value = flags[++i]
      if (!value || !ARCHES.has(value)) return null
      arch = value
    } else if (flag.startsWith('--arch=')) {
      const value = flag.slice('--arch='.length)
      if (!ARCHES.has(value)) return null
      arch = value
    } else {
      return null
    }
  }
  if (smokeTest && platform !== 'win') return null
  return { smokeTest, platform, arch: arch ?? defaultArchFor(platform) }
}

/** Keeps only the expected release artifacts in the release output folder, removing blockmaps, metadata and unpacked intermediates. */
export function pruneInstallerOutput(outputDir, expectedNames) {
  const keep = new Set(Array.isArray(expectedNames) ? expectedNames : [expectedNames])
  for (const name of keep) {
    const expectedPath = path.join(outputDir, name)
    if (!fs.existsSync(expectedPath)) {
      throw new Error(`expected release artifact ${expectedPath} was not produced`)
    }
  }
  for (const entry of fs.readdirSync(outputDir)) {
    if (keep.has(entry)) continue
    fs.rmSync(path.join(outputDir, entry), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}

async function buildInstaller(smokeTest, platform = 'win', arch = defaultArchFor(platform)) {
  const { build, Platform, Arch } = await import('electron-builder')
  const output = smokeTest ? OUTPUT.test : OUTPUT.real
  fs.rmSync(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false' // unsigned: there is no certificate
  const pkg = packageJson()
  const own = smokeTest ? testOverrides(pkg.build.appId) : {}
  const targetArch = arch === 'arm64' ? Arch.arm64 : Arch.x64
  const targets =
    platform === 'mac' ? Platform.MAC.createTarget(['dmg', 'zip'], targetArch)
    : platform === 'linux' ? Platform.LINUX.createTarget(['AppImage', 'tar.gz'], targetArch)
    : Platform.WINDOWS.createTarget(smokeTest ? ['nsis'] : ['nsis', 'zip'], targetArch)
  // Given here, the config is merged over the "build" section of package.json.
  const files = await build({
    targets,
    publish: 'never',
    config: { ...own, directories: { output } },
  })
  if (!smokeTest) {
    pruneInstallerOutput(output, releaseArtifacts(pkg.version, platform, arch))
  }
  const artifactExt = /\.(exe|zip|dmg|AppImage|tar\.gz)$/
  console.log(`installer: ${files.filter((f) => artifactExt.test(f)).join(', ')}`)
}

// ---- smoke test --------------------------------------------------------------------------------------------

const isTestEntry = (line) => /smoke ?test/i.test(line)
/** The entries that belong to a real GameGrid, or to anything else that is not the test variant. */
export const realEntries = (snapshot) => snapshot.filter((l) => !isTestEntry(l)).sort()
export const testEntries = (snapshot) => snapshot.filter(isTestEntry).sort()
const registered = (lines) => lines.filter((l) => l.startsWith('registry|') || l.startsWith('shortcut|'))

/** Lines that differ between two snapshots. */
export const changes = (before, after) => [
  ...before.filter((l) => !after.includes(l)).map((l) => `gone: ${l}`),
  ...after.filter((l) => !before.includes(l)).map((l) => `new: ${l}`),
]

/** The only data folders this test may delete. */
export function assertTestFolder(folder) {
  if (![TEST_NAME, `${TEST_PACKAGE}-updater`].includes(path.basename(folder))) throw new Error(`refusing to delete ${folder}: not a test folder`)
  return folder
}

// Reads only: every per-user trace with "gamegrid" in it. One line each, so that two snapshots compare.
const SNAPSHOT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
foreach ($root in 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKCU:\\Software') {
  foreach ($key in @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
    $p = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
    if ((($key.PSChildName, $p.DisplayName, $p.InstallLocation, $p.ShortcutName, $p.UninstallString) -join ' ') -match 'gamegrid') {
      $values = @($p.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object { $_.Name + '=' + $_.Value } | Sort-Object)
      'registry|' + $key.Name + '|' + ($values -join ';')
    }
  }
}
foreach ($folder in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) {
  Get-ChildItem -LiteralPath $folder -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'gamegrid' } |
    ForEach-Object { 'shortcut|' + $_.FullName + '|' + $_.Length + '|' + $_.LastWriteTimeUtc.Ticks }
}
$watched = @(Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs') -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'gamegrid' })
$watched += @(Get-Item -LiteralPath (Join-Path $env:APPDATA 'GameGrid'), (Join-Path $env:LOCALAPPDATA 'gamegrid-updater') -ErrorAction SilentlyContinue)
foreach ($dir in $watched) {
  'folder|' + $dir.FullName
  Get-ChildItem -LiteralPath $dir.FullName -Recurse -File -Force -ErrorAction SilentlyContinue |
    ForEach-Object { 'file|' + $_.FullName + '|' + $_.Length + '|' + $_.LastWriteTimeUtc.Ticks }
}
exit 0
`

function snapshot() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SNAPSHOT], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`could not read the installed state: ${r.stderr}`)
  return r.stdout.split(/\r?\n/).filter((l) => /^(registry|shortcut|folder|file)\|/.test(l))
}

const check = (ok, what) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`)
  if (!ok) throw new Error(`failed: ${what}`)
}

/** The packaged package.json, which decides the data folder. */
async function packagedIdentity(appDir) {
  const asar = await import('@electron/asar')
  return JSON.parse((asar.default ?? asar).extractFile(path.join(appDir, 'resources', 'app.asar'), 'package.json').toString('utf8'))
}

/** Starts the app in its smoke mode, WITHOUT GG_USER_DATA, so that it finds its data folder by itself. */
function startSmoke(exe, out) {
  const env = { ...process.env, GG_SMOKE_OUT: out }
  delete env.GG_USER_DATA
  const r = spawnSync(exe, [], { env, stdio: 'inherit', timeout: 180_000 })
  if (!fs.existsSync(out)) throw new Error(`no smoke result from ${exe} (exit ${r.status}, ${r.error?.message ?? 'no error'})`)
  const result = JSON.parse(fs.readFileSync(out, 'utf8'))
  const ok =
    result.ok === true && result.packaged === true && String(result.boundTo).startsWith('http://127.0.0.1:') &&
    String(result.health?.journalMode).toLowerCase() === 'wal' && Number(result.health?.busyTimeout) > 0
  if (!ok) throw new Error(`smoke result from ${exe}: ${JSON.stringify(result, null, 2)}`)
  return result.roundTrip.wrote
}

const READ_PROJECTS = `
import { createClient } from '@libsql/client'
const db = createClient({ url: 'file:' + process.env.GG_DB_FILE })
const { rows } = await db.execute('select name from projects')
console.log(JSON.stringify(rows.map((r) => String(r.name))))
db.close()
`

// In a process of its own: libsql can keep the file locked after close(), and then the test data cannot be deleted.
function projectNames(dataDir) {
  const file = path.join(dataDir, 'gamegrid.db')
  if (!fs.existsSync(file)) return []
  const env = { ...process.env, GG_DB_FILE: file.split(path.sep).join('/') }
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', READ_PROJECTS], { env, encoding: 'utf8', timeout: 60_000 })
  if (r.status !== 0) throw new Error(`could not read ${file}: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

/** Where a packaged or installed app holds the third-party notices. */
export const noticesIn = (appDir) => path.join(appDir, 'resources', 'server', NOTICES_NAME)

/** Why the installed app's notices are not the built ones, or null if both exist and are the same, byte for byte. */
export function installedNoticesProblem(builtDir, installDir) {
  const [built, installed] = [noticesIn(builtDir), noticesIn(installDir)]
  if (!fs.existsSync(built)) return `the build has no ${NOTICES_NAME}`
  if (!fs.existsSync(installed)) return `the installed app has no ${NOTICES_NAME}`
  const bytes = fs.readFileSync(built)
  if (!bytes.length) return `the built ${NOTICES_NAME} is empty`
  return bytes.equals(fs.readFileSync(installed)) ? null : `the installed ${NOTICES_NAME} differs from the built one`
}

const startElectron = async (options) => (await import('@playwright/test'))._electron.launch(options)

/**
 * The text Settings > Credits shows in the installed app, loaded as a person would load it. The app runs on a data
 * folder of its own (`dataDir`), so it touches no GameGrid data, and is closed whatever happens.
 */
export async function creditsText(exe, dataDir, launch = startElectron) {
  const env = { ...process.env, GG_USER_DATA: dataDir }
  delete env.GG_SMOKE_OUT // the smoke mode opens no window
  const app = await launch({ executablePath: exe, env, timeout: 120_000 })
  try {
    let page
    if (typeof app.windows === 'function') {
      const deadline = Date.now() + 120_000
      const isMain = (w) => {
        if (w.isClosed()) return false
        const u = w.url()
        if (!/^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(u)) return false
        try {
          return !new URL(u).pathname.startsWith('/posters/')
        } catch {
          return false
        }
      }
      while (!page && Date.now() < deadline) {
        page = app.windows().find(isMain)
        if (!page) await new Promise((r) => setTimeout(r, 200))
      }
      if (!page) {
        const urls = app.windows().map((w) => w.url()).join(', ') || 'none'
        throw new Error(`the main window did not load the local server (open windows: ${urls})`)
      }
    } else {
      page = await app.firstWindow({ timeout: 120_000 })
      await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+/, { timeout: 120_000 })
    }
    await page.goto(`${new URL(page.url()).origin}/settings`, { waitUntil: 'networkidle', timeout: 120_000 })
    await page.getByTestId('notices-toggle').click({ timeout: 60_000 })
    const shown = page.getByTestId('notices-text')
    await shown.waitFor({ timeout: 60_000 })
    return await shown.textContent()
  } finally {
    await app.close()
  }
}

// An NSIS /D= or _?= path must come last and must not be quoted, even with spaces in it.
const nsis = (exe, args) => spawnSync(exe, args, { windowsVerbatimArguments: true, argv0: `"${exe}"`, timeout: 600_000 }).status

async function smoke() {
  if (process.platform !== 'win32') throw new Error('the installer smoke test needs Windows')
  const setup = path.resolve(OUTPUT.test, 'GameGrid-SmokeTest-Setup.exe')
  const unpacked = path.resolve(OUTPUT.test, 'win-unpacked')
  if (!fs.existsSync(setup)) throw new Error('no test installer: run "node scripts/installer.mjs build --smoke-test" first')
  // Nothing is started or installed unless the package really is the test variant.
  const identity = await packagedIdentity(unpacked)
  check(identity.productName === TEST_NAME && identity.name === TEST_PACKAGE, `the package is the test variant (${identity.productName})`)

  const data = path.join(process.env.APPDATA, TEST_NAME)
  const updater = path.join(process.env.LOCALAPPDATA, `${TEST_PACKAGE}-updater`)
  const removeTestFolder = (dir) => fs.rmSync(assertTestFolder(dir), { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })

  const before = snapshot()
  const leftover = registered(testEntries(before))
  if (leftover.length) throw new Error(`an earlier test install is still there; uninstall "${TEST_NAME}" in Windows first:\n${leftover.join('\n')}`)
  removeTestFolder(data) // data of an earlier test run

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-installer-'))
  const installDir = path.join(tmp, TEST_NAME)
  const exe = path.join(installDir, `${TEST_NAME}.exe`)
  const uninstaller = path.join(installDir, `Uninstall ${TEST_NAME}.exe`)
  const uninstall = () => nsis(uninstaller, ['/S', `_?=${installDir}`])
  const untouched = (when) => {
    const diff = changes(realEntries(before), realEntries(snapshot()))
    if (diff.length) console.log(diff.slice(0, 20).join('\n'))
    check(!diff.length, `nothing of a real GameGrid changed ${when}`)
  }
  let installed = false
  try {
    // An earlier unpacked build makes the data folder.
    const older = startSmoke(path.join(unpacked, `${TEST_NAME}.exe`), path.join(tmp, 'unpacked.json'))
    check(projectNames(data).includes(older),`the unpacked build wrote its data to ${data}`)

    installed = true // from here on, clean up even a half-finished install
    check(nsis(setup, ['/S', `/D=${installDir}`]) === 0, 'the installer ran silently')
    check(fs.existsSync(exe) && fs.existsSync(uninstaller), `installed to ${installDir}`)
    check((await packagedIdentity(installDir)).productName === TEST_NAME, 'the installed app is the test variant')
    const problem = installedNoticesProblem(unpacked, installDir)
    check(!problem, problem ?? 'the installed third-party notices are the built file, byte for byte')
    const loaded = await creditsText(exe, path.join(tmp, 'credits-data'))
    check(loaded === fs.readFileSync(noticesIn(installDir), 'utf8'), "the installed app's Settings > Credits loads that file")
    const traces = testEntries(snapshot())
    check(traces.some((l) => /^registry\|.*\\Uninstall\\/.test(l)), 'it has its own uninstall entry, for this user')
    check(traces.some((l) => l.startsWith('shortcut|') && l.includes(`${TEST_NAME}.lnk`)), 'it has its own Start menu shortcut')
    untouched('during the install')

    const newer = startSmoke(exe, path.join(tmp, 'installed.json'))
    const names = projectNames(data)
    check(names.includes(older) && names.includes(newer), 'the installed app picked up the data of the unpacked build')

    check(uninstall() === 0, 'the uninstaller ran silently')
    installed = false
    check(!fs.existsSync(exe), 'the app is gone')
    const left = registered(testEntries(snapshot()))
    if (left.length) console.log(left.join('\n'))
    check(!left.length, 'its uninstall entry, registry keys and shortcut are gone')
    const kept = projectNames(data)
    check(kept.includes(older) && kept.includes(newer), 'uninstalling kept the user data')
    untouched('after the uninstall')
  } finally {
    if (installed && fs.existsSync(uninstaller)) uninstall()
    // Each step runs even if one before it fails.
    const cleanup = [
      () => removeTestFolder(data),
      () => removeTestFolder(updater),
      () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }),
    ]
    for (const step of cleanup) {
      try {
        step()
      } catch (e) {
        console.error(`cleanup: ${e.message}`)
        process.exitCode = 1
      }
    }
    const left = testEntries(snapshot())
    if (left.length) {
      console.error(`the test left these behind:\n${left.join('\n')}`)
      process.exitCode = 1
    }
  }
  if (!process.exitCode) console.log('installer smoke test passed')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...flags] = process.argv.slice(2)
  const buildArgs = command === 'build' ? parseBuildArgs(flags) : null
  const run =
    buildArgs ? () => buildInstaller(buildArgs.smokeTest, buildArgs.platform, buildArgs.arch)
    : command === 'smoke' && !flags.length ? smoke
    : null
  if (!run) {
    console.error('usage: node scripts/installer.mjs build [--smoke-test] [--platform win|mac|linux] [--arch x64|arm64] | smoke')
    process.exit(2)
  }
  run().catch((e) => {
    console.error(`installer: ${e.message ?? e}`)
    process.exit(1)
  })
}
