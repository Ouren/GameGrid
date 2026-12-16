// @vitest-environment jsdom
/**
 * Main's confirmation window (design revision 7, §5): when a click on Send counts
 * (src/desktop/confirmGate.ts), and the bundled page that shows the window's content as text only
 * (electron/confirm/). A simulated page only: no Electron.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { SEND_DELAY_MS, createConfirmGate } from '@/desktop/confirmGate'
import { grantModel, writeModel } from '@/desktop/confirmModel'

describe('when Send counts', () => {
  function gate() {
    const clock = { t: 10_000 }
    const g = createConfirmGate({ monotonic: () => clock.t })
    const wait = (ms = SEND_DELAY_MS) => void (clock.t += ms)
    const click = () => (g.mouse('mouseDown', 'left'), g.mouse('mouseUp', 'left'))
    const press = (key: string) => (g.key('keyDown', key, false), g.key('keyUp', key, false))
    return { clock, g, wait, click, press }
  }
  const shown = () => {
    const t = gate()
    t.g.focused()
    t.wait()
    return t
  }

  it('after a mouse click, once the window has had focus for a second', () => {
    const t = gate()
    t.g.focused()
    t.wait(SEND_DELAY_MS - 1)
    t.click()
    expect(t.g.mayConfirm(true)).toBe(false)
    t.wait(1)
    t.click()
    expect(t.g.mayConfirm(true)).toBe(true)
  })

  it('once per click or key, and never with neither', () => {
    const t = shown()
    expect(t.g.mayConfirm(true)).toBe(false)
    t.click()
    expect(t.g.mayConfirm(true)).toBe(true)
    expect(t.g.mayConfirm(true)).toBe(false)
  })

  it.each(['Enter', ' '])('after %j is pressed and released', (key) => {
    const t = shown()
    t.press(key)
    expect(t.g.mayConfirm(true)).toBe(true)
  })

  // Electron's input-event names a press rawKeyDown or keyDown (seen in the packaged app).
  it.each(['Enter', ' '])('after %j pressed as a rawKeyDown and released', (key) => {
    const t = shown()
    t.g.key('rawKeyDown', key, false)
    t.g.key('char', key, false)
    t.g.key('keyUp', key, false)
    expect(t.g.mayConfirm(true)).toBe(true)
  })

  it('a rawKeyDown Tab starts the second over', () => {
    const t = shown()
    t.g.key('rawKeyDown', 'Tab', false)
    t.g.key('keyUp', 'Tab', false)
    t.press('Enter')
    expect(t.g.mayConfirm(true)).toBe(false)
  })

  it('not while the key is still down, nor for a held key repeating', () => {
    const t = shown()
    t.g.key('keyDown', 'Enter', false)
    expect(t.g.mayConfirm(true)).toBe(false)
    const held = shown()
    held.g.key('keyDown', 'Enter', true)
    held.g.key('keyUp', 'Enter', false)
    expect(held.g.mayConfirm(true)).toBe(false)
  })

  it('not for a release whose press came before the window was ready', () => {
    const t = gate()
    t.g.focused()
    t.g.key('keyDown', ' ', false)
    t.wait()
    t.g.key('keyUp', ' ', false)
    expect(t.g.mayConfirm(true)).toBe(false)
  })

  it.each(['Tab', 'a', 'ArrowDown', 'Backspace'])('someone still typing waits again: %s starts the second over', (key) => {
    const t = shown()
    t.press(key)
    t.press(' ')
    expect(t.g.mayConfirm(true)).toBe(false)
    t.wait()
    t.press('Enter')
    expect(t.g.mayConfirm(true)).toBe(true)
  })

  it('Shift for Shift+Tab, or a right click, confirms nothing', () => {
    const t = shown()
    t.g.mouse('mouseDown', 'right')
    t.g.mouse('mouseUp', 'right')
    t.press('Shift')
    expect(t.g.mayConfirm(true)).toBe(false)
  })

  it('a click or key from before the window lost focus is forgotten', () => {
    const t = shown()
    t.click()
    t.g.blurred()
    t.g.focused()
    t.wait()
    expect(t.g.mayConfirm(true)).toBe(false)
  })

  it('an old click is not kept for later', () => {
    const t = shown()
    t.click()
    t.wait(5000)
    expect(t.g.mayConfirm(true)).toBe(false)
  })

  it('never from anything but the window’s own main frame', () => {
    const t = shown()
    t.click()
    expect(t.g.mayConfirm(false)).toBe(false)
  })
})

describe('the page', () => {
  const read = (name: string) => fs.readFileSync(`electron/confirm/${name}`, 'utf8')
  const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>'
  afterEach(() => vi.useRealTimers())

  /** `accepts`: what main says to an answer (true: taken; false: refused by its own gate). */
  async function show(model: unknown, accepts: () => boolean = () => true, holdSettled = false, mainOpen?: { value: boolean }) {
    vi.useFakeTimers()
    const html = read('confirm.html')
    document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.lastIndexOf('</html>'))
    const answers: string[] = []
    let settleNow: (() => void) | undefined
    ;(window as unknown as { confirmApi: unknown }).confirmApi = {
      model: async () => model,
      answer: async (a: string) => {
        answers.push(a)
        return accepts()
      },
      // Main's word that its own gate is open: at once here, or when the test says (`settle`).
      ...(mainOpen ? { settledNow: async () => mainOpen.value } : {}),
      onSettled: (callback: () => void) => {
        if (holdSettled) settleNow = callback
        else callback()
      },
    }
    new Function(read('confirm.js'))()
    await vi.advanceTimersByTimeAsync(0)
    const buttons = [...document.querySelectorAll('button')]
    const named = (name: string) => buttons.find((b) => b.textContent === name)!
    return { answers, buttons, named, settle: () => settleNow?.() }
  }

  const write = writeModel({
    accountId: 'a',
    login: 'test-user',
    repo: { id: 1, fullName: 'some-org/game', visibility: 'public', ownerType: 'Organization' },
    op: 'issue.update',
    args: { repoId: 1, number: 12, body: `new ${hostile}`, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] },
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
    for (const part of ['some-org/game', 'PUBLIC', 'Sends as @test-user', 'Issue #12 (open)', 'Update the issue', `new ${hostile}`, `old ${hostile}`, `Links to ${hostile}.`, write.footnote, write.notes[0]!]) expect(text).toContain(part)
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
    send.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    expect(answers).toEqual(['confirm'])
  })

  it('Send stays off until main says its own gate is open, however long the page has waited', async () => {
    const { answers, named, settle } = await show(write, () => true, true)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(5000)
    const send = named('Send')
    // The page's own second is long up, and main has not said yes: a press would be refused with nothing to see.
    expect(send.getAttribute('aria-disabled')).toBe('true')
    send.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    expect(answers).toEqual([])
    settle()
    expect(send.getAttribute('aria-disabled')).toBe('false')
    expect(document.getElementById(send.getAttribute('aria-describedby')!)!.hidden).toBe(true)
    send.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toEqual(['confirm'])
  })

  it('main’s word does not turn Send on before the page’s own second is up', async () => {
    const { named, settle } = await show(write, () => true, true)
    window.dispatchEvent(new Event('focus'))
    settle()
    await vi.advanceTimersByTimeAsync(500)
    expect(named('Send').getAttribute('aria-disabled')).toBe('true')
    await vi.advanceTimersByTimeAsync(600)
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
  })

  it('losing focus takes main’s word away: it must be said again after the window is back in front', async () => {
    const { named, settle } = await show(write, () => true, true)
    window.dispatchEvent(new Event('focus'))
    settle()
    await vi.advanceTimersByTimeAsync(1100)
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
    window.dispatchEvent(new Event('blur'))
    expect(named('Send').getAttribute('aria-disabled')).toBe('true')
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(named('Send').getAttribute('aria-disabled')).toBe('true')
    settle()
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
  })

  it('Send turns on when main settled before the page listened and the page never saw a focus event', async () => {
    // The page is not focused when it loads, and no focus event comes after.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const { named } = await show(write, () => true, true, { value: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
  })

  it('a page that blurred and refocused after main settled asks main, and is not left waiting for a message that was already sent', async () => {
    const open = { value: true }
    const { named, settle } = await show(write, () => true, true, open)
    window.dispatchEvent(new Event('focus'))
    settle()
    await vi.advanceTimersByTimeAsync(1100)
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1100)
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
  })

  it('does not open on an early answer from main: its second is not up', async () => {
    const open = { value: false }
    const { named } = await show(write, () => true, true, open)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(named('Send').getAttribute('aria-disabled')).toBe('true')
  })

  it('goes back to waiting, with its reason, when main refuses the press; and works again a second later', async () => {
    let accepts = false
    const { answers, named } = await show(write, () => accepts)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1100)
    const send = named('Send')
    send.focus()
    await vi.advanceTimersByTimeAsync(1100) // focusing Send by keyboard starts the second again
    const focused = document.activeElement
    expect(send.getAttribute('aria-disabled')).toBe('false')
    send.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toEqual(['confirm'])
    // Main said no: the button is off again and its reason is on screen, not a ready-looking button that does nothing.
    expect(send.getAttribute('aria-disabled')).toBe('true')
    // ... and says so in words, seen and heard (a status line a screen reader announces), with the focus left where it was.
    const reason = document.getElementById(send.getAttribute('aria-describedby')!)!
    expect(reason.hidden).toBe(false)
    expect(reason.textContent).toBe('Wait a moment, then press Send again.')
    const notice = document.getElementById('send-notice')!
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toBe('Wait a moment, then press Send again.')
    expect(document.activeElement).toBe(focused)
    send.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    expect(answers).toEqual(['confirm'])
    accepts = true
    await vi.advanceTimersByTimeAsync(1100)
    expect(send.getAttribute('aria-disabled')).toBe('false')
    // Ready again: the words are gone and the default text is back for the next wait.
    expect(notice.textContent).toBe('')
    expect(reason.textContent).toBe('Send works a second after this window is in front.')
    send.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toEqual(['confirm', 'confirm'])
  })

  it('stays as it is when main takes the press', async () => {
    const { named } = await armed()
    named('Send').dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    await vi.advanceTimersByTimeAsync(1100)
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
  })

  const key = (target: Element, type: 'keydown' | 'keyup', k: string, repeat = false) => {
    const event = new KeyboardEvent(type, { key: k, repeat, bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    return event
  }
  const armed = async () => {
    const page = await show(write)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1100)
    return page
  }

  it('moving focus onto Send starts the second again', async () => {
    const { named } = await armed()
    named('Send').focus()
    expect(named('Send').getAttribute('aria-disabled')).toBe('true')
    await vi.advanceTimersByTimeAsync(1100)
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
  })

  it('focus from a mouse press does not restart it', async () => {
    const { named } = await armed()
    named('Send').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    named('Send').focus()
    expect(named('Send').getAttribute('aria-disabled')).toBe('false')
  })

  it.each(['Enter', ' '])('Send takes %j only when pressed and released on it after the delay', async (k) => {
    const { answers, named } = await armed()
    const send = named('Send')
    send.focus()
    expect(key(send, 'keydown', k).defaultPrevented).toBe(true)
    await vi.advanceTimersByTimeAsync(1100)
    key(send, 'keyup', k)
    expect(answers).toEqual([])
    key(send, 'keydown', k, true)
    key(send, 'keyup', k)
    expect(answers).toEqual([])
    key(send, 'keydown', k)
    expect(answers).toEqual([])
    key(send, 'keyup', k)
    expect(answers).toEqual(['confirm'])
  })

  it('a click made by a key, which carries no mouse count, does nothing', async () => {
    const { answers, named } = await armed()
    named('Send').click()
    expect(answers).toEqual([])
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

  describe('the GitHub mark (Octicons, MIT)', () => {
    const file = read('github-mark/mark-github-24.svg')
    const filePath = /<path d="([^"]+)"/.exec(file)![1]
    const grant = grantModel({
      accountId: 'a',
      login: 'test-user',
      repos: [
        { id: 1, fullName: 'some-org/game', visibility: 'internal', ownerType: 'Organization' },
        { id: 2, fullName: 'some-org/art', visibility: 'private', ownerType: 'Organization' },
      ],
    })

    it('ships with its licence and credits, and the file is the one that was given', () => {
      expect(createHash('sha256').update(fs.readFileSync('electron/confirm/github-mark/mark-github-24.svg')).digest('hex')).toBe('bce494189797623c34e39a41c2c38a132bdca23ce4e6ac06b70116ed7e91ce26')
      expect(read('github-mark/LICENSE')).toMatch(/^MIT License[\s\S]*GitHub Inc\./)
      expect(read('github-mark/CREDITS.md')).toContain('not affiliated with')
    })

    it('is drawn inline beside the repository name: the file’s own path, in the text colour, hidden from screen readers', async () => {
      await show(write)
      const marks = [...document.querySelectorAll('svg')]
      expect(marks).toHaveLength(1)
      const svg = marks[0]!
      expect(svg.getAttribute('aria-hidden')).toBe('true')
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
      expect(svg.parentElement?.tagName).toBe('H1')
      expect(svg.parentElement?.textContent).toBe('some-org/game')
      const path = svg.querySelector('path')!
      expect(path.getAttribute('d')).toBe(filePath)
      expect(path.getAttribute('fill')).toBe('currentColor')
      expect(svg.getAttribute('style')).toBeNull()
    })

    it('is beside each repository in the grant window', async () => {
      await show(grant)
      const rows = [...document.querySelectorAll('ul.repos li')]
      expect(rows).toHaveLength(2)
      for (const row of rows) {
        const svg = row.querySelector('svg')!
        expect(svg.getAttribute('aria-hidden')).toBe('true')
        expect(svg.querySelector('path')!.getAttribute('d')).toBe(filePath)
        expect(row.firstElementChild).toBe(svg)
      }
    })

    it('credits it in the window’s footer, and the window still says whose it is', async () => {
      await show(write)
      expect(document.getElementById('mark-credit')!.textContent).toBe('GitHub mark from Octicons, MIT, © GitHub Inc.; not affiliated with GitHub')
      expect(document.title).toBe('Confirm sending to GitHub')
      expect(document.querySelector('footer')!.contains(document.getElementById('mark-credit'))).toBe(true)
    })

    it('loads nothing: no image, no external file, and the same strict content policy', () => {
      const html = read('confirm.html')
      expect(html).toContain("default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'")
      expect(html).not.toMatch(/<img|<object|<embed|<use|xlink:href|https?:/i)
      expect(read('confirm.js')).not.toMatch(/url\(|fetch\(|XMLHttpRequest|new Image|createElement\('(img|link|object|embed)'\)/)
      expect(read('confirm.css')).not.toMatch(/url\(|@import/)
      expect(fs.readFileSync('src/prefs/skin-tokens.css', 'utf8')).not.toMatch(/url\(|@import/)
      expect(html).toContain('<link rel="stylesheet" href="skin-tokens.css">')
    })

    it('takes no room of its own beyond a fixed size, so nothing around it moves', () => {
      expect(read('confirm.css')).toMatch(/\.mark \{[^}]*width: 20px; height: 20px;[^}]*\}/)
    })
  })
})
