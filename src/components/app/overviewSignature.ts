/** The parts of File IO's source status that decide the Overview's file counts. A plain module: server and client. */
export interface ScanStatus {
  id: string | number
  state: string
  /** What the last finished scan found. It is replaced by every scan that is announced. */
  lastReconcile?: object | null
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

/**
 * One refresh for each new state: not while the page already shows it, and not again while the refresh asked for it
 * has not brought new numbers. So a server that keeps answering differently cannot make the page refresh in a loop.
 */
export const wantsRefresh = (current: string, seen: string, asked: string | null): boolean => current !== seen && current !== asked

/** Equal while no scan has finished and no folder changed state. Progress is left out on purpose. */
export const scanSignature = (sources: ScanStatus[]): string =>
  JSON.stringify(
    sources
      .map((s) => [String(s.id), s.state, s.lastReconcile ?? null] as const)
      .sort((a, b) => a[0].localeCompare(b[0])),
  )
