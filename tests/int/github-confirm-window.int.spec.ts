// @vitest-environment jsdom
/**
 * Main's confirmation window (design revision 7, §5): when a click on Send counts
 * (src/desktop/confirmGate.ts), and the bundled page that shows the window's content as text only
 * (electron/confirm/). A simulated page only: no Electron.
 */
import fs from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { SEND_DELAY_MS, createConfirmGate } from '@/desktop/confirmGate'
import { grantModel, writeModel } from '@/desktop/confirmModel'

describe('when a click on Send counts', () => {
  function gate() {
    const clock = { t: 100 }
    return { clock, g: createConfirmGate({ monotonic: () => clock.t }) }
  }

  it('only a second after the window got focus', () => {
    const { clock, g } = gate()
    expect(g.mayConfirm(true)).toBe(false)
    g.focused()
    clock.t += SEND_DELAY_MS - 1
    expect(g.mayConfirm(true)).toBe(false)
    clock.t += 1
    expect(g.mayConfirm(true)).toBe(true)
  })

  it('starts the second again after the window loses focus', () => {
    const { clock, g } = gate()
    g.focused()
    clock.t += 5000
    g.blurred()
    expect(g.mayConfirm(true)).toBe(false)
    g.focused()
    expect(g.mayConfirm(true)).toBe(false)
    clock.t += SEND_DELAY_MS
    expect(g.mayConfirm(true)).toBe(true)
  })

  it('never from anything but the window’s own main frame', () => {
    const { clock, g } = gate()
    g.focused()
    clock.t += 5000
    expect(g.mayConfirm(false)).toBe(false)
  })
})

describe('the page', () => {
  const read = (name: string) => fs.readFileSync(`electron/confirm/${name}`, 'utf8')
  const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>'
  afterEach(() => vi.useRealTimers())

  async function show(model: unknown) {
    vi.useFakeTimers()
    const html = read('confirm.html')
    document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'))
    const answers: string[] = []
    ;(window as unknown as { confirmApi: unknown }).confirmApi = {
      model: async () => model,
      answer: async (a: string) => {
        answers.push(a)
        return true
      },
    }
    new Function(read('confirm.js'))()
    await vi.advanceTimersByTimeAsync(0)
    const buttons = [...document.querySelectorAll('button')]
    const named = (name: string) => buttons.find((b) => b.textContent === name)!
    return { answers, buttons, named }
  }

  const write = writeModel({
    accountId: 'a',
    login: 'test-user',
    repo: { id: 1, fullName: 'some-org/game', visibility: 'public', ownerType: 'Organization' },
    op: 'issue.setBody',
    args: { repoId: 1, number: 12, body: `new ${hostile}` },
    issue: { number: 12, title: hostile, state: 'open' },
    current: { body: `old ${hostile}` },
    newToGameGrid: true,
    warnings: [`Links to ${hostile}.`],
    envelope: '{}',
  })

  it('has a strict content policy and no inline script', () => {
    const html = read('confirm.html')
    expect(html).toContain("default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'")
    expect(html.match(/<script[^>]*>/g)).toEqual(['<script src="confirm.js" defer>'])
    expect(read('confirm.js')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/)
  })

  it('shows everything as text, GitHub’s own text isolated', async () => {
    await show(write)
    const text = document.body.textContent!
    for (const part of ['some-org/game', 'PUBLIC', 'Sends as @test-user', 'Issue #12 (open)', 'Change the description', `new ${hostile}`, `old ${hostile}`, `Links to ${hostile}.`, write.footnote, write.notes[0]!]) expect(text).toContain(part)
    expect(document.querySelectorAll('img, iframe')).toHaveLength(0)
    // The only script element is the page's own.
    expect([...document.querySelectorAll('script')].map((s) => s.getAttribute('src'))).toEqual(['confirm.js'])
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined()
    const title = [...document.querySelectorAll('[dir="auto"]')].find((e) => e.textContent === hostile)
    expect(title).toBeTruthy()
    const exact = [...document.querySelectorAll('pre')].find((p) => p.textContent === `new ${hostile}`)
    expect(exact?.getAttribute('tabindex')).toBe('0')
    expect(text).toContain(`1 line, ${`new ${hostile}`.length} characters`)
  })

  it('starts on Cancel, with Send off for a second and the reason readable', async () => {
    const { answers, buttons, named } = await show(write)
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Send'])
    expect(document.activeElement).toBe(named('Cancel'))
    const send = named('Send')
    expect(send.getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(send.getAttribute('aria-describedby')!)?.textContent).toBe('Send works a second after this window is in front.')
    send.click()
    expect(answers).toEqual([])
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1100)
    expect(send.getAttribute('aria-disabled')).toBe('false')
    send.click()
    expect(answers).toEqual(['confirm'])
  })

  it('turns Send off again when the window loses focus', async () => {
    const { named } = await show(write)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1100)
    window.dispatchEvent(new Event('blur'))
    expect(named('Send').getAttribute('aria-disabled')).toBe('true')
  })

  it('cancels on the button and on Escape', async () => {
    const { answers, named } = await show(write)
    named('Cancel').click()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    // Each page loaded in this file still listens on the same document, so only this page's two count.
    expect(answers).toEqual(['cancel', 'cancel'])
  })

  it('lists the repositories in the grant window, with Allow', async () => {
    const { buttons } = await show(grantModel({ accountId: 'a', login: 'test-user', repos: [{ id: 1, fullName: 'some-org/game', visibility: 'internal', ownerType: 'Organization' }] }))
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Allow'])
    expect(document.body.textContent).toContain('some-org/game')
    expect(document.body.textContent).toContain('INTERNAL')
    expect(document.title).toBe('Allow GameGrid to write')
  })
})
