import { describe, expect, it } from 'vitest'

import { clipOptionLabel, formatSeconds, pickClip, readChoice, saveChoice } from '@/components/preview/clipChoice'

function fakeStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  }
}

describe('clip choice', () => {
  it('keeps the clip, loop and speed per file', () => {
    const s = fakeStorage()
    saveChoice('a.glb', { clip: 'Run', loop: false, speed: 0.5 }, s)
    expect(readChoice('a.glb', s)).toEqual({ clip: 'Run', loop: false, speed: 0.5 })
    expect(readChoice('b.glb', s)).toBeNull()
  })

  it('falls back safely on bad data', () => {
    const s = fakeStorage()
    s.setItem('gg-clip:a', '{not json')
    expect(readChoice('a', s)).toBeNull()
    s.setItem('gg-clip:a', JSON.stringify({ clip: 'x'.repeat(500) }))
    expect(readChoice('a', s)).toBeNull()
    s.setItem('gg-clip:a', JSON.stringify({ clip: 'Idle', speed: 7 }))
    expect(readChoice('a', s)).toEqual({ clip: 'Idle', loop: true, speed: 1 })
    expect(readChoice('a', null)).toBeNull()
  })

  it('picks the remembered clip by name, else the first', () => {
    expect(pickClip(['A', 'B', 'C'], { clip: 'C', loop: true, speed: 1 })).toBe(2)
    expect(pickClip(['A', 'B'], { clip: 'gone', loop: true, speed: 1 })).toBe(0)
    expect(pickClip(['A'], null)).toBe(0)
  })

  it('labels clips with name, length and static note', () => {
    expect(formatSeconds(1.234)).toBe('1.23 s')
    expect(formatSeconds(Number.NaN)).toBe('0.00 s')
    expect(clipOptionLabel('Walk', 0, 2, false)).toBe('Walk · 2.00 s')
    expect(clipOptionLabel('', 1, 0.5, true)).toBe('Clip 2 · 0.50 s · static pose')
  })
})
