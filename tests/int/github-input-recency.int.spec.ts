/**
 * Whether the person just used the app (design revision 7, §5): a GitHub write window may only
 * follow real input in GameGrid's own window within the last two seconds.
 */
import { describe, expect, it } from 'vitest'

import { INPUT_RECENT_MS, createInputRecency } from '@/desktop/inputRecency'

function recency() {
  const clock = { t: 50_000 }
  return { clock, r: createInputRecency({ monotonic: () => clock.t }) }
}

describe('recent input', () => {
  it('is none before any input', () => {
    expect(recency().r.recent()).toBe(false)
  })

  it.each(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'gestureTap'])('counts a %s for two seconds', (type) => {
    const { clock, r } = recency()
    r.saw(type)
    clock.t += INPUT_RECENT_MS
    expect(r.recent()).toBe(true)
    clock.t += 1
    expect(r.recent()).toBe(false)
  })

  it.each(['mouseMove', 'mouseEnter', 'mouseLeave', 'mouseWheel', 'keyUp', 'char', 'gestureScrollUpdate', undefined])('does not count a %s: moving or scrolling asks for nothing', (type) => {
    const { r } = recency()
    r.saw(type)
    expect(r.recent()).toBe(false)
  })
})

describe('take: one use per real input event', () => {
  it('is false with no input, and false once the input is no longer recent', () => {
    const { clock, r } = recency()
    expect(r.take()).toBe(false)
    r.saw('mouseDown')
    clock.t += INPUT_RECENT_MS + 1
    expect(r.take()).toBe(false)
  })

  it('is true once for a click, then false until the next click or key', () => {
    const { r } = recency()
    r.saw('mouseDown')
    r.saw('mouseUp') // one click is two events, and still one take
    expect(r.take()).toBe(true)
    expect(r.take()).toBe(false)
    r.saw('keyDown')
    expect(r.take()).toBe(true)
    expect(r.take()).toBe(false)
  })

  it('moving the mouse does not make a new take', () => {
    const { r } = recency()
    r.saw('mouseDown')
    expect(r.take()).toBe(true)
    r.saw('mouseMove')
    expect(r.take()).toBe(false)
  })

  it('does not change what recent() says', () => {
    const { r } = recency()
    r.saw('mouseDown')
    r.take()
    expect(r.recent()).toBe(true)
  })
})
