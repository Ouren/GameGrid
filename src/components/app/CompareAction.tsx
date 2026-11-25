'use client'

import { Button, Group, NativeSelect, Text } from '@mantine/core'
import Link from 'next/link'
import React, { useState } from 'react'

import { compareHref, counterpart, previousVersion } from './compareTargets'
import type { CompareFile, CompareVersion } from './compareTargets'

/**
 * "Compare" on a version: pick another version of the same asset (the previous one is preselected) and,
 * when this version has several files, which of them. The other side's matching file is chosen for you.
 */
export function CompareAction({ versionId: here, number, files, others, total = files.length }: { versionId: number; number: number; files: CompareFile[]; others: CompareVersion[]; total?: number }) {
  const usable = others.filter((v) => v.files.length > 0)
  const [versionId, setVersionId] = useState(() => String(previousVersion(number, usable)?.versionId ?? ''))
  const [fileId, setFileId] = useState(() => String(files[0]?.id ?? ''))
  const mine = files.find((f) => String(f.id) === fileId) ?? files[0]
  const other = usable.find((v) => String(v.versionId) === versionId)
  const theirs = mine && other ? counterpart(mine, other.files) : null

  if (!mine || usable.length === 0) {
    return (
      <Text size="sm" data-testid="compare-unavailable">
        {mine ? 'There is no other version of this asset with files to compare with.' : total > 0 ? 'None of the files in this version are available on disk, so they cannot be compared.' : 'Add a file to this version to compare it.'}
      </Text>
    )
  }
  return (
    <Group align="flex-end" gap="xs">
      {files.length > 1 ? <NativeSelect label="This version's file" data-testid="compare-file" value={String(mine.id)} onChange={(e) => setFileId(e.currentTarget.value)} data={files.map((f) => ({ value: String(f.id), label: f.name }))} /> : null}
      <NativeSelect label="Compare with" data-testid="compare-version" value={versionId} onChange={(e) => setVersionId(e.currentTarget.value)} data={[...usable].sort((a, b) => b.number - a.number).map((v) => ({ value: String(v.versionId), label: `v${v.number}` }))} />
      {theirs ? (
        <Button component={Link} href={compareHref(theirs.id, mine.id, { va: other!.versionId, vb: here })} variant="default" data-testid="compare-open">
          Compare
        </Button>
      ) : (
        <Text size="sm">Both versions hold only this one file.</Text>
      )}
      {theirs ? (
        <Text size="xs" c="dimmed" data-testid="compare-pair" style={{ overflowWrap: 'anywhere' }}>
          {theirs.name} with {mine.name}
        </Text>
      ) : null}
    </Group>
  )
}
