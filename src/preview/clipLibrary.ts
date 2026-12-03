/**
 * Which other files hold animation for a model. Pure: it works on the name lists the glTF analyzer stored
 * (src/analysis/gltfRig.ts), so no file is read here. A clip file fits a model when the nodes its clips
 * animate are, by exact name, joints of the model's skin. Names are compared as written (trimmed, case
 * kept): the measured projects need nothing more, and a looser rule would match unrelated characters.
 */
import type { RigIndex } from '@/analysis/gltfRig'

export const MATCH = {
  /** Share of the clip file's animated nodes that are joints of the model: a suggestion. */
  suggestHit: 0.9,
  /** Share of the model's joints the clip file animates. */
  cover: 0.8,
  /** Fewest animated nodes: a 3-bone prop must not fit every model. */
  minAnimated: 4,
  /** Most candidates kept for one model. */
  maxCandidates: 500,
} as const

export interface RigFile {
  id: string
  /** Folder source and folder, so "the model's own folder" can be told. */
  sourceId: string
  folder: string
  name: string
  rig: RigIndex
}

export type MatchKind = 'exact' | 'suggested'

export interface ClipMatch {
  file: RigFile
  kind: MatchKind
  hit: number
  cover: number
  /** Exact, and in the model's own folder: used without asking. */
  sameFolder: boolean
}

const share = (part: number, whole: number): number => (whole === 0 ? 0 : part / whole)

/** How well the clip file's animated nodes fit the model's joints. null when it is not a candidate at all. */
export function score(model: RigIndex, clipFile: RigIndex): { hit: number; cover: number; kind: MatchKind } | null {
  if (clipFile.clips.length === 0 || clipFile.animated.length < MATCH.minAnimated) return null
  if (model.joints.length < MATCH.minAnimated) return null
  const joints = new Set(model.joints)
  const inModel = clipFile.animated.filter((n) => joints.has(n)).length
  const hit = share(inModel, clipFile.animated.length)
  const cover = share(inModel, model.joints.length)
  if (hit < MATCH.suggestHit || cover < MATCH.cover) return null
  return { hit, cover, kind: hit === 1 ? 'exact' : 'suggested' }
}

/** Clip files that fit `model`, best first: exact before suggested, then by cover, then by name. */
export function matchClips(model: RigFile, others: readonly RigFile[]): ClipMatch[] {
  const out: ClipMatch[] = []
  for (const file of others) {
    if (file.id === model.id) continue
    const s = score(model.rig, file.rig)
    if (!s) continue
    out.push({ file, ...s, sameFolder: file.sourceId === model.sourceId && file.folder === model.folder })
  }
  out.sort((a, b) => Number(b.kind === 'exact') - Number(a.kind === 'exact') || b.cover - a.cover || a.file.name.localeCompare(b.file.name))
  return out.slice(0, MATCH.maxCandidates)
}

/** What the user chose for one model and one clip file. */
export type LinkState = 'use' | 'reject'

/**
 * Whether a match plays. A choice wins; otherwise an exact match in the model's own folder plays when the
 * project allows it. Everything else waits as a suggestion.
 */
export function isUsed(m: ClipMatch, choice: LinkState | undefined, autoUse: boolean): boolean {
  if (choice) return choice === 'use'
  return autoUse && m.kind === 'exact' && m.sameFolder
}

/**
 * The name a clip file shows: its file name without extension and without a leading "_ANIM_"-style tag
 * only when every file offered for the model shares that tag, so the rule is the project's own naming
 * and not a special case. One clip in the file: the file name alone; several: "file: clip".
 */
export function commonTag(fileNames: readonly string[]): string {
  const stems = fileNames.map((n) => n.replace(/\.[^.]*$/, ''))
  if (stems.length < 2) return ''
  const m = /^(_?[A-Za-z]+_)/.exec(stems[0])
  if (!m) return ''
  return stems.every((s) => s.startsWith(m[1]) && s.length > m[1].length) ? m[1] : ''
}

export function clipFileLabel(fileName: string, tag: string, clipName: string, clipCount: number): string {
  const stem = fileName.replace(/\.[^.]*$/, '')
  const base = (tag && stem.startsWith(tag) ? stem.slice(tag.length) : stem).replace(/_/g, ' ').trim() || stem
  return clipCount > 1 ? `${base}: ${clipName}` : base
}
