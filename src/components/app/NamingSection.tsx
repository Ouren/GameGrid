'use client'

import { Button, Code, Group, Stack, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { CopyText } from './CopyText'
import { NamingBadge } from './NamingBadge'
import { Hint } from './PageHeader'
import type { NamingView } from './namingView'

/** The file page's "Naming" section: the rule, what is wrong, and a name to copy. GameGrid renames nothing. */
export function NamingSection({ view }: { view: NamingView }) {
  const { result, rule } = view
  return (
    <section aria-labelledby="naming-h" data-testid="file-naming">
      <Title order={2} size="h3" id="naming-h" mb="xs">
        Naming
      </Title>
      {!result ? (
        <>
          <Text size="sm" data-testid="file-naming-none">
            No naming rule covers this file.
          </Text>
          <Hint>To have its name checked, make sure a rule in this project&rsquo;s settings covers it.</Hint>
        </>
      ) : (
        <Stack gap={6}>
          <Group gap="xs">
            {result.status === 'pass' ? <NamingBadge severity="pass" word="Follows the rule" /> : <NamingBadge severity={result.severity} word={`Naming ${result.severity}`} />}
          </Group>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            Rule {result.rule}
            {rule ? (
              <>
                : <Code style={{ whiteSpace: 'pre-wrap' }}>{rule.pattern}</Code>
              </>
            ) : null}
          </Text>
          {rule?.description ? <Text size="sm">{rule.description}</Text> : null}
          {result.problems.length ? (
            <ul data-testid="file-naming-problems" style={{ margin: 0, paddingLeft: 18 }}>
              {result.problems.map((p, i) => (
                <li key={`${p.code}-${i}`} style={{ overflowWrap: 'anywhere' }}>
                  <Text size="sm">{p.message}</Text>
                </li>
              ))}
            </ul>
          ) : null}
          {result.suggestion ? (
            <div>
              <Text size="sm" fw={600}>
                Suggested name
              </Text>
              <Group gap="xs" wrap="nowrap" align="center">
                <Code data-testid="file-naming-suggestion" style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', minWidth: 0 }}>
                  {result.suggestion}
                </Code>
                <CopyText text={result.suggestion} label="Copy name" />
              </Group>
              <Text size="xs" c="dimmed">
                Rename it in your own tools; GameGrid never renames files.
              </Text>
            </div>
          ) : null}
        </Stack>
      )}
      <Button component={Link} prefetch={false} href="/settings#h-naming" variant="subtle" size="compact-sm" mt={4}>
        Naming rules
      </Button>
    </section>
  )
}
