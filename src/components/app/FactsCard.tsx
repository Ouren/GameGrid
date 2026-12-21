import { Table, TableTbody, TableTd, TableTh, TableTr, Text, Title } from '@mantine/core'
import React from 'react'

import type { FactsBlock, FactsRow } from '@/model/facts'

import { Hint } from './PageHeader'

export type { FactsBlock, FactsRow }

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

/** Shared tabular Facts Block renderer covering all 8 engine and asset analyzers. */
export function FactsCard({ facts, testId }: { facts: FactsBlock; testId?: string }) {
  return (
    <div data-testid={testId ?? facts.testId}>
      <Title order={3} size="h5" mb={facts.subTable || facts.list?.scrollable === false ? 4 : undefined}>
        {facts.title}
      </Title>
      {facts.subtitle && facts.subtitle.breadcrumbs.length ? (
        <Text size="sm" c="dimmed" data-testid={facts.subtitle.testId}>
          {facts.subtitle.prefix}{' '}
          {facts.subtitle.breadcrumbs.map((seg, i) => (
            <React.Fragment key={`${i}-${seg}`}>
              {i > 0 ? <span aria-hidden="true"> › </span> : null}
              {seg}
            </React.Fragment>
          ))}
        </Text>
      ) : null}
      {facts.rows.length ? <FactsRowsTable ariaLabel={`${facts.title} facts`} rows={facts.rows} /> : null}
      {facts.subTable && facts.subTable.rows.length ? (
        <>
          <Title order={4} size="h6" mt="xs" mb={2}>
            {facts.subTable.heading}
          </Title>
          <FactsRowsTable ariaLabel={facts.subTable.heading} rows={facts.subTable.rows} />
        </>
      ) : null}
      {facts.list && facts.list.items.length ? (
        <>
          <Title order={4} size="h6" mt="xs" mb={facts.list.scrollable ? undefined : 2}>
            {facts.list.heading}
          </Title>
          <ul
            aria-label={facts.list.ariaLabel ?? facts.list.heading}
            tabIndex={facts.list.scrollable ? 0 : undefined}
            style={facts.list.scrollable ? { margin: 0, paddingLeft: 18, maxHeight: 240, overflowY: 'auto' } : { margin: 0, paddingLeft: 18 }}
          >
            {facts.list.items.map((item) => (
              <li key={item}>
                <Text size="sm">{item}</Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {facts.notes?.map((n) => (
        <Hint key={n}>{n}</Hint>
      ))}
      {facts.sections?.map((s) => (
        <div key={s.heading} data-testid={s.testId}>
          <Title order={4} size="h6" mt="xs">
            {s.heading}
          </Title>
          <ul
            tabIndex={s.scrollable ? 0 : undefined}
            aria-label={s.ariaLabel ?? s.heading}
            style={s.scrollable ? { margin: 0, paddingLeft: 18, maxHeight: 240, overflowY: 'auto' } : { margin: 0, paddingLeft: 18 }}
          >
            {s.items.map((it, i) => (
              <li key={`${i}-${it}`}>
                <Text size="sm">{it}</Text>
              </li>
            ))}
          </ul>
          {s.more ? <Hint>{s.more}</Hint> : null}
        </div>
      ))}
      {facts.warnings.length ? (
        facts.warningsHeading ? (
          <>
            <Text size="sm" fw={500} mt="xs">
              {facts.warningsHeading}
            </Text>
            <ul aria-label={`${facts.title} warnings`} style={{ margin: 0, paddingLeft: 18 }}>
              {facts.warnings.map((w, i) => (
                <li key={i}>
                  <Text size="sm">{w}</Text>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <ul aria-label={`${facts.title} warnings`} style={{ margin: 0, paddingLeft: 0, listStyle: 'none', marginTop: facts.subTable || facts.list ? 6 : 0 }}>
            {facts.warnings.map((w, i) => (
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
