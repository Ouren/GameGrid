import { createRequire } from 'module'
import { describe, expect, it } from 'vitest'

// The vendored MIT drop-in for promise-limit that @libsql/client loads (via npm overrides).
// Resolve it the way @libsql/client does, from inside that package.
const req = createRequire(createRequire(import.meta.url).resolve('@libsql/client'))
const limitFactory = req('promise-limit') as (n?: number) => {
  <T>(fn: () => Promise<T>): Promise<T>
  map<T, U>(items: T[], mapper: (v: T) => Promise<U>): Promise<U[]>
  readonly queue: number
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('promise-limit drop-in', () => {
  it('is the vendored GameGrid copy', () => {
    const pkg = req('promise-limit/package.json')
    expect(pkg.version).toMatch(/gamegrid/)
    expect(pkg.license).toBe('MIT')
  })

  it('never runs more than the limit at once, in call order', async () => {
    const limit = limitFactory(2)
    let active = 0
    let peak = 0
    const order: number[] = []
    const jobs = [1, 2, 3, 4, 5].map((n) =>
      limit(async () => {
        active++
        peak = Math.max(peak, active)
        order.push(n)
        await tick(10)
        active--
        return n * 10
      }),
    )
    expect(limit.queue).toBe(3)
    expect(await Promise.all(jobs)).toEqual([10, 20, 30, 40, 50])
    expect(peak).toBe(2)
    expect(order).toEqual([1, 2, 3, 4, 5])
    expect(limit.queue).toBe(0)
  })

  it('passes rejections through and keeps going', async () => {
    const limit = limitFactory(1)
    const bad = limit(() => Promise.reject(new Error('boom')))
    const good = limit(async () => 'ok')
    await expect(bad).rejects.toThrow('boom')
    await expect(good).resolves.toBe('ok')
  })

  it('treats 0 as no limit, and a throwing fn as a rejection', async () => {
    const limit = limitFactory(0)
    let active = 0
    let peak = 0
    await Promise.all(
      [1, 2, 3].map(() =>
        limit(async () => {
          active++
          peak = Math.max(peak, active)
          await tick(5)
          active--
        }),
      ),
    )
    expect(peak).toBe(3)
    await expect(
      limit(() => {
        throw new Error('sync')
      }),
    ).rejects.toThrow('sync')
  })

  it('map stops starting new calls after the first rejection', async () => {
    const limit = limitFactory(1)
    const seen: number[] = []
    await expect(
      limit.map([1, 2, 3], async (n) => {
        seen.push(n)
        if (n === 1) throw new Error('first')
        return n
      }),
    ).rejects.toThrow('first')
    expect(seen).toEqual([1])
  })
})
