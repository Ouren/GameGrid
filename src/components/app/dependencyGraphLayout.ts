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
