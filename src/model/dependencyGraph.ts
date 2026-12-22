/**
 * Multi-hop dependency & impact graph builder for /files/[id]/graph.
 * Read-only, indexed traversal over existing `references` and `files` rows.
 */
import type { Payload } from 'payload'

import { fileKind, type FileKind } from '@/lib/fileKind'
import { incomingForMany, outgoingForMany, referenceKindLabels, SIDECAR_KINDS, type GraphEdge } from '@/model/references'
import { chunked } from '@/model/tx'
import { projectSources } from '@/naming/active'

export type GraphDirection = 'both' | 'uses' | 'usedBy'

export const VALID_GRAPH_DIRECTIONS: ReadonlySet<GraphDirection> = new Set(['both', 'uses', 'usedBy'])

/** Shared query-param parser for `/files/:id/graph` and `/agent/v1/files/:id/graph`. */
export function parseGraphQuery(
  params: URLSearchParams,
): { ok: true; direction: GraphDirection; maxDepth: number } | { ok: false; error: string } {
  const dirRaw = params.get('dir')
  const direction: GraphDirection = dirRaw === null ? 'both' : (dirRaw as GraphDirection)
  if (!VALID_GRAPH_DIRECTIONS.has(direction)) {
    return { ok: false, error: 'invalid direction' }
  }
  const depthRaw = params.get('depth')
  let maxDepth = DEFAULT_MAX_DEPTH
  if (depthRaw !== null) {
    if (depthRaw !== '1' && depthRaw !== '2' && depthRaw !== '3') {
      return { ok: false, error: 'invalid depth' }
    }
    maxDepth = Number(depthRaw)
  }
  return { ok: true, direction, maxDepth }
}

export interface WorkspaceGraphFileItem {
  id: string
  name: string
  relPath: string
  assetType: string
  incomingCount: number
  outgoingCount: number
  totalRefs: number
}

export interface WorkspaceGraphIndex {
  hasFolders: boolean
  files: WorkspaceGraphFileItem[]
  initialFileId: string | null
}

export interface DependencyGraphNode {
  id: string
  fileId: string | null
  name: string
  relPath: string
  assetType: string
  kind: FileKind
  depth: number
  missing: boolean
  ambiguous: boolean
}

export interface DependencyGraphEdge {
  id: string
  from: string
  to: string
  kind: string
  kindLabel: string
  via: string
  ambiguous: boolean
}

export interface DependencyGraphResult {
  rootId: string
  direction: GraphDirection
  maxDepth: number
  nodes: DependencyGraphNode[]
  edges: DependencyGraphEdge[]
  upstreamCount: number
  downstreamCount: number
  missingCount: number
  truncated: boolean
}

export interface LoadDependencyGraphOptions {
  direction?: GraphDirection
  maxDepth?: number
  maxNodes?: number
}

interface FileRecord {
  id: string | number
  name?: string | null
  relPath?: string | null
  assetType?: string | null
  status?: string | null
}

const FILE_SELECT = { name: true, relPath: true, assetType: true, status: true } as const
const DEFAULT_MAX_DEPTH = 2
const MAX_ALLOWED_DEPTH = 3
const DEFAULT_MAX_NODES = 80
const MAX_ALLOWED_NODES = 200

const toQueryId = (id: string): number | string => (/^\d+$/.test(id) ? Number(id) : id)

function baseNameOf(relPath: string): string {
  const norm = relPath.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  return idx < 0 ? norm : norm.slice(idx + 1)
}

async function loadFileRecords(payload: Payload, ids: readonly string[]): Promise<Map<string, FileRecord>> {
  const out = new Map<string, FileRecord>()
  const unique = [...new Set(ids)]
  for (const part of chunked(unique)) {
    const res = await payload.find({
      collection: 'files',
      where: { id: { in: part.map(toQueryId) } },
      select: FILE_SELECT,
      limit: part.length,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of res.docs as FileRecord[]) {
      out.set(String(doc.id), doc)
    }
  }
  return out
}

/**
 * Traverses upstream consumers (negative depth) and downstream dependencies (positive depth)
 * around `rootFileId`, excluding sidecar meta/uid/import links and capping at `maxNodes`.
 */
export async function loadDependencyGraph(
  payload: Payload,
  rootFileId: string,
  opts?: LoadDependencyGraphOptions,
): Promise<DependencyGraphResult | null> {
  const direction: GraphDirection = opts?.direction ?? 'both'
  const maxDepth = Math.max(1, Math.min(MAX_ALLOWED_DEPTH, Math.trunc(opts?.maxDepth ?? DEFAULT_MAX_DEPTH)))
  const maxNodes = Math.max(2, Math.min(MAX_ALLOWED_NODES, Math.trunc(opts?.maxNodes ?? DEFAULT_MAX_NODES)))

  const rootRes = await payload.find({
    collection: 'files',
    where: { id: { equals: toQueryId(rootFileId) } },
    select: FILE_SELECT,
    limit: 1,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const rootDoc = rootRes.docs[0] as FileRecord | undefined
  if (!rootDoc) return null

  const rootId = String(rootDoc.id)
  const nodeDepth = new Map<string, number>([[rootId, 0]])
  const syntheticMissing = new Map<string, DependencyGraphNode>()
  const ambiguousNodes = new Set<string>()
  const edges: DependencyGraphEdge[] = []
  const seenEdges = new Set<string>()
  let truncated = false

  const totalNodes = () => nodeDepth.size + syntheticMissing.size

  const pushEdge = (edge: GraphEdge, from: string, to: string) => {
    const key = `${from}\0${to}\0${edge.kind}\0${edge.via}`
    if (seenEdges.has(key)) return
    seenEdges.add(key)
    edges.push({
      id: edge.id,
      from,
      to,
      kind: edge.kind,
      kindLabel: referenceKindLabels(edge.kind, edge.analyzer).uses,
      via: edge.via ?? '',
      ambiguous: edge.ambiguous,
    })
  }

  const knownRecords = new Map<string, FileRecord>([[rootId, rootDoc]])
  const visitedUp = new Set<string>([rootId])
  const visitedDown = new Set<string>([rootId])

  let upstreamTruncated = false
  if (direction === 'both' || direction === 'usedBy') {
    let frontier = [rootId]
    for (let hop = 1; hop <= maxDepth && frontier.length > 0 && !upstreamTruncated; hop++) {
      const incoming = await incomingForMany(payload, frontier, { excludeKinds: SIDECAR_KINDS })
      const unknownIds: string[] = []
      const queuedUnknown = new Set<string>()
      for (const targetId of frontier) {
        for (const edge of incoming.get(targetId) ?? []) {
          const srcId = String(edge.sourceFileId)
          if (knownRecords.has(srcId) || queuedUnknown.has(srcId)) continue
          queuedUnknown.add(srcId)
          unknownIds.push(srcId)
        }
      }
      const fetchChunk = Math.max(25, Math.min(400, Math.max(0, maxNodes - totalNodes()) + 25))
      const incomingBySource = new Map<string, { targetId: string; edge: GraphEdge }[]>()
      for (const targetId of frontier) {
        for (const edge of incoming.get(targetId) ?? []) {
          const srcId = String(edge.sourceFileId)
          const list = incomingBySource.get(srcId)
          if (list) list.push({ targetId, edge })
          else incomingBySource.set(srcId, [{ targetId, edge }])
        }
      }
      // Fetch unknown incoming records in bounded chunks until capacity is genuinely full or all are inspected.
      for (let i = 0; i < unknownIds.length && totalNodes() < maxNodes; i += fetchChunk) {
        const chunkIds = unknownIds.slice(i, i + fetchChunk)
        const fetched = await loadFileRecords(payload, chunkIds)
        for (const id of chunkIds) {
          const doc = fetched.get(id)
          if (doc) knownRecords.set(id, doc)
        }
        // Early-stop chunk fetching as soon as we discover enough present nodes to fill remaining capacity.
        let presentFound = 0
        for (const id of chunkIds) {
          const doc = knownRecords.get(id)
          if (doc && (typeof doc.status !== 'string' || doc.status === 'present')) presentFound++
        }
        if (totalNodes() + presentFound >= maxNodes && i + fetchChunk < unknownIds.length) {
          // Verify exact fit during edge processing below.
          break
        }
      }
      const nextFrontier: string[] = []
      for (const targetId of frontier) {
        const list = incoming.get(targetId) ?? []
        for (const edge of list) {
          const srcId = String(edge.sourceFileId)
          const srcDoc = knownRecords.get(srcId)
          const srcAbsent = !srcDoc || (typeof srcDoc.status === 'string' && srcDoc.status !== 'present')
          // Upstream consumers match usedBy(): non-present source files never count or expand.
          if (srcAbsent) continue
          if (!visitedUp.has(srcId)) {
            if (!nodeDepth.has(srcId)) {
              if (totalNodes() >= maxNodes) {
                upstreamTruncated = true
                continue
              }
              nodeDepth.set(srcId, -hop)
            }
            visitedUp.add(srcId)
            nextFrontier.push(srcId)
          }
          if (edge.ambiguous) ambiguousNodes.add(srcId)
          pushEdge(edge, srcId, targetId)
        }
      }
      // If we stopped chunk-fetching early with uninspected candidates and still have room, fetch them.
      if (!upstreamTruncated && totalNodes() < maxNodes && unknownIds.some((id) => !knownRecords.has(id))) {
        const remaining = unknownIds.filter((id) => !knownRecords.has(id))
        for (let i = 0; i < remaining.length && totalNodes() < maxNodes; i += fetchChunk) {
          const chunkIds = remaining.slice(i, i + fetchChunk)
          const fetched = await loadFileRecords(payload, chunkIds)
          for (const id of chunkIds) {
            const doc = fetched.get(id)
            if (doc) knownRecords.set(id, doc)
            const entries = incomingBySource.get(id)
            if (!entries || !doc || (typeof doc.status === 'string' && doc.status !== 'present')) continue
            for (const { targetId, edge } of entries) {
              if (!visitedUp.has(id)) {
                if (!nodeDepth.has(id)) {
                  if (totalNodes() >= maxNodes) {
                    upstreamTruncated = true
                    continue
                  }
                  nodeDepth.set(id, -hop)
                }
                visitedUp.add(id)
                nextFrontier.push(id)
              }
              if (edge.ambiguous) ambiguousNodes.add(id)
              pushEdge(edge, id, targetId)
            }
          }
        }
      }
      frontier = nextFrontier
    }
  }
  truncated = upstreamTruncated

  let downstreamTruncated = false
  if (direction === 'both' || direction === 'uses') {
    let frontier = [rootId]
    for (let hop = 1; hop <= maxDepth && frontier.length > 0 && !downstreamTruncated; hop++) {
      const outgoing = await outgoingForMany(payload, frontier, { excludeKinds: SIDECAR_KINDS })
      const nextFrontier: string[] = []
      for (const srcId of frontier) {
        const list = outgoing.get(srcId) ?? []
        for (const edge of list) {
          if (edge.targetFileId !== null && edge.targetFileId !== undefined) {
            const toId = String(edge.targetFileId)
            if (!visitedDown.has(toId)) {
              if (!nodeDepth.has(toId)) {
                if (totalNodes() >= maxNodes) {
                  downstreamTruncated = true
                  continue
                }
                nodeDepth.set(toId, hop)
              }
              visitedDown.add(toId)
              nextFrontier.push(toId)
            }
            if (edge.ambiguous) ambiguousNodes.add(toId)
            pushEdge(edge, srcId, toId)
          } else {
            const missingTarget = edge.targetPath ?? 'missing-target'
            const missingId = `missing:${missingTarget}`
            if (!syntheticMissing.has(missingId)) {
              if (totalNodes() >= maxNodes) {
                downstreamTruncated = true
                continue
              }
              const name = baseNameOf(missingTarget) || missingTarget
              syntheticMissing.set(missingId, {
                id: missingId,
                fileId: null,
                name,
                relPath: missingTarget,
                assetType: 'unknown',
                kind: fileKind('unknown', name),
                depth: hop,
                missing: true,
                ambiguous: edge.ambiguous,
              })
            } else if (edge.ambiguous) {
              const existing = syntheticMissing.get(missingId)!
              existing.ambiguous = true
            }
            pushEdge(edge, srcId, missingId)
          }
        }
      }
      frontier = nextFrontier
    }
  }
  truncated = upstreamTruncated || downstreamTruncated

  const missingIds = [...nodeDepth.keys()].filter((id) => !knownRecords.has(id))
  if (missingIds.length > 0) {
    const fetched = await loadFileRecords(payload, missingIds)
    for (const [id, doc] of fetched.entries()) knownRecords.set(id, doc)
  }

  const nodes: DependencyGraphNode[] = []
  const droppedNodeIds = new Set<string>()
  for (const [id, depth] of nodeDepth.entries()) {
    const doc = knownRecords.get(id)
    const absent = !doc || (typeof doc.status === 'string' && doc.status !== 'present')
    if (absent && depth < 0) {
      droppedNodeIds.add(id)
      continue
    }
    const relPath = doc?.relPath ?? ''
    const name = doc?.name || baseNameOf(relPath) || id
    const assetType = doc?.assetType ?? 'unknown'
    nodes.push({
      id,
      fileId: absent && depth > 0 ? null : id,
      name,
      relPath,
      assetType,
      kind: fileKind(assetType, name),
      depth,
      missing: absent,
      ambiguous: ambiguousNodes.has(id),
    })
  }
  for (const synthetic of syntheticMissing.values()) {
    nodes.push(synthetic)
  }

  const finalEdges = droppedNodeIds.size
    ? edges.filter((e) => !droppedNodeIds.has(e.from) && !droppedNodeIds.has(e.to))
    : edges

  nodes.sort((a, b) => a.depth - b.depth || a.relPath.localeCompare(b.relPath) || a.id.localeCompare(b.id))

  return {
    rootId,
    direction,
    maxDepth,
    nodes,
    edges: finalEdges,
    upstreamCount: nodes.filter((n) => n.depth < 0).length,
    downstreamCount: nodes.filter((n) => n.depth > 0).length,
    missingCount: nodes.filter((n) => n.missing).length,
    truncated,
  }
}

type DbExecClient = {
  execute?: (q: { sql: string; args: unknown[] } | string) => Promise<{ rows?: Record<string, unknown>[] }>
}

const DEFAULT_WORKSPACE_GRAPH_FILES = 500

/**
 * Loads the project-scoped file index for `/graph`, counting non-sidecar incoming & outgoing
 * `file-references` strictly among present non-code files belonging to `projectId` so one large
 * project can never starve another project's workspace graph picker.
 */
export async function loadWorkspaceGraphIndex(
  payload: Payload,
  projectId: string | number,
  opts?: { requestedFileId?: string | null; maxFiles?: number },
): Promise<WorkspaceGraphIndex> {
  const maxFiles = Math.max(1, Math.min(2000, Math.trunc(opts?.maxFiles ?? DEFAULT_WORKSPACE_GRAPH_FILES)))
  const requestedFileId =
    opts?.requestedFileId && /^\d{1,15}$/.test(opts.requestedFileId)
      ? String(Number(opts.requestedFileId))
      : null

  const sources = await projectSources(payload, projectId)
  if (sources.length === 0) {
    return { hasFolders: false, files: [], initialFileId: null }
  }
  const sourceIds = sources.map((s) => String(s.id))
  const sidecarList = [...SIDECAR_KINDS]

  const incomingCounts = new Map<string, number>()
  const outgoingCounts = new Map<string, number>()

  const client = (payload.db as unknown as { client?: DbExecClient }).client
  if (client?.execute) {
    const srcPlaceholders = sourceIds.map(() => '?').join(', ')
    const kindPlaceholders = sidecarList.map(() => '?').join(', ')
    const baseArgs = [...sourceIds, ...sidecarList]
    const [outRes, inRes] = await Promise.all([
      client.execute({
        sql: `SELECT r.source_file_id AS fid, COUNT(*) AS n
              FROM file_references r
              JOIN files f ON r.source_file_id = CAST(f.id AS TEXT)
              WHERE f.source_id IN (${srcPlaceholders})
                AND f.status = 'present'
                AND f.class != 'code'
                AND r.kind NOT IN (${kindPlaceholders})
              GROUP BY r.source_file_id`,
        args: baseArgs,
      }),
      client.execute({
        sql: `SELECT r.target_file_id AS fid, COUNT(*) AS n
              FROM file_references r
              JOIN files f ON r.target_file_id = CAST(f.id AS TEXT)
              WHERE f.source_id IN (${srcPlaceholders})
                AND f.status = 'present'
                AND f.class != 'code'
                AND r.kind NOT IN (${kindPlaceholders})
              GROUP BY r.target_file_id`,
        args: baseArgs,
      }),
    ])
    for (const row of outRes.rows ?? []) {
      if (row.fid != null) outgoingCounts.set(String(row.fid), Number(row.n ?? 0))
    }
    for (const row of inRes.rows ?? []) {
      if (row.fid != null) incomingCounts.set(String(row.fid), Number(row.n ?? 0))
    }
  } else {
    // Fallback when raw SQL client is unavailable: scope strictly to this project's file IDs.
    const projectFiles = await payload.find({
      collection: 'files',
      where: {
        and: [
          { sourceId: { in: sourceIds } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
        ],
      },
      select: { name: true },
      limit: 5000,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const ids = projectFiles.docs.map((d) => String(d.id))
    for (const part of chunked(ids)) {
      const [outRes, inRes] = await Promise.all([
        payload.find({
          collection: 'file-references',
          where: { and: [{ sourceFileId: { in: part } }, { kind: { not_in: sidecarList } }] },
          select: { sourceFileId: true },
          limit: 0,
          pagination: false,
          depth: 0,
          overrideAccess: true,
        }),
        payload.find({
          collection: 'file-references',
          where: { and: [{ targetFileId: { in: part } }, { kind: { not_in: sidecarList } }] },
          select: { targetFileId: true },
          limit: 0,
          pagination: false,
          depth: 0,
          overrideAccess: true,
        }),
      ])
      for (const r of outRes.docs as { sourceFileId?: unknown }[]) {
        if (r.sourceFileId) {
          const id = String(r.sourceFileId)
          outgoingCounts.set(id, (outgoingCounts.get(id) ?? 0) + 1)
        }
      }
      for (const r of inRes.docs as { targetFileId?: unknown }[]) {
        if (r.targetFileId) {
          const id = String(r.targetFileId)
          incomingCounts.set(id, (incomingCounts.get(id) ?? 0) + 1)
        }
      }
    }
  }

  const refFileIds = [...new Set([...incomingCounts.keys(), ...outgoingCounts.keys()])].sort(
    (a, b) =>
      (incomingCounts.get(b) ?? 0) + (outgoingCounts.get(b) ?? 0) -
      ((incomingCounts.get(a) ?? 0) + (outgoingCounts.get(a) ?? 0)),
  )
  if (requestedFileId) {
    const existingIdx = refFileIds.indexOf(requestedFileId)
    if (existingIdx > 0) refFileIds.splice(existingIdx, 1)
    if (existingIdx !== 0) refFileIds.unshift(requestedFileId)
  }

  const fileMap = new Map<string, FileRecord>()
  for (const part of chunked(refFileIds.slice(0, maxFiles))) {
    const res = await payload.find({
      collection: 'files',
      where: {
        and: [
          { sourceId: { in: sourceIds } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
          { id: { in: part.map(toQueryId) } },
        ],
      },
      select: { name: true, relPath: true, assetType: true },
      limit: part.length,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of res.docs as FileRecord[]) {
      fileMap.set(String(doc.id), doc)
    }
  }

  if (fileMap.size < maxFiles) {
    const extraRes = await payload.find({
      collection: 'files',
      where: {
        and: [
          { sourceId: { in: sourceIds } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
        ],
      },
      sort: 'relPath',
      select: { name: true, relPath: true, assetType: true },
      limit: maxFiles - fileMap.size,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of extraRes.docs as FileRecord[]) {
      const id = String(doc.id)
      if (!fileMap.has(id) && fileMap.size < maxFiles) {
        fileMap.set(id, doc)
      }
    }
  }

  const files: WorkspaceGraphFileItem[] = [...fileMap.entries()].map(([id, doc]) => {
    const incomingCount = incomingCounts.get(id) ?? 0
    const outgoingCount = outgoingCounts.get(id) ?? 0
    const relPath = String(doc.relPath ?? '')
    return {
      id,
      name: String(doc.name || relPath || id),
      relPath,
      assetType: String(doc.assetType ?? 'other'),
      incomingCount,
      outgoingCount,
      totalRefs: incomingCount + outgoingCount,
    }
  })

  files.sort(
    (a, b) =>
      b.totalRefs - a.totalRefs ||
      a.relPath.localeCompare(b.relPath) ||
      a.name.localeCompare(b.name),
  )

  const initialFileId =
    requestedFileId && files.some((item) => item.id === requestedFileId)
      ? requestedFileId
      : (files[0]?.id ?? null)

  return { hasFolders: true, files, initialFileId }
}
