'use client'

import { Alert, Badge, Button, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React, { useState } from 'react'

import { PbrMaterialBall } from '@/components/preview/PbrMaterialBall'
import { PBR_CHANNEL_LABELS, type PbrTextureSet } from '@/model/pbrSets'
import { usePrefs } from '@/prefs/PrefsProvider'

import { formatSize } from './format'

export function PbrSetCard({
  pbrSet,
  currentFileId,
}: {
  pbrSet: PbrTextureSet
  currentFileId: number
}) {
  const { prefs } = usePrefs()
  const [show3D, setShow3D] = useState(false)

  return (
    <section aria-labelledby="pbr-set-h" data-testid="pbr-set-card">
      <Stack gap="xs">
        <Group justify="space-between" align="center" gap="xs" wrap="wrap">
          <Group gap="xs" align="center" wrap="wrap">
            <Title order={2} size="h3" id="pbr-set-h">
              PBR material set: {pbrSet.stem}
            </Title>
            <Badge
              variant="light"
              color={pbrSet.complete ? 'green' : pbrSet.issues.some((i) => i.severity === 'warning') ? 'yellow' : 'gray'}
              size="sm"
              data-testid="pbr-set-badge"
            >
              {pbrSet.complete ? 'Complete set' : `${pbrSet.members.length} maps`}
            </Badge>
          </Group>
          {pbrSet.members.some((m) => m.loadable) ? (
            <Button
              type="button"
              size="compact-xs"
              variant={show3D ? 'filled' : 'default'}
              data-testid="pbr-ball-toggle"
              onClick={() => setShow3D((v) => !v)}
            >
              {show3D ? 'Hide 3D preview' : 'Preview on 3D Material Ball'}
            </Button>
          ) : null}
        </Group>

        {show3D ? <PbrMaterialBall members={pbrSet.members} /> : null}

        {pbrSet.issues.map((issue) => (
          <Alert
            key={issue.code}
            color={issue.severity === 'warning' ? 'yellow' : 'blue'}
            variant="light"
            p="xs"
            data-testid={`pbr-issue-${issue.code}`}
          >
            <Text size="xs">{issue.message}</Text>
          </Alert>
        ))}

        <Table aria-label="PBR material maps" withRowBorders data-testid="pbr-set-table">
          <TableThead>
            <TableTr>
              <TableTh>Channel</TableTh>
              <TableTh>File</TableTh>
              <TableTh>Dimensions</TableTh>
              <TableTh>Size</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {pbrSet.members.map((m) => {
              const isCurrent = m.fileId === currentFileId
              return (
                <TableTr key={m.fileId}>
                  <TableTd>{PBR_CHANNEL_LABELS[m.channel]}</TableTd>
                  <TableTd>
                    {isCurrent ? (
                      <Text size="sm" fw={600}>
                        {m.name} (this file)
                      </Text>
                    ) : (
                      <Link className="gg-link" href={`/files/${m.fileId}`}>
                        {m.name}
                      </Link>
                    )}
                  </TableTd>
                  <TableTd className="gg-num">{m.width && m.height ? `${m.width} × ${m.height}` : '—'}</TableTd>
                  <TableTd className="gg-num">{formatSize(m.size, prefs.units.fileSize)}</TableTd>
                </TableTr>
              )
            })}
          </TableTbody>
        </Table>
      </Stack>
    </section>
  )
}
