import { describe, expect, it } from 'vitest'

import { noteAge } from '@/components/app/noteTime'

const now = Date.parse('2026-12-02T12:00:00.000Z')
const ago = (ms: number) => new Date(now - ms).toISOString()

describe('how old a comment is, in words', () => {
  it('says just now, minutes, hours, yesterday and days', () => {
    expect(noteAge(ago(10_000), now)).toBe('just now')
    expect(noteAge(ago(60_000), now)).toBe('1 minute ago')
    expect(noteAge(ago(5 * 60_000), now)).toBe('5 minutes ago')
    expect(noteAge(ago(3 * 3_600_000), now)).toBe('3 hours ago')
    expect(noteAge(ago(26 * 3_600_000), now)).toBe('yesterday')
    expect(noteAge(ago(3 * 86_400_000), now)).toBe('3 days ago')
  })
  it('gives the date after a week, and a clock that ran ahead reads as just now', () => {
    expect(noteAge(ago(10 * 86_400_000), now)).toBe(new Date(now - 10 * 86_400_000).toLocaleDateString())
    expect(noteAge(new Date(now + 60_000).toISOString(), now)).toBe('just now')
    expect(noteAge('not a date', now)).toBe('not a date')
  })
})

describe('edited', () => {
  it('is not said of a comment saved in the same moment it was posted', async () => {
    const { wasEdited } = await import('@/components/app/noteTime')
    expect(wasEdited('2026-12-02T12:00:00.000Z', '2026-12-02T12:00:00.400Z')).toBe(false)
    expect(wasEdited('2026-12-02T12:00:00.000Z', '2026-12-02T12:10:00.000Z')).toBe(true)
  })
})
