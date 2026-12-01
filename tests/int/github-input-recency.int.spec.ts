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
