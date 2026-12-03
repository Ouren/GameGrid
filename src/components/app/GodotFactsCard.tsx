import { Table, TableTbody, TableTd, TableTh, TableTr, Text } from '@mantine/core'
import React from 'react'

import type { GodotFacts } from './godotFactsView'

/** A Godot scene's, resource's or import record's stored facts, in the shape of the file page's Details table. */
export function GodotFactsCard({ facts }: { facts: GodotFacts }) {
  return (
    <div data-testid="godot-facts">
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
      {facts.nodeTypes.length ? (
        <>
          <Text size="sm" fw={500} mt="xs">
            Most common node types
          </Text>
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
