// Launches the packaged (unpacked --dir) app in smoke mode with a throwaway userData folder,
// then checks that it served Next, did a Payload write/read round trip through the expected
// writer (src/lib/singleWriter.ts), and runs with WAL and busy_timeout. Then launches it with
// GG_SINGLE_WRITER=off, which must refuse to start and say why. Exit code 0 means the step-1
// packaging gate passed.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const latest = path.resolve('release', 'latest.txt')
const release = fs.existsSync(latest) ? fs.readFileSync(latest, 'utf8').trim() : path.resolve('release')
const exe = {
  win32: () => path.join(release, 'win-unpacked', 'GameGrid.exe'),
  darwin: () => {
    const dir = fs.readdirSync(release).find((d) => d.startsWith('mac'))
    return path.join(release, dir ?? 'mac', 'GameGrid.app', 'Contents', 'MacOS', 'GameGrid')
  },
  linux: () => path.join(release, 'linux-unpacked', 'gamegrid'),
}[process.platform]?.()

if (!exe || !fs.existsSync(exe)) {
  console.error(`smoke: packaged app not found at ${exe}. Run "npm run package:dir" first.`)
  process.exit(1)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-smoke-'))
const out = path.join(tmp, 'result.json')
// Removed on the way out, however the script ends; after a failure GG_KEEP_TMP=1 keeps it.
process.on('exit', (code) => {
  if (code !== 0 && process.env.GG_KEEP_TMP === '1') return console.log(`smoke: kept ${tmp}`)
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  } catch (e) {
    console.warn(`smoke: could not remove ${tmp}: ${e.message}`)
  }
})
const child = spawn(exe, [], {
  env: { ...process.env, GG_SMOKE_OUT: out, GG_USER_DATA: path.join(tmp, 'userData') },
  stdio: 'inherit',
})
const timer = setTimeout(() => {
  console.error('smoke: timed out after 120 s')
  child.kill()
}, 120_000)
child.on('exit', () => {
  clearTimeout(timer)
  if (!fs.existsSync(out)) {
    const log = path.join(tmp, 'userData', 'logs', 'server.log')
    console.error('smoke: no result written.')
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').slice(-4000))
    process.exit(1)
  }
  const r = JSON.parse(fs.readFileSync(out, 'utf8'))
  console.log(JSON.stringify(r, null, 2))
  const checks = {
    'round trip': r.ok === true,
    'WAL on': String(r.health?.journalMode).toLowerCase() === 'wal',
    'busy_timeout > 0': Number(r.health?.busyTimeout) > 0,
    // GG_WRITER_THREAD reaches the app's server process through its environment.
    [`saved by the writer ${process.env.GG_WRITER_THREAD === 'off' ? 'on the server thread' : 'thread'}`]:
      r.writer?.thread === (process.env.GG_WRITER_THREAD !== 'off') && r.writer?.transactions > 0,
    'bound to 127.0.0.1': String(r.boundTo).startsWith('http://127.0.0.1:'),
    packaged: r.packaged === true,
    // Remote Markdown is only ever parsed in this worker (src/tasks/markdownBody.ts).
    'Markdown worker loads and formats': r.markdownWorker?.ok === true,
  }
  let failed = !report(checks)
  void refusesWriterOff().then((passed) => process.exit(failed || !passed ? 1 : 0))
})

function report(checks) {
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? 'PASS' : 'FAIL'}  ${k}`)
  return Object.values(checks).every(Boolean)
}

/** With the single writer switched off the app must stop at once and tell the user what to remove. */
function refusesWriterOff() {
  const userData = path.join(tmp, 'userData-writer-off')
  const result = path.join(tmp, 'result-writer-off.json')
  const refused = spawn(exe, [], {
    env: { ...process.env, GG_SINGLE_WRITER: 'off', GG_SMOKE_OUT: result, GG_USER_DATA: userData },
    stdio: 'inherit',
  })
  // Well under the app's 90 s health wait: a refusal must not look like a hang.
  let hung = false
  const limit = setTimeout(() => {
    hung = true
    refused.kill()
  }, 30_000)
  return new Promise((resolve) => {
    refused.on('exit', (code) => {
      clearTimeout(limit)
      const r = fs.existsSync(result) ? JSON.parse(fs.readFileSync(result, 'utf8')) : {}
      console.log(JSON.stringify(r, null, 2))
      resolve(
        report({
          'writer off: stops within 30 s': !hung,
          'writer off: exits with a failure': code !== 0,
          'writer off: the startup box names GG_SINGLE_WRITER and says to remove it':
            r.startupBox?.title === 'GameGrid could not start' && /GG_SINGLE_WRITER=off[\s\S]*Remove it/.test(r.startupBox.message),
          'writer off: no database was created': !fs.existsSync(path.join(userData, 'gamegrid.db')),
        }),
      )
    })
  })
}
