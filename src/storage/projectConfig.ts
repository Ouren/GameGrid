/**
 * Reads the naming schema a team has committed at a source root, `.gamegrid/naming.json`
 * (docs/contracts/naming-and-audits.md §4). Read-only: GameGrid never writes it. It takes no path
 * argument: only that one fixed file, at most 256 KiB, and never through a link.
 *
 * This returns parsed JSON only. Whether it is a valid schema is decided by src/naming.
 * Error messages are fixed text: never a path, an OS message or a piece of the file.
 */
import type { MountedRoot, RelPath } from './types'

export const REPO_NAMING_DIR = '.gamegrid'
export const REPO_NAMING_PATH = '.gamegrid/naming.json'
export const REPO_BUDGETS_PATH = '.gamegrid/budgets.json'
export const MAX_REPO_CONFIG_BYTES = 256 * 1024

export type RepoConfig = { status: 'absent' } | { status: 'ok'; json: unknown } | { status: 'invalid'; error: string }

async function readRepoConfigFile(root: MountedRoot, relPath: string): Promise<RepoConfig> {
  const invalid = (error: string): RepoConfig => ({ status: 'invalid', error: `${relPath} ${error}` })
  try {
    const dir = await root.stat(REPO_NAMING_DIR as RelPath)
    if (!dir) return { status: 'absent' }
    if (dir.kind === 'link') return invalid('is not read: .gamegrid is a link, and links are not followed')
    if (dir.kind !== 'dir') return { status: 'absent' }
    const file = await root.stat(relPath as RelPath)
    if (!file) return { status: 'absent' }
    if (file.kind === 'link') return invalid('is a link, and links are not followed')
    if (file.kind !== 'file') return invalid('is not a file')
    if (file.size > MAX_REPO_CONFIG_BYTES) return invalid('is larger than 256 KiB')
    // readBytes enforces the cap again and refuses anything that resolves outside the root.
    const bytes = await root.readBytes(relPath as RelPath, MAX_REPO_CONFIG_BYTES)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return invalid('is not UTF-8 text')
    }
    try {
      return { status: 'ok', json: JSON.parse(text.replace(/^\ufeff/, '')) }
    } catch {
      return invalid('is not valid JSON')
    }
  } catch {
    return invalid('could not be read')
  }
}

export async function readRepoNaming(root: MountedRoot): Promise<RepoConfig> {
  return readRepoConfigFile(root, REPO_NAMING_PATH)
}

/** Reads `.gamegrid/budgets.json` (read-only, max 256 KiB, never following symlinks). */
export async function readRepoBudgets(root: MountedRoot): Promise<RepoConfig> {
  return readRepoConfigFile(root, REPO_BUDGETS_PATH)
}
