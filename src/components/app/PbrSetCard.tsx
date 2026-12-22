'use client'

import { Alert, Badge, Button, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { PbrMaterialBall } from '@/components/preview/PbrMaterialBall'
import { PBR_CHANNEL_LABELS, type PbrTextureSet } from '@/model/pbrSets'
import { usePrefs } from '@/prefs/PrefsProvider'

import { createAssetFromFiles } from './assetActions'
import { formatSize } from './format'

export function PbrSetCard({
  pbrSet,
  currentFileId,
}: {
  pbrSet: PbrTextureSet
  currentFileId: number
}) {
  const router = useRouter()
  const { prefs } = usePrefs()
  const [show3D, setShow3D] = useState(false)
  const [pending, startCreate] = useTransition()
  const [createResult, setCreateResult] = useState<{ ok: true; assetId: number; versionId: number } | { ok: false; error: string } | null>(null)

  const handleCreateAsset = () => {
    startCreate(async () => {
      const res = await createAssetFromFiles(
        pbrSet.stem,
        'environment',
        pbrSet.members.map((m) => m.fileId),
      )
      if (res.ok) {
        setCreateResult({ ok: true, assetId: res.assetId, versionId: res.versionId })
        router.refresh()
      } else {
        setCreateResult({ ok: false, error: res.error })
      }
    })
  }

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
          <Group gap="xs" wrap="wrap">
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
            <Button
              type="button"
              size="compact-xs"
              variant="default"
              loading={pending}
              data-testid="pbr-create-asset"
              onClick={handleCreateAsset}
            >
              Create Asset from Set ({pbrSet.members.length} maps)
            </Button>
          </Group>
        </Group>

        {createResult ? (
          createResult.ok ? (
            <Alert color="green" variant="light" p="xs" data-testid="pbr-create-asset-result">
              <Text size="xs">
                Created asset &ldquo;{pbrSet.stem}&rdquo; (v1).{' '}
                <Link prefetch={false} className="gg-link" href={`/versions/${createResult.versionId}`}>
                  Open version
                </Link>{' '}
                ·{' '}
                <Link prefetch={false} className="gg-link" href={`/assets/${createResult.assetId}`}>
                  Open asset
                </Link>
              </Text>
            </Alert>
          ) : (
            <Alert color="red" variant="light" p="xs" role="alert" data-testid="pbr-create-asset-error">
              <Text size="xs">{createResult.error}</Text>
            </Alert>
          )
        ) : null}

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
                      <Link prefetch={false} className="gg-link" href={`/files/${m.fileId}`}>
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
