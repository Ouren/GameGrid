import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { eachMetadataBatch } from '@/audits/util'
import { mergeInitialPrefs } from '@/prefs/constants'
import { parsePrefs } from '@/prefs/schema'

describe('prefs zero-Zod cleaners parity', () => {
  it('produces matching normalized values between mergeInitialPrefs and parsePrefs for malformed inputs', () => {
    const raw = {
      version: 1,
      appearance: { theme: 'neon', style: 'ut99', tournamentPalette: 'chrome' },
      density: 'huge',
      motion: 'turbo',
      currentProject: -5,
      units: { length: 'parsecs', fileSize: 'bits' },
      diagnostics: { debugLogging: 'yes' },
      taskForm: { moreOpen: 1 },
      columns: {
        ok: [100.123, 250.987],
        bad: [1],
        tooBig: [10, 999_999],
      },
      fileBrowser: {
        layout: 'carousel',
        thumbSize: 999,
        sortKey: 'random',
        sortDir: 'sideways',
        showTree: 'nope',
        showEngineFiles: 1,
        gmIdeFolders: 'yes',
        groupSpriteSets: null,
      },
      layout: {
        sidebar: { size: 99, collapsed: 'yes' },
        tree: { size: 1, collapsed: true },
      },
      audio: { volume: 5 },
      textPreview: {
        syntaxHighlighting: 'yes',
        theme: 'bogus',
        fontSize: 99,
        lineNumbers: 0,
        wordWrap: 'yes',
        tabSize: 3,
      },
    }

    const fast = mergeInitialPrefs(raw)
    const full = parsePrefs(raw)

    expect(fast.appearance).toEqual(full.appearance)
    expect(fast.density).toEqual(full.density)
    expect(fast.motion).toEqual(full.motion)
    expect(fast.currentProject).toEqual(full.currentProject)
    expect(fast.units).toEqual(full.units)
    expect(fast.diagnostics).toEqual(full.diagnostics)
    expect(fast.taskForm).toEqual(full.taskForm)
    expect(fast.columns).toEqual(full.columns)
    expect(fast.layout).toEqual(full.layout)
    expect(fast.audio).toEqual(full.audio)
    expect(fast.textPreview).toEqual(full.textPreview)
    expect(fast.fileBrowser).toEqual(full.fileBrowser)
  })
})

describe('eachMetadataBatch', () => {
  it('chunks files, applies optional analyzer filter, groups by fileRecordId, and respects AbortSignal', async () => {
    const calls: unknown[] = []
    const fakePayload = {
      async find(args: { where: unknown }) {
        calls.push(args.where)
        return {
          docs: [
            { fileRecordId: '1', analyzer: 'audio', data: { durationS: 2 } },
            { fileRecordId: '1', analyzer: 'audio', data: { durationS: 3 } },
            { fileRecordId: '2', analyzer: 'audio', data: { durationS: 4 } },
          ],
        }
      },
    } as unknown as Payload

    const ac = new AbortController()
    const seen: { ids: string[]; count1: number }[] = []
    for await (const { ids, byFile } of eachMetadataBatch(fakePayload, [{ id: 1 }, { id: 2 }, { id: 3 }], ac.signal, { analyzer: 'audio', chunkSize: 2 })) {
      seen.push({ ids, count1: byFile.get('1')?.length ?? 0 })
    }
    expect(seen).toEqual([
      { ids: ['1', '2'], count1: 2 },
      { ids: ['3'], count1: 2 },
    ])
    expect(calls).toHaveLength(2)
    expect(JSON.stringify(calls[0])).toContain('"analyzer":{"equals":"audio"}')

    const aborted = new AbortController()
    aborted.abort()
    await expect(async () => {
      for await (const _ of eachMetadataBatch(fakePayload, [{ id: 1 }], aborted.signal)) {
        // should abort before yielding
      }
    }).rejects.toThrow()
  })
})
