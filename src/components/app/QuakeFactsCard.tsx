import { Table, TableTbody, TableTd, TableTh, TableTr, Text, Title } from '@mantine/core'
import React from 'react'

import { Hint } from './PageHeader'
import type { QuakeFacts } from './quakeFactsView'

/** A Quake map's or WAD's stored facts, in the shape of the file page's Details table. */
export function QuakeFactsCard({ facts }: { facts: QuakeFacts }) {
  return (
    <div data-testid="quake-facts">
      <Title order={3} size="h5">
        {facts.title}
      </Title>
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
      {facts.notes.map((n) => (
        <Hint key={n}>{n}</Hint>
      ))}
      {facts.warnings.length ? (
        <>
          <Text size="sm" fw={500} mt="xs">
            Warnings
          </Text>
          <ul aria-label={`${facts.title} warnings`} style={{ margin: 0, paddingLeft: 18 }}>
            {facts.warnings.map((w, i) => (
              <li key={i}>
                <Text size="sm">{w}</Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  )
}
