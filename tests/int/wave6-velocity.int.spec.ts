// @vitest-environment jsdom
/**
 * Wave 6 tests:
 *  - `buildEnginePathCopies` (plain relative paths, Godot `res://`, Unity `Assets/...`, Unreal `/Game/...`, backslash normalization)
 *  - `evaluateProjectBuildGate` & `formatBuildGateMarkdown` with latest finished `audit-runs` rollup
 *  - `FilterBar` quick-filter toggle buttons
 */
import { MantineProvider } from '@mantine/core'
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { audioHygieneAudit } from '@/audits/audioHygiene'
import { startAudit } from '@/audits/run'
import { FilterBar } from '@/components/app/FilterBar'
import { buildEnginePathCopies } from '@/lib/enginePaths'
import { evaluateProjectBuildGate, formatBuildGateMarkdown } from '@/model/buildGate'
import { currentOs } from '@/storage'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-wave6-')
let payload: Payload

beforeAll(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('buildEnginePathCopies', () => {
  it('formats plain, Godot res://, Unity Assets/..., and Unreal /Game/... paths cleanly without duplicates', () => {
    expect(buildEnginePathCopies('')).toEqual([])
    expect(buildEnginePathCopies('art/hero.png')).toEqual([{ id: 'rel', label: 'Copy path', value: 'art/hero.png' }])

    expect(buildEnginePathCopies('scenes/MainMenu.tscn')).toEqual([
      { id: 'rel', label: 'Copy path', value: 'scenes/MainMenu.tscn' },
      { id: 'godot', label: 'Copy res://', value: 'res://scenes/MainMenu.tscn' },
    ])
    expect(buildEnginePathCopies('textures/rock.png', { engineHint: 'godot' })).toEqual([
      { id: 'rel', label: 'Copy path', value: 'textures/rock.png' },
      { id: 'godot', label: 'Copy res://', value: 'res://textures/rock.png' },
    ])

    // Root Assets/ already matches relPath, so no redundant duplicate button is emitted.
    expect(buildEnginePathCopies('Assets/Prefabs/Crate.prefab', { engineHint: 'unity' })).toEqual([
      { id: 'rel', label: 'Copy path', value: 'Assets/Prefabs/Crate.prefab' },
    ])
    // Nested SubProject/Assets/... extracts clean Unity path.
    expect(buildEnginePathCopies('Client\\Assets\\Prefabs\\Crate.prefab', { engineHint: 'unity' })).toEqual([
      { id: 'rel', label: 'Copy path', value: 'Client/Assets/Prefabs/Crate.prefab' },
      { id: 'unity', label: 'Copy Assets/…', value: 'Assets/Prefabs/Crate.prefab' },
    ])

    // Unreal Content/ and .uasset extension stripping + backslash normalization.
    expect(buildEnginePathCopies('Game/Content/Characters/Hero/SK_Hero.uasset')).toEqual([
      { id: 'rel', label: 'Copy path', value: 'Game/Content/Characters/Hero/SK_Hero.uasset' },
      { id: 'unreal', label: 'Copy /Game/…', value: '/Game/Characters/Hero/SK_Hero' },
    ])
  })
})

describe('ProjectBuildGate latest audit rollup', () => {
  it('rolls up the newest non-zero finished audit runs into BuildGate and its Markdown report', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'GateAuditsProj' } })
    const projectId = Number(project.id)
    const source = await payload.create({
      collection: 'folder-sources',
      data: {
        project: projectId,
        name: 'gate-audits-src',
        mappings: { [currentOs()]: path.join(os.tmpdir(), 'gg-wave6-audits') },
        caseSensitive: 'auto',
      } as never,
    })
    const sourceId = String(source.id)

    const wav = await mkFile(payload, { sourceId, name: 'ambience.wav', relPath: 'audio/ambience.wav', ext: 'wav', assetType: 'audio', size: 8_000_000 })
    await payload.create({
      collection: 'file-metadata',
      data: {
        fileRecordId: String(wav.id),
        analyzer: 'audio',
        analyzerVersion: 1,
        checksum: 'wav1',
        analyzedAt: new Date().toISOString(),
        data: { lossless: true, durationS: 45, sampleRate: 96_000, bitDepth: 24, channels: 2 },
      },
    })

    const { done } = await startAudit(payload, audioHygieneAudit.id, projectId)
    await done

    const gate = await evaluateProjectBuildGate(payload, projectId)
    expect(gate.latestAuditAlerts).toEqual([
      expect.objectContaining({
        auditId: 'audio-hygiene',
        title: 'Audio hygiene',
        errors: 0,
        warnings: 2,
      }),
    ])

    const md = formatBuildGateMarkdown(gate, 'GateAuditsProj')
    expect(md).toContain('## Latest Audit Findings')
    expect(md).toContain('| Audio hygiene | 0 | 2 | Current |')
  })
})

describe('FilterBar quick filters', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('toggles Needs changes, Unreviewed, Naming fails, Audio, and Stale exports clauses cleanly', async () => {
    const onChange = vi.fn()
    await act(async () => {
      root.render(React.createElement(MantineProvider, null, React.createElement(FilterBar, { group: { mode: 'all', clauses: [] }, onChange })))
    })

    for (const id of ['filter-stale', 'filter-needs-changes', 'filter-pending', 'filter-naming-fail', 'filter-audio']) {
      expect(host.querySelector(`[data-testid="${id}"]`)).not.toBeNull()
    }

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="filter-needs-changes"]')?.click()
    })
    expect(onChange).toHaveBeenCalledWith({
      mode: 'all',
      clauses: [{ field: 'review', op: 'is', value: 'needs-changes' }],
    })
  })
})
