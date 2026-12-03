import { describe, expect, it } from 'vitest'

import { JobQueue } from '@/jobs'
import { enqueueAnalysis, enqueueRetire } from '@/jobs/analysis'

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))

describe('retire jobs', () => {
  it('a retire is not merged into an analysis of the same file that is running', async () => {
    const queue = new JobQueue()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const seen: string[] = []
    // A fake payload: the file record is gone, so runAnalysis returns without touching anything else.
    const payload = {
      findByID: async () => {
        seen.push('find')
        await gate
        throw new Error('no such record')
      },
    }
    const deps = { payload, access: {}, cache: {}, analyzers: [] } as never
    const analysis = enqueueAnalysis(deps, 7, { queue, priority: 2 })
    await tick()
    const retire = enqueueRetire(deps, 7, { queue, priority: 2 })
    expect(retire.id).not.toBe(analysis.id)
    release()
    await Promise.all([analysis.promise, retire.promise])
    expect(seen).toEqual(['find', 'find']) // both ran
    queue.dispose()
  })
})
