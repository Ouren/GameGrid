/**
 * Audio in the PACKAGED app (docs/areas/audio.md): the player never autoplays, starts at the saved
 * volume (25% on first use) and remembers a change per profile; every control works from the keyboard
 * with names a screen reader can say; the loop region jumps back; a format Chromium cannot play shows
 * a message and the facts; compare marks differing facts and lets one side be heard.
 * Nothing binary is committed: the WAV and AIFF files are built by the test's byte builders.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { aiffFile, fmtChunk, riffChunk, smplChunk, wavFile } from '../helpers/fixturesAudio'
import { fileByPath, listFiles } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string

const onDisk = (rel: string) => path.join(projectRoot, ...rel.split('/'))
const put = (rel: string, bytes: Uint8Array | string) => {
  fs.mkdirSync(path.dirname(onDisk(rel)), { recursive: true })
  fs.writeFileSync(onDisk(rel), bytes)
}

/** A quiet sine, mono 16-bit, `seconds` long at `rate`, with a smpl loop from 1 s to 3 s. */
function sineWav(seconds: number, rate: number): Uint8Array {
  const frames = seconds * rate
  const data = new Uint8Array(frames * 2)
  const dv = new DataView(data.buffer)
  for (let i = 0; i < frames; i++) dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 3000), true)
  return wavFile(fmtChunk({ channels: 1, rate, bits: 16 }), riffChunk('data', data), smplChunk([[rate, 3 * rate - 1]]))
}

async function waitForFile(relPath: string) {
  await expect
    .poll(async () => (await listFiles(page, base)).some((f) => f.relPath === relPath && f.status === 'present'), { timeout: 60_000, message: `${relPath} to be indexed` })
    .toBe(true)
  return fileByPath(page, base, relPath)
}

/** Opens a file page once the analyzer has filled in the facts (the facts list shows the duration). */
async function openFile(relPath: string, opts: { facts?: boolean } = {}) {
  const f = await waitForFile(relPath)
  await expect(async () => {
    await page.goto(`${base}/files/${f.id}`)
    await expect(page.getByTestId('preview').first()).toBeVisible({ timeout: 30_000 })
    if (opts.facts !== false) await expect(page.locator('[data-testid="audio-fact"][data-key="durationS"]').first()).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 120_000 })
  return f
}

const audio = () => page.locator('[data-testid="preview"] audio').first()
const prop = <T,>(name: 'paused' | 'currentTime' | 'volume' | 'muted') => audio().evaluate((el, n) => (el as HTMLAudioElement)[n as 'paused'] as unknown, name) as Promise<T>

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-audio-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  put('sfx/loop.wav', sineWav(5, 8000))
  put('sfx/other.wav', sineWav(5, 16000))
  put('sfx/pad.aiff', aiffFile({ frames: 8000, rate: 8000 }))
  put('sfx/broken.mp3', 'this is not audio at all, only text')
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'audio-fixture', projectRoot)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test.describe('audio player', () => {
  test('a WAV loads paused at the start, at 25% volume, with its facts and waveform', async () => {
    await openFile('sfx/loop.wav')
    const preview = page.getByTestId('preview')
    await expect(preview).toHaveAttribute('data-kind', 'audio')
    await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })
    // Never autoplays: still paused at 0 a moment after it loaded.
    await page.waitForTimeout(1000)
    expect(await prop<boolean>('paused')).toBe(true)
    expect(await prop<number>('currentTime')).toBe(0)
    expect(await audio().getAttribute('autoplay')).toBeNull()
    expect(await prop<number>('volume')).toBeCloseTo(0.25, 5)
    await expect(page.getByTestId('audio-volume')).toHaveAttribute('aria-valuetext', '25%')
    await expect(page.locator('[data-testid="audio-fact"][data-key="codec"] dd')).toHaveText('WAV, PCM')
    await expect(page.locator('[data-testid="audio-fact"][data-key="loop"] dd')).toHaveText('samples 8000 to 24000')
    await expect(page.getByTestId('audio-waveform')).toBeVisible()
    await expect(page.getByTestId('audio-waveform')).toHaveAttribute('aria-hidden', 'true')
  })

  test('every control works from the keyboard, with names a screen reader can say', async () => {
    await openFile('sfx/loop.wav')
    await expect(page.getByRole('group', { name: 'Audio player' })).toBeVisible()
    const scrubber = page.getByRole('slider', { name: 'Audio position' })
    await expect(scrubber).toHaveAttribute('aria-valuetext', /^0:00 of 0:05$/, { timeout: 30_000 })

    // Arrow keys move 1 s, End and Home go to the ends.
    await scrubber.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => prop<number>('currentTime')).toBeCloseTo(1, 1)
    await expect(scrubber).toHaveAttribute('aria-valuetext', '0:01 of 0:05')
    await page.keyboard.press('End')
    await expect.poll(() => prop<number>('currentTime')).toBeCloseTo(5, 1)
    await page.keyboard.press('Home')
    await expect.poll(() => prop<number>('currentTime')).toBe(0)

    // Space on the scrubber plays and pauses; the button's name follows.
    await page.keyboard.press('Space')
    await expect.poll(() => prop<boolean>('paused')).toBe(false)
    await expect(page.getByRole('button', { name: 'Pause audio' })).toBeVisible()
    await page.keyboard.press('Space')
    await expect.poll(() => prop<boolean>('paused')).toBe(true)

    // The play button, the checkboxes and the volume each have their own name and work from the keyboard.
    await page.getByRole('button', { name: 'Play audio' }).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => prop<boolean>('paused')).toBe(false)
    await page.keyboard.press('Enter')
    await expect.poll(() => prop<boolean>('paused')).toBe(true)
    for (const name of ['Loop', 'Loop region', 'Sound']) await expect(page.getByRole('checkbox', { name, exact: true })).toBeVisible()
    await expect(page.getByRole('slider', { name: 'Volume' })).toBeVisible()
    await page.getByRole('checkbox', { name: 'Sound', exact: true }).focus()
    await page.keyboard.press('Space')
    await expect.poll(() => prop<boolean>('muted')).toBe(true)
    await page.keyboard.press('Space')
    await expect.poll(() => prop<boolean>('muted')).toBe(false)
  })

  test('the loop region jumps back from the loop end to the loop start', async () => {
    await openFile('sfx/loop.wav')
    await page.getByRole('checkbox', { name: 'Loop region', exact: true }).check()
    await audio().evaluate((el) => ((el as HTMLAudioElement).currentTime = 2.7))
    await page.getByRole('button', { name: 'Play audio' }).click()
    // Past the loop end (3 s) it is back between 1 s and 3 s, and still playing.
    await page.waitForTimeout(1500)
    const t = await prop<number>('currentTime')
    expect(t).toBeGreaterThan(1)
    expect(t).toBeLessThan(3)
    expect(await prop<boolean>('paused')).toBe(false)
    await page.getByRole('button', { name: 'Pause audio' }).click()
  })

  test('a volume change is remembered for the next file and after a reload, and nothing plays louder', async () => {
    await openFile('sfx/loop.wav')
    // Saved to the profile in the background; openFile loads a fresh page, which renders the saved value once.
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/profiles/') && /"volume":0\.5(?![0-9])/.test(r.request().postData() ?? '') && r.ok(), { timeout: 60_000 })
    await page.getByRole('slider', { name: 'Volume' }).focus()
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
    await expect.poll(() => prop<number>('volume')).toBeCloseTo(0.5, 5)
    await saved
    await openFile('sfx/other.wav')
    expect(await prop<number>('volume')).toBeCloseTo(0.5, 5)
    await page.reload()
    await expect(page.getByTestId('preview')).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })
    expect(await prop<number>('volume')).toBeCloseTo(0.5, 5)
    expect(await prop<boolean>('paused')).toBe(true)
  })

  test('AIFF shows its facts and says it cannot be played here, without loading it', async () => {
    await openFile('sfx/pad.aiff')
    await expect(page.getByRole('alert').filter({ hasText: "can't be played here" })).toBeVisible()
    await expect(page.locator('[data-testid="audio-fact"][data-key="codec"] dd')).toHaveText('AIFF, PCM')
    await expect(page.locator('[data-testid="preview"] audio')).toHaveCount(0)
  })

  test('a file with an audio name but no audio inside says it cannot be played, without crashing', async () => {
    await openFile('sfx/broken.mp3', { facts: false })
    await expect(page.getByText(/can't be played here|Could not (preview|read) this file/).first()).toBeVisible({ timeout: 60_000 })
    expect((await page.request.get(`${base}/runtime/status`)).ok()).toBe(true)
  })

  test("the app's Chromium can play the formats the player offers, and not AIFF", async () => {
    const answers = await page.evaluate(() => {
      const el = document.createElement('audio')
      const types = ['audio/wav; codecs="1"', 'audio/ogg; codecs="vorbis"', 'audio/ogg; codecs="opus"', 'audio/mpeg', 'audio/flac', 'audio/mp4; codecs="mp4a.40.2"', 'audio/aiff']
      return Object.fromEntries(types.map((t) => [t, el.canPlayType(t)]))
    })
    for (const [type, answer] of Object.entries(answers)) {
      if (type === 'audio/aiff') expect(answer, type).toBe('')
      else expect(answer, type).not.toBe('')
    }
  })
})

test.describe('audio compare', () => {
  test('marks the facts that differ, and with synced views only the chosen side is heard', async () => {
    await openFile('sfx/loop.wav')
    await openFile('sfx/other.wav')
    const a = await fileByPath(page, base, 'sfx/loop.wav')
    const b = await fileByPath(page, base, 'sfx/other.wav')
    await page.goto(`${base}/compare?a=${a.id}&b=${b.id}`)
    await expect(page.getByTestId('compare-pane')).toHaveCount(2, { timeout: 60_000 })
    const pane = (i: number) => page.getByTestId('compare-pane').nth(i)
    for (const i of [0, 1]) await expect(pane(i).getByTestId('preview')).toHaveAttribute('data-kind', 'audio')
    await expect(pane(0).locator('[data-testid="audio-fact"][data-key="sampleRate"]')).toHaveAttribute('data-changed', 'true')
    await expect(pane(0).locator('[data-testid="audio-fact"][data-key="channels"]')).not.toHaveAttribute('data-changed', 'true')

    await page.getByRole('checkbox', { name: 'Synced views' }).check()
    const muted = (i: number) => pane(i).locator('audio').evaluate((el) => (el as HTMLAudioElement).muted)
    await expect.poll(() => muted(0)).toBe(false)
    await expect.poll(() => muted(1)).toBe(true)
    await page.getByRole('radio', { name: /Listen to .*other\.wav/ }).check()
    await expect.poll(() => muted(0)).toBe(true)
    await expect.poll(() => muted(1)).toBe(false)

    // Play on one side plays both, in step.
    const paused = (i: number) => pane(i).locator('audio').evaluate((el) => (el as HTMLAudioElement).paused)
    await pane(0).getByRole('button', { name: 'Play audio' }).click()
    for (const i of [0, 1]) await expect.poll(() => paused(i)).toBe(false)
    await pane(0).getByRole('button', { name: 'Pause audio' }).click()
    for (const i of [0, 1]) await expect.poll(() => paused(i)).toBe(true)
  })

  test('turning Synced views off while both play stops the silent side, so nothing the user did not start becomes audible', async () => {
    const a = await fileByPath(page, base, 'sfx/loop.wav')
    const b = await fileByPath(page, base, 'sfx/other.wav')
    await page.goto(`${base}/compare?a=${a.id}&b=${b.id}`)
    await expect(page.getByTestId('compare-pane')).toHaveCount(2, { timeout: 60_000 })
    const pane = (i: number) => page.getByTestId('compare-pane').nth(i)
    const el = (i: number) => pane(i).locator('audio')
    const paused = (i: number) => el(i).evaluate((e) => (e as HTMLAudioElement).paused)
    const muted = (i: number) => el(i).evaluate((e) => (e as HTMLAudioElement).muted)
    for (const i of [0, 1]) await expect(pane(i).getByTestId('preview')).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })
    for (const i of [0, 1]) await el(i).evaluate((e) => ((e as HTMLAudioElement).loop = true)) // keep both going for the whole test

    await page.getByRole('checkbox', { name: 'Synced views' }).check()
    await page.getByRole('radio', { name: /Listen to .*loop\.wav/ }).check()
    await pane(0).getByRole('button', { name: 'Play audio' }).click()
    for (const i of [0, 1]) await expect.poll(() => paused(i)).toBe(false)
    await expect.poll(() => muted(1)).toBe(true)

    await page.getByRole('checkbox', { name: 'Synced views' }).uncheck()
    await expect(page.getByTestId('compare')).toHaveAttribute('data-synced', 'false')
    // The side being listened to plays on; the silent side has stopped before it could be heard.
    await expect.poll(() => paused(1)).toBe(true)
    expect(await paused(0)).toBe(false)
    await page.waitForTimeout(500)
    expect(await paused(1)).toBe(true)
    await pane(0).getByRole('button', { name: 'Pause audio' }).click()
  })
})
