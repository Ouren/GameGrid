/**
 * One task, one issue (docs/integrations/github-hybrid-tasks.md): a linked task has one set of fields,
 * edited locally at any time, and synced by state. For each synced field the link keeps `base`: the
 * field as both sides held it the last time they agreed, in each side's own terms (a key). Then:
 *
 *  - only the tracker changed it: the task takes the tracker's value;
 *  - only the task changed it: it is unsent, listed for Send;
 *  - both changed it: the same value now counts as agreement; otherwise it is a conflict, and the
 *    person chooses (resolveField).
 *
 * Fields the tracker has no built-in place for (priority, start and due dates, effort, the asset's
 * name, the version's name and its review) live in the tracker's own custom fields (GitHub Issue
 * Fields), found by a configurable name. A field the tracker doesn't define, or whose values weren't
 * read, stays local and is marked.
 *
 * Art Review goes one way: it is the task's version's review status, sent with the task's own Send. What
 * the tracker holds comes back only as the issue's value: it never changes a version's review.
 *
 * Nothing here talks to a tracker: the engine passes the mirror row it read, and Send (writes.ts) works
 * out the changes. Tracker-neutral: a mirror row has the same shape for any tracker. Server only.
 */
import { createHash } from 'node:crypto'

import type { Payload, PayloadRequest } from 'payload'

import { nameKeyOf } from '../../collections/TaskCollections'
import type { NoteDoc } from '../../model/noteBody'
import { TASK_LIMITS } from '../constants'
import { mirrorBodyDoc } from '../markdownBody'
import { docToMarkdown, normaliseMarkdown } from '../markdownOut'
import type { IssueFieldDef } from '../providers/types'
import { taskTitleFromRemote } from '../remoteText'
import { idOf, idsOf } from '../validate'
import { entryIn, type MilestoneEntry } from './milestoneEntries'
import { ONE_WAY_FIELDS } from './screenTypes'
import { hidesCharacters } from '../../github/invisibleText'
import { FIELD_TEXT_MAX } from '../../github/writeOps'

type Doc = Record<string, unknown> & { id: number }

const repoIdOf = (conn: Record<string, unknown>, repo: unknown): number | undefined =>
  (Array.isArray(conn.repos) ? (conn.repos as { fullName: string; repoId: number }[]) : []).find((r) => r.fullName.toLowerCase() === String(repo ?? '').toLowerCase())?.repoId

/** The fields a link keeps in step, in the order the page lists them. */
export const SYNC_FIELDS = ['title', 'description', 'status', 'assignees', 'labels', 'milestone', 'priority', 'startDate', 'dueDate', 'effort', 'asset', 'version', 'artReview'] as const
export type SyncField = (typeof SYNC_FIELDS)[number]

/** The task fields kept in the tracker's custom fields, and the custom field each is found by, by default. */
export const CUSTOM_FIELDS = { priority: 'Priority', startDate: 'Start date', dueDate: 'Due date', effort: 'Effort', asset: 'Asset', version: 'Version', artReview: 'Art Review' } as const
export type CustomField = keyof typeof CUSTOM_FIELDS
/** The types each can be on the tracker, the first named as what it needs. Effort is free text here, so text or a number does too. */
const FIELD_TYPES: Record<CustomField, readonly IssueFieldDef['type'][]> = {
  priority: ['single_select'],
  startDate: ['date'],
  dueDate: ['date'],
  effort: ['single_select', 'text', 'number'],
  asset: ['text'],
  version: ['text'],
  artReview: ['single_select'],
}
/** Fields the tracker never changes here (screenTypes ONE_WAY_FIELDS). */
export const ONE_WAY: ReadonlySet<SyncField> = ONE_WAY_FIELDS as ReadonlySet<SyncField>
/** A version's review status as the Art Review field's options name it (matched without case). */
export const REVIEW_OPTION: Record<string, string> = { pending: 'Pending', 'needs-changes': 'Needs changes', approved: 'Approved' }
/** A version's name as the Version field holds it: "<asset> v<number>". */
export const versionName = (assetName: string, number: unknown) => `${assetName} v${String(number)}`
/** A field of the mapped name with a type GameGrid can't use. */
export interface WrongType {
  name: string
  is: IssueFieldDef['type']
  needs: IssueFieldDef['type']
}
export const isCustom = (f: string): f is CustomField => f in CUSTOM_FIELDS

/** The last agreement, per field, in each side's terms. */
export interface SyncBase {
  v: 2
  local: Partial<Record<SyncField, string>>
  remote: Partial<Record<SyncField, string>>
  /**
   * Not stored: a link from before (read mode) kept the values the sync last wrote onto the task
   * (`{ title, description, status, assignees }`), or nothing. Until each field has its own entry, the
   * old rule holds for those four: the tracker wins unless the task changed since.
   */
  legacy?: { from: Record<string, unknown> | null }
  /** The tracker's built-in status was read for this link before: its first-read rule is over. */
  step?: true
}

export type FieldState = 'same' | 'unsent' | 'conflict' | 'local-only'
/** Why a field can't be kept in step, or can't be sent. */
export type FieldNote = 'no-status' | 'no-field' | 'fields-not-read' | 'wrong-type' | 'not-read' | 'no-option' | 'only-here'

/** A key that no value has: makes a side count as changed, so a first difference is never lost silently. */
const UNSEEN = '\u0000unseen'

const fold = (s: string) => s.trim().toLowerCase()
const listKey = (xs: string[]) => JSON.stringify([...new Set(xs.map(fold))].sort())
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32)
const bodyKey = (markdown: string) => `md:${hash(normaliseMarkdown(markdown))}`
/** The key as it was made before normaliseMarkdown dropped meaningless trailing spaces: a stored base may hold it. */
const oldBodyKey = (markdown: string) => `md:${hash(markdown.replace(/\r\n?/g, '\n').replace(/^[ \t]+$/gm, '').replace(/\n+$/, ''))}`
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

export function baseOf(link: Record<string, unknown> | undefined): SyncBase {
  const b = link?.base as Partial<SyncBase> | null | undefined
  if (b && b.v === 2 && b.local && b.remote) return { v: 2, local: { ...b.local }, remote: { ...b.remote }, ...(b.step ? { step: true as const } : {}) }
  return { v: 2, local: {}, remote: {}, legacy: { from: b && typeof b === 'object' ? (b as Record<string, unknown>) : null } }
}

const LEGACY: ReadonlySet<SyncField> = new Set(['title', 'description', 'status', 'assignees'])

/** Has the task changed this field since a read-mode sync last wrote it? */
function changedSinceLegacy(f: SyncField, task: Doc, from: Record<string, unknown>): boolean {
  switch (f) {
    case 'title':
      return String(task.title ?? '') !== String(from.title ?? '')
    case 'description':
      return JSON.stringify(task.description ?? null) !== JSON.stringify(from.description ?? null)
    case 'status':
      return closedStatus(task.status) !== closedStatus(from.status)
    case 'assignees':
      return JSON.stringify(idsOf(task.assignees).sort((a, b) => a - b)) !== JSON.stringify(idsOf(from.assignees).sort((a, b) => a - b))
    default:
      return true
  }
}

/** What a task's fields mean on the tracker's side. */
export interface SyncContext {
  /** Profile id → the tracker login it is matched to. */
  loginOf: Map<number, string>
  /** Folded login → the profile matched to it (that still exists). */
  profileOf: Map<string, number>
  /** Profile id → name, for the page. */
  profileName: Map<number, string>
  /** The task's labels: id → name. */
  labelNames: Map<number, string>
  /** The task's milestone title, or null. */
  milestoneTitle: string | null
  /** The task's milestone's entry in a repository (owner/name) of the connection, when the tracker has it there. */
  milestoneIn: (repo: unknown) => MilestoneEntry | undefined
  /** The connection these belong to. */
  conn: Record<string, unknown>
  /** The task's asset's name, or null. */
  assetName: string | null
  /** The task's version as "<asset> v<n>", or null. */
  versionName: string | null
  /** The task's version's review status (pending, needs-changes, approved), or null. */
  reviewStatus: string | null
  /** Each custom task field's definition on the tracker, or undefined when it has none. */
  defs: Partial<Record<CustomField, IssueFieldDef>>
  /** The fields of a mapped name whose type GameGrid can't use: as if absent, and said so. */
  wrong: Partial<Record<CustomField, WrongType>>
  /** Whether the tracker's definitions were ever read: without that, an absent one says nothing. */
  defsRead: boolean
}

/**
 * The tracker's definition for each custom field, by its configurable name, as last read: only one of a
 * type the field can use (of two with the name, that one). Any other is in `wrong`.
 */
export function fieldDefsOf(conn: Record<string, unknown>): Pick<SyncContext, 'defs' | 'wrong'> {
  const cfg = (conn.issueFields && typeof conn.issueFields === 'object' ? conn.issueFields : {}) as { names?: Partial<Record<CustomField, string>>; defs?: IssueFieldDef[] }
  const defs = Array.isArray(cfg.defs) ? cfg.defs : []
  const out: Pick<SyncContext, 'defs' | 'wrong'> = { defs: {}, wrong: {} }
  for (const key of Object.keys(CUSTOM_FIELDS) as CustomField[]) {
    const name = cfg.names?.[key] ?? CUSTOM_FIELDS[key]
    const named = defs.filter((d) => fold(d.name) === fold(name))
    const def = named.find((d) => FIELD_TYPES[key].includes(d.type))
    if (def) out.defs[key] = def
    else if (named[0]) out.wrong[key] = { name: named[0].name, is: named[0].type, needs: FIELD_TYPES[key][0]! }
  }
  return out
}

/**
 * Which custom fields the tracker lacks, for Settings: `read` false when its definitions were never read (then
 * nothing can be said); `missing`, no field of that name; `wrong`, one of that name but of a type GameGrid can't use.
 */
export function issueFieldsStatus(conn: Record<string, unknown>): { read: boolean; missing: CustomField[]; wrong: (WrongType & { field: CustomField })[] } {
  const read = Array.isArray((conn.issueFields as { defs?: unknown } | null | undefined)?.defs)
  const { defs, wrong } = fieldDefsOf(conn)
  const keys = Object.keys(CUSTOM_FIELDS) as CustomField[]
  return {
    read,
    missing: read ? keys.filter((k) => !defs[k] && !wrong[k]) : [],
    wrong: keys.flatMap((k) => (wrong[k] ? [{ field: k, ...wrong[k]! }] : [])),
  }
}

export interface SyncContextInputs {
  conn: Record<string, unknown>
  /** Existing non-deleted profile id -> name (covering both task assignees and conn.loginMap entries). */
  profileName: Map<number, string>
  /** The task's labels: id -> name. */
  labelNames: Map<number, string>
  milestone: { title: string; remote?: unknown } | null
  assetName: string | null
  version: { number: unknown; reviewStatus: unknown; assetName: string | null } | null
}

/** Pure SyncContext constructor from pre-loaded SQL join data (used by batched list hydration). */
export function buildSyncContextFromData(input: SyncContextInputs): SyncContext {
  const { conn, profileName, labelNames, milestone, assetName, version } = input
  const map = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
  const loginOf = new Map<number, string>()
  const profileOf = new Map<string, number>()
  for (const e of map) {
    if (!profileName.has(Number(e.profile))) continue
    loginOf.set(Number(e.profile), String(e.login))
    profileOf.set(fold(String(e.login)), Number(e.profile))
  }
  return {
    loginOf,
    profileOf,
    profileName,
    labelNames,
    milestoneTitle: milestone ? String(milestone.title) : null,
    conn,
    milestoneIn: (repo) => entryIn(milestone ? (milestone as unknown as Doc) : undefined, conn.id as number, repoIdOf(conn, repo)),
    assetName,
    versionName: version && version.assetName ? versionName(version.assetName, version.number) : null,
    reviewStatus: version ? String(version.reviewStatus ?? 'pending') : null,
    ...fieldDefsOf(conn),
    defsRead: Array.isArray((conn.issueFields as { defs?: unknown } | null | undefined)?.defs),
  }
}

export async function contextFor(payload: Payload, req: PayloadRequest | undefined, conn: Record<string, unknown>, task: Doc): Promise<SyncContext> {
  const map = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
  const ids = [...new Set([...map.map((e) => Number(e.profile)), ...idsOf(task.assignees)].filter((n) => Number.isInteger(n) && n > 0))]
  const profiles = ids.length ? ((await payload.find({ collection: 'profiles', where: { and: [{ id: { in: ids } }, { deletedAt: { exists: false } }] }, limit: 0, depth: 0, req } as never)).docs as unknown as Doc[]) : []
  const profileName = new Map(profiles.map((p) => [p.id, String(p.name ?? '')]))
  const loginOf = new Map<number, string>()
  const profileOf = new Map<string, number>()
  for (const e of map) {
    if (!profileName.has(Number(e.profile))) continue
    loginOf.set(Number(e.profile), String(e.login))
    profileOf.set(fold(String(e.login)), Number(e.profile))
  }
  const labelIds = idsOf(task.labels)
  const labels = labelIds.length ? ((await payload.find({ collection: 'task-labels', where: { id: { in: labelIds } }, limit: 0, depth: 0, req } as never)).docs as unknown as Doc[]) : []
  const byId = async (collection: string, id: number | null | undefined) =>
    id ? ((await payload.find({ collection: collection as never, where: { id: { equals: id } }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined) : undefined
  const milestone = await byId('milestones', idOf(task.milestone))
  const asset = await byId('assets', idOf(task.asset))
  const version = await byId('versions', idOf(task.version))
  const versionAsset = version ? (idOf(version.asset) === asset?.id ? asset : await byId('assets', idOf(version.asset))) : undefined
  return {
    loginOf,
    profileOf,
    profileName,
    labelNames: new Map(labels.map((l) => [l.id, String(l.name)])),
    milestoneTitle: milestone ? String(milestone.title) : null,
    conn,
    milestoneIn: (repo) => entryIn(milestone, conn.id as number, repoIdOf(conn, repo)),
    assetName: asset ? String(asset.name) : null,
    versionName: version && versionAsset ? versionName(String(versionAsset.name), version.number) : null,
    reviewStatus: version ? String(version.reviewStatus ?? 'pending') : null,
    ...fieldDefsOf(conn),
    defsRead: Array.isArray((conn.issueFields as { defs?: unknown } | null | undefined)?.defs),
  }
}

// ---- status: open or closed, its reason, and the stage of open work -----------------------------------

const closedStatus = (s: unknown) => (s === 'done' ? 'completed' : s === 'cancelled' ? 'not_planned' : null)
/** A task's open steps, as the tracker's built-in status names them. Blocked is In progress with the label below. */
const STEP_NAMES = { backlog: 'Backlog', todo: 'Todo', 'in-progress': 'In progress', 'in-review': 'In review' } as const
export type Step = keyof typeof STEP_NAMES
export type StepName = (typeof STEP_NAMES)[Step]
/** The status name an open task is sent as, or null for a closed one. */
export const stepName = (status: unknown): StepName | null => (status === 'blocked' ? STEP_NAMES['in-progress'] : (STEP_NAMES[status as Step] ?? null))
/** Blocked work carries this label on the tracker: while the built-in status is read, it is never part of the labels field. */
export const BLOCKED_LABEL = 'blocked'
export const isBlockedLabel = (name: string) => fold(name) === BLOCKED_LABEL
const loose = (x: unknown) => String(x ?? '').toLowerCase().replace(/[\s_-]+/g, '')
const BY_NAME = new Map(Object.entries(STEP_NAMES).map(([step, name]) => [loose(name), step as Step]))
const BY_CATEGORY: Record<string, Step> = { backlog: 'backlog', planned: 'todo', started: 'in-progress' }
/** The step the item's built-in status is: by its name, else its category. null: none, not read, or one GameGrid doesn't know. */
export function stepOf(item: Doc): Step | null {
  return BY_NAME.get(loose(item.statusName)) ?? BY_CATEGORY[loose(item.statusCategory)] ?? null
}
/** Whether the tracker gave the item a built-in status at all: the blocked label is the status's then. */
export const statusRead = (item: Doc | undefined) => !!item && !!(item.statusName || item.statusCategory)
/** Whether an open item's step is one GameGrid knows, so open work is told apart by it. */
export const stepOn = (item: Doc) => item.state !== 'closed' && stepOf(item) !== null
/** Whether a task's open step counts against this item: its step is known, or it is closed and has a status. */
const stepped = (item: Doc | undefined) => !!item && (item.state === 'closed' ? statusRead(item) : stepOn(item))
/** What the open item reads back as. */
const openStatus = (item: Doc) => (allLabels(item).some(isBlockedLabel) ? 'blocked' : stepOf(item)!)
/** Closed as done, or as not planned; a duplicate is not planned (its work goes on elsewhere). */
export const closedReason = (reason: unknown) => (reason === 'not_planned' || reason === 'duplicate' ? 'not_planned' : 'completed')

/** The tracker's value of a custom field on the mirror row, or undefined when the values weren't read. */
function customValue(item: Doc, def: IssueFieldDef | undefined): string | null | undefined {
  if (!def) return undefined
  const values = item.fieldValues as Record<string, { value: string | number | null }> | null | undefined
  if (!values || typeof values !== 'object') return undefined
  const v = values[String(def.id)]?.value
  return v === null || v === undefined || v === '' ? null : String(v)
}
const valuesRead = (item: Doc) => !!item.fieldValues && typeof item.fieldValues === 'object'

/** The task's value of a custom field, as the tracker would hold it (an option name where it has options). */
function localCustom(f: CustomField, task: Doc, ctx: SyncContext): string | null {
  switch (f) {
    case 'priority':
      return task.priority && task.priority !== 'none' ? String(task.priority) : null
    case 'startDate':
      return isDay(task.startDate) ? task.startDate : null
    case 'dueDate':
      return isDay(task.dueDate) ? task.dueDate : null
    case 'effort':
      return typeof task.effort === 'string' && task.effort.trim() ? task.effort.trim() : null
    case 'asset':
      return ctx.assetName
    case 'version':
      return ctx.versionName
    case 'artReview':
      return ctx.reviewStatus ? (REVIEW_OPTION[ctx.reviewStatus] ?? null) : null
  }
}

/** Why a custom field has no definition to use. */
const noDef = (f: CustomField, ctx: SyncContext): FieldNote => (ctx.wrong[f] ? 'wrong-type' : ctx.defsRead ? 'no-field' : 'fields-not-read')
/** The wrong-typed tracker field behind a task field, for the page. */
export const wrongTypeOf = (f: SyncField, ctx: SyncContext): WrongType | undefined => (isCustom(f) ? ctx.wrong[f] : undefined)

/** Whether the field has a tracker side at all here, and if not, why. */
export function availability(f: SyncField, item: Doc, ctx: SyncContext): FieldNote | null {
  if (!isCustom(f)) return null
  if (!ctx.defs[f]) return noDef(f, ctx)
  if (!valuesRead(item)) return 'not-read'
  return null
}

/** Whether a status key tells open work apart by its step ('open:<status>'), not just 'open'. */
const staged = (key: string) => key.startsWith('open:')

export function localKey(f: SyncField, task: Doc, ctx: SyncContext, item?: Doc): string {
  switch (f) {
    case 'title':
      return String(task.title ?? '')
    case 'description':
      return bodyKey(docToMarkdown((task.description ?? null) as NoteDoc | null))
    case 'status': {
      const closed = closedStatus(task.status)
      return closed ? `closed:${closed}` : stepped(item) ? `open:${String(task.status)}` : 'open'
    }
    case 'assignees':
      return listKey(localLogins(task, ctx))
    case 'labels':
      return listKey(localLabels(ctx, item))
    case 'milestone':
      // By the tracker's own title where it is one of its milestones: a name changed here is no change there.
      return ctx.milestoneTitle ? fold(ctx.milestoneIn(item?.repo)?.title ?? ctx.milestoneTitle) : ''
    default:
      return fold(localCustom(f, task, ctx) ?? '')
  }
}

export function remoteKey(f: SyncField, item: Doc, ctx: SyncContext): string {
  switch (f) {
    case 'title':
      return taskTitleFromRemote(String(item.title ?? ''), Number(item.number))
    case 'description':
      return bodyKey(String(item.bodyMarkdown ?? ''))
    case 'status':
      if (item.state === 'closed') return `closed:${closedReason(item.stateReason)}`
      return stepOn(item) ? `open:${openStatus(item)}` : 'open'
    case 'assignees':
      return listKey(remoteLogins(item, ctx))
    case 'labels':
      return listKey(remoteLabels(item))
    case 'milestone':
      return item.milestone ? fold(String(item.milestone)) : ''
    default:
      return fold(customValue(item, ctx.defs[f]) ?? '')
  }
}

/** The task's matched logins (a profile with no match has no tracker side). */
const localLogins = (task: Doc, ctx: SyncContext) => idsOf(task.assignees).flatMap((p) => (ctx.loginOf.has(p) ? [ctx.loginOf.get(p)!] : []))
/** The tracker's logins that are matched to a profile: only those are the task's to agree with. */
const remoteLogins = (item: Doc, ctx: SyncContext) => (Array.isArray(item.assignees) ? (item.assignees as string[]) : []).filter((l) => ctx.profileOf.has(fold(l)))
const allLabels = (item: Doc) => (Array.isArray(item.labels) ? (item.labels as string[]) : [])
/** The labels field's part of each side: without the blocked label where the status is read. */
const remoteLabels = (item: Doc) => (statusRead(item) ? allLabels(item).filter((l) => !isBlockedLabel(l)) : allLabels(item))
const localLabels = (ctx: SyncContext, item: Doc | undefined) => (statusRead(item) ? [...ctx.labelNames.values()].filter((l) => !isBlockedLabel(l)) : [...ctx.labelNames.values()])

/** Do the two sides hold the same value now (in the tracker's terms)? */
export function agree(f: SyncField, task: Doc, item: Doc, ctx: SyncContext): boolean {
  if (f === 'description' && JSON.stringify(task.description ?? null) === JSON.stringify(mirrorBodyDoc(item) ?? null)) return true
  return localKey(f, task, ctx, item) === remoteKey(f, item, ctx)
}

const EMPTY_LIST = '[]'
const emptyLocal = (f: SyncField, task: Doc, ctx: SyncContext, item: Doc) => {
  const k = localKey(f, task, ctx, item)
  return k === '' || k === EMPTY_LIST || (f === 'description' && k === bodyKey(''))
}
const emptyRemote = (f: SyncField, item: Doc, ctx: SyncContext) => {
  const k = remoteKey(f, item, ctx)
  return k === '' || k === EMPTY_LIST || (f === 'description' && k === bodyKey(''))
}

/** Whether this is the first time the link sees the item's step. */
const firstStep = (base: SyncBase, item: Doc) => !base.step && stepOn(item)
/** Whether the last agreement knew the step of open work. */
const keepsStep = (base: SyncBase) => staged(base.local.status ?? '') || staged(base.remote.status ?? '')

/** Each field's state, without changing anything. A field with no base yet is judged as `reconcile` would first set it. */
export function assess(base: SyncBase, task: Doc, item: Doc, ctx: SyncContext): Record<SyncField, FieldState | 'take'> {
  const out = {} as Record<SyncField, FieldState | 'take'>
  for (const f of SYNC_FIELDS) {
    if (availability(f, item, ctx)) {
      out[f] = 'local-only'
      continue
    }
    const lk = localKey(f, task, ctx, item)
    const rk = remoteKey(f, item, ctx)
    const bl = base.local[f]
    const br = base.remote[f]
    if (f === 'status' && rk.startsWith('open') && lk.startsWith('open')) {
      // The first read of the tracker's built-in status, once per link (base.step): an untouched issue says
      // Backlog, so that never moves a task by itself (docs/integrations/github-status.md).
      if (firstStep(base, item)) {
        out[f] = lk === rk ? 'same' : rk === 'open:backlog' ? 'unsent' : task.status === 'todo' ? 'take' : 'conflict'
        continue
      }
      // Not read now: the last agreed step waits for the next read that has one.
      if (!stepped(item) && keepsStep(base)) {
        out[f] = 'same'
        continue
      }
    }
    if (bl === undefined || br === undefined) {
      if (agree(f, task, item, ctx)) out[f] = 'same'
      else if (LEGACY.has(f) && base.legacy) out[f] = !base.legacy.from || !changedSinceLegacy(f, task, base.legacy.from) ? 'take' : 'conflict'
      else out[f] = emptyRemote(f, item, ctx) ? 'unsent' : emptyLocal(f, task, ctx, item) ? 'take' : 'conflict'
      continue
    }
    // The step came or went since, and one side is closed: the step open work had is no change, only open
    // or closed is.
    const plain = f === 'status' && (staged(bl) || staged(br)) !== stepped(item) ? (k: string) => (staged(k) ? 'open' : k) : (k: string) => k
    const lc = plain(lk) !== plain(bl)
    const rc = plain(rk) !== plain(br) && !(f === 'description' && br === oldBodyKey(String(item.bodyMarkdown ?? '')))
    if (f === 'description' && agree(f, task, item, ctx)) {
      out[f] = 'same'
      continue
    }
    // Both sides now hold the same value, whichever of them moved from the base: nothing to take or send.
    out[f] = !lc && !rc ? 'same' : agree(f, task, item, ctx) ? 'same' : !lc ? 'take' : !rc ? 'unsent' : 'conflict'
  }
  return out
}

export type LinkSyncSummaryState = 'in-step' | 'unsent' | 'conflict' | 'remote-missing'

/**
 * Summarizes one linked task's tracker state from the same `assess()` that `syncView()` uses,
 * so task list rows and the task detail page never disagree. Pure: no DB or network calls.
 */
export function summarizeLinkSync(link: Doc, task: Doc, item: Doc, ctx: SyncContext): LinkSyncSummaryState {
  if (link.syncState === 'remote-missing' || Boolean(item.missing)) return 'remote-missing'
  const states = assess(baseOf(link), task, item, ctx)
  let hasUnsent = false
  for (const f of SYNC_FIELDS) {
    if (states[f] === 'conflict') return 'conflict'
    if (states[f] === 'unsent') hasUnsent = true
  }
  return hasUnsent ? 'unsent' : 'in-step'
}

/** Writes the task the tracker's value of `fields` (the sync's own write: logged as from the tracker). */
async function take(payload: Payload, req: PayloadRequest, task: Doc, item: Doc, fields: SyncField[], ctx: SyncContext, context: Record<string, unknown>): Promise<boolean> {
  const patch: Record<string, unknown> = {}
  const project = idOf(task.project) as number
  for (const f of fields) {
    switch (f) {
      case 'title':
        patch.title = taskTitleFromRemote(String(item.title ?? ''), Number(item.number))
        break
      case 'description':
        patch.description = mirrorBodyDoc(item)
        break
      case 'status':
        if (item.state === 'closed') patch.status = closedReason(item.stateReason) === 'not_planned' ? 'cancelled' : 'done'
        else {
          patch.status = (stepOn(item) ? openStatus(item) : null) ?? (closedStatus(task.status) ? 'todo' : task.status)
        }
        break
      case 'assignees': {
        // The tracker's matched logins, plus the task's profiles that have no tracker side.
        const keep = idsOf(task.assignees).filter((p) => !ctx.loginOf.has(p))
        const remote = remoteLogins(item, ctx).map((l) => ctx.profileOf.get(fold(l))!)
        patch.assignees = [...new Set([...keep, ...remote])].slice(0, TASK_LIMITS.assignees)
        break
      }
      case 'labels':
        // The task's own blocked label isn't GitHub's to remove while the status owns that name.
        patch.labels = [...new Set([...(await labelIds(payload, req, project, remoteLabels(item))), ...(statusRead(item) ? [...ctx.labelNames].filter(([, n]) => isBlockedLabel(n)).map(([id]) => id) : [])])].slice(0, TASK_LIMITS.labels)
        break
      case 'milestone':
        patch.milestone = item.milestone ? await milestoneId(payload, req, project, String(item.milestone), ctx.conn, item.repo) : null
        break
      case 'priority': {
        const v = customValue(item, ctx.defs.priority)
        const p = v ? fold(v) : 'none'
        // An option GameGrid has no priority for leaves the task's as it is.
        if (['none', 'low', 'medium', 'high', 'urgent'].includes(p)) patch.priority = p
        break
      }
      case 'startDate':
      case 'dueDate': {
        const v = customValue(item, ctx.defs[f])
        patch[f] = isDay(v) ? v : null
        break
      }
      case 'effort':
        patch.effort = customValue(item, ctx.defs.effort)?.slice(0, 100) ?? null
        break
      case 'asset': {
        const v = customValue(item, ctx.defs.asset)
        if (v === null) patch.asset = null
        else if (v !== undefined) {
          // Only an asset of the project with that name: a name GameGrid doesn't have changes nothing.
          const found = (await payload.find({ collection: 'assets', where: { and: [{ project: { equals: project } }, { name: { equals: v } }] }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
          if (found) patch.asset = found.id
        }
        break
      }
      case 'version': {
        const v = customValue(item, ctx.defs.version)
        if (v === null) patch.version = null
        else if (v !== undefined) {
          // Only a version of the project by that name ("<asset> v<n>"): a name GameGrid doesn't have changes nothing.
          const found = await versionByName(payload, req, project, v)
          if (found) patch.version = found
        }
        break
      }
      case 'artReview':
        break // one way: the tracker's value never changes the version's review
    }
  }
  if (!Object.keys(patch).length) return false
  const prior = req.context
  req.context = { ...(prior ?? {}), ...context }
  try {
    await payload.update({ collection: 'tasks', id: task.id, data: patch as never, req, depth: 0 })
  } finally {
    req.context = prior
  }
  return true
}

/** The project's version named "<asset> v<n>" (the asset's name matched as Asset matches it), or undefined. */
async function versionByName(payload: Payload, req: PayloadRequest, project: number, name: string): Promise<number | undefined> {
  const m = /^(.*\S)\s+v(\d{1,9})$/i.exec(name.trim())
  if (!m) return undefined
  const asset = (await payload.find({ collection: 'assets', where: { and: [{ project: { equals: project } }, { name: { equals: m[1] } }] }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
  if (!asset) return undefined
  const version = (await payload.find({ collection: 'versions', where: { and: [{ asset: { equals: asset.id } }, { number: { equals: Number(m[2]) } }] }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
  return version?.id
}

/** The project's labels with these names, made where missing (a label is local data: making one sends nothing). */
async function labelIds(payload: Payload, req: PayloadRequest, project: number, names: string[]): Promise<number[]> {
  const out: number[] = []
  for (const name of names) {
    const clean = name.trim().slice(0, TASK_LIMITS.labelNameMax)
    if (!clean) continue
    const found = (await payload.find({ collection: 'task-labels', where: { and: [{ project: { equals: project } }, { nameKey: { equals: nameKeyOf(clean) } }] }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
    out.push(found ? found.id : ((await payload.create({ collection: 'task-labels', data: { project, name: clean } as never, req, depth: 0 } as never)) as unknown as Doc).id)
  }
  return [...new Set(out)]
}

async function milestoneId(payload: Payload, req: PayloadRequest, project: number, title: string, conn: Record<string, unknown>, repo: unknown): Promise<number> {
  const clean = title.trim().slice(0, TASK_LIMITS.milestoneTitleMax)
  // The one that is this milestone there, whatever it is called here.
  const all = (await payload.find({ collection: 'milestones', where: { project: { equals: project } }, limit: 0, pagination: false, depth: 0, req } as never)).docs as unknown as Doc[]
  const entry = all.find((m) => fold(entryIn(m, conn.id as number, repoIdOf(conn, repo))?.title ?? '') === fold(clean))
  if (entry) return entry.id
  const found = (await payload.find({ collection: 'milestones', where: { and: [{ project: { equals: project } }, { titleKey: { equals: nameKeyOf(clean) } }] }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
  return found ? found.id : ((await payload.create({ collection: 'milestones', data: { project, title: clean } as never, req, depth: 0 } as never)) as unknown as Doc).id
}

const loadTask = async (payload: Payload, req: PayloadRequest, id: number) => (await payload.find({ collection: 'tasks', where: { id: { equals: id } }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined

/**
 * Brings one link in step with the tracker's row `item`, inside the caller's transaction: takes the
 * tracker's value where only it changed, records agreements, and leaves unsent changes and conflicts
 * alone. `settle`: fields just sent and answered as sent: the task takes the tracker's value if it
 * differs (the task follows what the tracker holds). Returns the new states.
 */
export async function reconcile(
  payload: Payload,
  req: PayloadRequest,
  conn: Record<string, unknown>,
  link: Doc,
  task: Doc,
  item: Doc,
  opts: {
    context: Record<string, unknown>
    /**
     * Fields just sent and answered as sent: where the tracker now holds something else than the task
     * (it normalised the value), the task follows. Only if the tracker's side really changed since the
     * last agreement: a read that is stale (the values couldn't be read again) never reverts the task.
     */
    settle?: SyncField[]
    /** Fields a Send left partly unsent (a status whose stage wasn't sent): still unsent, never taken. */
    keepUnsent?: SyncField[]
    /** A link just made from the task (a create): where both sides differ on first sight, the task's value is unsent. */
    preferLocal?: boolean
  },
): Promise<{ changed: boolean; states: Record<SyncField, FieldState>; base: SyncBase }> {
  const base = baseOf(link)
  let ctx = await contextFor(payload, req, conn, task)
  const states = assess(base, task, item, ctx)
  for (const f of opts.settle ?? []) {
    if (states[f] === 'local-only' || agree(f, task, item, ctx)) continue
    if (base.remote[f] !== undefined && remoteKey(f, item, ctx) !== base.remote[f]) states[f] = 'take'
  }
  for (const f of opts.keepUnsent ?? []) if (states[f] !== 'local-only') states[f] = 'unsent'
  if (opts.preferLocal) for (const f of SYNC_FIELDS) if (states[f] === 'conflict' && (base.local[f] === undefined || base.remote[f] === undefined)) states[f] = 'unsent'
  const taking = SYNC_FIELDS.filter((f) => states[f] === 'take')
  let now = task
  // The context before anything is taken: a take can move the task (a new Version), which changes what other
  // fields hold on GameGrid's side (that version's Art Review) without anyone sending it.
  const before = ctx
  const changed = taking.length ? await take(payload, req, task, item, taking, ctx, opts.context) : false
  if (changed) {
    now = (await loadTask(payload, req, task.id)) ?? task
    ctx = await contextFor(payload, req, conn, now)
  }
  // Judged by the first-read rule: what the two sides hold now is the start.
  if (firstStep(base, item) && localKey('status', task, ctx, item).startsWith('open')) {
    delete base.local.status
    delete base.remote.status
  }
  const out = {} as Record<SyncField, FieldState>
  for (const f of SYNC_FIELDS) {
    const s = states[f]
    if (s === 'local-only') {
      // No tracker side now: whatever it was, it starts again from the first read that has one.
      delete base.local[f]
      delete base.remote[f]
      out[f] = s
    } else if (opts.keepUnsent?.includes(f)) {
      // Sent in part: the tracker's side as it now is, and the task's still to send.
      base.remote[f] = remoteKey(f, item, ctx)
      base.local[f] = UNSEEN
      out[f] = 'unsent'
    } else if (f === 'status' && s === 'same' && !stepped(item) && keepsStep(base) && item.state !== 'closed') {
      out[f] = s // the last agreed step is kept for the next read
    } else if (s === 'same' && changed && localKey(f, task, before, item) !== localKey(f, now, ctx, item)) {
      // Agreed before the take, but the take changed the task's side (the new version's review): the old
      // agreement stays as the base, so the new value is unsent and goes with the next Send.
      base.local[f] = localKey(f, task, before, item)
      base.remote[f] = remoteKey(f, item, ctx)
      out[f] = 'unsent'
    } else if (s === 'take' || s === 'same') {
      base.local[f] = localKey(f, now, ctx, item)
      base.remote[f] = remoteKey(f, item, ctx)
      out[f] = 'same'
    } else if (base.local[f] === undefined || base.remote[f] === undefined) {
      // First seen and different: an empty tracker side makes the task's value unsent; otherwise both
      // count as changed, so the person chooses.
      base.remote[f] = s === 'unsent' ? remoteKey(f, item, ctx) : UNSEEN
      base.local[f] = UNSEEN
      out[f] = s
    } else out[f] = s
  }
  if (statusRead(item)) base.step = true
  delete base.legacy
  await payload.update({ collection: 'task-links' as never, id: link.id, data: { base } as never, req, depth: 0 })
  return { changed, states: out, base }
}

/**
 * The person's choice in a conflict: `theirs` takes the tracker's value now; `mine` keeps the task's,
 * which then counts as unsent (sent by the next Send).
 */
export async function resolveField(
  payload: Payload,
  req: PayloadRequest,
  conn: Record<string, unknown>,
  link: Doc,
  task: Doc,
  item: Doc,
  field: SyncField,
  choice: 'mine' | 'theirs',
  context: Record<string, unknown>,
): Promise<'ok' | 'no-match'> {
  const base = baseOf(link)
  const ctx = await contextFor(payload, req, conn, task)
  if (choice === 'theirs' && ONE_WAY.has(field)) {
    // "Use GitHub's" on a one-way field: GitHub keeps its value as the one sent; the version's review is untouched.
    base.local[field] = localKey(field, task, ctx, item)
    base.remote[field] = remoteKey(field, item, ctx)
  } else if (choice === 'theirs') {
    await take(payload, req, task, item, [field], ctx, context)
    const now = (await loadTask(payload, req, task.id)) ?? task
    const after = await contextFor(payload, req, conn, now)
    // GameGrid has nothing matching the tracker's value (an asset of that name, a priority it knows):
    // the task keeps its own, and nothing is marked in step that isn't.
    if (!agree(field, now, item, after)) return 'no-match'
    base.local[field] = localKey(field, now, after, item)
    base.remote[field] = remoteKey(field, item, after)
  } else {
    base.remote[field] = remoteKey(field, item, ctx)
    base.local[field] = UNSEEN
  }
  if (statusRead(item)) base.step = true
  delete base.legacy
  await payload.update({ collection: 'task-links' as never, id: link.id, data: { base } as never, req, depth: 0 })
  return 'ok'
}

// ---- the page's values, and what Send writes -----------------------------------------------------------

/** A field's value for the page, on the task's side: names for people, labels, milestone and asset. */
export function shownLocal(f: SyncField, task: Doc, ctx: SyncContext): unknown {
  switch (f) {
    case 'title':
      return String(task.title ?? '')
    case 'description':
      return docToMarkdown((task.description ?? null) as NoteDoc | null)
    case 'status':
      return String(task.status ?? 'todo')
    case 'assignees':
      return idsOf(task.assignees).map((p) => ({ profile: p, name: ctx.profileName.get(p) ?? '', login: ctx.loginOf.get(p) ?? null }))
    case 'labels':
      return [...ctx.labelNames].map(([id, name]) => ({ id, name }))
    case 'milestone':
      return idOf(task.milestone) ? { id: idOf(task.milestone), title: ctx.milestoneTitle } : null
    case 'priority':
      return String(task.priority ?? 'none')
    case 'asset':
      return idOf(task.asset) ? { id: idOf(task.asset), name: ctx.assetName } : null
    case 'version':
      return idOf(task.version) ? { id: idOf(task.version), name: ctx.versionName } : null
    default:
      return localCustom(f, task, ctx)
  }
}

/** A field's value for the page, on the tracker's side (as last read): text, names, logins. */
export function shownRemote(f: SyncField, item: Doc, ctx: SyncContext): unknown {
  switch (f) {
    case 'title':
      return String(item.title ?? '')
    case 'description':
      return String(item.bodyMarkdown ?? '')
    case 'status':
      if (item.state === 'closed') return closedReason(item.stateReason) === 'not_planned' ? 'cancelled' : 'done'
      return stepOn(item) ? openStatus(item) : 'open'
    case 'assignees':
      return Array.isArray(item.assignees) ? (item.assignees as string[]) : []
    case 'labels':
      return remoteLabels(item)
    case 'milestone':
      return item.milestone ? String(item.milestone) : null
    default:
      return customValue(item, ctx.defs[f]) ?? null
  }
}

/** The task's matched logins and label names, as the tracker writes them (for Send). */
export const sendLists = (task: Doc, ctx: SyncContext, item: Doc) => ({ logins: localLogins(task, ctx), labels: localLabels(ctx, item) })

/**
 * A custom field's value as Send writes it: an option the field has (matched by name), a date, or text.
 * `null` clears it; `{ none: 'no-option' }` when the field has no option for the task's value; `{ none: 'cut' }`
 * for text main would refuse (longer than FIELD_TEXT_MAX, more than one line, or hidden characters), so it is
 * held and said, never cut short.
 */
export function customToSend(f: CustomField, task: Doc, ctx: SyncContext): { fieldId: number; value: string | number | null } | { none: FieldNote | 'cut' } {
  const def = ctx.defs[f]
  if (!def) return { none: noDef(f, ctx) }
  const v = localCustom(f, task, ctx)
  if (v === null) return { fieldId: def.id, value: null }
  if (def.type === 'single_select') {
    const option = def.options.find((o) => fold(o) === fold(v))
    return option ? { fieldId: def.id, value: option } : { none: 'no-option' }
  }
  if (def.type === 'number') return Number.isFinite(Number(v)) ? { fieldId: def.id, value: Number(v) } : { none: 'no-option' }
  if (v === '') return { fieldId: def.id, value: null }
  if (v.length > FIELD_TEXT_MAX || /[\r\n]/.test(v) || hidesCharacters(v)) return { none: 'cut' }
  return { fieldId: def.id, value: v }
}

/** Select options for the page (priority, effort): the tracker's, from the definitions. */
export const optionsOf = (f: SyncField, ctx: SyncContext): string[] | undefined => (isCustom(f) && ctx.defs[f]?.type === 'single_select' ? ctx.defs[f]!.options : undefined)

export { fold as foldName }
