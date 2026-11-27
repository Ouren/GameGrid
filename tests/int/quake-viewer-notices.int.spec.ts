/** The sentences under the .map viewer (src/components/preview/quake/viewerNotices.ts). */
import { describe, expect, it } from 'vitest'

import { VIEWER_NOTICES } from '@/components/preview/quake/viewerNotices'

describe('the viewer’s notices', () => {
  it.each(['partial-time', 'partial-work', 'partial-vertices'] as const)('%s agrees in number with the brushes left out', (kind) => {
    expect(VIEWER_NOTICES[kind](1)).toMatch(/so 1 brush is not drawn\.$/)
    expect(VIEWER_NOTICES[kind](2)).toMatch(/so 2 brushes are not drawn\.$/)
  })

  it('agrees in number with the point entities that have no marker', () => {
    expect(VIEWER_NOTICES['markers-truncated'](1)).toBe('Too many point entities: 1 has no marker.')
    expect(VIEWER_NOTICES['markers-truncated'](1200)).toBe('Too many point entities: 1200 have no marker.')
  })
})
