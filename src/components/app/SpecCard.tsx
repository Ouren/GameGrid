'use client'

import { Badge, Group, Stack, Table, TableTbody, TableTd, TableTh, TableTr, Title } from '@mantine/core'
import React from 'react'

import { formatCountCompact, type FileSpecs } from '@/model/fileSpecs'
import { usePrefs } from '@/prefs/PrefsProvider'

import { formatSize } from './format'

export function SpecCard({
  specs,
  subtype,
  sizeMode,
}: {
  specs: FileSpecs
  subtype?: string | null
  sizeMode?: 'iec' | 'si'
}) {
  const { prefs } = usePrefs()
  const unitMode = sizeMode ?? prefs.units.fileSize
  const rows: { label: string; value: string; title?: string }[] = []

  if (specs.triangles !== undefined) {
    rows.push({
      label: 'Triangles',
      value: formatCountCompact(specs.triangles),
      title: specs.triangles.toLocaleString('en-US'),
    })
  }
  if (specs.vertices !== undefined) {
    rows.push({
      label: 'Vertices',
      value: formatCountCompact(specs.vertices),
      title: specs.vertices.toLocaleString('en-US'),
    })
  }
  if (specs.lods !== undefined) rows.push({ label: 'LODs', value: String(specs.lods) })
  if (specs.meshes !== undefined) rows.push({ label: 'Meshes', value: String(specs.meshes) })
  if (specs.materials !== undefined) rows.push({ label: 'Materials', value: String(specs.materials) })
  if (specs.bones !== undefined) rows.push({ label: 'Bones', value: String(specs.bones) })
  if (specs.animations !== undefined) rows.push({ label: 'Animations', value: String(specs.animations) })

  if (specs.width !== undefined && specs.height !== undefined) {
    rows.push({
      label: 'Dimensions',
      value: specs.depth && specs.depth > 1 ? `${specs.width} × ${specs.height} × ${specs.depth}` : `${specs.width} × ${specs.height}`,
    })
  }
  if (specs.estimatedVramBytes !== undefined) rows.push({ label: 'Est. VRAM', value: formatSize(specs.estimatedVramBytes, unitMode) })
  if (specs.compression) rows.push({ label: 'Compression', value: specs.compression })
  if (specs.pixelFormat && specs.pixelFormat !== specs.compression) {
    rows.push({ label: 'Pixel format', value: specs.pixelFormat })
  }
  if (specs.textureGroup) rows.push({ label: 'Texture group', value: specs.textureGroup })
  if (specs.frames !== undefined && specs.frames > 1) rows.push({ label: 'Frames', value: String(specs.frames) })
  if (specs.hasAlpha !== undefined) rows.push({ label: 'Alpha', value: specs.hasAlpha ? 'Yes' : 'No' })

  if (specs.durationS !== undefined) rows.push({ label: 'Duration', value: `${specs.durationS.toFixed(1)} s` })
  if (specs.sampleRate !== undefined) rows.push({ label: 'Sample rate', value: `${specs.sampleRate} Hz` })
  if (specs.bitrateKbps !== undefined) rows.push({ label: 'Bitrate', value: `${Math.round(specs.bitrateKbps)} kbps` })
  if (specs.channels !== undefined) rows.push({ label: 'Channels', value: String(specs.channels) })
  if (specs.fps !== undefined) rows.push({ label: 'Frame rate', value: `${specs.fps} fps` })
  if (specs.codec) rows.push({ label: 'Codec', value: specs.codec })
  if (specs.entityCount !== undefined) rows.push({ label: 'Actors / Entities', value: String(specs.entityCount) })
  if (specs.nodeCount !== undefined) rows.push({ label: 'Nodes', value: String(specs.nodeCount) })

  if (rows.length === 0 && !specs.naniteEnabled) return null

  return (
    <section aria-labelledby="spec-h" data-testid="spec-card">
      <Stack gap="xs">
        <Group gap="xs" align="center" wrap="wrap">
          <Title order={2} size="h3" id="spec-h">
            Specs
          </Title>
          {subtype ? (
            <Badge variant="light" color="gray" size="sm">
              {subtype}
            </Badge>
          ) : null}
          {specs.sourceScope === 'composed' ? (
            <Badge variant="outline" color="gray" size="sm">
              Composed
            </Badge>
          ) : null}
          {specs.naniteEnabled ? (
            <Badge variant="light" color="blue" size="sm" data-testid="spec-nanite-badge">
              ◆ Nanite
            </Badge>
          ) : null}
        </Group>
        {rows.length > 0 ? (
          <Table aria-label="Technical specs" maw={640}>
            <TableTbody>
              {rows.map((r) => (
                <TableTr key={r.label}>
                  <TableTh scope="row">{r.label}</TableTh>
                  <TableTd className="gg-num" title={r.title}>
                    {r.value}
                  </TableTd>
                </TableTr>
              ))}
            </TableTbody>
          </Table>
        ) : null}
      </Stack>
    </section>
  )
}
