import { describe, expect, it } from 'vitest'

import { analyzePending, BIG_FILE_BYTES } from '@/analysis/runner'
import type { Analyzer } from '@/analysis/types'

const MB = 1024 * 1024
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Minimal fake Payload: a files list, no metadata rows. Bookkeeping writes are no-ops. */
function setup(sizes: number[]) {
  const files = sizes.map((size, i) => ({ id: i + 1, name: `f${i}.bin`, ext: 'bin', class: 'asset', status: 'present', checksum: `c${i}`, size }))
  const payload = {
    find: async ({ collection }: { collection: string }) =>
      collection === 'files' ? { docs: files, hasNextPage: false } : { docs: [], hasNextPage: false },
    findByID: async ({ id }: { id: number }) => files.find((f) => f.id === id),
    create: async () => ({}),
    update: async () => ({}),
  }
  const live = { all: 0, big: 0, maxAll: 0, maxBig: 0 }
  const analyzer: Analyzer = {
    id: 'probe',
    version: 1,
    accepts: () => true,
    async analyze({ file }) {
      const big = (file.size ?? 0) > BIG_FILE_BYTES
      live.all++
      if (big) live.big++
      live.maxAll = Math.max(live.maxAll, live.all)
      live.maxBig = Math.max(live.maxBig, live.big)
      await sleep(30)
      live.all--
      if (big) live.big--
      throw new Error('probe done') // recorded as a failure; the fake payload ignores it
    },
  }
  const deps = { payload, access: {}, cache: {}, analyzers: [analyzer] } as never
  return { deps, live }
}

describe('analyzePending size-aware limit', () => {
  it('never overlaps big files, even with high concurrency', async () => {
    const { deps, live } = setup([100 * MB, 200 * MB, 300 * MB])
    const reports = await analyzePending(deps, { concurrency: 3 })
    expect(reports).toHaveLength(3)
    expect(live.maxBig).toBe(1)
  })

  it('still runs small files in parallel', async () => {
    const { deps, live } = setup([1 * MB, 2 * MB, 3 * MB, 4 * MB])
    await analyzePending(deps, { concurrency: 4 })
    expect(live.maxAll).toBe(4)
  })
})
