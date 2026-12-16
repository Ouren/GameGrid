import { Code, Divider, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import React from 'react'

import { BackLink } from '@/components/app/BackLink'
import { DependencyGraph } from '@/components/app/DependencyGraph'
import { BudgetStrip } from '@/components/app/BudgetStrip'
import { FileTabs } from '@/components/app/FileTabs'
import { FileTabsRight } from '@/components/app/FileTabsRight'
import { GameMakerCard } from '@/components/app/GameMakerCard'
import { SpecCard } from '@/components/app/SpecCard'
import { TypeIcon } from '@/components/app/TypeIcon'
import { Hint } from '@/components/app/PageHeader'
import { LinkedFiles, StaleBadge } from '@/components/app/LinkedFiles'
import { loadLinkedFiles } from '@/components/app/loadLinkedFiles'
import { loadNamingView } from '@/components/app/loadNamingView'
import { NamingSection } from '@/components/app/NamingSection'
import { formatSize } from '@/components/app/format'
import { OpenReveal } from '@/components/app/OpenReveal'
import type { EnginePathHint } from '@/lib/enginePaths'
import { ReviewBadge } from '@/components/app/ReviewBadge'
import { FocusReporter } from '@/components/app/runtimeActivity'
import { TagEditor } from '@/components/app/TagEditor'
import { TaskList } from '@/components/app/TaskList'
import { FileTaskLink } from '@/components/app/TaskPicker'
import { loadTaskData } from '@/components/app/serverHelpers'
import { getRequestProfile } from '@/components/app/workspaceContext'
import { PreviewWithPrefs } from '@/components/app/PreviewWithPrefs'
import { QuakeLinks } from '@/components/preview/quake/QuakeLinks'
import { QuakeLinksLoader } from '@/components/preview/quake/QuakeLinksLoader'
import { linksRevision } from '@/preview/quakeLinks'
import '@/analysis/unrealKinds'
import { GodotFactsCard } from '@/components/app/GodotFactsCard'
import '@/components/app/godotReferenceKinds'
import { godotFacts } from '@/components/app/godotFactsView'
import { UsedByPanel, UsesPanel } from '@/components/app/ReferencePanels'
import { QuakeFactsCard } from '@/components/app/QuakeFactsCard'
import { quakeFacts } from '@/components/app/quakeFactsView'
import { UnrealFactsCard } from '@/components/app/UnrealFactsCard'
import { unrealFacts } from '@/components/app/unrealFactsView'
import '@/analysis/unityKinds'
import '@/analysis/blenderKinds'
import '@/analysis/usdKinds'
import '@/analysis/audioMiddlewareKinds'
import { AudioMiddlewareCard } from '@/components/app/AudioMiddlewareCard'
import { audioMiddlewareFacts } from '@/components/app/audioMiddlewareView'
import { BlenderFactsCard } from '@/components/app/BlenderFactsCard'
import { blenderFacts } from '@/components/app/blenderFactsView'
import { UnityFactsCard } from '@/components/app/UnityFactsCard'
import { unityFacts } from '@/components/app/unityFactsView'
import { UsdFactsCard } from '@/components/app/UsdFactsCard'
import { usdFacts } from '@/components/app/usdFactsView'
import { getAppPayload } from '@/lib/getAppPayload'
import { effectiveTags, versionsForFile } from '@/model'
import { evaluateFileBudget } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import { deriveEngineSubtype, extractFileSpecs } from '@/model/fileSpecs'
import { describeGameMakerView } from '@/model/gamemakerView'
import { evaluateSceneBreakdown } from '@/model/breakdown'
import { SIDECAR_KINDS, USES_LIMIT, usedBy, usesOf } from '@/model/references'
import { PinWorkButton } from '@/components/app/PinWorkButton'
import { PbrSetCard } from '@/components/app/PbrSetCard'
import { SceneBreakdownCard } from '@/components/app/SceneBreakdownCard'
import { SplitPane } from '@/components/app/SplitPane'
import { detectPbrTextureSet } from '@/model/pbrSets'
import { EXPORT_LINKS_ANALYZER, STALE_TAG } from '@/indexer/exportLinks'
import { getFilePageWithLinks } from '@/preview/filePage'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'File' }

export default async function FileDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await params
  if (!/^\d+$/.test(rawId)) notFound()
  const id = Number(rawId)

  const payload = await getAppPayload()
  const file = await payload.findByID({ collection: 'files', id, depth: 0 }).catch(() => null)
  if (!file) notFound()

  const tasks = await loadTaskData(payload, { fileId: id })
  // The profile's chosen file-size units (KiB/MiB or kB/MB), same as the Files list.
  const sizeUnits = (await getRequestProfile(payload).catch(() => null))?.prefs.units.fileSize ?? 'iec'
  const isCode = file.class === 'code'

  const [versions, tags, hiddenOverrides, metadata, { source, links }, uses, used, importOf, unityMetaOf] = await Promise.all([
    versionsForFile(payload, id),
    effectiveTags(payload, { relationTo: 'files', value: id }),
    payload.find({
      collection: 'tag-overrides',
      where: { and: [{ targetKey: { equals: `files:${id}` } }, { action: { equals: 'remove' } }] },
      limit: 0,
      pagination: false,
      depth: 1,
    }),
    payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, limit: 0, pagination: false, depth: 0 }),
    getFilePageWithLinks(payload, file),
    // Index lookups only: nothing is read from the file, so code files get them too.
    usesOf(payload, String(id), { limit: USES_LIMIT }),
    usedBy(payload, String(id), { excludeKinds: SIDECAR_KINDS, limit: 50 }),
    usedBy(payload, String(id), { kinds: ['import-of'], limit: 1 }),
    usedBy(payload, String(id), { kinds: ['meta-of'], limit: 1 }),
  ])
  const assetIds = [...new Set(versions.map((v) => Number(typeof v.asset === 'object' && v.asset ? v.asset.id : v.asset)))]
  const assetNames = new Map((assetIds.length ? (await payload.find({ collection: 'assets', where: { id: { in: assetIds } }, limit: 0, pagination: false, depth: 0, select: { name: true } })).docs : []).map((a) => [Number(a.id), String(a.name)]))
  // The Godot import record beside this file, when there is one.
  const sidecarId = importOf.rows[0]?.source.id
  const importRow = sidecarId
    ? (await payload.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: sidecarId } }, { analyzer: { equals: 'godot-sidecar' } }] }, limit: 1, pagination: false, depth: 0 })).docs[0]
    : undefined
  const importFacts = importRow && !importRow.error ? godotFacts('godot-sidecar', importRow.data) : null
  // The Unity .meta record beside this file, when there is one.
  const unitySidecarId = unityMetaOf.rows[0]?.source.id
  const unityMetaRow = unitySidecarId
    ? (await payload.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: unitySidecarId } }, { analyzer: { equals: 'unity-meta' } }] }, limit: 1, pagination: false, depth: 0 })).docs[0]
    : undefined
  const unityMetaFacts = unityMetaRow && !unityMetaRow.error ? unityFacts('unity-meta', unityMetaRow.data) : null
  // Used by is shown when something refers to the file, or when the file is itself an engine file that emits references (so "nothing refers to it" can be said).
  const breakdown = !isCode && uses.length > 0 ? await evaluateSceneBreakdown(payload, id) : null
  const pbrSet = !isCode ? await detectPbrTextureSet(payload, { id, sourceId: String(file.sourceId), relPath: String(file.relPath), name: String(file.name) }).catch(() => null) : null
  const showUsedBy = used.rows.length > 0 || uses.length > 0 || metadata.docs.some((m) => m.analyzer === 'godot' || m.analyzer === 'godot-shader' || m.analyzer === 'godot-sidecar' || m.analyzer === 'gamemaker' || m.analyzer === 'unreal' || m.analyzer === 'unity' || m.analyzer === 'unity-meta' || m.analyzer === 'unity-project' || m.analyzer === 'blender' || m.analyzer === 'usd' || m.analyzer === 'audio-middleware')
  const linksRow = metadata.docs.find((m) => m.analyzer === EXPORT_LINKS_ANALYZER)
  const linked = await loadLinkedFiles(payload, id, file.relPath, linksRow?.data)
  const namingRow = metadata.docs.find((m) => m.analyzer === 'naming')
  const naming = await loadNamingView(payload, file.sourceId, namingRow?.data)
  // Links and naming have their own sections; the other analyzers' output is shown as data.
  const analysis = metadata.docs.filter((m) => m !== linksRow && m !== namingRow)
  const metaMap = new Map<string, Record<string, unknown>>()
  for (const m of analysis) {
    if (!m.error && m.data && typeof m.data === 'object' && !Array.isArray(m.data)) {
      metaMap.set(m.analyzer, m.data as Record<string, unknown>)
    }
  }
  const { subtypeLabel: rawSubtype, kindHint } = deriveEngineSubtype(metaMap)
  const subtypeLabel = rawSubtype ?? null
  const gmRow = analysis.find((m) => m.analyzer === 'gamemaker' && !m.error)
  const gmView = gmRow ? describeGameMakerView(file.relPath, gmRow.data) : null
  const specs = extractFileSpecs({ ext: file.ext, assetType: file.assetType, size: file.size }, analysis)
  const activeBudgets = !isCode && specs.sourceScope !== 'composed' ? await getActiveBudgets(payload, tasks.projectId).catch(() => null) : null
  const budgetEval =
    activeBudgets && specs.category !== 'other' && specs.category !== 'engine'
      ? evaluateFileBudget(specs, activeBudgets.active, {
          assetType: file.assetType,
          isGameMakerSprite: metaMap.get('gamemaker')?.resourceType === 'sprite',
        })
      : null
  const isStale = tags.some((t) => t.name === STALE_TAG)
  const engineHint: EnginePathHint | null =
    importFacts || metaMap.has('godot') || metaMap.has('godot-shader') || metaMap.has('godot-sidecar')
      ? 'godot'
      : unityMetaFacts || metaMap.has('unity') || metaMap.has('unity-meta') || metaMap.has('unity-project')
        ? 'unity'
        : metaMap.has('unreal')
          ? 'unreal'
          : gmView
            ? 'gamemaker'
            : null
  const hidden = hiddenOverrides.docs.map((o) => (typeof o.tag === 'object' && o.tag ? o.tag.name : '')).filter(Boolean)
  const linksCount = versions.length + linked.madeFrom.length + linked.exportsTotal + uses.length + used.total
  const tasksCount = tasks.tasks.length

  const inspectContent = (
    <>
      {budgetEval ? <BudgetStrip evaluation={budgetEval} scopeLabel="Budget" /> : null}
      <SpecCard specs={specs} subtype={subtypeLabel} />
      {pbrSet ? <PbrSetCard pbrSet={pbrSet} currentFileId={id} /> : null}

      <section aria-labelledby="info-h">
        <Title order={2} size="h3" id="info-h" mb="xs">
          Details
        </Title>
        <Table aria-label="File details" withRowBorders>
          <TableTbody>
            <TableTr>
              <TableTh scope="row" w="30%">Type</TableTh>
              <TableTd>{isCode ? 'Code files are tracked, not previewed.' : subtypeLabel ? `${subtypeLabel} (${file.assetType})` : file.assetType}</TableTd>
            </TableTr>
            <TableTr>
              <TableTh scope="row">Size</TableTh>
              <TableTd>{formatSize(file.size, sizeUnits)}</TableTd>
            </TableTr>
            <TableTr>
              <TableTh scope="row">Status</TableTh>
              <TableTd>{file.status}</TableTd>
            </TableTr>
            <TableTr>
              <TableTh scope="row" title="A fingerprint of the file's contents">
                Checksum
              </TableTh>
              <TableTd>{file.checksum ?? 'not computed yet'}</TableTd>
            </TableTr>
          </TableTbody>
        </Table>
      </section>

      {naming && !isCode ? <NamingSection view={naming} /> : null}

      <section aria-labelledby="tags-h">
        <Title order={2} size="h3" id="tags-h" mb="xs">
          Tags
        </Title>
        <Hint>GameGrid derives some tags from the file; you can add your own. Hiding or adding a tag is kept when the file is analyzed again.</Hint>
        <TagEditor fileId={id} tags={tags} hidden={hidden} />
      </section>

      {importFacts ? (
        <section aria-labelledby="imp-h" data-testid="godot-import-card">
          <Title order={2} size="h3" id="imp-h" mb="xs">
            Imported by Godot
          </Title>
          <GodotFactsCard facts={importFacts} />
        </section>
      ) : null}

      {unityMetaFacts ? (
        <section aria-labelledby="uimp-h" data-testid="unity-import-card">
          <Title order={2} size="h3" id="uimp-h" mb="xs">
            Imported by Unity
          </Title>
          <UnityFactsCard facts={unityMetaFacts} />
        </section>
      ) : null}

      {analysis.length > 0 ? (
        <section aria-labelledby="meta-h">
          <Divider mb="sm" />
          <Title order={2} size="h3" id="meta-h" mb="xs">
            Analysis
          </Title>
          <Hint>What each analyzer read from this file.</Hint>
          <Stack gap="sm">
            {analysis.map((m) => {
              const qFacts = m.error ? null : quakeFacts(m.analyzer, m.data)
              const gFacts = m.error || qFacts ? null : godotFacts(m.analyzer, m.data)
              const uFacts = m.error || qFacts || gFacts ? null : unrealFacts(m.analyzer, m.data)
              const unFacts = m.error || qFacts || gFacts || uFacts ? null : unityFacts(m.analyzer, m.data)
              const bFacts = m.error || qFacts || gFacts || uFacts || unFacts ? null : blenderFacts(m.analyzer, m.data)
              const usdF = m.error || qFacts || gFacts || uFacts || unFacts || bFacts ? null : usdFacts(m.analyzer, m.data)
              const mwFacts = m.error || qFacts || gFacts || uFacts || unFacts || bFacts || usdF ? null : audioMiddlewareFacts(m.analyzer, m.data)
              const facts = qFacts ?? gFacts ?? uFacts ?? unFacts ?? bFacts ?? usdF ?? mwFacts
              const stored = (
                <Code block aria-label={`${m.analyzer} metadata`}>
                  {JSON.stringify(m.data ?? {}, null, 2)}
                </Code>
              )
              return (
                <div key={m.id} data-testid="metadata-block">
                  {facts ? (
                    <>
                      {qFacts ? (
                        <QuakeFactsCard facts={qFacts} />
                      ) : gFacts ? (
                        <GodotFactsCard facts={gFacts} />
                      ) : uFacts ? (
                        <UnrealFactsCard facts={uFacts} />
                      ) : unFacts ? (
                        <UnityFactsCard facts={unFacts} />
                      ) : bFacts ? (
                        <BlenderFactsCard facts={bFacts} />
                      ) : usdF ? (
                        <UsdFactsCard facts={usdF} />
                      ) : (
                        <AudioMiddlewareCard facts={mwFacts!} />
                      )}
                      <details data-testid="technical-details">
                        <summary>Technical details</summary>
                        {stored}
                      </details>
                    </>
                  ) : m === gmRow && gmView ? (
                    <>
                      <GameMakerCard view={gmView} />
                      <details data-testid="technical-details">
                        <summary>Technical details</summary>
                        {stored}
                      </details>
                    </>
                  ) : m.analyzer === 'audio' && !m.error ? (
                    <>
                      <Text fw={600}>Audio</Text>
                      <details data-testid="technical-details">
                        <summary>Technical details</summary>
                        {stored}
                      </details>
                    </>
                  ) : m.error ? (
                    <>
                      <Text fw={600}>{m.analyzer}</Text>
                      <Text c="red">Could not read this file: {m.error}</Text>
                    </>
                  ) : (
                    <details data-testid="technical-details">
                      <summary>Technical details ({m.analyzer})</summary>
                      {stored}
                    </details>
                  )}
                </div>
              )
            })}
          </Stack>
        </section>
      ) : null}
    </>
  )

  const linksContent = (
    <>
      <section aria-labelledby="ver-h">
        <Title order={2} size="h3" id="ver-h" mb="xs">
          Versions
        </Title>
        {versions.length === 0 ? (
          <>
            <Text size="sm">This file is not part of any version.</Text>
            {isCode ? null : <Hint>To add it to one, tick it on the Files page, then create an asset from it or add it as a new version of an asset.</Hint>}
          </>
        ) : (
          <Table data-testid="file-versions" aria-label="Versions this file is in" withRowBorders>
            <TableThead>
              <TableTr>
                <TableTh>Version</TableTh>
                <TableTh>Review</TableTh>
              </TableTr>
            </TableThead>
            <TableTbody>
              {versions.slice(0, 50).map((v) => (
                <TableTr key={v.id}>
                  <TableTd>
                    <Link className="gg-link" href={`/versions/${v.id}`} data-testid="version-link">
                      {assetNames.get(Number(typeof v.asset === 'object' && v.asset ? v.asset.id : v.asset)) ?? 'Asset'} v{v.number}
                    </Link>
                  </TableTd>
                  <TableTd>
                    <ReviewBadge status={v.reviewStatus ?? 'pending'} testId="version-review-badge" />
                  </TableTd>
                </TableTr>
              ))}
            </TableTbody>
          </Table>
        )}
      </section>

      <LinkedFiles madeFrom={linked.madeFrom} exports={linked.exports} exportsTotal={linked.exportsTotal} />

      {breakdown ? <SceneBreakdownCard breakdown={breakdown} /> : null}
      {uses.length > 0 || used.rows.length > 0 ? <DependencyGraph fileId={String(id)} /> : null}
      <UsesPanel rows={uses} />
      {showUsedBy ? <UsedByPanel fileId={id} used={used} /> : null}
    </>
  )

  const tasksContent = (
    <section aria-labelledby="ft-h">
      <Title order={2} size="h3" id="ft-h" mb="xs">
        Tasks
      </Title>
      <FileTaskLink fileId={id} projectId={tasks.projectId} linkedTaskIds={tasks.tasks.map((t) => t.id)} />
      <TaskList projectId={tasks.projectId} tasks={tasks.tasks} assets={tasks.assets} versions={tasks.versions} defs={tasks.defs} fixed={{ fileId: id }} />
    </section>
  )

  return (
    <SplitPane
      region="meta"
      side="right"
      label="Details"
      height="calc(100vh - var(--gg-chrome, 32px) - var(--gg-drawer-row, 0px))"
      sideChildren={
        <FileTabsRight
          pinned={
            <Stack gap={4}>
              <OpenReveal fileId={id} isCode={isCode} ext={file.ext ?? undefined} relPath={file.relPath} engineHint={engineHint} />
              {isStale ? (
                <Text size="sm">
                  <StaleBadge /> A file it was made from has changed since this export was written.
                </Text>
              ) : null}
            </Stack>
          }
          inspect={inspectContent}
          links={linksContent}
          tasks={tasksContent}
          linksCount={linksCount}
          linksCountIsLowerBound={used.totalIsLowerBound}
          tasksCount={tasksCount}
        />
      }
    >
      <Stack gap="lg">
      <FocusReporter fileId={id} />
      <div>
        <BackLink list="/files" label="Back to files" />
        <Group gap="sm" mt="xs" wrap="nowrap" align="center">
          <TypeIcon type={file.assetType} name={file.name} hint={kindHint} size={32} />
          <Title order={1} data-testid="file-title" style={{ minWidth: 0, overflowWrap: 'anywhere', flex: 1 }}>
            {file.name}
          </Title>
          <PinWorkButton kind="file" id={id} label={file.name} href={`/files/${id}`} />
        </Group>
        <Text c="dimmed">{file.relPath}</Text>
      </div>
      {links && 'view' in links ? <QuakeLinks view={links.view} /> : null}
      {links && 'finding' in links ? <QuakeLinksLoader key={id} fileId={id} finding={links.finding} revision={linksRevision(file.checksum, metadata.docs)} /> : null}

      <FileTabs
        fileId={id}
        preview={
          <section aria-label="Preview">
            {source ? (
              <PreviewWithPrefs source={source} />
            ) : (
              <Text data-testid="excluded-code">
                {isCode ? 'Code files are tracked, not previewed.' : 'No preview available for this file.'}
              </Text>
            )}
          </section>
        }
      />

      </Stack>
    </SplitPane>
  )
}
