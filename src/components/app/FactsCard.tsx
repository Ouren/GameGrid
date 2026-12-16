import { Table, TableTbody, TableTd, TableTh, TableTr, Text, Title } from '@mantine/core'
import React from 'react'

import { Hint } from './PageHeader'

export interface GenericFactsView {
  title: string
  rows: { label: string; value: string }[]
  listHeading?: string
  items: string[]
  warnings: string[]
}

/** Shared tabular facts card for engine/asset metadata blocks. */
export function FactsCard({ facts, testId }: { facts: GenericFactsView; testId: string }) {
  return (
    <div data-testid={testId}>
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
      {facts.listHeading && facts.items.length ? (
        <>
          <Title order={4} size="h6" mt="xs">
            {facts.listHeading}
          </Title>
          <ul aria-label={facts.listHeading} tabIndex={0} style={{ margin: 0, paddingLeft: 18, maxHeight: 240, overflowY: 'auto' }}>
            {facts.items.map((item) => (
              <li key={item}>
                <Text size="sm">{item}</Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {facts.warnings.length ? (
        <ul aria-label={`${facts.title} warnings`} style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
          {facts.warnings.map((w, i) => (
            <li key={i}>
              <Hint>{w}</Hint>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
