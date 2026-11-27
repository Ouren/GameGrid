/**
 * The crosshair of fly mode and what is under it (docs/engines/quake.md §2.3). The panel beside the
 * picture is not a live region: it would speak all the time while flying. It is there to be read, and
 * the I key (or the button) announces what is under the crosshair once, through the camera status.
 */
import { useEffect, useRef, type CSSProperties } from 'react'

import type { EntityTable } from '@/engine/quake/entities'

import { EntityKeys } from './EntityKeys'
import { classnameOf, familyText } from './entityList'
import { flyKeyLabels } from './flyLabels'
import { READOUT } from './readout'
import type { Fly } from './useFly'

const centred: CSSProperties = { position: 'absolute', left: '50%', top: '50%', pointerEvents: 'none', zIndex: 1 }
const bar: CSSProperties = { position: 'absolute', background: '#fff', boxShadow: '0 0 0 1px #000' }

const titleOf = (table: EntityTable, under: number): string => (under === READOUT.nothing ? 'Nothing' : under === READOUT.world ? 'The world' : classnameOf(table, under))

/** In the middle of the picture, with the name of what is there under it. Both take no clicks. */
export function Crosshair({ table, under }: { table: EntityTable; under: number }) {
  return (
    <div data-vp-overlay="" aria-hidden="true">
      <div data-testid="quake-crosshair" style={{ ...centred, width: 0, height: 0 }}>
        <span style={{ ...bar, left: -7, top: -1, width: 14, height: 2 }} />
        <span style={{ ...bar, left: -1, top: -7, width: 2, height: 14 }} />
      </div>
      {under !== READOUT.nothing && (
        <span
          data-testid="quake-crosshair-name"
          style={{ ...centred, transform: 'translate(-50%, 14px)', maxWidth: '70%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '1px 6px', borderRadius: 4, fontSize: '0.75rem', color: '#f1f3f5', background: 'rgba(16, 18, 22, 0.78)' }}
        >
          {titleOf(table, under)}
        </span>
      )}
    </div>
  )
}

export function ReadoutPanel({ table, fly }: { table: EntityTable; fly: Fly }) {
  const { under, identify } = fly
  const key = flyKeyLabels(fly.layout).identify
  const box = useRef<HTMLDivElement>(null)
  // The box keeps its focus; only its scroll goes back, so that a new name is in view.
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0
  }, [under])
  return (
    <section data-testid="quake-readout" aria-label="Under the crosshair" style={{ marginBottom: 8 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>Under the crosshair</p>
      {/* Of one height, so that what is below does not move while flying. */}
      <div ref={box} tabIndex={0} role="group" aria-label="What is under the crosshair, and its keys" style={{ height: 200, overflow: 'auto', border: '1px solid #8884', borderRadius: 4, padding: '4px 8px', overflowWrap: 'anywhere' }}>
        <p data-testid="quake-readout-name" style={{ margin: 0 }}>
          {titleOf(table, under)}
        </p>
        {under >= 0 && (
          <>
            <p style={{ margin: '2px 0', fontSize: '0.85rem' }}>{familyText(table, under)}</p>
            <EntityKeys table={table} row={under} />
          </>
        )}
      </div>
      <button type="button" data-testid="quake-readout-say" onClick={identify} style={{ marginTop: 4 }}>
        Say what is under the crosshair ({key})
      </button>
    </section>
  )
}
