import { Table, TableTbody, TableTd, TableTh, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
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

/** A GameMaker resource in plain words: its facts, where it sits in the IDE, and links to what it uses. */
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
      {view.sections.map((s) => (
        <div key={s.heading} data-testid="gm-section">
          <Text size="sm" fw={500} mt="xs">
            {s.heading}
          </Text>
          <ul aria-label={s.heading} style={{ margin: 0, paddingLeft: 18, maxHeight: 240, overflowY: 'auto' }}>
            {(s.refs ?? []).map((r) => (
              <li key={r.name}>
                {r.fileId !== null ? (
                  <Link className="gg-link" href={`/files/${r.fileId}`} data-testid="gm-ref">
                    {r.name}
                  </Link>
                ) : (
                  <span title="This file is not in the index">{r.name}</span>
                )}
                {r.note ? (
                  <Text span size="sm" c="dimmed">
                    {' '}
                    {r.note}
                  </Text>
                ) : null}
              </li>
            ))}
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
