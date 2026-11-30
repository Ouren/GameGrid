/**
 * Branches and tags, read in one pass. isomorphic-git's resolveRef reads and parses packed-refs
 * again on every call, so a repo with very many refs costs the square of their number. Here
 * packed-refs is parsed once, and what is read is capped: an added folder is untrusted.
 */
import { createHash } from 'node:crypto'
import type { Hash } from 'node:crypto'

import type { PromiseFsClient } from 'isomorphic-git'

import { MAX_REFS } from './types'

/** A packed-refs bigger than this is refused (100k refs are about 7 MB). */
export const MAX_PACKED_REFS_BYTES = 32 * 1024 * 1024
/** Entries looked at under refs/heads or refs/tags (loose refs), each kind. */
const MAX_LOOSE_ENTRIES = 10_000
const MAX_NAME = 512
const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/

export interface ListedRef {
  name: string
  oid: string
  /** The commit an annotated tag points at: null when known to be none, undefined when unknown. */
  peeled?: string | null
}

export interface ListedRefs {
  branches: ListedRef[]
  tags: ListedRef[]
  /** How many names were found, before the cap. */
  total: { branches: number; tags: number }
  tooMany: boolean
  /** Of every packed branch and tag line, so a change past the cap is still noticed (and nothing else is). */
  packedHash: string
}

type Fs = PromiseFsClient['promises']

interface Kind {
  prefix: 'heads' | 'tags'
  /** name -> ref from packed-refs */
  packed: Map<string, ListedRef>
  /** name -> file of a loose ref, which wins over the packed one */
  loose: Map<string, string>
  cut: boolean
}

function parsePacked(text: string, heads: Kind, tags: Kind, hash: Hash): void {
  // With "fully-peeled", a tag with no ^ line after it is known to be lightweight.
  const fullyPeeled = /^# pack-refs with:.*\bfully-peeled\b/.test(text)
  let lastTag: ListedRef | null = null
  for (let start = 0; start < text.length; ) {
    let end = text.indexOf('\n', start)
    if (end < 0) end = text.length
    const line = text.slice(start, end).trimEnd()
    start = end + 1
    if (!line || line[0] === '#') continue
    if (line[0] === '^') {
      if (lastTag && OID.test(line.slice(1))) lastTag.peeled = line.slice(1)
      continue
    }
    lastTag = null
    const space = line.indexOf(' ')
    const oid = line.slice(0, space)
    const ref = line.slice(space + 1)
    const kind = ref.startsWith('refs/heads/') ? heads : ref.startsWith('refs/tags/') ? tags : null
    if (!kind || space < 0 || !OID.test(oid)) continue
    hash.update(line + '\n')
    const name = ref.slice(kind === heads ? 11 : 10)
    if (!name || name.length > MAX_NAME) continue
    const entry: ListedRef = { name, oid, ...(fullyPeeled && kind === tags ? { peeled: null } : {}) }
    kind.packed.set(name, entry)
    if (kind === tags) lastTag = entry
  }
}

async function findLoose(fs: Fs, gitdir: string, kind: Kind): Promise<void> {
  const root = `${gitdir}/refs/${kind.prefix}`
  const folders = ['']
  let seen = 0
  while (folders.length) {
    const folder = folders.pop() as string
    let names: string[]
    try {
      names = (await fs.readdir(folder ? `${root}/${folder}` : root)) as string[]
    } catch {
      continue
    }
    for (const entry of names.sort()) {
      if (++seen > MAX_LOOSE_ENTRIES) {
        kind.cut = true
        return
      }
      const name = folder ? `${folder}/${entry}` : entry
      if (name.length > MAX_NAME || name.endsWith('.lock')) continue
      try {
        if ((await fs.lstat(`${root}/${name}`)).isDirectory()) folders.push(name)
        else kind.loose.set(name, `${root}/${name}`)
      } catch {
        /* gone or unreadable */
      }
    }
  }
}

/** A ref file holds one short line; anything bigger is not read. */
async function readRefFile(fs: Fs, file: string): Promise<string> {
  if ((await fs.stat(file)).size > 1024) return ''
  return String(await fs.readFile(file, 'utf8')).trim()
}

/** The first MAX_REFS names in order, plus `keep` (the checked-out branch) whatever its place. */
async function take(fs: Fs, kind: Kind, keep: string | null): Promise<{ refs: ListedRef[]; total: number }> {
  const names = [...new Set([...kind.packed.keys(), ...kind.loose.keys()])].sort()
  const chosen = names.slice(0, MAX_REFS)
  if (keep !== null && names.length > MAX_REFS && !chosen.includes(keep) && (kind.packed.has(keep) || kind.loose.has(keep))) {
    chosen[chosen.length - 1] = keep
  }
  const refs: ListedRef[] = []
  for (const name of chosen) {
    const file = kind.loose.get(name)
    if (file === undefined) {
      refs.push(kind.packed.get(name) as ListedRef)
      continue
    }
    try {
      let text = await readRefFile(fs, file)
      // A symbolic ref to a branch is followed one step, never further.
      const target = /^ref: refs\/heads\/(.+)$/.exec(text)?.[1]
      if (target !== undefined) {
        const other = kind.loose.get(target)
        text = other !== undefined ? await readRefFile(fs, other) : (kind.packed.get(target)?.oid ?? '')
      }
      if (OID.test(text)) refs.push({ name, oid: text })
    } catch {
      /* a broken ref is skipped; the rest still reads */
    }
  }
  return { refs, total: names.length }
}

export async function listRefs(client: PromiseFsClient, gitdir: string, headBranch: string | null): Promise<ListedRefs> {
  const fs = client.promises
  const heads: Kind = { prefix: 'heads', packed: new Map(), loose: new Map(), cut: false }
  const tags: Kind = { prefix: 'tags', packed: new Map(), loose: new Map(), cut: false }
  const hash = createHash('sha1')
  let size: number | null = null
  try {
    size = (await fs.stat(`${gitdir}/packed-refs`)).size
  } catch {
    /* no packed refs */
  }
  if (size !== null) {
    if (size > MAX_PACKED_REFS_BYTES) throw new Error('packed-refs is too large')
    const text = String(await fs.readFile(`${gitdir}/packed-refs`, 'utf8'))
    parsePacked(text, heads, tags, hash)
  }
  await findLoose(fs, gitdir, heads)
  await findLoose(fs, gitdir, tags)
  // The checked-out branch is looked up by name too, in case the loose walk was cut before reaching it.
  if (headBranch !== null && !heads.loose.has(headBranch) && !headBranch.split('/').includes('..')) {
    const file = `${gitdir}/refs/heads/${headBranch}`
    try {
      if (!(await fs.lstat(file)).isDirectory()) heads.loose.set(headBranch, file)
    } catch {
      /* packed, or unborn */
    }
  }
  const b = await take(fs, heads, headBranch)
  const t = await take(fs, tags, null)
  return {
    branches: b.refs,
    tags: t.refs,
    total: { branches: b.total, tags: t.total },
    tooMany: b.total > MAX_REFS || t.total > MAX_REFS || heads.cut || tags.cut,
    packedHash: hash.digest('hex'),
  }
}
