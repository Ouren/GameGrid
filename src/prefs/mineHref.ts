export interface MineHrefClause {
  readonly field: string
  readonly op: string
  readonly value: string
}

const MINE_DEFAULT_CLAUSES: readonly MineHrefClause[] = [
  { field: 'assignee', op: 'is', value: 'me' },
  { field: 'status', op: 'is-not', value: 'done' },
  { field: 'status', op: 'is-not', value: 'cancelled' },
]

/**
 * A link into My tasks with `extra` clauses on top of its default filter. Always carries `v=1`
 * and `assignee:is:me`; a `status:is` clause in `extra` replaces the default not-done / not-cancelled
 * clauses. Grouped by `when`, matching My tasks' default.
 */
export function mineHref(extra: readonly MineHrefClause[] = []): string {
  const ownStatus = extra.some((c) => c.field === 'status' && c.op === 'is')
  const clauses: MineHrefClause[] = []
  for (const c of [...MINE_DEFAULT_CLAUSES.filter((d) => !(ownStatus && d.field === 'status')), ...extra]) {
    if (!clauses.some((k) => k.field === c.field && k.op === c.op && k.value === c.value)) clauses.push(c)
  }
  const p = new URLSearchParams({ v: '1' })
  for (const c of clauses) p.append('c', `${c.field}:${c.op}:${c.value}`)
  p.set('group', 'when')
  return `/tasks/mine?${p}`
}
