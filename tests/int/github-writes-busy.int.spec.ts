/**
 * Why a Send that the person just clicked can be answered "busy" (src/desktop/githubWrites.ts, the
 * arrival check in write()). Main only opens a confirmation window if the person gave the app real input
 * within the last 2 s *when the request arrives*. The server does work between the click and that
 * arrival (the page's own save of the draft, then reads of GitHub for a linked Send), and nothing
 * bounds it. This uses the real input clock (src/desktop/inputRecency.ts) and a controllable monotonic
 * clock; the server's slow phase is time that passes between the click and write(). Mock GitHub only.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { createInputRecency, INPUT_RECENT_MS } from '@/desktop/inputRecency'
import { MAX_CANCELS_IN_A_ROW } from '@/desktop/githubWrites'

import { createWriteGithub, createWriteHarness, type WriteHarness } from '../helpers/githubWriteMock'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

const create = (h: WriteHarness) => h.req('issue.create', { title: 'T', body: '', labels: [], assignees: [] })

async function ready() {
  const h: WriteHarness = createWriteHarness(createWriteGithub(), { writer: { sleep: async () => undefined } })
  made.push(h)
  const clock = { t: 10_000 }
  const input = createInputRecency({ monotonic: () => clock.t })
  // The same writer, with the real input clock instead of a yes/no stub.
  const writer = h.makeWriter({ inputRecently: input.recent, monotonic: () => clock.t })
  input.saw('mouseDown') // the grant window needs a click too
  await h.setup(writer)
  clock.t += 5000 // and then the test's own click starts from a quiet app
  return { h, writer, clock, input }
}
const no = (reason: string) => ({ kind: 'not_sent', reason })

describe('a click, then the server works, then main is asked', () => {
  it('opens the window when the request arrives within 2 s of the click', async () => {
    const { h, writer, clock, input } = await ready()
    input.saw('mouseDown')
    clock.t += INPUT_RECENT_MS - 100
    expect((await writer.write(create(h))).kind).toBe('sent')
  })

  // THE RELEASE BLOCKER. Flip this to a plain `it` when the fix lands: the click is the person's real input,
  // however long the server's own work (the draft's save, the reads of GitHub) takes before it asks main.
  it.fails('still opens the window when the server took 3 s between the click and the request', async () => {
    const { h, writer, clock, input } = await ready()
    input.saw('mouseDown') // the click on Send
    clock.t += 3000 // the page's save, then the server's reads of GitHub
    expect((await writer.write(create(h))).kind).toBe('sent')
  })

  it('today answers busy for that, with the same reason as an open window', async () => {
    const { h, writer, clock, input } = await ready()
    input.saw('mouseDown')
    clock.t += 3000
    expect(await writer.write(create(h))).toEqual(no('busy'))
    expect(h.ui.writes).toHaveLength(0)
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('time main spends itself does not count: only the wait before the request arrives', () => {
  it('slow reads of GitHub inside main, after the request arrived, are fine', async () => {
    const { h, writer, clock, input } = await ready()
    input.saw('mouseDown')
    // The first read main makes takes 3 s of (monotonic) time.
    let slow = true
    h.gh.intercepts.push(() => {
      if (slow) clock.t += 3000
      slow = false
      return undefined
    })
    expect((await writer.write(create(h))).kind).toBe('sent')
  })
})

describe('three different causes, one reason', () => {
  it('no recent input, the Cancel cooldown and a window already open all answer busy', async () => {
    const { h, writer, clock, input } = await ready()
    // 1. no recent input
    expect(await writer.write(create(h))).toEqual(no('busy'))
    // 2. the cooldown after three Cancels in a row
    h.ui.state.click = 'cancel'
    for (let i = 0; i < MAX_CANCELS_IN_A_ROW; i++) {
      input.saw('mouseDown')
      expect(await writer.write(create(h))).toEqual(no('cancelled'))
    }
    input.saw('mouseDown')
    expect(await writer.write(create(h))).toEqual(no('busy'))
    // 3. a window already open
    clock.t += 60_001
    h.ui.state.click = 'wait'
    input.saw('mouseDown')
    const first = writer.write(create(h))
    await new Promise((r) => setTimeout(r, 20))
    input.saw('mouseDown')
    expect(await writer.write(create(h))).toEqual(no('busy'))
    h.ui.open.at(-1)!.click('cancel')
    await first
  })
})
