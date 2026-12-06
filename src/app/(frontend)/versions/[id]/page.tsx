import { Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import React from 'react'

import { BackLink } from '@/components/app/BackLink'
import { BudgetStrip } from '@/components/app/BudgetStrip'
import { CompareAction } from '@/components/app/CompareAction'
import { counterpart, previousVersion } from '@/components/app/compareTargets'
import { DeleteEntity } from '@/components/app/DeleteEntity'
import { VersionForm } from '@/components/app/EntityForms'
import { GameIcon } from '@/components/app/GameIcon'
import { Hint } from '@/components/app/PageHeader'
import { PublishBadge, ReviewBadge } from '@/components/app/ReviewBadge'
import { NoteThread } from '@/components/app/NoteThread'
import { TaskList } from '@/components/app/TaskList'
import { fieldDefsFor, loadNotes, loadTaskData } from '@/components/app/serverHelpers'
import { PublishPanel, ReviewPanel } from '@/components/app/VersionPanels'
import { VersionLinkedTasks } from '@/components/app/VersionLinkedTasks'
import { AddFilesBox, RemoveFileButton } from '@/components/app/VersionFiles'
import { VersionPreview, type VersionPreviewItem } from '@/components/app/VersionPreview'
import { getAppPayload } from '@/lib/getAppPayload'
import { getPublishState, publishHistory, reviewHistory } from '@/model'
import { evaluateFileBudget, type BudgetEvaluation, type BudgetViolation } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import { diffFileSpecs, extractFileSpecs, type FileSpecs } from '@/model/fileSpecs'
import { CHUNK } from '@/model/tx'
import { SplitPane } from '@/components/app/SplitPane'
import { getFilePreviews } from '@/preview/filePage'
import { taskSettings } from '@/tasks/actions'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Version' }

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : '')
const MAX_VERSION_PREVIEW_FILES = 50

export default async function VersionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const id = Number(raw)
  const payload = await getAppPayload()
  const version = await payload.findByID({ collection: 'versions', id, depth: 1 }).catch(() => null)
  if (!version) notFound()

  const fileIds = (version.files ?? []).map(idOf)
  const notes = await loadNotes(payload, 'versions', id)
  const [defs, tasks] = await Promise.all([fieldDefsFor(payload, 'versions'), loadTaskData(payload, { versionId: id })])
  const cf = version.customFields && typeof version.customFields === 'object' && !Array.isArray(version.customFields) ? (version.customFields as Record<string, unknown>) : {}
  const [files, reviews, pubs, states] = await Promise.all([
    fileIds.length ? payload.find({ collection: 'files', where: { id: { in: fileIds } }, limit: 0, pagination: false, depth: 0 }) : { docs: [] },
    reviewHistory(payload, id),
    publishHistory(payload, id),
    getPublishState(payload, fileIds),
  ])
  // The asset's other versions, for the Compare action and inline v(n-1) preview compare.
  const siblings = (await payload.find({ collection: 'versions', where: { and: [{ asset: { equals: idOf(version.asset) } }, { id: { not_equals: id } }] }, sort: '-number', limit: 200, depth: 0, select: { number: true, files: true } })).docs
  const siblingFileIds = [...new Set(siblings.flatMap((s) => (s.files ?? []).map(idOf)))]
  const siblingNames = new Map(
    (siblingFileIds.length ? (await payload.find({ collection: 'files', where: { id: { in: siblingFileIds } }, limit: 0, pagination: false, depth: 0, select: { name: true, status: true, class: true } })).docs : [])
      .filter((f) => f.status === 'present' && f.class !== 'code')
      .map((f) => [Number(f.id), String(f.name)]),
  )
  const versionNumber = version.number ?? 0
  const siblingVersions = siblings.map((s) => ({
    versionId: Number(s.id),
    number: s.number ?? 0,
    files: (s.files ?? []).map(idOf).filter((f) => siblingNames.has(f)).map((f) => ({ id: f, name: siblingNames.get(f)! })),
  }))
  const prevCandidate = previousVersion(versionNumber, siblingVersions.filter((v) => v.files.length > 0))
  const prevVersion = prevCandidate && prevCandidate.number < versionNumber ? prevCandidate : null

  const previewDocs = files.docs.slice(0, MAX_VERSION_PREVIEW_FILES)
  const truncatedPreviewCount = Math.max(0, files.docs.length - previewDocs.length)
  const counterparts = new Map<number, { id: number; name: string }>()
  if (prevVersion) {
    for (const f of previewDocs) {
      if (f.status !== 'present' || f.class === 'code') continue
      const match = counterpart({ id: Number(f.id), name: f.name }, prevVersion.files)
      if (match) counterparts.set(Number(f.id), match)
    }
  }
  const currentPreviewIds = previewDocs.filter((f) => f.status === 'present' && f.class !== 'code').map((f) => Number(f.id))
  const prevPreviewIds = [...new Set([...counterparts.values()].map((c) => c.id))]
  const allMetaIds = [...new Set([...currentPreviewIds, ...prevPreviewIds])].map(String)
  const [currentPreviews, prevPreviews, activeBudgets, metaDocs] = await Promise.all([
    getFilePreviews(payload, currentPreviewIds),
    getFilePreviews(payload, prevPreviewIds, { inCompare: true }),
    getActiveBudgets(payload, tasks.projectId).catch(() => null),
    (async () => {
      const rows: { fileRecordId: string; analyzer: string; data?: unknown; error?: string | null }[] = []
      for (let i = 0; i < allMetaIds.length; i += CHUNK) {
        const res = await payload.find({
          collection: 'file-metadata',
          where: { fileRecordId: { in: allMetaIds.slice(i, i + CHUNK) } },
          select: { fileRecordId: true, analyzer: true, data: true, error: true },
          limit: 0,
          pagination: false,
          depth: 0,
        })
        for (const m of res.docs) {
          rows.push({ fileRecordId: String(m.fileRecordId), analyzer: m.analyzer, data: m.data, error: m.error })
        }
      }
      return rows
    })(),
  ])
  const metaByFileId = new Map<number, { analyzer: string; data?: unknown; error?: string | null }[]>()
  for (const m of metaDocs) {
    const fid = Number(m.fileRecordId)
    const list = metaByFileId.get(fid)
    if (list) list.push(m)
    else metaByFileId.set(fid, [m])
  }
  const prevFileById = new Map(siblingVersions.flatMap((v) => v.files.map((f) => [f.id, f] as const)))
  const specsById = new Map<number, FileSpecs>()
  for (const f of previewDocs) {
    specsById.set(Number(f.id), extractFileSpecs({ ext: f.ext, assetType: f.assetType, size: f.size }, metaByFileId.get(Number(f.id)) ?? []))
  }
  for (const prevId of prevPreviewIds) {
    const pf = prevFileById.get(prevId)
    const ext = pf?.name.split('.').pop() ?? ''
    specsById.set(prevId, extractFileSpecs({ ext }, metaByFileId.get(prevId) ?? []))
  }

  const previewItems: VersionPreviewItem[] = previewDocs.map((f) => {
    const fid = Number(f.id)
    const isCode = f.class === 'code'
    const source = isCode || f.status !== 'present' ? null : (currentPreviews.get(fid) ?? null)
    const match = prevVersion ? counterparts.get(fid) : undefined
    const prevSource = match ? prevPreviews.get(match.id) : undefined
    const currSpecs = specsById.get(fid)
    const itemRows = metaByFileId.get(fid) ?? []
    const isGmSprite = itemRows.some((r) => !r.error && r.analyzer === 'gamemaker' && (r.data as Record<string, unknown> | undefined)?.resourceType === 'sprite')
    const budget =
      activeBudgets && currSpecs && !isCode && f.status === 'present' && currSpecs.sourceScope !== 'composed' && currSpecs.category !== 'other' && currSpecs.category !== 'engine'
        ? evaluateFileBudget(currSpecs, activeBudgets.active, { assetType: f.assetType, isGameMakerSprite: isGmSprite })
        : null
    const prevSpecs = match ? specsById.get(match.id) ?? null : null
    const deltas = currSpecs && prevSpecs ? diffFileSpecs(prevSpecs, currSpecs) : undefined
    return {
      id: fid,
      name: f.name,
      relPath: f.relPath,
      status: f.status,
      isCode,
      source,
      budget,
      deltas,
      previous:
        prevVersion && match && prevSource
          ? {
              versionId: prevVersion.versionId,
              versionNumber: prevVersion.number,
              fileId: match.id,
              fileName: match.name,
              source: prevSource,
            }
          : null,
    }
  })
  const evaluatedBudgets = previewItems.filter((item): item is VersionPreviewItem & { budget: BudgetEvaluation } => Boolean(item.budget))
  const versionViolations: BudgetViolation[] = evaluatedBudgets.flatMap((item) =>
    item.budget.violations.map((v) => ({ ...v, message: `${item.name}: ${v.message}` })),
  )
  const anyNaniteExempt = evaluatedBudgets.some((item) => item.budget.naniteExempt)
  const versionBudgetEvaluation: BudgetEvaluation | null = evaluatedBudgets.length
    ? {
        status: versionViolations.length > 0 ? 'warn' : anyNaniteExempt ? 'nanite-exempt' : 'within',
        naniteExempt: anyNaniteExempt,
        violations: versionViolations,
      }
    : null

  const nameOf = new Map(files.docs.map((f) => [f.id, f.name]))
  const asset = typeof version.asset === 'object' && version.asset ? version.asset.name : `Asset ${idOf(version.asset)}`
  const status = version.reviewStatus ?? 'pending'
  const projectOfTasks = await payload.findByID({ collection: 'projects', id: tasks.projectId, depth: 0 }).catch(() => null)
  const createTaskDefault = taskSettings(projectOfTasks).reviewToTask
  // A project connected to GitHub: the review's new task offers Create on GitHub (on the task, with its confirmation).
  const onGithub = (await payload.count({ collection: 'task-connections' as never, where: { project: { equals: tasks.projectId } } as never })).totalDocs > 0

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
        <Group gap="sm" mt="xs" wrap="nowrap">
          <GameIcon name="version" size={40} />
          <Title order={1} data-testid="version-title" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
            {asset} v{version.number}
          </Title>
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
        {versionBudgetEvaluation ? <div style={{ marginBottom: 8 }}><BudgetStrip evaluation={versionBudgetEvaluation} scopeLabel="Version budgets" /></div> : null}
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
                      <Link className="gg-link" href={`/files/${f.id}`}>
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
        {versionBudgetEvaluation ? <div style={{ marginBottom: 8 }}><BudgetStrip evaluation={versionBudgetEvaluation} scopeLabel="Publish budgets" /></div> : null}
        <PublishPanel versionId={id} files={files.docs.filter((f) => f.status === 'present').map((f) => ({ id: Number(f.id), name: f.name }))} />
        <Title order={3} size="h4" mt="md" mb={4}>
          Publish history
        </Title>
        {pubs.length === 0 ? (
          <Text size="sm">Nothing published yet.</Text>
        ) : (
          <ul data-testid="publish-history" aria-label="Publish history, newest first" style={{ margin: 0, paddingLeft: 18 }}>
            {pubs.map((p) => (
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
              </li>
            ))}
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
