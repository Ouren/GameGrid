import { Alert, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AssetActivityFeed } from '@/components/app/AssetActivityFeed'
import { BackLink } from '@/components/app/BackLink'
import { DeleteEntity, RemoveAssetFile } from '@/components/app/DeleteEntity'
import { AssetForm } from '@/components/app/EntityForms'
import { GameIcon } from '@/components/app/GameIcon'
import { NewVersionForm, type NewVersionQuickFile } from '@/components/app/NewVersionForm'
import { NoteThread } from '@/components/app/NoteThread'
import { Hint } from '@/components/app/PageHeader'
import { PinWorkButton } from '@/components/app/PinWorkButton'
import { ReviewBadge } from '@/components/app/ReviewBadge'
import { TaskList } from '@/components/app/TaskList'
import { VcsLockBadge } from '@/components/app/VcsLockBadge'
import { VersionProgressionCard } from '@/components/app/VersionProgressionCard'
import { fieldDefsFor, loadNotes, loadTaskData } from '@/components/app/serverHelpers'
import { SplitPane } from '@/components/app/SplitPane'
import { getAppPayload } from '@/lib/getAppPayload'
import { loadAssetActivity } from '@/model/assetActivity'
import type { VcsLockEntry } from '@/model/vcsLocks'
import { getLocksForFiles } from '@/model/vcsLocksService'
import { loadAssetVersionProgression } from '@/model/versionProgression'
import React from 'react'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Asset' }

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const id = Number(raw)
  const payload = await getAppPayload()
  const asset = await payload.findByID({ collection: 'assets', id, depth: 0 }).catch(() => null)
  if (!asset) notFound()

  const notes = await loadNotes(payload, 'assets', id)
  const [versions, defs, tasks, activity, progression] = await Promise.all([
    payload.find({ collection: 'versions', where: { asset: { equals: id } }, sort: '-number', limit: 200, depth: 0 }),
    fieldDefsFor(payload, 'assets'),
    loadTaskData(payload, { assetId: id }),
    loadAssetActivity(payload, id),
    loadAssetVersionProgression(payload, id),
  ])
  const latest = versions.docs[0] ?? null
  const latestFileIds = (latest?.files ?? []).map(idOf)
  const assetFileIds = (asset.files ?? []).map(idOf)
  const allNeededFileIds = [...new Set([...assetFileIds, ...latestFileIds])]
  const loadedFiles = allNeededFileIds.length
    ? await payload.find({ collection: 'files', where: { id: { in: allNeededFileIds } }, limit: 0, pagination: false, depth: 0 })
    : { docs: [] }
  const fileById = new Map(loadedFiles.docs.map((f) => [Number(f.id), f]))
  const files = { docs: assetFileIds.map((fid) => fileById.get(fid)).filter((f): f is NonNullable<typeof f> => Boolean(f)) }
  const vcsLocks = files.docs.length
    ? await getLocksForFiles(
        payload,
        files.docs.map((f) => ({ id: Number(f.id), sourceId: String(f.sourceId), relPath: String(f.relPath) })),
      ).catch(() => new Map<number, VcsLockEntry>())
    : new Map<number, VcsLockEntry>()
  const otherLocks = [...vcsLocks.values()].filter((l) => !l.isMine)
  const otherLockOwners = [...new Set(otherLocks.map((l) => l.owner))]
  const toQuick = (ids: number[]): NewVersionQuickFile[] =>
    ids
      .map((fid) => fileById.get(fid))
      .filter((f): f is NonNullable<typeof f> => !!f && f.status === 'present' && f.class !== 'code')
      .map((f) => ({ id: Number(f.id), name: f.name, relPath: f.relPath }))
  const latestVersionQuick = latest ? { number: latest.number ?? 0, files: toQuick(latestFileIds) } : null
  const assetFilesQuick = toQuick(assetFileIds)
  const nextVersionNumber = Math.max(latest?.number ?? 0, asset.lastVersionNumber ?? 0) + 1
  const cf = asset.customFields && typeof asset.customFields === 'object' && !Array.isArray(asset.customFields) ? (asset.customFields as Record<string, unknown>) : {}

  return (
    <SplitPane
      region="aside"
      side="right"
      label="Notes and tasks"
      height="calc(100vh - var(--gg-chrome, 32px) - var(--gg-drawer-row, 0px))"
      sideChildren={
        <Stack gap="lg">
      <section aria-labelledby="an-h">
        <Title order={2} size="h3" id="an-h" mb="xs">
          Notes
        </Title>
        <NoteThread targetType="assets" targetId={id} notes={notes.notes} me={notes.me} />
      </section>

      <section aria-labelledby="at-h">
        <Title order={2} size="h3" id="at-h" mb="xs">
          Tasks
        </Title>
        <TaskList projectId={tasks.projectId} tasks={tasks.tasks} assets={tasks.assets} versions={tasks.versions} defs={tasks.defs} fixed={{ assetId: id }} />
      </section>
        </Stack>
      }
    >
      <Stack gap="lg">
      <div>
        <BackLink list="/assets" label="Back to assets" />
        <Group gap="sm" mt="xs" wrap="nowrap" align="center">
          <GameIcon name="asset" size={32} />
          <Title order={1} data-testid="asset-title" style={{ minWidth: 0, overflowWrap: 'anywhere', flex: 1 }}>
            {asset.name}
          </Title>
          <PinWorkButton kind="asset" id={id} label={asset.name} href={`/assets/${id}`} />
        </Group>
      </div>

      <section aria-labelledby="as-h">
        <Title order={2} size="h3" id="as-h" mb="xs">
          Details
        </Title>
        <AssetForm id={id} name={asset.name} assetType={asset.assetType} status={asset.status} customFields={cf} defs={defs} />
      </section>

      <section aria-labelledby="av-h">
        <Title order={2} size="h3" id="av-h" mb="xs">
          Versions
        </Title>
        {versions.docs.length === 0 ? (
          <>
            <Text size="sm">No versions yet.</Text>
            <Hint>Use &ldquo;+ New version&rdquo; below, or tick files on the Files page and choose &ldquo;Add as new version of&hellip;&rdquo;.</Hint>
          </>
        ) : (
          <Table aria-label="Versions of this asset" maw={640} data-testid="asset-versions">
            <TableThead>
              <TableTr>
                <TableTh scope="col">Version</TableTh>
                <TableTh scope="col">Review</TableTh>
                <TableTh scope="col">Files</TableTh>
                <TableTh scope="col">Actions</TableTh>
              </TableTr>
            </TableThead>
            <TableTbody>
              {versions.docs.map((v) => (
                <TableTr key={v.id} data-testid="asset-version-row">
                  <TableTd>
                    <Link className="gg-link" href={`/versions/${v.id}`} data-testid="version-link">
                      v{v.number}
                      {v.description ? ` – ${v.description}` : ''}
                    </Link>
                  </TableTd>
                  <TableTd>
                    <ReviewBadge status={v.reviewStatus ?? 'pending'} testId="version-review-badge" />
                  </TableTd>
                  <TableTd>{(v.files ?? []).length}</TableTd>
                  <TableTd>
                    <DeleteEntity kind="version" id={Number(v.id)} name={`${asset.name} v${v.number}`} compact />
                  </TableTd>
                </TableTr>
              ))}
            </TableTbody>
          </Table>
        )}
        <NewVersionForm assetId={id} nextVersionNumber={nextVersionNumber} latestVersion={latestVersionQuick} assetFiles={assetFilesQuick} />
      </section>

      {progression.length >= 2 || progression.some((p) => p.totalBytes > 0 || p.totalTriangles > 0 || p.totalVramBytes > 0) ? (
        <section aria-labelledby="aprog-h">
          <Title order={2} size="h3" id="aprog-h" mb="xs">
            Spec Progression
          </Title>
          <VersionProgressionCard points={progression} />
        </section>
      ) : null}

      <section aria-labelledby="aa-h">
        <Title order={2} size="h3" id="aa-h" mb="xs">
          Activity
        </Title>
        <AssetActivityFeed events={activity} />
      </section>

      <section aria-labelledby="af-h">
        <Title order={2} size="h3" id="af-h" mb="xs">
          Files
        </Title>
        {otherLocks.length > 0 ? (
          <Alert color="orange" variant="light" mb="xs" data-testid="asset-vcs-lock-banner">
            {otherLocks.length} file{otherLocks.length === 1 ? '' : 's'} locked or checked out by {otherLockOwners.join(', ')}.
          </Alert>
        ) : null}
        {files.docs.length === 0 ? (
          <Text size="sm">No files.</Text>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="asset-files">
            {files.docs.map((f) => {
              const lock = vcsLocks.get(Number(f.id))
              return (
                <li key={f.id}>
                  <Link className="gg-link" href={`/files/${f.id}`}>
                    {f.name}
                  </Link>{' '}
                  {lock ? (
                    <>
                      <VcsLockBadge lock={lock} />{' '}
                    </>
                  ) : null}
                  <Text span size="xs" c="dimmed">
                    {f.relPath}
                  </Text>{' '}
                  <RemoveAssetFile assetId={id} fileId={Number(f.id)} name={f.name} />
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="ad-h">
        <Title order={2} size="h3" id="ad-h" mb="xs">
          Delete
        </Title>
        <DeleteEntity kind="asset" id={id} name={asset.name} />
      </section>

      </Stack>
    </SplitPane>
  )
}
