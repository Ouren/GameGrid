/** How often an open Overview reads the scan status (it also reads on every status event). */
export const POLL_MS = 3000

/** The parts of File IO's source status that decide the Overview's file counts. A plain module: server and client. */
export interface ScanStatus {
  id: string | number
  state: string
  /** A new number after each scan that changed the index (src/runtime/state.ts). */
  revision?: number
}

/** The parts of the audit list that decide the Overview's health summary. */
export interface AuditStatus {
  id: string
  lastRun?: { id: number; status: string; stale?: boolean } | null
}

export const auditSignature = (audits: AuditStatus[]): string =>
  JSON.stringify(audits.map((a) => [a.id, a.lastRun?.id ?? null, a.lastRun?.status ?? null, a.lastRun?.stale === true]).sort())

/** Whether an audit run can still appear or finish without the user doing anything on this page. */
export const auditsMayChange = (audits: (AuditStatus & { afterScan?: boolean })[]): boolean =>
  audits.some((a) => a.afterScan || a.lastRun?.status === 'queued' || a.lastRun?.status === 'running')

/** How long a refresh that brought nothing is waited for before it is asked again. */
export const ASK_AGAIN_MS = 15_000

/**
 * One refresh for each new state, and none while the page already shows it. If the new numbers do not arrive (a
 * request can be lost), it is asked again, but only after ASK_AGAIN_MS: never in a tight loop.
 */
export const wantsRefresh = (current: string, seen: string, asked: { state: string; at: number } | null, now: number): boolean =>
  current !== seen && (asked?.state !== current || now - asked.at >= ASK_AGAIN_MS)

/**
 * Equal while no scan changed the index and no folder changed state. Progress is left out on purpose, and so is the
 * last scan's report: an empty scan can report exactly what an earlier empty one did, which hid the scan between them.
 */
export const scanSignature = (sources: ScanStatus[]): string =>
  JSON.stringify(
    sources
      .map((s) => [String(s.id), s.state, s.revision ?? 0] as const)
      .sort((a, b) => a[0].localeCompare(b[0])),
  )
