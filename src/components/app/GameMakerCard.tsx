import { Table, TableTbody, TableTd, TableTh, TableTr, Text } from '@mantine/core'
import React from 'react'

import type { GmView } from '@/model/gamemakerView'

import { Hint } from './PageHeader'

// A Map: the resource type is text from the .yy, and a plain object would answer "__proto__" or "constructor".
const KIND_TITLE = new Map<string, string>([
  ['sprite', 'GameMaker sprite'],
  ['object', 'GameMaker object'],
  ['room', 'GameMaker room'],
  ['project', 'GameMaker project'],
])

/** A GameMaker resource in plain words: its facts, where it sits in the IDE, and what it holds (what it links to is in the Uses panel). */
export function GameMakerCard({ view }: { view: GmView }) {
  const title = KIND_TITLE.get(view.resourceType) ?? 'GameMaker resource'
  return (
    <div data-testid="gm-card">
      <Text fw={600}>{title}</Text>
      {view.folder ? (
        <Text size="sm" c="dimmed" data-testid="gm-folder">
          In the IDE folder {view.folder.split('/').join(' › ')}
        </Text>
      ) : null}
      {view.facts.length ? (
        <Table aria-label={`${title} facts`} maw={640}>
          <TableTbody>
            {view.facts.map((r) => (
              <TableTr key={r.label}>
                <TableTh scope="row">{r.label}</TableTh>
                <TableTd style={{ overflowWrap: 'anywhere' }}>{r.value}</TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      ) : null}
      {view.notes.map((n) => (
        <Hint key={n}>{n}</Hint>
      ))}
      {view.sections.map((s) => (
        <div key={s.heading} data-testid="gm-section">
          <Text size="sm" fw={500} mt="xs">
            {s.heading}
          </Text>
          <ul aria-label={s.heading} style={{ margin: 0, paddingLeft: 18, maxHeight: 240, overflowY: 'auto' }}>
            {(s.items ?? []).map((it, i) => (
              <li key={`${i}-${it}`}>
                <Text size="sm">{it}</Text>
              </li>
            ))}
          </ul>
          {s.more ? <Hint>{s.more}</Hint> : null}
        </div>
      ))}
    </div>
  )
}
