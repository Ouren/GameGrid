import { afterEach, describe, expect, it } from 'vitest'

import { analysisKindFor, SMALL_FILE_BYTES } from '@/jobs/analysis'
import { closeWorkers, offloadFbxScan, resetJobQueue, getJobQueue } from '@/jobs'
import { BIG_FILE_BYTES } from '@/analysis/runner'
import { scanFbx } from '@/engine/fbx'

afterEach(async () => {
  delete process.env.GG_WORKER_DIR
  await closeWorkers()
  resetJobQueue()
})

describe('analysis lanes', () => {
  it('sends big files to the one-at-a-time slot and small ones to the wide lane', () => {
    expect(analysisKindFor(BIG_FILE_BYTES + 1)).toBe('analysis-big')
    expect(analysisKindFor(BIG_FILE_BYTES)).toBe('analysis')
    expect(analysisKindFor(SMALL_FILE_BYTES)).toBe('analysis-small')
    expect(analysisKindFor(undefined)).toBe('analysis-small')
  })
})

describe('offloadFbxScan', () => {
  it('falls back to scanning in-thread when no worker folder is configured, with the same error', async () => {
    const junk = new Uint8Array([1, 2, 3, 4])
    const direct = (() => {
      try {
        scanFbx(junk)
        return 'no error'
      } catch (e) {
        return (e as Error).name
      }
    })()
    await expect(offloadFbxScan(junk)).rejects.toMatchObject({ name: direct })
  })

  it('a missing worker script fails the job without taking the process down', async () => {
    process.env.GG_WORKER_DIR = '/definitely/not/here'
    await expect(offloadFbxScan(new Uint8Array(32))).rejects.toThrow()
  })
})

describe('shared queue', () => {
  it('is one queue per process until reset', () => {
    const a = getJobQueue()
    expect(getJobQueue()).toBe(a)
    resetJobQueue()
    expect(getJobQueue()).not.toBe(a)
  })
})
