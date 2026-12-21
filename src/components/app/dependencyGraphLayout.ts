/**
 * Pure deterministic DAG column layout and edge routing for DependencyGraph.
 */
import type { DependencyGraphEdge, DependencyGraphNode, DependencyGraphResult } from '@/model/dependencyGraph'

export interface PositionedGraphNode {
  node: DependencyGraphNode
  x: number
  y: number
  width: number
  height: number
  column: number
  row: number
  shortPath: string
}

export interface PositionedGraphEdge {
  edge: DependencyGraphEdge
  path: string
  labelX: number
  labelY: number
}

export interface DependencyGraphLayout {
  width: number
  height: number
  nodes: PositionedGraphNode[]
  edges: PositionedGraphEdge[]
  nodeById: Record<string, PositionedGraphNode>
  columns: { depth: number; x: number; label: string }[]
}

export type GraphStatusFilter = 'all' | 'missing' | 'ambiguous'

export interface ImpactChainResult {
  upstreamNodes: Set<string>
  downstreamNodes: Set<string>
  upstreamEdges: Set<string>
  downstreamEdges: Set<string>
}

export interface DependencyGraphFilter {
  query?: string
  status?: GraphStatusFilter
  edgeKind?: string
}

export interface FilteredDependencyGraph {
  matchingNodeIds: Set<string>
  visibleEdgeKeys: Set<string>
  matchCount: number
}

/** Deterministic unique key for an edge inside a graph snapshot. */
export function dependencyEdgeKey(edge: DependencyGraphEdge): string {
  return `${edge.id}:${edge.from}:${edge.to}:${edge.kind}`
}

export interface IndexedGraphEdge {
  edge: DependencyGraphEdge
  key: string
}

export interface GraphAdjacency {
  incomingByTo: Map<string, IndexedGraphEdge[]>
  outgoingByFrom: Map<string, IndexedGraphEdge[]>
}

/** Precomputes incoming and outgoing edge adjacency lists (with cached edge keys) once per graph snapshot. */
export function buildGraphAdjacency(edges: readonly DependencyGraphEdge[]): GraphAdjacency {
  const incomingByTo = new Map<string, IndexedGraphEdge[]>()
  const outgoingByFrom = new Map<string, IndexedGraphEdge[]>()
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!
    const entry: IndexedGraphEdge = { edge, key: dependencyEdgeKey(edge) }
    const inList = incomingByTo.get(edge.to)
    if (inList) inList.push(entry)
    else incomingByTo.set(edge.to, [entry])

    const outList = outgoingByFrom.get(edge.from)
    if (outList) outList.push(entry)
    else outgoingByFrom.set(edge.from, [entry])
  }
  return { incomingByTo, outgoingByFrom }
}

/**
 * Computes the cycle-safe transitive upstream blast radius (consumers reaching `focusId`)
 * and downstream dependency chain (nodes reachable from `focusId`).
 */
export function computeImpactChain(
  graph: DependencyGraphResult,
  focusId: string,
  adjacency?: GraphAdjacency,
): ImpactChainResult {
  const { incomingByTo, outgoingByFrom } = adjacency ?? buildGraphAdjacency(graph.edges)

  const upstreamNodes = new Set<string>()
  const upstreamEdges = new Set<string>()
  const upVisited = new Set<string>([focusId])
  const upQueue: string[] = [focusId]

  for (let head = 0; head < upQueue.length; head++) {
    const curr = upQueue[head]!
    const incoming = incomingByTo.get(curr)
    if (!incoming) continue
    for (let i = 0; i < incoming.length; i++) {
      const { edge, key } = incoming[i]!
      if (edge.from !== focusId) {
        upstreamEdges.add(key)
      }
      if (!upVisited.has(edge.from)) {
        upVisited.add(edge.from)
        upstreamNodes.add(edge.from)
        upQueue.push(edge.from)
      }
    }
  }

  const downstreamNodes = new Set<string>()
  const downstreamEdges = new Set<string>()
  const downVisited = new Set<string>([focusId])
  const downQueue: string[] = [focusId]

  for (let head = 0; head < downQueue.length; head++) {
    const curr = downQueue[head]!
    const outgoing = outgoingByFrom.get(curr)
    if (!outgoing) continue
    for (let i = 0; i < outgoing.length; i++) {
      const { edge, key } = outgoing[i]!
      if (edge.to !== focusId) {
        downstreamEdges.add(key)
      }
      if (!downVisited.has(edge.to)) {
        downVisited.add(edge.to)
        downstreamNodes.add(edge.to)
        downQueue.push(edge.to)
      }
    }
  }

  return { upstreamNodes, downstreamNodes, upstreamEdges, downstreamEdges }
}

/** Filters graph nodes and edges by search query, status, and optional edge kind. */
export function filterDependencyGraph(
  graph: DependencyGraphResult,
  filter: DependencyGraphFilter,
): FilteredDependencyGraph {
  const query = (filter.query ?? '').trim().toLowerCase()
  const status: GraphStatusFilter = filter.status ?? 'all'
  const edgeKind = (filter.edgeKind ?? '').trim()
  const kindFiltered = edgeKind.length > 0 && edgeKind !== 'all'
  const hasNodeFilter = query.length > 0 || status !== 'all'

  const nodeMatches = new Set<string>()
  for (const node of graph.nodes) {
    if (status === 'missing' && !node.missing) continue
    if (status === 'ambiguous' && !node.ambiguous) continue
    if (query.length > 0) {
      const hay = `${node.name}\n${node.relPath}\n${node.assetType}`.toLowerCase()
      if (!hay.includes(query)) continue
    }
    nodeMatches.add(node.id)
  }

  if (!kindFiltered) {
    const visibleEdgeKeys = new Set<string>()
    for (const edge of graph.edges) {
      if (!hasNodeFilter || nodeMatches.has(edge.from) || nodeMatches.has(edge.to)) {
        visibleEdgeKeys.add(dependencyEdgeKey(edge))
      }
    }
    return {
      matchingNodeIds: nodeMatches,
      visibleEdgeKeys,
      matchCount: nodeMatches.size,
    }
  }

  const visibleEdgeKeys = new Set<string>()
  const edgeNodeIds = new Set<string>()
  for (const edge of graph.edges) {
    if (edge.kind !== edgeKind) continue
    if (hasNodeFilter && !nodeMatches.has(edge.from) && !nodeMatches.has(edge.to)) continue
    visibleEdgeKeys.add(dependencyEdgeKey(edge))
    edgeNodeIds.add(edge.from)
    edgeNodeIds.add(edge.to)
  }

  const matchingNodeIds = new Set<string>()
  if (hasNodeFilter) {
    for (const id of nodeMatches) {
      if (edgeNodeIds.has(id)) matchingNodeIds.add(id)
    }
  } else {
    for (const id of edgeNodeIds) matchingNodeIds.add(id)
  }

  return {
    matchingNodeIds,
    visibleEdgeKeys,
    matchCount: matchingNodeIds.size,
  }
}

const NODE_WIDTH = 216
const NODE_HEIGHT = 56
const COL_GAP = 72
const ROW_GAP = 16
const PAD_X = 24
const PAD_Y = 36

function shortenPath(relPath: string, name: string, maxChars = 28): string {
  const source = relPath || name
  if (source.length <= maxChars) return source
  return `…${source.slice(-(maxChars - 1))}`
}

function columnLabel(depth: number): string {
  if (depth === 0) return 'Selected'
  if (depth < 0) return depth === -1 ? 'Used by (1 hop)' : `Used by (${Math.abs(depth)} hops)`
  return depth === 1 ? 'Uses (1 hop)' : `Uses (${depth} hops)`
}

/** Computes a left-to-right layered layout grouped by hop `depth`. */
export function layoutDependencyGraph(graph: DependencyGraphResult): DependencyGraphLayout {
  const byDepth = new Map<number, DependencyGraphNode[]>()
  for (const node of graph.nodes) {
    const list = byDepth.get(node.depth)
    if (list) list.push(node)
    else byDepth.set(node.depth, [node])
  }

  const depths = [...byDepth.keys()].sort((a, b) => a - b)
  let maxRows = 1
  for (const depth of depths) {
    const list = byDepth.get(depth)!
    list.sort((a, b) => a.name.localeCompare(b.name) || a.relPath.localeCompare(b.relPath) || a.id.localeCompare(b.id))
    if (list.length > maxRows) maxRows = list.length
  }

  const totalContentHeight = maxRows * NODE_HEIGHT + Math.max(0, maxRows - 1) * ROW_GAP
  const columns: DependencyGraphLayout['columns'] = []
  const positionedNodes: PositionedGraphNode[] = []
  const nodeMap = new Map<string, PositionedGraphNode>()

  depths.forEach((depth, colIdx) => {
    const list = byDepth.get(depth)!
    const colHeight = list.length * NODE_HEIGHT + Math.max(0, list.length - 1) * ROW_GAP
    const startY = PAD_Y + (totalContentHeight - colHeight) / 2
    const x = PAD_X + colIdx * (NODE_WIDTH + COL_GAP)
    columns.push({ depth, x, label: columnLabel(depth) })

    list.forEach((node, rowIdx) => {
      const y = startY + rowIdx * (NODE_HEIGHT + ROW_GAP)
      const positioned: PositionedGraphNode = {
        node,
        x,
        y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        column: colIdx,
        row: rowIdx,
        shortPath: shortenPath(node.relPath, node.name),
      }
      positionedNodes.push(positioned)
      nodeMap.set(node.id, positioned)
    })
  })

  const positionedEdges: PositionedGraphEdge[] = []
  for (const edge of graph.edges) {
    const fromPos = nodeMap.get(edge.from)
    const toPos = nodeMap.get(edge.to)
    if (!fromPos || !toPos) continue

    const forward = fromPos.x <= toPos.x
    const x1 = forward ? fromPos.x + fromPos.width : fromPos.x
    const y1 = fromPos.y + fromPos.height / 2
    const x2 = forward ? toPos.x : toPos.x + toPos.width
    const y2 = toPos.y + toPos.height / 2

    let path: string
    let labelX: number
    let labelY: number

    if (fromPos.column === toPos.column) {
      // Back/same-column connection: curve neatly to the right edge of the column.
      const offsetX = Math.max(36, COL_GAP * 0.6)
      const rx = fromPos.x + fromPos.width
      path = `M ${rx} ${y1} C ${rx + offsetX} ${y1}, ${rx + offsetX} ${y2}, ${rx} ${y2}`
      labelX = rx + offsetX * 0.75
      labelY = (y1 + y2) / 2
    } else if (!forward) {
      // Cycle back-edge (right to left): route gently below/above the direct span.
      const dx = Math.abs(x1 - x2)
      const bow = 32
      path = `M ${x1} ${y1} C ${x1 - dx * 0.35} ${y1 - bow}, ${x2 + dx * 0.35} ${y2 - bow}, ${x2} ${y2}`
      labelX = (x1 + x2) / 2
      labelY = (y1 + y2) / 2 - bow * 0.65
    } else {
      const ctrl = Math.max(28, (x2 - x1) * 0.45)
      path = `M ${x1} ${y1} C ${x1 + ctrl} ${y1}, ${x2 - ctrl} ${y2}, ${x2} ${y2}`
      labelX = (x1 + x2) / 2
      labelY = (y1 + y2) / 2
    }

    positionedEdges.push({ edge, path, labelX, labelY })
  }

  const colCount = Math.max(1, depths.length)
  const width = PAD_X * 2 + colCount * NODE_WIDTH + Math.max(0, colCount - 1) * COL_GAP
  const height = PAD_Y + totalContentHeight + 24
  const nodeById: Record<string, PositionedGraphNode> = {}
  for (const [id, item] of nodeMap.entries()) nodeById[id] = item

  return {
    width,
    height,
    nodes: positionedNodes,
    edges: positionedEdges,
    nodeById,
    columns,
  }
}
