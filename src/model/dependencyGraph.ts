/**
 * Multi-hop dependency & impact graph builder for /files/[id]/graph.
 * Read-only, indexed traversal over existing `references` and `files` rows.
 */
import type { Payload } from 'payload'

import '@/analysis/unityKinds'
import '@/components/app/godotReferenceKinds'
import { fileKind, type FileKind } from '@/lib/fileKind'
import { incomingForMany, outgoingForMany, referenceKindLabels, SIDECAR_KINDS, type GraphEdge } from '@/model/references'
import { chunked } from '@/model/tx'

export type GraphDirection = 'both' | 'uses' | 'usedBy'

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
      kindLabel: referenceKindLabels(edge.kind).uses,
      via: edge.via ?? '',
      ambiguous: edge.ambiguous,
    })
  }

  if (direction === 'both' || direction === 'usedBy') {
    let frontier = [rootId]
    for (let hop = 1; hop <= maxDepth && frontier.length > 0 && !truncated; hop++) {
      const incoming = await incomingForMany(payload, frontier, { excludeKinds: SIDECAR_KINDS })
      const nextFrontier: string[] = []
      for (const targetId of frontier) {
        const list = incoming.get(targetId) ?? []
        for (const edge of list) {
          const srcId = String(edge.sourceFileId)
          if (!nodeDepth.has(srcId)) {
            if (totalNodes() >= maxNodes) {
              truncated = true
              continue
            }
            nodeDepth.set(srcId, -hop)
            nextFrontier.push(srcId)
          }
          if (edge.ambiguous) ambiguousNodes.add(srcId)
          pushEdge(edge, srcId, targetId)
        }
      }
      frontier = nextFrontier
    }
  }

  if (direction === 'both' || direction === 'uses') {
    let frontier = [rootId]
    for (let hop = 1; hop <= maxDepth && frontier.length > 0 && !truncated; hop++) {
      const outgoing = await outgoingForMany(payload, frontier, { excludeKinds: SIDECAR_KINDS })
      const nextFrontier: string[] = []
      for (const srcId of frontier) {
        const list = outgoing.get(srcId) ?? []
        for (const edge of list) {
          if (edge.targetFileId !== null && edge.targetFileId !== undefined) {
            const toId = String(edge.targetFileId)
            if (!nodeDepth.has(toId)) {
              if (totalNodes() >= maxNodes) {
                truncated = true
                continue
              }
              nodeDepth.set(toId, hop)
              nextFrontier.push(toId)
            }
            if (edge.ambiguous) ambiguousNodes.add(toId)
            pushEdge(edge, srcId, toId)
          } else {
            const missingTarget = edge.targetPath ?? 'missing-target'
            const missingId = `missing:${missingTarget}`
            if (!syntheticMissing.has(missingId)) {
              if (totalNodes() >= maxNodes) {
                truncated = true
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

  const otherIds = [...nodeDepth.keys()].filter((id) => id !== rootId)
  const fileRecords = otherIds.length > 0 ? await loadFileRecords(payload, otherIds) : new Map<string, FileRecord>()
  fileRecords.set(rootId, rootDoc)

  const nodes: DependencyGraphNode[] = []
  const droppedNodeIds = new Set<string>()
  for (const [id, depth] of nodeDepth.entries()) {
    const doc = fileRecords.get(id)
    const absent = !doc || (typeof doc.status === 'string' && doc.status !== 'present')
    if (absent && depth < 0) {
      // Upstream consumers match usedBy(): non-present source files never count.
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
