/**
 * The entity list of the .map viewer (docs/engines/quake.md §2.7, §4.5): every point and brush entity
 * by classname, one page at a time, with its keys on request and "Go to". It gives keyboard and
 * screen reader users what the 3D markers and the crosshair show. Every string is React text.
 */
import { useDeferredValue, useId, useMemo, useState } from 'react'

import { ENTITY_LIMITS, type EntityTable } from '@/engine/quake/entities'

import { EntityKeys } from './EntityKeys'
import { classnameOf, familyText, filterEntities, lowerClassnames, noGoToReason, pageOf, type EntityPage } from './entityList'

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function summary(shown: EntityPage, matches: number, total: number): string {
  if (total === 0) return 'This map has no point or brush entities.'
  const filtered = matches === total ? '' : ` ${total - matches} of ${total} do not match the filter.`
  if (matches === 0) return `No entity matches the filter.${filtered}`
  if (shown.notShown === 0) return `${count(matches, 'entity', 'entities')} shown.${filtered}`
  return `Showing ${shown.from} to ${shown.to} of ${matches} entities: ${shown.notShown} are on other pages.${filtered}`
}

interface Props {
  table: EntityTable
  /** Per map entity: 1 when it, or a layer or group that holds it, is switched off. */
  hidden: Uint8Array
  onGoTo: (row: number) => void
}

export function EntityPanel({ table, hidden, onGoTo }: Props) {
  const [filter, setFilter] = useState('')
  const [wanted, setWanted] = useState(0)
  const [selected, setSelected] = useState(-1)
  const heading = useId()
  const lower = useMemo(() => lowerClassnames(table), [table])
  // Typing stays quick on the longest list: the rows follow when there is time.
  const applied = useDeferredValue(filter)
  const matches = useMemo(() => filterEntities(table, lower, applied), [table, lower, applied])
  const shown = pageOf(matches, wanted)

  // Not "disabled": a button that disables itself would drop the keyboard focus.
  const turn = (to: number) => {
    if (to >= 0 && to < shown.pages) setWanted(to)
  }

  return (
    <section data-testid="quake-entities" aria-labelledby={heading} style={{ marginTop: 8 }}>
      <p id={heading} style={{ margin: 0, fontWeight: 700 }}>
        Entities
      </p>
      <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', margin: '4px 0' }}>
        Filter by classname
        <input
          type="search"
          data-testid="quake-entity-filter"
          maxLength={200}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value)
            setWanted(0)
          }}
        />
      </label>
      <p role="status" data-testid="quake-entity-count" style={{ margin: '4px 0' }}>
        {summary(shown, matches.length, table.entity.length)}
      </p>
      {table.rowsCut > 0 && (
        <p style={{ margin: '4px 0' }}>
          This map holds more entity text than the viewer keeps ({ENTITY_LIMITS.textBudget.toLocaleString('en-US')} characters): {count(table.rowsCut, 'entity lacks', 'entities lack')} some or all keys.
        </p>
      )}
      {/* A new list for each page and filter, so that it starts at its top. */}
      <ul key={`${shown.page}:${applied}`} style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: 360, overflow: 'auto' }}>
        {shown.rows.map((row) => {
          const entity = table.entity[row]!
          const name = classnameOf(table, row)
          const why = noGoToReason(table, row)
          const open = selected === row
          return (
            <li key={row} data-testid="quake-entity" data-entity={entity} style={{ padding: '2px 0', overflowWrap: 'anywhere' }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button type="button" data-testid="quake-entity-select" aria-expanded={open} onClick={() => setSelected(open ? -1 : row)} style={{ textAlign: 'left' }}>
                  {name} (entity {entity})
                </button>
                <span>
                  {familyText(table, row)}
                  {hidden[entity] ? '. Hidden: its layer or group is switched off' : ''}
                </span>
                {why === null ? (
                  <button type="button" data-testid="quake-entity-goto" aria-label={`Go to ${name}, entity ${entity}`} onClick={() => onGoTo(row)}>
                    Go to
                  </button>
                ) : (
                  <span data-testid="quake-entity-nogoto">No Go to: {why}.</span>
                )}
              </div>
              {open && <EntityKeys table={table} row={row} />}
            </li>
          )
        })}
      </ul>
      {shown.pages > 1 && (
        <div role="group" aria-label="Entity pages" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
          <button type="button" data-testid="quake-entity-previous" aria-disabled={shown.page === 0} onClick={() => turn(shown.page - 1)}>
            Previous page
          </button>
          <span>
            Page {shown.page + 1} of {shown.pages}
          </span>
          <button type="button" data-testid="quake-entity-next" aria-disabled={shown.page === shown.pages - 1} onClick={() => turn(shown.page + 1)}>
            Next page
          </button>
        </div>
      )}
    </section>
  )
}
