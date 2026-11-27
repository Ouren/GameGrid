import { describe, expect, it } from 'vitest'

import { createSaveQueue } from '@/prefs/saveQueue'

/** A save that finishes only when told to, and records what it sent. */
function slowSave() {
  let value = ''
  const sent: string[] = []
  const finish: ((ok: boolean) => void)[] = []
  const results: boolean[] = []
  const queue = createSaveQueue(
    () => {
      sent.push(value)
      return new Promise<boolean>((resolve) => finish.push(resolve))
    },
    (ok) => results.push(ok),
  )
  const change = (next: string) => {
    value = next
    queue.push()
  }
  const settle = async (ok = true) => {
    finish.shift()!(ok)
    await new Promise((r) => setTimeout(r, 0))
  }
  return { queue, change, settle, sent, results }
}

const state = async (p: Promise<void>) => {
  let done = false
  void p.then(() => (done = true))
  await new Promise((r) => setTimeout(r, 0))
  return done
}

describe('preference save queue', () => {
  it('sends one at a time and only the latest of what arrived meanwhile', async () => {
    const s = slowSave()
    s.change('light')
    s.change('system')
    s.change('dark')
    expect(s.sent).toEqual(['light'])
    await s.settle()
    expect(s.sent).toEqual(['light', 'dark'])
    await s.settle()
    expect(s.sent).toEqual(['light', 'dark'])
    expect(s.results).toEqual([true, true])
  })

  it('drain resolves only after the change still waiting has been saved', async () => {
    const s = slowSave()
    s.change('light')
    s.change('dark')
    const drained = s.queue.drain()
    expect(await state(drained)).toBe(false)
    await s.settle()
    expect(await state(drained)).toBe(false)
    await s.settle()
    expect(await state(drained)).toBe(true)
    expect(s.sent).toEqual(['light', 'dark'])
  })

  it('drain with nothing to send resolves at once and sends nothing', async () => {
    const s = slowSave()
    expect(await state(s.queue.drain())).toBe(true)
    expect(s.sent).toEqual([])
  })

  it('drain tries a failed last save once more, and resolves even if that fails too', async () => {
    const s = slowSave()
    s.change('dark')
    await s.settle(false)
    const drained = s.queue.drain()
    expect(s.sent).toEqual(['dark', 'dark'])
    await s.settle(false)
    expect(await state(drained)).toBe(true)
    expect(s.sent).toHaveLength(2)
  })
})
