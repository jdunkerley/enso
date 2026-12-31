/** @file The path of an edge into a row of an open node: down beside the node, then in from the left. */
import type { JunctionPoints } from '@/components/GraphEditor/GraphEdge/layout'
import { Vec2 } from '@/util/data/vec2'
import theme from '@/util/theme'

/**
 * The radius of the turns: less than the lane nearest the node is from it, so that the edge goes
 * straight into the row.
 */
const TURN_RADIUS = 12
/** How far an edge goes down from a point on a bottom edge before it turns sideways. */
const EXIT_DROP = 20

/** The inputs to {@link rowJunctionPoints}. */
export interface RowEdgeInputs {
  /** The size of what the edge leaves; without a height it leaves downwards. */
  sourceSize: Vec2
  /** The row's entry point on the node's left border, from the source's origin. */
  targetOffset: Vec2
  /** The lane's x, from the source's origin. */
  railX: number
}

/**
 * The junctions of an edge that arrives at a row from the left. `pathElements` draws the first
 * pair sideways then vertically, and the second vertically then sideways (and so on), so the middle
 * point's x is the vertical run and its y is only where the two pairs meet.
 */
export function rowJunctionPoints({
  sourceSize,
  targetOffset,
  railX,
}: RowEdgeInputs): JunctionPoints {
  const clearOfCorner = Math.max(sourceSize.x / 2 - theme.node.corner_radius, 0)
  const junctions = (...points: Vec2[]): JunctionPoints => ({
    points: [...points, targetOffset],
    maxRadius: TURN_RADIUS,
    startsInPort: false,
  })
  // From a bottom edge up to a row above, straight up would be through what the edge is on.
  const upFromEdge = sourceSize.y === 0 && targetOffset.y < 0
  if (railX >= -clearOfCorner && !upFromEdge) {
    // The source is left of the rail already, or over it: straight down (or up), and one turn.
    const x = Math.min(railX, clearOfCorner)
    return junctions(new Vec2(x, 0), new Vec2(x, targetOffset.y / 2))
  }
  // Out of the source's side, from behind it.
  if (sourceSize.y > 0) return junctions(Vec2.Zero, new Vec2(railX, targetOffset.y / 2))
  // The source is a point on a bottom edge (a parameter's chip, a frame's output port): there is
  // nothing to come out from behind.
  const drop = targetOffset.y > 0 ? Math.min(EXIT_DROP, targetOffset.y / 2) : EXIT_DROP
  return junctions(
    Vec2.Zero,
    new Vec2(0, drop / 2),
    new Vec2(railX / 2, drop),
    new Vec2(railX, (drop + targetOffset.y) / 2),
  )
}
