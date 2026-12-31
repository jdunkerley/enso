/** @file The rectangle of a node with what is open on it. */
import { visualizationSize } from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import { boxAt, type Box } from '@/components/GraphEditor/nodeDisplacement'
import type { Opt } from '@/util/data/opt'
import type { Vec2 } from '@/util/data/vec2'
import type { VisualizationMetadata } from 'ydoc-shared/yjsModel'

/**
 * A node's rectangle, computed, not measured: the measured rectangles lag the metadata by a frame
 * and include a previewed visualization. The visualization sits below the node's widgets and is at
 * least as wide as them. With a function frame open, `frame` is the extent of the node, its frame
 * and the room of its message from the node's top (`frames.frameSize`), and the visualization is
 * attached under the frame, as wide as it (the frame widens to the visualization): the node, its
 * frame, its visualization and its message are one box.
 */
export function nodeBox(
  position: Vec2,
  bare: Vec2,
  vis: Opt<VisualizationMetadata>,
  frame?: Vec2,
): Box {
  const viz = vis?.visible ? visualizationSize(vis.width, vis.height, bare.x) : undefined
  if (!frame) {
    return boxAt(position, viz ? { x: Math.max(bare.x, viz.x), y: bare.y + viz.y } : bare)
  }
  const top = Math.max(bare.y, frame.y)
  return boxAt(position, {
    x: Math.max(bare.x, frame.x, viz?.x ?? 0),
    y: viz ? top + viz.y : top,
  })
}
