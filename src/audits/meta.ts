/**
 * Pure audit metadata and process-local run state shared between the lightweight Overview summary
 * reader (`src/audits/list.ts`) and full audit runners (`src/audits/run.ts`). Zero runner, naming,
 * `node-ignore`, or `drizzle-orm` imports.
 */

export interface AuditMeta {
  id: string
  title: string
  question: string
  cheap: boolean
}

export const AUDIT_META: readonly AuditMeta[] = [
  { id: 'naming', title: 'Naming', question: "Which files break the project's naming schema?", cheap: true },
  {
    id: 'portability',
    title: 'Portability',
    question: 'What breaks on another operating system, a console or a case-sensitive file system?',
    cheap: true,
  },
  { id: 'duplicates', title: 'Duplicates', question: 'Which files are identical copies?', cheap: false },
  {
    id: 'large-files',
    title: 'Large files',
    question: 'What is over a size limit for its kind, and which folders use the most space?',
    cheap: true,
  },
  {
    id: 'budgets',
    title: 'Game budgets',
    question: 'Which assets exceed triangle, texture, VRAM, audio, or GameMaker texture-group budgets?',
    cheap: true,
  },
  {
    id: 'texture-hygiene',
    title: 'Texture & VRAM health',
    question: 'Which textures have non-power-of-two sizes, oversize dimensions, heavy VRAM, or Unity Read/Write enabled?',
    cheap: true,
  },
  {
    id: 'audio-hygiene',
    title: 'Audio hygiene',
    question: 'Which audio files are uncompressed long tracks, oversampled (> 48 kHz), high bit-depth (> 16-bit), clipping, or stereo short SFX?',
    cheap: true,
  },
  {
    id: 'mesh-hygiene',
    title: '3D mesh & rig health',
    question: 'Which 3D models have very high triangle counts, excessive material draw calls, heavy bone rigs, missing glTF textures, or uncompressed geometry?',
    cheap: true,
  },
  { id: 'missing-references', title: 'Missing references', question: 'Which files point to something that is missing?', cheap: false },
  {
    id: 'possibly-unused',
    title: 'Possibly unused',
    question: 'Which files have no indexed references? (Godot, Unity, GameMaker and Unreal folders are skipped because scripts are never read.)',
    cheap: false,
  },
  {
    id: 'stale-exports',
    title: 'Stale or unpublished exports',
    question: 'Which exported files are older than their authoring files?',
    cheap: true,
  },
  {
    id: 'scene-breakdown',
    title: 'Scene breakdown',
    question: 'Which scenes or prefabs reference outdated versions, stale exports, changed publishes, or rejected assets?',
    cheap: false,
  },
] as const

/** Everything about a run but its large parts, for `select`. */
export const RUN_META = {
  auditId: true,
  project: true,
  params: true,
  status: true,
  startedAt: true,
  finishedAt: true,
  counts: true,
  truncated: true,
  stale: true,
  error: true,
} as const

export class AuditError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'AuditError'
  }
}

export class AuditProjectNotFoundError extends Error {
  constructor() {
    super('no such project')
    this.name = 'ProjectNotFoundError'
  }
}

export const findAuditMeta = (id: string): AuditMeta | undefined => AUDIT_META.find((a) => a.id === id)

export const afterScanIdsFromMeta = (settings: unknown): string[] => {
  const list = (settings as { audits?: { afterScan?: unknown } } | null | undefined)?.audits?.afterScan
  return Array.isArray(list) ? AUDIT_META.filter((a) => a.cheap && list.includes(a.id)).map((a) => a.id) : []
}

const G = globalThis as unknown as { __ggAuditRuns?: Map<number, Promise<void>>; __ggAuditStarting?: Map<string, number> }

/** Runs this process is working on. A run marked unfinished that is not here died with an earlier one. */
export const liveAuditRuns = () => (G.__ggAuditRuns ??= new Map())

/** How many runs of each audit are being created right now. */
export const startingAudits = () => (G.__ggAuditStarting ??= new Map())
