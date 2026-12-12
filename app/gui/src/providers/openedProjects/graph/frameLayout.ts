/** @file Where the parts of an open function frame are drawn, given its host node's box. */
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'

/**
 * Where a node's message (an error, a panic, a warning) hangs: this far under the node's box (under
 * an open frame, the frame's), and this tall (`GraphNodeMessage.vue`, `GraphNode.vue`'s
 * `.afterNode`).
 */
export const NODE_MESSAGE_GAP = 5
export const NODE_MESSAGE_HEIGHT = 24
/**
 * From the frame's bottom to the host's message under it: as far as a message hangs under a node,
 * whose output port band (up to 6px wide, centred on its outline) the message clears the same way.
 */
export const HOST_MESSAGE_GAP = NODE_MESSAGE_GAP
/** Inner horizontal padding of the frame. */
export const FRAME_PADDING_X = 16
/** Inner padding under the `return` chip, to the frame's bottom edge. */
const FRAME_PADDING_BOTTOM = 16
/** From the frame's bottom (or the host's message under it) to the host's visualization. */
export const HOST_VISUALIZATION_GAP = 8
/** The height of the call picker (and of the labels and the failed chip beside it). */
export const STEPPER_HEIGHT = 24
/**
 * Room reserved for the call picker with its longest labels (`call 120 of 120`, `112 failed`) at
 * the frame's top right.
 */
const CONTROLS_WIDTH = 210
/** Between the host node and the call picker. */
const CONTROLS_GAP = 16
/** From the host node's bottom to the chips row. */
const CHIPS_TOP = 10
export const CHIP_HEIGHT = 24
const CHIP_GAP_X = 12
/** Room under the chips for the edges into the first body node. */
const BODY_TOP_GAP = 36
/** Room between stacked body nodes for the edges between them. */
const BODY_GAP = 40
/** Body nodes are indented from the chips, so that an edge from a chip bends into them. */
const BODY_INDENT = 24
/**
 * Where the chips row starts, from the frame's left edge. The host's component menu (shown while
 * it is hovered or selected) hangs below the node's left end, over the first 32 or so pixels of the
 * frame; the row starts clear of it, so the menu never covers a chip.
 */
const STEPPER_LEFT = FRAME_PADDING_X + BODY_INDENT
/** From the lowest body node to the `return` chip: room for the edge into its top. */
const RETURN_GAP = 36
/** The `return` chip's label. */
export const RETURN_LABEL = 'return'
/** A body node's size until it is measured. */
export const DEFAULT_BODY_NODE_SIZE = new Vec2(160, 32)

/**
 * The size of a host node's box as the graph sees it (selection, fitting to the view, tidy up): the
 * node, and with its frame open the frame, the message hanging under it (which may be wider than
 * the frame) and the visualization under that.
 */
export function hostBoxSize(options: {
  nodeSize: Vec2
  nodeTop: number
  visualizationWidth: number
  visualizationHeight: number
  frame: Pick<FrameLayout, 'rect' | 'bottom' | 'hostVisualizationTop'> | undefined
  messageWidth: number | undefined
}): Vec2 {
  const { nodeSize, nodeTop, visualizationWidth, visualizationHeight, frame, messageWidth } =
    options
  const width = Math.max(
    nodeSize.x,
    visualizationWidth,
    frame?.rect.width ?? 0,
    frame ? (messageWidth ?? 0) : 0,
  )
  const height =
    frame ?
      (visualizationHeight > 0 ? frame.hostVisualizationTop + visualizationHeight : frame.bottom) -
      nodeTop
    : nodeSize.y + visualizationHeight
  return new Vec2(width, height)
}

/** Width of an input chip showing `name`, until it is measured. */
export function chipWidth(name: string): number {
  return Math.max(48, 20 + name.length * 8)
}

/** What the layout of one frame needs. */
export interface FrameLayoutInput {
  /**
   * The host node's box, without its visualization: the node is the frame's header, in its top-left
   * corner. The host's visualization hangs below the frame.
   */
  hostNode: Rect
  /**
   * Whether the host has a message. It hangs under the frame, above the host's visualization; its
   * height is reserved whether or not it is expanded, so hovering the host moves nothing.
   */
  hostMessage?: boolean | undefined
  inputNames: readonly string[]
  /** The measured width of each input chip; an estimate from its name is used until then. */
  inputWidths?: readonly (number | undefined)[] | undefined
  /** The body nodes in code order, each with its measured size and saved relative position. */
  body: readonly FrameLayoutBodyNode[]
}

/** One body node of a frame. */
export interface FrameLayoutBodyNode {
  size: Vec2 | undefined
  /**
   * Whether the node has a message below it. The frame reserves its height and, when `messageWidth`
   * is known, its width, so the message is never drawn across the frame's border or the edge below.
   */
  hasMessage?: boolean | undefined
  /** The measured width of the node's message, if it is shown in full. */
  messageWidth?: number | undefined
}

/** Where the parts of a frame are, in scene coordinates. */
export interface FrameLayout {
  /** The frame's border. */
  rect: Rect
  /**
   * The top of the call picker row (the picker, its labels and the failed chip): the row is
   * vertically centred on the host node, and right-aligned to the frame's inner right padding.
   */
  controlsTop: number
  /** One rectangle per input chip. */
  inputs: Rect[]
  /** One position (top-left) per body node. */
  body: Vec2[]
  /**
   * The `return` chip, under the last body node and centred on it. The edge from the lambda's
   * result ends in the middle of its top edge.
   */
  returnChip: Rect
  /** The top of the host's message, under the frame. */
  hostMessageTop: number
  /** The top of the host's visualization, under the frame and the host's message. */
  hostVisualizationTop: number
  /**
   * The bottom of what hangs from the host above its visualization: the frame, and the host's
   * message when it has one.
   */
  bottom: number
}

/**
 * Lay out an open frame attached to its host: the host node sits in the frame's top-left corner,
 * flush with its top and left edges, and is the frame's header. The call picker is on the node's
 * row, at the frame's right. Below the node come the input chips in a row, then the body nodes. A
 * body node with a saved position is put there, relative to the frame's top-left corner, but never
 * left of the padding nor above the body's area (a saved position may come from when the line was
 * an ordinary node); the others are stacked top to bottom in code order. The `return` chip is under
 * the last body node. The frame is the union of its parts: it contains every chip and body node,
 * wherever they are, and is wide enough for the node, a gap and the picker. The chips and body
 * nodes. The host's output port is on the frame's bottom edge, under the node's own port's x;
 * nothing inside the frame is linked to it. The host's message and visualization hang below the
 * frame, in that order: they describe the result of the whole call.
 */
export function layoutFrame({
  hostNode,
  hostMessage,
  inputNames,
  inputWidths,
  body,
}: FrameLayoutInput): FrameLayout {
  const origin = hostNode.pos
  const controlsTop = origin.y + (hostNode.height - STEPPER_HEIGHT) / 2
  // Relative to the frame's top edge, which is the node's.
  const chipsTop = hostNode.height + CHIPS_TOP
  const contentLeft = STEPPER_LEFT
  let chipX = contentLeft
  const inputs = inputNames.map((name, index) => {
    const width = inputWidths?.[index] ?? chipWidth(name)
    const rect = new Rect(origin.add(new Vec2(chipX, chipsTop)), new Vec2(width, CHIP_HEIGHT))
    chipX += width + CHIP_GAP_X
    return rect
  })
  const bodyTop = chipsTop + CHIP_HEIGHT + BODY_TOP_GAP
  let stackY = bodyTop
  const relative = body.map(({ size, hasMessage, messageWidth }) => {
    const node = size ?? DEFAULT_BODY_NODE_SIZE
    const nodeSize = new Vec2(
      hasMessage && messageWidth ? Math.max(node.x, messageWidth) : node.x,
      hasMessage ? node.y + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT : node.y,
    )
    const pos = new Vec2(contentLeft + BODY_INDENT, stackY)
    stackY += nodeSize.y + BODY_GAP
    return { rect: new Rect(pos, nodeSize), node }
  })
  const bodyBottom = Math.max(stackY - BODY_GAP, ...relative.map(({ rect }) => rect.bottom))
  const bodyRight = Math.max(0, ...relative.map(({ rect }) => rect.right))
  const last = relative[relative.length - 1]
  const returnWidth = chipWidth(RETURN_LABEL)
  const returnCenterX = last ? last.rect.left + last.node.x / 2 : contentLeft + BODY_INDENT + 80
  const returnTop = bodyBottom + RETURN_GAP
  const returnRelative = new Rect(
    new Vec2(returnCenterX - returnWidth / 2, returnTop),
    new Vec2(returnWidth, CHIP_HEIGHT),
  )
  const width = Math.max(
    hostNode.width + CONTROLS_GAP + CONTROLS_WIDTH + FRAME_PADDING_X,
    chipX - CHIP_GAP_X + FRAME_PADDING_X,
    bodyRight + FRAME_PADDING_X,
    returnRelative.right + FRAME_PADDING_X,
  )
  const rect = new Rect(origin, new Vec2(width, returnRelative.bottom + FRAME_PADDING_BOTTOM))
  const hostMessageTop = rect.bottom + HOST_MESSAGE_GAP
  const bottom = hostMessage ? hostMessageTop + NODE_MESSAGE_HEIGHT : rect.bottom
  return {
    rect,
    controlsTop,
    inputs,
    body: relative.map(({ rect }) => origin.add(rect.pos)),
    returnChip: new Rect(origin.add(returnRelative.pos), returnRelative.size),
    hostMessageTop,
    hostVisualizationTop: bottom + HOST_VISUALIZATION_GAP,
    bottom,
  }
}
