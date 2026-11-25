/**
 * Read-only guard for tests that point GameGrid at the owner's real repositories.
 *
 * The owner's rule: DO NOT CHANGE FILES IN THESE REPOS. `snapshotTree` records every entry's path,
 * kind, size and mtime (the .git folder included, links not followed) using lstat only, and
 * `assertUnchanged` fails the test if anything was added, removed, resized or touched.
 *
 * Never run `git` commands against these repos from tests: even `git status` may rewrite
 * .git/index. Keep GameGrid's userData, cache and temp DB outside them.
 */
import fs from 'fs'
import path from 'path'

export type TreeSnapshot = Map<string, string>

export function snapshotTree(root: string, opts: { maxEntries?: number } = {}): TreeSnapshot {
  const max = opts.maxEntries ?? 2_000_000
  const out: TreeSnapshot = new Map()
  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      out.set(path.relative(root, dir) + '/', 'unreadable')
      return
    }
    for (const e of entries) {
      if (out.size >= max) throw new Error(`snapshotTree: more than ${max} entries under ${root}`)
      const p = path.join(dir, e.name)
      const rel = path.relative(root, p)
      const st = fs.lstatSync(p)
      if (st.isSymbolicLink()) out.set(rel, 'link')
      else if (st.isDirectory()) {
        out.set(rel + '/', 'dir')
        walk(p)
      } else out.set(rel, `file:${st.size}:${Math.round(st.mtimeMs)}`)
    }
  }
  walk(root)
  return out
}

/** Throws with the first differences if the tree changed since `before`. */
export function assertUnchanged(root: string, before: TreeSnapshot): void {
  const after = snapshotTree(root)
  const diffs: string[] = []
  for (const [k, v] of before) {
    const a = after.get(k)
    if (a === undefined) diffs.push(`removed: ${k}`)
    else if (a !== v) diffs.push(`changed: ${k} (${v} -> ${a})`)
  }
  for (const k of after.keys()) if (!before.has(k)) diffs.push(`added: ${k}`)
  if (diffs.length) {
    throw new Error(`READ-ONLY VIOLATION in ${root}: ${diffs.length} difference(s):\n  ${diffs.slice(0, 20).join('\n  ')}`)
  }
}

/** True when `inner` is the same as or inside `outer` (case-insensitive on Windows and macOS). */
export function isInside(inner: string, outer: string): boolean {
  const norm = (p: string) => {
    const r = path.resolve(p)
    return process.platform === 'linux' ? r : r.toLowerCase()
  }
  const rel = path.relative(norm(outer), norm(inner))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
