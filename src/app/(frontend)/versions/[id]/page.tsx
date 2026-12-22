import { Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import React from 'react'

import { BackLink } from '@/components/app/BackLink'
import { CompareAction } from '@/components/app/CompareAction'
import { DeleteEntity } from '@/components/app/DeleteEntity'
import { PublishVaultActions } from '@/components/app/PublishVaultActions'
import { VersionForm } from '@/components/app/EntityForms'
import { GameIcon } from '@/components/app/GameIcon'
import { Hint } from '@/components/app/PageHeader'
import { PinWorkButton } from '@/components/app/PinWorkButton'
import { PublishBadge, ReviewBadge } from '@/components/app/ReviewBadge'
import { NoteThread } from '@/components/app/NoteThread'
import { TaskList } from '@/components/app/TaskList'
import { getAppPayload } from '@/lib/getAppPayload'
import { getVaultStatusForPublishes } from '@/model/publishVault'
import { requiredIdOf as idOf } from '@/model/relationIds'
import { loadVersionPageData } from '@/model/versionPage'
import { SplitPane } from '@/components/app/SplitPane'

import { PublishPanel, ReviewPanel } from '@/components/app/VersionPanels'
import { VersionLinkedTasks } from '@/components/app/VersionLinkedTasks'
import { AddFilesBox, RemoveFileButton } from '@/components/app/VersionFiles'
import { VersionPreview } from '@/components/app/VersionPreview'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Version' }

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : '')

export default async function VersionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const id = Number(raw)
  const payload = await getAppPayload()
  const pageData = await loadVersionPageData(payload, id)
  if (!pageData) notFound()

  const {
    version,
    cf,
    asset,
    status,
    notes,
    defs,
    tasks,
    files: fileDocs,
    reviews,
    pubs,
    states,
    preview: {
      versionNumber,
      previewItems,
      truncatedCount: truncatedPreviewCount,
      siblingVersions,
    },
    createTaskDefault,
    onGithub,
  } = pageData
  const files = { docs: fileDocs }
  const nameOf = new Map(files.docs.map((f) => [f.id, f.name]))

  return (
    <SplitPane
      region="aside"
      side="right"
      label="Notes and tasks"
      height="calc(100vh - var(--gg-chrome, 32px) - var(--gg-drawer-row, 0px))"
      sideChildren={
        <Stack gap="lg">
      <section aria-labelledby="vn-h">
        <Title order={2} size="h3" id="vn-h" mb="xs">
          Notes
        </Title>
        <NoteThread targetType="versions" targetId={id} notes={notes.notes} me={notes.me} />
      </section>

      <section aria-labelledby="vt-h">
        <Title order={2} size="h3" id="vt-h" mb="xs">
          Tasks
        </Title>
        <TaskList projectId={tasks.projectId} tasks={tasks.tasks} assets={tasks.assets} versions={tasks.versions} defs={tasks.defs} fixed={{ versionId: id }} />
      </section>
        </Stack>
      }
    >
      <Stack gap="lg">
      <div>
        <BackLink list="/versions" label="Back to versions" />
        <Group gap="sm" mt="xs" wrap="nowrap" align="center">
          <GameIcon name="version" size={32} />
          <Title order={1} data-testid="version-title" style={{ overflowWrap: 'anywhere', minWidth: 0, flex: 1 }}>
            {asset} v{version.number}
          </Title>
          <PinWorkButton kind="version" id={id} label={`${asset} v${version.number}`} href={`/versions/${id}`} />
        </Group>
        {version.description ? <Text c="dimmed">{version.description}</Text> : null}
      </div>

      <section aria-labelledby="vp-h">
        <Title order={2} size="h3" id="vp-h" mb="xs">
          Preview
        </Title>
        <VersionPreview versionId={id} versionNumber={versionNumber} items={previewItems} truncatedCount={truncatedPreviewCount} />
      </section>

      <section aria-labelledby="vd-h">
        <Title order={2} size="h3" id="vd-h" mb="xs">
          Details
        </Title>
        <VersionForm id={id} description={version.description ?? ''} customFields={cf} defs={defs} />
      </section>

      <section aria-labelledby="rv-h">
        <Group gap="sm" mb="xs">
          <Title order={2} size="h3" id="rv-h">
            Review
          </Title>
          <ReviewBadge status={status} />
        </Group>
        <ReviewPanel versionId={id} status={status} createTaskDefault={createTaskDefault} onGithub={onGithub} />
        <VersionLinkedTasks versionId={id} reviewStatus={status} />
        <Title order={3} size="h4" mt="md" mb={4}>
          Review history
        </Title>
        {reviews.length === 0 ? (
          <Text size="sm">No review changes yet.</Text>
        ) : (
          <ul data-testid="review-history" aria-label="Review history, newest first" style={{ margin: 0, paddingLeft: 18 }}>
            {reviews.map((r) => (
              <li key={r.id} data-testid="review-history-item" data-status={r.status}>
                <ReviewBadge status={r.status} testId="review-history-status" /> <Text span size="xs" c="dimmed">{when(r.at)}</Text>
                {r.note ? <Text size="sm">{r.note}</Text> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="files-h">
        <Title order={2} size="h3" id="files-h" mb="xs">
          Files in this version
        </Title>
        {files.docs.length === 0 ? (
          <>
            <Text size="sm">No files in this version.</Text>
            <Hint>Search by name under Add files, below.</Hint>
          </>
        ) : (
          <Table aria-label="Files in this version" maw={720}>
            <TableThead>
              <TableTr>
                <TableTh scope="col">Name</TableTh>
                <TableTh scope="col">Path</TableTh>
                <TableTh scope="col">Published</TableTh>
                <TableTh scope="col">Actions</TableTh>
              </TableTr>
            </TableThead>
            <TableTbody>
              {files.docs.map((f) => {
                const s = states.get(String(f.id))
                return (
                  <TableTr key={f.id} data-testid="version-file">
                    <TableTd>
                      <Link prefetch={false} className="gg-link" href={`/files/${f.id}`}>
                        {f.name}
                      </Link>
                    </TableTd>
                    <TableTd>{f.relPath}</TableTd>
                    <TableTd>{s?.published ? <PublishBadge state={s.changedSincePublish ? 'changed' : 'published'} /> : 'not published'}</TableTd>
                    <TableTd>
                      <RemoveFileButton versionId={id} fileId={Number(f.id)} name={f.name} />
                    </TableTd>
                  </TableTr>
                )
              })}
            </TableTbody>
          </Table>
        )}
        {files.docs.some((f) => states.get(String(f.id))?.published) ? <Hint>A file that is published from this version cannot be removed from it.</Hint> : null}
        <Title order={3} size="h4" mt="md" mb={4}>
          Add files
        </Title>
        <AddFilesBox versionId={id} />
      </section>

      <section aria-labelledby="cmp-h">
        <Title order={2} size="h3" id="cmp-h" mb="xs">
          Compare
        </Title>
        <Hint>See a file from this version side by side with one from another version of the same asset.</Hint>
        <CompareAction
          versionId={id}
          total={files.docs.length}
          number={versionNumber}
          files={files.docs.filter((f) => f.status === 'present' && f.class !== 'code').map((f) => ({ id: Number(f.id), name: f.name }))}
          others={siblingVersions}
        />
      </section>

      <section aria-labelledby="pub-h">
        <Title order={2} size="h3" id="pub-h" mb="xs">
          Published outputs
        </Title>
        <Hint>Publishing records a file as released, with a checksum (fingerprint) of its contents so later changes can be flagged. No file is copied or changed. Publishing the same file again from this version supersedes the earlier record.</Hint>
        <PublishPanel versionId={id} files={files.docs.filter((f) => f.status === 'present').map((f) => ({ id: Number(f.id), name: f.name }))} />
        <Title order={3} size="h4" mt="md" mb={4}>
          Publish history
        </Title>
        {pubs.length === 0 ? (
          <Text size="sm">Nothing published yet.</Text>
        ) : (
          <ul data-testid="publish-history" aria-label="Publish history, newest first" style={{ margin: 0, paddingLeft: 18 }}>
            {(() => {
              const vaultStatus = getVaultStatusForPublishes(pubs.map((p) => p.id))
              return pubs.map((p) => (
                <li key={p.id} data-testid="publish-item" data-status={p.status}>
                  <Text span fw={600}>
                    {nameOf.get(idOf(p.file)) ?? `File ${idOf(p.file)}`}
                  </Text>{' '}
                  <Text span size="sm" title={p.status === 'current' ? undefined : 'Replaced by a later publish'}>
                    ({p.status === 'current' ? 'current' : 'superseded'})
                  </Text>{' '}
                  <Text span size="xs" c="dimmed">
                    {when(p.publishedAt)}
                  </Text>
                  {p.note ? <Text size="sm">{p.note}</Text> : null}
                  {vaultStatus[String(p.id)]?.archived ? <PublishVaultActions publishId={String(p.id)} /> : null}
                </li>
              ))
            })()}
          </ul>
        )}
      </section>

      <section aria-labelledby="vdel-h">
        <Title order={2} size="h3" id="vdel-h" mb="xs">
          Delete
        </Title>
        <DeleteEntity kind="version" id={id} name={`${asset} v${version.number}`} />
      </section>
      </Stack>
    </SplitPane>
  )
}
