import { edgePath } from './policyMapLayout'
import type { ArgoTreeBag, ArgoTreePresentRow } from './argoTreePresent'

/** Tidy left-to-right layout of the Argo resource tree for the graph view.
 *  Columns = tree depth; a parent is vertically centred on its children.
 *  Node height is variable — it grows with the (wrapped) resource name so long
 *  names are not clipped. Collapsed nodes are treated as leaves. */

export const ARGO_NODE_W = 220
const COL_W = 300
const PAD = 28
const GAP = 16

// Name-wrap estimate (kept in sync with .argo-graph-node CSS).
const CHAR_PER_LINE = 24
const NAME_LINE_H = 17
const MAX_NAME_LINES = 4
const NODE_HEAD = 20   // kind chip row
const NODE_BADGES = 20 // sync/health row
const NODE_VPAD = 16   // padding + inter-row gaps

export interface ArgoGraphNode {
  key: string
  row: ArgoTreePresentRow
  x: number
  y: number
  w: number
  h: number
}
export interface ArgoGraphEdge {
  key: string
  path: string
}
export interface ArgoGraphLayout {
  nodes: ArgoGraphNode[]
  edges: ArgoGraphEdge[]
  width: number
  height: number
}

export function nameLineCount(name: string): number {
  return Math.min(MAX_NAME_LINES, Math.max(1, Math.ceil((name || '').length / CHAR_PER_LINE)))
}

function nodeHeight(name: string): number {
  return NODE_HEAD + nameLineCount(name) * NAME_LINE_H + NODE_BADGES + NODE_VPAD
}

export function argoTreeLayout(
  bag: ArgoTreeBag,
  isCollapsed: (row: ArgoTreePresentRow) => boolean,
): ArgoGraphLayout {
  const nodes: ArgoGraphNode[] = []
  const pos = new Map<string, { x: number; cy: number }>()
  let cursor = PAD

  // Returns the node's vertical centre so a parent can centre on its children.
  function place(key: string, depth: number): number {
    const row = bag.byKey.get(key)
    if (!row) return PAD
    const h = nodeHeight(row.name)
    const kids = isCollapsed(row) ? [] : (bag.children.get(key) || [])
    let cy: number
    if (kids.length === 0) {
      cy = cursor + h / 2
      cursor = cursor + h + GAP
    } else {
      const centers = kids.map(k => place(k, depth + 1))
      cy = (centers[0] + centers[centers.length - 1]) / 2
    }
    const x = PAD + depth * COL_W
    pos.set(key, { x, cy })
    nodes.push({ key, row, x, y: cy - h / 2, w: ARGO_NODE_W, h })
    return cy
  }
  place(bag.appKey, 0)

  const edges: ArgoGraphEdge[] = []
  for (const n of nodes) {
    const pk = n.row.parentKey
    if (!pk) continue
    const p = pos.get(pk)
    const c = pos.get(n.key)
    if (!p || !c) continue
    edges.push({
      key: `${pk}->${n.key}`,
      path: edgePath({ x: p.x + ARGO_NODE_W, y: p.cy }, { x: n.x, y: c.cy }),
    })
  }

  let width = 400
  let height = 300
  for (const n of nodes) {
    width = Math.max(width, n.x + n.w + PAD)
    height = Math.max(height, n.y + n.h + PAD)
  }
  return { nodes, edges, width, height }
}
