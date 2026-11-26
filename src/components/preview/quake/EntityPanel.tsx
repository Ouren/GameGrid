/**
 * The entity list of the .map viewer (docs/engines/quake.md §2.7, §4.5): every point and brush entity
 * by classname, one page at a time, with its keys on request and "Go to". It gives keyboard and
 * screen reader users what the 3D markers and the crosshair show. Every string is React text.
 */
import { useDeferredValue, useId, useMemo, useState } from 'react'

import { ENTITY_LIMITS, type EntityTable } from '@/engine/quake/entities'

import { EntityKeys } from './EntityKeys'
import { classnameOf, familyText, filterEntities, listSummary, lowerClassnames, noGoToReason, pageOf, type Unshown } from './entityList'

/** A page button that cannot be used must not look as if it could. Its focus ring keeps its full strength. */
const unusable = { color: 'GrayText', borderColor: 'GrayText', cursor: 'default' } as const

function unshownText(unshown: Unshown | null): string {
  if (!unshown) return ''
  if (unshown.kind === 'no-marker') return '. No marker is drawn: the viewer draws at most 20,000'
  return unshown.remedy === 'turn on its layer or group' ? '. Hidden: its layer or group is switched off' : `. Not shown: ${unshown.remedy}.`
}

interface Props {
  table: EntityTable
  /** What keeps a row's entity from being drawn, if anything. */
  notShown: (row: number) => Unshown | null
  onGoTo: (row: number) => void
}

export function EntityPanel({ table, notShown, onGoTo }: Props) {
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
        {listSummary(shown, matches.length, table.entity.length)}
      </p>
      {table.rowsCut > 0 && (
        <p style={{ margin: '4px 0' }}>
          This map holds more entity text than the viewer keeps ({ENTITY_LIMITS.textBudget.toLocaleString('en-US')} characters): {table.rowsCut} {table.rowsCut === 1 ? 'entity lacks' : 'entities lack'} some or all keys.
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
                  {unshownText(notShown(row))}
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
          <button type="button" data-testid="quake-entity-previous" aria-disabled={shown.page === 0} style={shown.page === 0 ? unusable : undefined} onClick={() => turn(shown.page - 1)}>
            Previous page
          </button>
          <span>
            Page {shown.page + 1} of {shown.pages}
          </span>
          <button type="button" data-testid="quake-entity-next" aria-disabled={shown.page === shown.pages - 1} style={shown.page === shown.pages - 1 ? unusable : undefined} onClick={() => turn(shown.page + 1)}>
            Next page
          </button>
        </div>
      )}
    </section>
  )
}
