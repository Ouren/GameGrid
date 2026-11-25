/**
 * Logs view, server side (docs/contracts/integrations-top5.md §1): redaction, the bounded tail and the debug switch.
 * Every secret below is made up. Most tail tests inject the reader; the reader itself and the route use real files.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/(frontend)/runtime/logs/route'
import { clampLines, debugEnabled, debugForced, debugLog, debugState, LOG_LIMITS, readLogTail, redactContext, redactLine, setDebugLogging, type TailReader } from '@/runtime/logs'
import { APP_LOG_MAX_BYTES, readAppLogTail } from '@/storage/appLog'

const MAIN = 'a3f1c9e07b2d4856a3f1c9e07b2d4856'
const win = redactContext({ GG_MAIN_TOKEN: MAIN, PAYLOAD_SECRET: 'payload-secret-value-123' }, 'C:\\Users\\Sam Doe', 'win32')
const nix = redactContext({}, '/home/sam', 'linux')

describe('redaction', () => {
  it('removes the main-process token wherever it appears, and the payload secret', () => {
    const out = redactLine(`token is ${MAIN}, header x-gg-main-token: ${MAIN}, url ?t=${MAIN} secret=payload-secret-value-123`, win)
    expect(out).not.toContain(MAIN)
    expect(out).not.toContain('payload-secret-value-123')
  })

  it('removes a main token it was not told about when it is labelled as one', () => {
    expect(redactLine('"x-gg-main-token": "deadbeefdeadbeef"', nix)).not.toContain('deadbeef')
  })

  it.each([
    ['Authorization: Bearer abc.DEF-123_x+/y==', 'abc.DEF'],
    ['authorization: bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln', 'eyJ'],
    ['url=https://x.test/?q=Bearer%20s3cretvalue99', 's3cretvalue99'],
    ['gh' + 'p_AAAAbbbbCCCCdddd1111222233334444', 'AAAAbbbb'], // split so the repo's secret scan sees no token
    ['gho_1234567890abcdef and ghu_abcdefabcdef12 ghs_ZZZZZZZZZZZZ ghr_QQQQQQQQQQQQ', '1234567890abcdef|abcdefabcdef12|ZZZZZZ|QQQQQQ'],
    ['pat github_' + 'pat_11ABCDEFG0abcdefghij_klmnopqrstuvwxyz', '11ABCDEFG0'],
    ['GET /x?token=sekrit123&page=2', 'sekrit123'],
    ['GET /x?page=2&access_token=sekrit456#top', 'sekrit456'],
    ['refresh_token=sekrit789; next', 'sekrit789'],
    ['redirect=%2Fcb%3Ftoken=sekritenc', 'sekritenc'],
    ['TOKEN=SekritUpper', 'SekritUpper'],
  ])('%s', (line, secret) => {
    const out = redactLine(line, nix)
    for (const s of secret.split('|')) expect(out).not.toContain(s)
    expect(out).toContain('[redacted]')
  })

  it('keeps what surrounds a secret, and leaves ordinary words alone', () => {
    expect(redactLine('GET /x?token=abc123456&page=2', nix)).toBe('GET /x?token=[redacted]&page=2')
    expect(redactLine('indexed 12 files in 40 ms (ghost_writer, tokenizer ready)', nix)).toBe('indexed 12 files in 40 ms (ghost_writer, tokenizer ready)')
  })

  it('is stable: redacting twice changes nothing more', () => {
    const once = redactLine(`Bearer abcdef123 token=zzz ${MAIN} C:\\Users\\Sam Doe\\x`, win)
    expect(redactLine(once, win)).toBe(once)
  })

  it.each([
    ['C:\\Users\\Sam Doe\\AppData\\x.db', '~\\AppData\\x.db'],
    ['c:\\users\\sam doe\\Documents', '~\\Documents'],
    ['C:/Users/Sam Doe/Documents', '~/Documents'],
    ['{"path":"C:\\\\Users\\\\Sam Doe\\\\a"}', '{"path":"~\\\\a"}'],
    ['file:///C:/Users/Sam%20Doe/a.png', 'file:///~/a.png'],
    ['cwd C:\\Users\\Sam Doe', 'cwd ~'],
    ['it is in C:\\Users\\Sam Doe.', 'it is in ~.'],
  ])('shows the home folder as ~: %s', (line, want) => {
    expect(redactLine(line, win)).toBe(want)
  })

  it('does not eat a longer name that starts like the home folder', () => {
    expect(redactLine('/home/samantha/x and /home/sam.old/y', nix)).toBe('/home/samantha/x and /home/sam.old/y')
    expect(redactLine('/home/sam/x', nix)).toBe('~/x')
    expect(redactLine('C:\\Users\\Sam Doe-backup\\x', win)).toBe('C:\\Users\\Sam Doe-backup\\x')
  })

  it('is case-sensitive about paths on Linux only', () => {
    expect(redactLine('/HOME/SAM/x', nix)).toBe('/HOME/SAM/x')
  })

  it('ignores a home folder that would match every path, and secrets too short to be secrets', () => {
    expect(redactLine('/etc/hosts C:\\Windows', redactContext({}, '/', 'linux'))).toBe('/etc/hosts C:\\Windows')
    expect(redactLine('C:\\Windows', redactContext({}, 'C:\\', 'win32'))).toBe('C:\\Windows')
    expect(redactLine('a short word', redactContext({ GG_MAIN_TOKEN: 'a' }, '/home/sam', 'linux'))).toBe('a short word')
  })

  it('stays fast on a very long hostile line', () => {
    const line = 'token= Bearer ' + 'C:\\Users\\Sam '.repeat(20_000) + 'x'.repeat(500_000)
    const t0 = performance.now()
    redactLine(line, win)
    expect(performance.now() - t0).toBeLessThan(1000)
  })
})

describe('the tail', () => {
  const env = { GG_USER_DATA_DIR: '/data/gg', GG_MAIN_TOKEN: MAIN }
  const reading = (text: string, over: Partial<{ sizeBytes: number; partial: boolean }> = {}): TailReader => async () => ({ text, sizeBytes: over.sizeBytes ?? text.length, partial: over.partial ?? false })
  const many = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

  const missing: TailReader = async () => ({ text: '', sizeBytes: 0, partial: false })

  it('asks the reader for the named log with the 1 MiB limit', async () => {
    const read = vi.fn<TailReader>(missing)
    await readLogTail({ part: 'server', read, env })
    expect(read).toHaveBeenCalledWith('server', LOG_LIMITS.maxBytes)
    expect(LOG_LIMITS.maxBytes).toBe(1024 * 1024)
  })

  it('refuses any other part, so a request can never pick a path', async () => {
    const read = vi.fn<TailReader>(missing)
    await expect(readLogTail({ part: '../../secret' as never, read, env })).rejects.toThrow(/unknown log part/)
    expect(read).not.toHaveBeenCalled()
  })

  it('is empty, not an error, when there is no log yet', async () => {
    expect(await readLogTail({ part: 'server', read: missing, env })).toEqual({ lines: [], truncated: false, sizeBytes: 0 })
  })

  it('returns the last 300 lines by default and at most 2,000', async () => {
    const d = await readLogTail({ part: 'server', read: reading(many(5000)), env })
    expect(d.lines).toHaveLength(300)
    expect(d.lines.at(-1)).toBe('line 5000')
    expect(d.truncated).toBe(true)
    expect((await readLogTail({ part: 'server', lines: 999_999, read: reading(many(5000)), env })).lines).toHaveLength(2000)
    const all = await readLogTail({ part: 'server', lines: 10, read: reading(many(3)), env })
    expect(all).toMatchObject({ lines: ['line 1', 'line 2', 'line 3'], truncated: false })
  })

  it('drops the half line at the start of a partial read: it could be the back half of a secret', async () => {
    const t = await readLogTail({ part: 'server', read: reading(`${MAIN.slice(10)} tail of a token\nwhole line\n`, { partial: true, sizeBytes: 9_000_000 }), env })
    expect(t).toEqual({ lines: ['whole line'], truncated: true, sizeBytes: 9_000_000 })
  })

  it('redacts every line it returns, including CRLF logs', async () => {
    const t = await readLogTail({ part: 'server', read: reading(`a ${MAIN}\r\nBearer abcdef123456\r\n`), env })
    expect(t.lines).toEqual(['a [redacted]', 'Bearer [redacted]'])
  })

  it('redacts before it cuts a long line, so no part of a secret survives the cut', async () => {
    const line = 'x'.repeat(LOG_LIMITS.maxLineChars - 10) + ' ' + MAIN + ' end'
    const [got] = (await readLogTail({ part: 'server', read: reading(line), env })).lines
    expect(got!.length).toBeLessThanOrEqual(LOG_LIMITS.maxLineChars + 1)
    expect(got).not.toContain(MAIN.slice(0, 8))
  })

  it.each([
    [undefined, 300], ['', 300], ['abc', 300], ['-5', 300], ['0', 300], ['1.5', 300], ['1e9', 300], ['50', 50], [2001, 2000], [7.9, 7], [Infinity, 300],
  ])('clampLines(%s) is %i', (v, want) => {
    expect(clampLines(v)).toBe(want)
  })
})

describe('debug switch', () => {
  afterEach(() => {
    setDebugLogging(false)
    delete process.env.GG_DEBUG
    vi.restoreAllMocks()
  })

  it('is off by default, follows the preference, and GG_DEBUG=1 forces it on', () => {
    expect(debugState({})).toEqual({ on: false, forced: false })
    setDebugLogging(true)
    expect(debugEnabled({})).toBe(true)
    setDebugLogging(false)
    expect(debugForced({ GG_DEBUG: '1' })).toBe(true)
    expect(debugState({ GG_DEBUG: '1' })).toEqual({ on: true, forced: true })
    expect(debugForced({ GG_DEBUG: '0' })).toBe(false)
  })

  it('writes debug lines only while on, redacted, and builds nothing while off', () => {
    const out = vi.spyOn(console, 'debug').mockImplementation(() => undefined)
    const build = vi.fn(() => 'token=abcdef123')
    debugLog('runtime', build)
    expect(build).not.toHaveBeenCalled()
    expect(out).not.toHaveBeenCalled()
    setDebugLogging(true)
    debugLog('runtime', build)
    expect(out).toHaveBeenCalledWith('[debug] [runtime] token=[redacted]')
  })
})

describe('the log file reader (src/storage/appLog.ts) and GET /runtime/logs', () => {
  let tmp: string
  const before = process.env.GG_USER_DATA_DIR
  const use = (name: string, content?: string) => {
    const userData = path.join(tmp, name)
    fs.mkdirSync(path.join(userData, 'logs'), { recursive: true })
    if (content !== undefined) fs.writeFileSync(path.join(userData, 'logs', 'server.log'), content)
    process.env.GG_USER_DATA_DIR = userData
    return userData
  }
  /** Junctions need no special rights on Windows; elsewhere this is an ordinary directory link. */
  const linkDir = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
  const get = (query = '') => GET(new Request(`http://127.0.0.1/runtime/logs${query}`))

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-applog-'))
  })
  afterAll(() => {
    if (before === undefined) delete process.env.GG_USER_DATA_DIR
    else process.env.GG_USER_DATA_DIR = before
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('reads server.log under the app data folder, and nothing else', async () => {
    const userData = use('plain', 'one\ntwo\n')
    fs.writeFileSync(path.join(userData, 'logs', 'other.log'), 'not this')
    expect(await readAppLogTail('server')).toEqual({ text: 'one\ntwo\n', sizeBytes: 8, partial: false })
  })

  it.each(['other', '../secret', 'server.log', '..\\..\\x', '/etc/passwd', '__proto__', 'constructor', 'toString'])('refuses the unknown name %s', async (name) => {
    use('names', 'x')
    await expect(readAppLogTail(name as never)).rejects.toThrow(/unknown log name/)
  })

  it('returns empty text when the file, the logs folder or the app data folder is missing', async () => {
    const nothing = { text: '', sizeBytes: 0, partial: false }
    use('nofile')
    expect(await readAppLogTail('server')).toEqual(nothing)
    process.env.GG_USER_DATA_DIR = path.join(tmp, 'not-there')
    expect(await readAppLogTail('server')).toEqual(nothing)
    delete process.env.GG_USER_DATA_DIR
    expect(await readAppLogTail('server')).toEqual(nothing)
  })

  it('refuses a logs folder that is a link or junction to somewhere else', async () => {
    const elsewhere = path.join(tmp, 'elsewhere')
    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(elsewhere, 'server.log'), 'SECRET from elsewhere')
    const userData = path.join(tmp, 'linked-dir')
    fs.mkdirSync(userData)
    linkDir(elsewhere, path.join(userData, 'logs'))
    process.env.GG_USER_DATA_DIR = userData
    await expect(readAppLogTail('server')).rejects.toThrow(/link/)
  })

  it('refuses a server.log that is itself a link or junction', async () => {
    const userData = use('linked-file')
    const at = path.join(userData, 'logs', 'server.log')
    const secret = path.join(tmp, 'secret.txt')
    fs.writeFileSync(secret, 'SECRET')
    try {
      fs.symlinkSync(secret, at, 'file')
    } catch {
      // Windows without symlink rights: a junction in the file's place is refused the same way.
      const dir = path.join(tmp, 'junction-target')
      fs.mkdirSync(dir, { recursive: true })
      linkDir(dir, at)
    }
    expect(fs.lstatSync(at).isSymbolicLink()).toBe(true)
    await expect(readAppLogTail('server')).rejects.toThrow(/link/)
  })

  it('caps a read at 1 MiB from the end, whatever is asked for, and honours a smaller cap', async () => {
    use('big', 'a'.repeat(APP_LOG_MAX_BYTES * 2) + 'THE END')
    const all = await readAppLogTail('server', 50 * 1024 * 1024)
    expect(all.text).toHaveLength(APP_LOG_MAX_BYTES)
    expect(all.text.endsWith('THE END')).toBe(true)
    expect(all).toMatchObject({ partial: true, sizeBytes: APP_LOG_MAX_BYTES * 2 + 7 })
    expect((await readAppLogTail('server', 7)).text).toBe('THE END')
    expect((await readAppLogTail('server', -1)).text).toBe('')
  })

  it('the route returns the redacted tail, uncached, with exactly the contract shape', async () => {
    use('route', `start\nAuthorization: Bearer abcdef123456\nhome ${os.homedir()}${path.sep}project\n`)
    const res = await get('?part=server&lines=2')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as { lines: string[] }
    expect(Object.keys(body).sort()).toEqual(['lines', 'sizeBytes', 'truncated'])
    expect(body.lines).toEqual(['Authorization: Bearer [redacted]', `home ~${path.sep}project`])
    expect((await get()).status, 'part defaults to server').toBe(200)
  })

  it('the route refuses another part (400) and says only that a read failed (500), with no path', async () => {
    use('route-bad', 'x')
    const bad = await get('?part=..%2F..%2Fsecret')
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: 'unknown log part' })
    const userData = path.join(tmp, 'route-linked')
    fs.mkdirSync(userData)
    linkDir(tmp, path.join(userData, 'logs'))
    process.env.GG_USER_DATA_DIR = userData
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failed = await get()
    err.mockRestore()
    expect(failed.status).toBe(500)
    expect(await failed.json()).toEqual({ error: 'could not read the log' })
  })
})
