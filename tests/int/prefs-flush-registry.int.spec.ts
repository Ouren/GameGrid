import { describe, expect, it, vi } from 'vitest'

import { createDeferredSave } from '@/components/preview/quake/deferredSave'
import { registerFlush, runFlushHooks } from '@/prefs/flushRegistry'

describe('the flush registry of delayed preference writers', () => {
  it('runs every registered hook, and none that was taken out', () => {
    const first = vi.fn()
    const second = vi.fn()
    const removeFirst = registerFlush(first)
    const removeSecond = registerFlush(second)
    runFlushHooks()
    removeFirst()
    runFlushHooks()
    removeSecond()
    runFlushHooks()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('goes on after a hook that throws, and names only the kind of error', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const later = vi.fn()
    const remove = [
      registerFlush(() => {
        throw new TypeError('C:/somewhere/private')
      }),
      registerFlush(later),
    ]
    expect(() => runFlushHooks()).not.toThrow()
    expect(later).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls.flat().join(' ')).toContain('TypeError')
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private')
    for (const r of remove) r()
    warn.mockRestore()
  })

  it('saves a deferred value at once, and only once, as the fly speed registers it', () => {
    vi.useFakeTimers()
    const saved: number[] = []
    const saver = createDeferredSave<number>((value) => saved.push(value), 1000)
    const remove = registerFlush(saver.flush)
    saver.later(2)
    saver.later(3)
    runFlushHooks()
    expect(saved).toEqual([3])
    // Neither the timer nor a second flush saves it again.
    vi.advanceTimersByTime(5000)
    runFlushHooks()
    expect(saved).toEqual([3])
    remove()
    vi.useRealTimers()
  })
})
