/** GG_SINGLE_WRITER=off turns off the protection against lost writes: never in production. */
import { describe, expect, it } from 'vitest'

import { singleWriterEnabled } from '@/lib/writerMode'

import { startupFailure } from '../../electron/startup'

describe('the single writer switch', () => {
  it('is on unless switched off', () => {
    for (const NODE_ENV of ['production', 'development', 'test', undefined]) {
      expect(singleWriterEnabled({ NODE_ENV }), String(NODE_ENV)).toBe(true)
      expect(singleWriterEnabled({ NODE_ENV, GG_SINGLE_WRITER: 'on' }), String(NODE_ENV)).toBe(true)
    }
  })

  it('refuses to be switched off in production, out loud', () => {
    expect(() => singleWriterEnabled({ NODE_ENV: 'production', GG_SINGLE_WRITER: 'off' })).toThrow(/GG_SINGLE_WRITER=off.*Remove it/)
  })

  it('can still be switched off in development and tests', () => {
    for (const NODE_ENV of ['development', 'test']) expect(singleWriterEnabled({ NODE_ENV, GG_SINGLE_WRITER: 'off' })).toBe(false)
  })
})

describe('what the user sees', () => {
  it('the startup error box names the switch and says to remove it', () => {
    let refused: unknown
    try {
      singleWriterEnabled({ NODE_ENV: 'production', GG_SINGLE_WRITER: 'off' })
    } catch (e) {
      refused = e
    }
    const box = startupFailure(refused, 'server.log')
    expect(box.title).toBe('GameGrid could not start')
    expect(box.message).toMatch(/GG_SINGLE_WRITER=off.*Remove it from the environment/s)
    expect(box.message).not.toMatch(/did not answer|server stopped/)
  })
})
