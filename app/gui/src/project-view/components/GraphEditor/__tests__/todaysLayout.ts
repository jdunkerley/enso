/** @file The layout that the graph store does today, on plain data: what the derived one is compared with. */
import {
  boxAt,
  relayout,
  type Change,
  type LayoutNode,
} from '@/components/GraphEditor/nodeDisplacement'
import type { Point, PushNode } from '@/components/GraphEditor/nodePushes'

/** The nodes with nothing pushed yet. */
export function todaysNodes(nodes: readonly PushNode[]): LayoutNode[] {
  return nodes.map(({ id, home, size }) => ({ id, pos: home, size }))
}

/** Where they are drawn. */
export function todaysPlaces(nodes: readonly LayoutNode[]): Map<string, Point> {
  return new Map(nodes.map(({ id, pos }) => [id, pos]))
}

function laidOut(nodes: LayoutNode[], changes: Change[]): LayoutNode[] {
  const placements = relayout(nodes, changes)
  return nodes.map((node) => {
    const placement = placements.get(node.id)
    return placement ? { ...node, pos: placement.pos, displaced: placement.displaced } : node
  })
}

/** A node is opened, resized or closed. */
export function resizeToday(nodes: LayoutNode[], id: string, size: Point): LayoutNode[] {
  const { pos, size: oldSize } = nodes.find((node) => node.id === id)!
  const resized = nodes.map((node) => (node.id === id ? { ...node, size } : node))
  return laidOut(resized, [{ id, old: boxAt(pos, oldSize), adds: true }])
}

/** Nodes are moved by hand: what they pushed is released, and they forget their own homes. */
export function moveToday(nodes: LayoutNode[], moves: ReadonlyMap<string, Point>): LayoutNode[] {
  const changes = nodes
    .filter(({ id }) => moves.has(id))
    .map(({ id, pos, size }): Change => ({ id, old: boxAt(pos, size), adds: false }))
    .sort((a, b) => a.old.top - b.old.top)
  const moved = nodes.map((node) => ({ ...node, pos: moves.get(node.id) ?? node.pos }))
  return laidOut(moved, changes).map((node) => {
    const pos = moves.get(node.id)
    return pos ? { ...node, pos, displaced: undefined } : node
  })
}
