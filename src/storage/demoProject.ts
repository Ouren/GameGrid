/**
 * Thin disk writer for the 1-click built-in demo project (`Starforge Arena`).
 * All `node:fs` access lives strictly inside `src/storage/`; synthetic file content and
 * relative paths come from the pure `src/model/demoManifest.ts` module.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildDemoEntries } from '@/model/demoManifest'

import { APP_DATA_MESSAGE, rootHoldsAppData } from './appData'
import { resolveUserDataDir } from './userDataFiles'

export const DEMO_FOLDER_NAME = 'GameGrid-Demo'

export interface DemoProjectOptions {
  /** Explicit target directory override (tests or custom setups). */
  demoDir?: string
  /** Override for userData directory resolution. */
  userDataDir?: string
}

export interface MaterializedDemoProject {
  dir: string
  files: string[]
  totalBytes: number
}

/**
 * Resolves the demo project directory, guaranteeing it is never inside
 * `GG_USER_DATA_DIR`, `GG_CACHE_DIR`, or `GG_LOG_DIR`.
 */
export async function resolveDemoProjectDir(opts?: DemoProjectOptions): Promise<string> {
  const explicit = (opts?.demoDir ?? process.env.GG_DEMO_DIR ?? '').trim()
  let candidate: string
  if (explicit) {
    candidate = path.resolve(explicit)
  } else {
    const userDataDir = resolveUserDataDir(opts?.userDataDir)
    if (userDataDir) {
      const parent = path.dirname(userDataDir)
      candidate = parent === userDataDir ? path.join(os.tmpdir(), 'gamegrid-demo') : path.join(parent, DEMO_FOLDER_NAME)
    } else {
      candidate = path.join(os.tmpdir(), 'gamegrid-demo')
    }
  }

  if (await rootHoldsAppData(candidate)) {
    throw new Error(`${APP_DATA_MESSAGE} (demo directory: ${candidate})`)
  }
  return candidate
}

/**
 * Deterministically writes the synthetic Godot 4 demo project manifest to disk.
 * Existing files with identical bytes are left untouched to preserve mtimes.
 */
export async function materializeDemoProject(opts?: DemoProjectOptions): Promise<MaterializedDemoProject> {
  const dir = await resolveDemoProjectDir(opts)
  await fs.promises.mkdir(dir, { recursive: true })
  const entries = buildDemoEntries()
  const files: string[] = []
  let totalBytes = 0

  for (const [rel, data] of entries) {
    const abs = path.join(dir, ...rel.split('/'))
    await fs.promises.mkdir(path.dirname(abs), { recursive: true })
    let needsWrite = true
    try {
      const existing = await fs.promises.readFile(abs)
      if (existing.equals(data)) needsWrite = false
    } catch {
      needsWrite = true
    }
    if (needsWrite) {
      await fs.promises.writeFile(abs, data)
    }
    files.push(rel)
    totalBytes += data.length
  }

  return { dir, files, totalBytes }
}
