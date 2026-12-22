'use client'

import { Badge, Button, Card, Group, Stack, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import type { PinWorkKind } from '@/prefs/constants'
import { usePrefs } from '@/prefs/PrefsProvider'

const KIND_LABELS: Record<PinWorkKind, string> = {
  file: 'File',
  asset: 'Asset',
  version: 'Version',
  task: 'Task',
}

export function WorkingOnCard() {
  const { prefs, set } = usePrefs()
  const items = prefs.pinnedWork ?? []
  if (items.length === 0) return null

  const unpin = (kind: PinWorkKind, id: number) => {
    set('pinnedWork', items.filter((x) => !(x.kind === kind && x.id === id)) as never)
  }

  return (
    <Card withBorder radius="md" p="md" mb="md" data-testid="working-on-card">
      <Stack gap="xs">
        <Group justify="space-between" align="center">
          <Title order={2} size="h4">
            Working on
          </Title>
          <Text size="xs" c="dimmed">
            <span className="gg-num">{items.length}</span> pinned
          </Text>
        </Group>
        <Group gap="xs" wrap="wrap">
          {items.map((item) => (
            <Group
              key={`${item.kind}:${item.id}`}
              gap={6}
              px={8}
              py={4}
              style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, background: 'var(--gg-panel)' }}
              data-testid={`pinned-work-${item.kind}-${item.id}`}
            >
              <Badge size="xs" variant="default">
                {KIND_LABELS[item.kind]}
              </Badge>
              <Link prefetch={false} className="gg-link" href={item.href} style={{ fontSize: 13, fontWeight: 600 }}>
                {item.label}
              </Link>
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                aria-label={`Unpin ${item.label}`}
                onClick={() => unpin(item.kind, item.id)}
              >
                ×
              </Button>
            </Group>
          ))}
        </Group>
      </Stack>
    </Card>
  )
}
