/**
 * Ignore rules (docs/areas/file-io.md §9), gitignore syntax via the MIT `ignore` package.
 * Order, later rules win: built-in defaults, root .gamegridignore, the source's own patterns,
 * and (opt-in) the root .gitignore goes just before the source's patterns.
 * Reads go through the MountedRoot, so this file needs no fs access.
 */
import ignore from 'ignore'

import type { FileStat, FolderSource, MountedRoot, RelPath } from './types'

export const DEFAULT_IGNORE: readonly string[] = [
  // VCS and tools. '.git' (no slash) also covers the FILE a linked worktree or submodule has instead of a folder.
  '.git', '.git/', '.svn/', '.hg/', 'node_modules/', '.vs/', '.idea/', '.vscode/',
  // engine caches and build output. Only names that are (nearly) always build output: generic folder
  // names such as Obj, Library or Temp are NOT here, because people keep real models and textures in
  // folders called that (an OBJ folder of .obj files); add them to .gamegridignore if a project needs it.
  '.godot/', '.import/', 'Intermediate/', 'Saved/', 'DerivedDataCache/', 'Binaries/',
  // OS junk
  'Thumbs.db', 'desktop.ini', '.DS_Store', '._*', '$RECYCLE.BIN/', 'System Volume Information/',
  // temp and lock files
  '*.tmp', '*~', '~$*', '*.swp', '*.blend1', '*.blend@', '.~lock.*',
]

export type IgnoreMatcher = (rel: RelPath, kind: FileStat['kind']) => boolean

const MAX_RULES_BYTES = 256 * 1024

async function readRules(root: MountedRoot, rel: string): Promise<string> {
  try {
    const bytes = await root.readBytes(rel as RelPath, MAX_RULES_BYTES)
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return '' // missing, too big, unreadable or a link: no rules from it
  }
}

/** Builds a matcher from raw rule text. Bad lines are skipped, never fatal. */
export function buildIgnoreMatcher(ruleSets: readonly (readonly string[] | string)[], caseSensitive = true): IgnoreMatcher {
  const ig = ignore({ ignorecase: !caseSensitive, allowRelativePaths: false })
  for (const set of ruleSets) {
    const lines = typeof set === 'string' ? set.split(/\r?\n/) : set
    for (const line of lines) {
      try {
        ig.add(line)
      } catch {
        // an invalid pattern is skipped
      }
    }
  }
  return (rel, kind) => {
    if (rel === '') return false
    try {
      return ig.ignores(kind === 'dir' ? `${rel}/` : rel)
    } catch {
      return false
    }
  }
}

/** The matcher for one mounted root. Re-run it per scan: the rule files can change. */
export async function loadIgnoreMatcher(root: MountedRoot, source: FolderSource = root.source): Promise<IgnoreMatcher> {
  const sets: (readonly string[] | string)[] = [DEFAULT_IGNORE, await readRules(root, '.gamegridignore')]
  if (source.useGitignore) sets.push(await readRules(root, '.gitignore'))
  if (source.ignore?.length) sets.push(source.ignore)
  return buildIgnoreMatcher(sets, root.caseSensitive)
}
