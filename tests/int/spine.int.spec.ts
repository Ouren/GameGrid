import { describe, expect, it } from 'vitest'

import { spineAnalyzer } from '@/analysis/spine'
import type { FileDoc } from '@/analysis/types'
import { parseSpineBinaryHeader, parseSpineJson, sniffSpineJsonHeader } from '@/engine/spine/parse'
import { formatFactsBlock } from '@/model/facts'
import type { FileAccess } from '@/storage/fileAccess'

const enc = new TextEncoder()

function varintString(s: string): Uint8Array {
  const b = enc.encode(s)
  return new Uint8Array([b.length + 1, ...b])
}

describe('Spine parser, analyzer, and facts', () => {
  it('parses Spine JSON bones, slots, skins, constraints, and animations', async () => {
    const json = JSON.stringify({
      skeleton: { spine: '4.1.24', x: -50, y: 0, width: 100, height: 200, fps: 30 },
      bones: [
        { name: 'root' },
        { name: 'torso', parent: 'root', length: 60, y: 40, rotation: 90 },
        { name: 'arm', parent: 'torso', length: 40, x: 50, rotation: -30 },
      ],
      slots: [{ name: 'body', bone: 'torso' }],
      skins: [{ name: 'default' }, { name: 'armor' }],
      ik: [{ name: 'leg_ik' }],
      animations: {
        idle: {
          bones: {
            torso: {
              rotate: [
                { time: 0, value: 0 },
                { time: 0.5, value: 10 },
                { time: 1.0, value: 0 },
              ],
            },
          },
        },
      },
    })
    const bytes = enc.encode(json)
    expect(sniffSpineJsonHeader(bytes)).toBe(true)
    const parsed = parseSpineJson(bytes)
    expect(parsed).not.toBeNull()
    expect(parsed!.boneCount).toBe(3)
    expect(parsed!.ikConstraints).toBe(1)
    expect(parsed!.animationNames).toEqual(['idle'])
    expect(parsed!.animations[0]!.duration).toBe(1.0)

    const res = await spineAnalyzer.analyze({
      file: { id: 1, ext: 'json', size: bytes.length, relPath: 'rigs/hero.json', name: 'hero.json' } as unknown as FileDoc,
      access: {
        readBytes: async () => bytes,
        resolveSibling: async (_id: unknown, ref: string) => (ref === 'hero.atlas' ? { relPath: 'rigs/hero.atlas' } : null),
      } as unknown as FileAccess,
    })
    expect(res.notApplicable).toBeUndefined()
    expect(res.tags).toEqual(['spine', 'skeletal', 'animated'])
    expect(res.references).toEqual([{ kind: 'atlas', targetPath: 'rigs/hero.atlas' }])
    const facts = formatFactsBlock('spine', res.metadata)
    expect(facts?.testId).toBe('spine-facts')
    expect(facts?.list?.items).toEqual(['idle'])
  })

  it('returns notApplicable immediately for non-Spine JSON', async () => {
    const bytes = enc.encode('{"name": "config", "items": [1, 2, 3]}')
    expect(sniffSpineJsonHeader(bytes)).toBe(false)
    const res = await spineAnalyzer.analyze({
      file: { id: 2, ext: 'json', size: bytes.length, relPath: 'data/config.json', name: 'config.json' } as unknown as FileDoc,
      access: { readBytes: async () => bytes, resolveSibling: async () => null } as unknown as FileAccess,
    })
    expect(res.notApplicable).toBe(true)
  })

  it('parses Spine 4.x and 3.x binary .skel headers', () => {
    const ver4 = varintString('4.2.10')
    const b4 = new Uint8Array(8 + ver4.length + 16)
    b4.set([1, 2, 3, 4, 5, 6, 7, 8], 0)
    b4.set(ver4, 8)
    const dv4 = new DataView(b4.buffer)
    dv4.setFloat32(8 + ver4.length, -10, false)
    dv4.setFloat32(12 + ver4.length, 0, false)
    dv4.setFloat32(16 + ver4.length, 80, false)
    dv4.setFloat32(20 + ver4.length, 160, false)
    const p4 = parseSpineBinaryHeader(b4)
    expect(p4?.binary).toBe(true)
    expect(p4?.version).toBe('4.2.10')
    expect(p4?.width).toBe(80)
    expect(p4?.height).toBe(160)

    const hash3 = varintString('abc123==')
    const ver3 = varintString('3.8.99')
    const b3 = new Uint8Array(hash3.length + ver3.length + 16)
    b3.set(hash3, 0)
    b3.set(ver3, hash3.length)
    const p3 = parseSpineBinaryHeader(b3)
    expect(p3?.version).toBe('3.8.99')
  })

  it('uses openRead head range for >4 KiB JSON files instead of throwing FileTooLargeError', async () => {
    const big = enc.encode(JSON.stringify({ padding: 'x'.repeat(8192) }))
    const res = await spineAnalyzer.analyze({
      file: { id: 3, ext: 'json', size: big.length, relPath: 'data/big.json', name: 'big.json' } as unknown as FileDoc,
      access: {
        openRead: async () => {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(big.subarray(0, 4096))
              controller.close()
            },
          })
          return stream
        },
        readBytes: async (_id: unknown, maxBytes: number) => {
          if (big.length > maxBytes) throw new Error('FileTooLargeError')
          return big
        },
        resolveSibling: async () => null,
      } as unknown as FileAccess,
    })
    expect(res.notApplicable).toBe(true)
  })
})
