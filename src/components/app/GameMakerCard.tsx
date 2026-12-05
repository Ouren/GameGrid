import { Table, TableTbody, TableTd, TableTh, TableTr, Text, Title } from '@mantine/core'
import React from 'react'

import type { GmView } from '@/model/gamemakerView'

import { Hint } from './PageHeader'

// A Map: the resource type is text from the .yy, and a plain object would answer "__proto__" or "constructor".
const KIND_TITLE = new Map<string, string>([
  ['sprite', 'GameMaker sprite'],
  ['object', 'GameMaker object'],
  ['room', 'GameMaker room'],
  ['project', 'GameMaker project'],
  ['tileset', 'GameMaker tileset'],
  ['sound', 'GameMaker sound'],
  ['font', 'GameMaker font'],
  ['path', 'GameMaker path'],
  ['animcurve', 'GameMaker animation curve'],
  ['sequence', 'GameMaker sequence'],
  ['particles', 'GameMaker particle system'],
  ['shader', 'GameMaker shader'],
  ['timeline', 'GameMaker timeline'],
  ['script', 'GameMaker script'],
  ['note', 'GameMaker note'],
  ['extension', 'GameMaker extension'],
])

/** A GameMaker resource in plain words: its facts, where it sits in the IDE, and what it holds (what it links to is in the Uses panel). */
export function GameMakerCard({ view }: { view: GmView }) {
  const title = KIND_TITLE.get(view.resourceType) ?? 'GameMaker resource'
  const folderSegs = view.folder ? view.folder.split('/') : []
  return (
    <div data-testid="gm-card">
      <Title order={3} size="h5">
        {title}
      </Title>
      {folderSegs.length ? (
        <Text size="sm" c="dimmed" data-testid="gm-folder">
          In the IDE folder{' '}
          {folderSegs.map((seg, i) => (
            <React.Fragment key={`${i}-${seg}`}>
              {i > 0 ? <span aria-hidden="true"> › </span> : null}
              {seg}
            </React.Fragment>
          ))}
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
          <Title order={4} size="h6" mt="xs">
            {s.heading}
          </Title>
          <ul tabIndex={0} aria-label={s.heading} style={{ margin: 0, paddingLeft: 18, maxHeight: 240, overflowY: 'auto' }}>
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
