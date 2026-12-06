import { describe, expect, it } from 'vitest'

import { migrations } from '@/migrations'
import { EXPECTED_MIGRATIONS } from '@/migrations/manifest'

describe('migration manifest parity', () => {
  it('EXPECTED_MIGRATIONS matches src/migrations/index.ts 1:1 in order', () => {
    expect(EXPECTED_MIGRATIONS).toEqual(migrations.map((m) => m.name))
  })
})
