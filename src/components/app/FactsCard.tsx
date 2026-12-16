import { Table, TableTbody, TableTd, TableTh, TableTr, Text, Title } from '@mantine/core'
import React from 'react'

import { Hint } from './PageHeader'

export interface FactsRow {
  label: string
  value: string
  /** Optional validated hex color swatch displayed beside the value. */
  swatch?: string
}

export interface FactsBlock {
  testId: string
  title: string
  rows: FactsRow[]
  subTable?: { heading: string; rows: FactsRow[] }
  list?: { heading: string; ariaLabel?: string; items: string[]; scrollable?: boolean }
  notes?: string[]
  warnings: string[]
  warningsHeading?: string
}

export interface GenericFactsView {
  title: string
  rows: FactsRow[]
  listHeading?: string
  items: string[]
  warnings: string[]
}

function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: 12,
        height: 12,
        borderRadius: 2,
        background: color,
        border: '1px solid var(--mantine-color-default-border)',
        marginRight: 6,
        verticalAlign: 'middle',
      }}
    />
  )
}

function FactsRowsTable({ ariaLabel, rows }: { ariaLabel: string; rows: FactsRow[] }) {
  return (
    <Table aria-label={ariaLabel} maw={640}>
      <TableTbody>
        {rows.map((r) => (
          <TableTr key={r.label}>
            <TableTh scope="row">{r.label}</TableTh>
            <TableTd style={{ overflowWrap: 'anywhere' }}>
              {r.swatch ? <Swatch color={r.swatch} /> : null}
              {r.value}
            </TableTd>
          </TableTr>
        ))}
      </TableTbody>
    </Table>
  )
}

/** Shared tabular Facts Block renderer covering all engine and asset analyzers. */
export function FactsCard({ facts, testId }: { facts: FactsBlock | GenericFactsView; testId?: string }) {
  const block: FactsBlock =
    'testId' in facts
      ? facts
      : {
          testId: testId ?? 'engine-facts',
          title: facts.title,
          rows: facts.rows,
          ...(facts.listHeading && facts.items.length
            ? { list: { heading: facts.listHeading, items: facts.items, scrollable: true } }
            : {}),
          warnings: facts.warnings,
        }

  return (
    <div data-testid={testId ?? block.testId}>
      <Title order={3} size="h5" mb={block.subTable || block.list?.scrollable === false ? 4 : undefined}>
        {block.title}
      </Title>
      {block.rows.length ? <FactsRowsTable ariaLabel={`${block.title} facts`} rows={block.rows} /> : null}
      {block.subTable && block.subTable.rows.length ? (
        <>
          <Title order={4} size="h6" mt="xs" mb={2}>
            {block.subTable.heading}
          </Title>
          <FactsRowsTable ariaLabel={block.subTable.heading} rows={block.subTable.rows} />
        </>
      ) : null}
      {block.list && block.list.items.length ? (
        <>
          <Title order={4} size="h6" mt="xs" mb={block.list.scrollable ? undefined : 2}>
            {block.list.heading}
          </Title>
          <ul
            aria-label={block.list.ariaLabel ?? block.list.heading}
            tabIndex={block.list.scrollable ? 0 : undefined}
            style={block.list.scrollable ? { margin: 0, paddingLeft: 18, maxHeight: 240, overflowY: 'auto' } : { margin: 0, paddingLeft: 18 }}
          >
            {block.list.items.map((item) => (
              <li key={item}>
                <Text size="sm">{item}</Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {block.notes?.map((n) => (
        <Hint key={n}>{n}</Hint>
      ))}
      {block.warnings.length ? (
        block.warningsHeading ? (
          <>
            <Text size="sm" fw={500} mt="xs">
              {block.warningsHeading}
            </Text>
            <ul aria-label={`${block.title} warnings`} style={{ margin: 0, paddingLeft: 18 }}>
              {block.warnings.map((w, i) => (
                <li key={i}>
                  <Text size="sm">{w}</Text>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <ul aria-label={`${block.title} warnings`} style={{ margin: 0, paddingLeft: 0, listStyle: 'none', marginTop: block.subTable || block.list ? 6 : 0 }}>
            {block.warnings.map((w, i) => (
              <li key={i}>
                <Hint>{w}</Hint>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  )
}
