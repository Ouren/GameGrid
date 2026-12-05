import { Table, TableTbody, TableTd, TableTh, TableTr, Text, Title } from '@mantine/core'
import React from 'react'

import type { GodotFacts } from './godotFactsView'
import { Hint } from './PageHeader'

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

/** A Godot scene's, resource's, material's, shader's or import record's stored facts. */
export function GodotFactsCard({ facts }: { facts: GodotFacts }) {
  return (
    <div data-testid="godot-facts">
      <Title order={3} size="h5" mb={4}>
        {facts.title}
      </Title>
      {facts.rows.length ? (
        <Table aria-label={`${facts.title} facts`} maw={640}>
          <TableTbody>
            {facts.rows.map((r) => (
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
      ) : null}
      {facts.subList && facts.subList.items.length ? (
        <>
          <Title order={4} size="h6" mt="xs" mb={2}>
            {facts.subList.heading}
          </Title>
          <Table aria-label={facts.subList.heading} maw={640}>
            <TableTbody>
              {facts.subList.items.map((item) => (
                <TableTr key={item.label}>
                  <TableTh scope="row">{item.label}</TableTh>
                  <TableTd style={{ overflowWrap: 'anywhere' }}>
                    {item.swatch ? <Swatch color={item.swatch} /> : null}
                    {item.value}
                  </TableTd>
                </TableTr>
              ))}
            </TableTbody>
          </Table>
        </>
      ) : null}
      {facts.nodeTypes.length ? (
        <>
          <Title order={4} size="h6" mt="xs" mb={2}>
            Most common node types
          </Title>
          <ul aria-label="Node types" style={{ margin: 0, paddingLeft: 18 }}>
            {facts.nodeTypes.map((t) => (
              <li key={t}>
                <Text size="sm">{t}</Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {facts.warnings.length ? (
        <div aria-label={`${facts.title} warnings`} style={{ marginTop: 6 }}>
          {facts.warnings.map((w, i) => (
            <Hint key={i}>{w}</Hint>
          ))}
        </div>
      ) : null}
    </div>
  )
}
