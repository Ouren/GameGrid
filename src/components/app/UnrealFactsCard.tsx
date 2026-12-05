import { Table, TableTbody, TableTd, TableTh, TableTr, Text } from '@mantine/core'
import React from 'react'

import type { UnrealFacts } from './unrealFactsView'

/** An Unreal asset's, level's, project's or plugin's stored facts, in the shape of the file page's Details table. */
export function UnrealFactsCard({ facts }: { facts: UnrealFacts }) {
  return (
    <div data-testid="unreal-facts">
      <Text fw={600}>{facts.title}</Text>
      {facts.rows.length ? (
        <Table aria-label={`${facts.title} facts`} maw={640}>
          <TableTbody>
            {facts.rows.map((r) => (
              <TableTr key={r.label}>
                <TableTh scope="row">{r.label}</TableTh>
                <TableTd style={{ overflowWrap: 'anywhere' }}>{r.value}</TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      ) : null}
      {facts.listHeading && facts.items.length ? (
        <>
          <Text size="sm" fw={500} mt="xs">
            {facts.listHeading}
          </Text>
          <ul aria-label={facts.listHeading} style={{ margin: 0, paddingLeft: 18 }}>
            {facts.items.map((item) => (
              <li key={item}>
                <Text size="sm">{item}</Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {facts.warnings.length ? (
        <ul aria-label={`${facts.title} warnings`} style={{ margin: 0, paddingLeft: 18 }}>
          {facts.warnings.map((w, i) => (
            <li key={i}>
              <Text size="sm">{w}</Text>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
