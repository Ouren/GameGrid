/** One entity's keys and values, as text from the file shows: for the entity list and the readout. */
import { ENTITY_LIMITS, type EntityTable } from '@/engine/quake/entities'
import { SHOWN_CHARS } from '@/engine/quake/storedText'

import { entityDetails } from './entityList'

const cut = (is: boolean) => (is ? ` … (cut to ${SHOWN_CHARS} characters)` : '')

export function EntityKeys({ table, row }: { table: EntityTable; row: number }) {
  const { pairs, leftOut, sizeCut } = entityDetails(table, row)
  return (
    <div data-testid="quake-entity-keys" style={{ overflowWrap: 'anywhere' }}>
      <dl style={{ display: 'grid', gridTemplateColumns: 'fit-content(45%) minmax(0, 1fr)', gap: '2px 8px', margin: '4px 0' }}>
        {pairs.map((pair, at) => (
          // Two keys may be shown alike once they are cut: the place is the identity.
          <div key={at} style={{ display: 'contents' }}>
            <dt style={{ fontWeight: 700 }}>
              {pair.key}
              {cut(pair.keyCut)}
            </dt>
            <dd style={{ margin: 0 }}>
              {pair.value}
              {cut(pair.valueCut)}
            </dd>
          </div>
        ))}
      </dl>
      {leftOut > 0 && (
        <p style={{ margin: '4px 0' }}>
          {leftOut} more {leftOut === 1 ? 'key is' : 'keys are'} not shown:{' '}
          {sizeCut ? 'the map holds more entity text than the viewer keeps.' : `only the first ${ENTITY_LIMITS.keys} are.`}
        </p>
      )}
    </div>
  )
}
