// @vitest-environment jsdom
/**
 * "My tools" direct DCC & engine launcher tests:
 * - `electron/toolsStore.ts`: extension allowlist filtering (`isOpenable`), `{file}` argv substitution without shell,
 *   validation boundaries, `detectInstalledTools` multi-OS probe, and atomic `tools.json` persistence.
 * - `ToolsSettings`: browser-mode notice + desktop-mode list/detect/add interactions.
 */
import { MantineProvider } from '@mantine/core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
  buildLaunchArgs,
  detectInstalledTools,
  matchingToolsForExt,
  normalizeExtensions,
  readTools,
  validateToolInput,
  writeTools,
  type ExternalTool,
} from '../../electron/toolsStore'
import { ToolsSettings } from '@/components/app/ToolsSettings'

describe('electron toolsStore', () => {
  it('filters extensions strictly through isOpenable and blocks code, scripts, and executables', () => {
    const clean = normalizeExtensions(['.BLEND', 'glb', 'FBX', 'js', 'ts', 'py', 'gd', 'cs', 'sh', 'exe', 'bat', 'svg', 'glb'])
    expect(clean).toEqual(['blend', 'glb', 'fbx'])
    expect(normalizeExtensions('.png, .aseprite; .kra .vbs .cmd')).toEqual(['png', 'aseprite', 'kra'])
  })

  it('builds safe argv arrays for {file} substitution or appends filePath when absent', () => {
    expect(buildLaunchArgs(['--open', '{file}', '--readonly'], 'D:\\Art Folder\\hero.blend')).toEqual([
      '--open',
      'D:\\Art Folder\\hero.blend',
      '--readonly',
    ])
    expect(buildLaunchArgs(['--editor'], '/tmp/scene.tscn')).toEqual(['--editor', '/tmp/scene.tscn'])
    expect(buildLaunchArgs([], '/tmp/sprite.png')).toEqual(['/tmp/sprite.png'])
  })

  it('validates inputs, rejects relative/dangerous paths, and matches enabled tools by extension', () => {
    expect(validateToolInput({ name: 'Bad', execPath: 'blender.exe', extensions: ['blend'] })).toBeNull()
    expect(validateToolInput({ name: 'ScriptOnly', execPath: 'C:\\Tools\\app.exe', extensions: ['py', 'exe'] })).toBeNull()

    const ok = validateToolInput({
      name: 'Blender 4.3',
      execPath: 'C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe',
      extensions: ['.blend', 'glb', 'py'],
      argsTemplate: ['{file}'],
    })
    expect(ok).not.toBeNull()
    expect(ok!.extensions).toEqual(['blend', 'glb'])

    const disabled: ExternalTool = { ...ok!, id: 'blender-off', enabled: false }
    expect(matchingToolsForExt([ok!, disabled], '.GLB').map((t) => t.id)).toEqual([ok!.id])
    expect(matchingToolsForExt([ok!], 'py')).toEqual([])
  })

  it('detects installed tools cleanly across platforms and persists tools.json safely', () => {
    const found = detectInstalledTools(
      (p) => p.endsWith('blender.exe') || p.endsWith('Aseprite.exe'),
      'win32',
      { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
    )
    expect(found.map((t) => t.name)).toEqual(['Blender', 'Aseprite'])
    expect(found[0]!.extensions).toContain('blend')

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-tools-'))
    try {
      expect(readTools(dir)).toEqual([])
      const saved = writeTools(dir, [
        { name: 'Krita', execPath: 'C:\\Program Files\\Krita (x64)\\bin\\krita.exe', extensions: ['kra', 'png', 'js'], enabled: true },
        { name: 'InvalidRelative', execPath: 'krita.exe', extensions: ['png'] },
      ])
      expect(saved).toHaveLength(1)
      expect(saved[0]!.extensions).toEqual(['kra', 'png'])
      expect(readTools(dir)).toEqual(saved)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('ToolsSettings UI component', () => {
  beforeAll(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.matchMedia = ((media: string) => ({
      matches: false,
      media,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    delete window.gamegrid
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    delete window.gamegrid
  })

  it('shows a calm note in browser mode when desktop bridge is absent', async () => {
    await act(async () => {
      root.render(React.createElement(MantineProvider, null, React.createElement(ToolsSettings)))
    })
    expect(host.querySelector('[data-testid="tools-browser-note"]')?.textContent).toContain('desktop app')
  })

  it('lists, detects, and adds detected tools in desktop mode', async () => {
    const stored: ExternalTool[] = []
    window.gamegrid = {
      pickFolder: async () => null,
      listTools: async () => stored.slice(),
      saveTools: async (next) => {
        stored.splice(0, stored.length, ...next)
        return { ok: true, tools: stored.slice() }
      },
      detectTools: async () => [
        { name: 'Blender', execPath: 'C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe', argsTemplate: ['{file}'], extensions: ['blend', 'glb'], enabled: true },
      ],
    }

    await act(async () => {
      root.render(React.createElement(MantineProvider, null, React.createElement(ToolsSettings)))
    })
    await act(async () => {
      await Promise.resolve()
    })

    const detectBtn = host.querySelector<HTMLButtonElement>('[data-testid="tools-detect"]')!
    expect(detectBtn).not.toBeNull()
    await act(async () => {
      detectBtn.click()
      await Promise.resolve()
    })

    const addBtn = host.querySelector<HTMLButtonElement>('[data-testid="tools-add-detected"]')!
    expect(addBtn?.textContent).toContain('Blender')
    await act(async () => {
      addBtn.click()
      await Promise.resolve()
    })
    expect(stored).toHaveLength(1)
    expect(host.querySelector('[data-testid="tools-list"]')?.textContent).toContain('Blender')
  })
})
