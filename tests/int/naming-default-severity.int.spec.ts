/** Owner decision (2026-11-26): a failing name is a warning unless a rule says otherwise. */
import { describe, expect, it } from 'vitest'

import { blankDraft } from '@/components/app/namingDraft'
import { parseNamingSchema } from '@/naming/schema'

describe('naming failures are warnings by default', () => {
  it('a rule without a severity is a warning', () => {
    const parsed = parseNamingSchema({ schema: 1, rules: [{ id: 'textures', pattern: 'T_{asset:pascal}' }] })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.schema.rules[0]!.severity).toBe('warning')
  })

  it('a new rule in the editor starts as a warning', () => {
    expect(blankDraft([]).severity).toBe('warning')
  })

  it('a rule may still choose error or info', () => {
    for (const severity of ['error', 'info'] as const) {
      const parsed = parseNamingSchema({ schema: 1, rules: [{ id: 'r', pattern: 'T_{asset:pascal}', severity }] })
      expect(parsed.ok && parsed.schema.rules[0]!.severity).toBe(severity)
    }
  })
})
