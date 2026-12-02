/**
 * The Send click's arm (src/desktop/githubWrites.ts arm(), disarm() and the arrival check in write()).
 * Main only opens a confirmation window if the person gave the app real input within the last 2 s when the
 * request arrives; the server's own work between the click and that arrival (the page's save, then reads
 * of GitHub) can outlast it. The click now arms main first (window.gamegrid.armGithubSend), and the next
 * write() within 30 s counts as started by that click. This uses the real input clock
 * (src/desktop/inputRecency.ts) and a controllable monotonic clock: the server's slow phase is time that
 * passes between the click and write(). Mock GitHub only.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { createInputRecency } from '@/desktop/inputRecency'
import { ARM_MS, MAX_CANCELS_IN_A_ROW } from '@/desktop/githubWrites'

import { createWriteGithub, createWriteHarness, ID, type WriteHarness } from '../helpers/githubWriteMock'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

const create = (h: WriteHarness) => h.req('issue.create', { title: 'T', body: '', labels: [], assignees: [] })
const no = (reason: string) => ({ kind: 'not_sent', reason })

async function ready() {
  const h: WriteHarness = createWriteHarness(createWriteGithub(), { writer: { sleep: async () => undefined } })
  made.push(h)
  const clock = { t: 10_000 }
  const input = createInputRecency({ monotonic: () => clock.t })
  // The same writer, with the real input clock instead of a yes/no stub.
  const writer = h.makeWriter({ inputRecently: input.recent, takeInput: input.take, monotonic: () => clock.t })
  input.saw('mouseDown') // the grant window needs a click too
  await h.setup(writer)
  clock.t += 5000 // and then the test's own click starts from a quiet app
  /** A real click: the mouse goes down and up. */
  const click = () => {
    input.saw('mouseDown')
    input.saw('mouseUp')
  }
  return { h, writer, clock, input, click }
}

describe('a click that armed main, then the server works, then main is asked', () => {
  it('opens the window for a request within 2 s of the click, armed or not', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    clock.t += 1900
    expect((await writer.write(create(h))).kind).toBe('sent')
  })

  it('still opens the window when the server took 3 s between the click and the request', async () => {
    const { h, writer, clock, click } = await ready()
    click() // the click on Send
    expect(writer.arm()).toEqual({ ok: true }) // first thing in the click, before the page's save
    clock.t += 3000 // the page's save, then the server's reads of GitHub
    expect((await writer.write(create(h))).kind).toBe('sent')
  })

  it('without the arm, the same 3 s is "no-input": today’s 2 s check, unchanged', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('no-input'))
    expect(h.ui.writes).toHaveLength(0)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('slow reads of GitHub inside main, after the request arrived, are fine', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    let slow = true
    h.gh.intercepts.push(() => {
      if (slow) clock.t += 3000
      slow = false
      return undefined
    })
    expect((await writer.write(create(h))).kind).toBe('sent')
  })
})

describe('what arms, and what does not', () => {
  it('needs a real click or key: nothing happened, nothing is armed', async () => {
    const { h, writer, clock } = await ready()
    expect(writer.arm()).toEqual({ ok: false, reason: 'no-input' })
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('no-input'))
  })

  it('one click cannot arm twice', async () => {
    const { writer, click } = await ready()
    click()
    expect(writer.arm()).toEqual({ ok: true })
    expect(writer.arm()).toEqual({ ok: false, reason: 'no-input' })
  })

  it('another click arms again, and a key does too', async () => {
    const { writer, click, input } = await ready()
    click()
    expect(writer.arm()).toEqual({ ok: true })
    click()
    expect(writer.arm()).toEqual({ ok: true })
    input.saw('keyDown')
    expect(writer.arm()).toEqual({ ok: true })
  })

  it('is refused while a confirmation is open, as busy', async () => {
    const { h, writer, click } = await ready()
    h.ui.state.click = 'wait'
    click()
    const first = writer.write(create(h))
    await new Promise((r) => setTimeout(r, 20))
    click()
    expect(writer.arm()).toEqual({ ok: false, reason: 'busy' })
    h.ui.open.at(-1)!.click('cancel')
    await first
  })

  it('is refused during the cooldown after three Cancels, with when it ends', async () => {
    const { h, writer, click, clock } = await ready()
    h.ui.state.click = 'cancel'
    for (let i = 0; i < MAX_CANCELS_IN_A_ROW; i++) {
      click()
      expect(await writer.write(create(h))).toEqual(no('cancelled'))
    }
    click()
    const answer = writer.arm()
    expect(answer).toMatchObject({ ok: false, reason: 'cooling-down' })
    expect(Date.parse((answer as { retryAt: string }).retryAt)).toBeGreaterThan(0)
    // And a write that arrives then says so, instead of "busy".
    click()
    expect(await writer.write(create(h))).toMatchObject({ kind: 'not_sent', reason: 'cooling-down', retryAt: expect.any(String) })
    clock.t += 60_001
    click()
    expect(writer.arm()).toEqual({ ok: true })
  })
})

describe('the arm is one slot, spent by the next write()', () => {
  it('lapses after 30 s', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    writer.arm()
    clock.t += ARM_MS + 1
    expect(await writer.write(create(h))).toEqual(no('no-input'))
  })

  it('is used once: the next write needs another click', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    writer.arm()
    clock.t += 3000
    expect((await writer.write(create(h))).kind).toBe('sent')
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('no-input'))
  })

  it('is spent even when the request is refused', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    writer.arm()
    expect(await writer.write({ nonsense: true } as never)).toEqual(no('invalid'))
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('no-input'))
  })

  it('is never used by a grant, and a grant does not spend it', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    writer.arm()
    clock.t += 3000
    expect(await writer.requestGrant(ID, [77])).toEqual({ granted: false })
    expect((await writer.write(create(h))).kind).toBe('sent')
  })
})

describe('the arm is cleared', () => {
  it('when the page is left or the window closed (disarm)', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    writer.arm()
    writer.disarm()
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('no-input'))
  })

  it('when a grant is revoked', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    writer.arm()
    await writer.revoke(ID, 77)
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('no-input'))
  })

  it('on sign-out', async () => {
    const { h, writer, clock, click } = await ready()
    click()
    writer.arm()
    await h.broker.signOut(ID)
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('no-input'))
  })
})

describe('three different causes, three reasons', () => {
  it('no recent input, the Cancel cooldown and a window already open', async () => {
    const { h, writer, clock, click } = await ready()
    expect(await writer.write(create(h))).toEqual(no('no-input'))
    h.ui.state.click = 'cancel'
    for (let i = 0; i < MAX_CANCELS_IN_A_ROW; i++) {
      click()
      expect(await writer.write(create(h))).toEqual(no('cancelled'))
    }
    click()
    expect(await writer.write(create(h))).toMatchObject(no('cooling-down'))
    clock.t += 60_001
    h.ui.state.click = 'wait'
    click()
    const first = writer.write(create(h))
    await new Promise((r) => setTimeout(r, 20))
    click()
    expect(await writer.write(create(h))).toEqual(no('busy'))
    h.ui.open.at(-1)!.click('cancel')
    await first
  })
})
