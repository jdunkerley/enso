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
/** Half the output port's size: the port is drawn across the frame's bottom edge. */
const OUTPUT_PORT_RADIUS = 5
/** From the frame's bottom to the host's message under it: the message clears the output port. */
export const HOST_MESSAGE_GAP = OUTPUT_PORT_RADIUS + NODE_MESSAGE_GAP
/** Inner horizontal padding of the frame. */
export const FRAME_PADDING_X = 16
/** From the host node's bottom to the stepper row: the frame's content starts below the node. */
const STEPPER_TOP = 10
/**
 * From the frame's bottom (or the host's message under it) to the host's visualization: clear of
 * the output port, which is drawn across the frame's bottom edge.
 */
export const HOST_VISUALIZATION_GAP = 8
export const STEPPER_HEIGHT = 24
/** From the stepper row to the input chips row. */
const CHIPS_GAP = 8
export const CHIP_HEIGHT = 24
const CHIP_GAP_X = 12
/** Room under the chips for the edges into the first body node. */
const BODY_TOP_GAP = 36
/** Room between stacked body nodes for the edges between them. */
const BODY_GAP = 40
/** Body nodes are indented from the chips, so that an edge from a chip bends into them. */
const BODY_INDENT = 24
/**
 * Where the stepper row starts, from the frame's left edge: in the body nodes' column. The host's
 * component menu (shown while it is hovered or selected) hangs below the node's left end, over the
 * first 32 or so pixels of the frame; the row starts clear of it, so it never moves under the
 * pointer and the menu never covers its buttons.
 */
const STEPPER_LEFT = FRAME_PADDING_X + BODY_INDENT
/** From the lowest body node to the output port, on the frame's bottom edge. */
const OUTPUT_GAP = 28
/**
 * Wide enough for the stepper row with the longest labels (`call 120 of 120`, `112 failed`), from
 * where it starts ({@link STEPPER_LEFT}).
 */
const MIN_WIDTH = 280
/** A body node's size until it is measured. */
export const DEFAULT_BODY_NODE_SIZE = new Vec2(160, 32)

/** Width of an input chip showing `name`, until it is measured. */
export function chipWidth(name: string): number {
  return Math.max(48, 20 + name.length * 8)
}

/** What the layout of one frame needs. */
export interface FrameLayoutInput {
  /**
   * The host node's box, without its visualization: the node is the frame's header, on its top
   * edge. The host's visualization hangs below the frame.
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
   * Where the node is placed relative to the frame, if it is not stacked. The graph store never
   * sets it: a body node's saved position is not read, since body nodes cannot be dragged.
   */
  framePosition?: Vec2 | undefined
  /**
   * Whether the node has a message below it. The frame reserves its height and, when `messageWidth`
   * is known, its width, so the message is never drawn across the frame's border or its output port.
   */
  hasMessage?: boolean | undefined
  /** The measured width of the node's message, if it is shown in full. */
  messageWidth?: number | undefined
}

/** Where the parts of a frame are, in scene coordinates. */
export interface FrameLayout {
  /** The frame's border. */
  rect: Rect
  /** The stepper row's top-left corner. */
  stepperPos: Vec2
  /** One rectangle per input chip. */
  inputs: Rect[]
  /** One position (top-left) per body node. */
  body: Vec2[]
  /** The centre of the output port, on the frame's bottom edge. */
  outputPort: Vec2
  /** The top of the host's message, under the frame, clear of the output port. */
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
 * Lay out an open frame attached to its host: the host node sits on the frame's top edge, at its
 * left (the edge runs through the node's vertical middle), and is the frame's header. Below the
 * node come the stepper, then the input chips in a row, then the body nodes. A body node with a
 * saved position is put there, relative to the frame's top-left corner, but never left of the
 * padding nor above the body's area (a saved position may come from when the line was an ordinary
 * node); the others are stacked top to bottom in code order. The output port sits on the bottom
 * edge, under the last body node. The frame is the union of its parts: it contains every chip and
 * body node, wherever they are, and is wide enough that the host never hangs off its right. The
 * host's message and visualization hang below the frame, in that order: they describe the result
 * of the whole call, which leaves the frame through its output port.
 */
export function layoutFrame({
  hostNode,
  hostMessage,
  inputNames,
  inputWidths,
  body,
}: FrameLayoutInput): FrameLayout {
  const origin = new Vec2(hostNode.left, hostNode.top + hostNode.height / 2)
  // Relative to the frame's top edge: the content starts below the node.
  const stepperTop = hostNode.bottom - origin.y + STEPPER_TOP
  const stepperPos = origin.add(new Vec2(STEPPER_LEFT, stepperTop))
  const chipsTop = stepperTop + STEPPER_HEIGHT + CHIPS_GAP
  let chipX = FRAME_PADDING_X
  const inputs = inputNames.map((name, index) => {
    const width = inputWidths?.[index] ?? chipWidth(name)
    const rect = new Rect(origin.add(new Vec2(chipX, chipsTop)), new Vec2(width, CHIP_HEIGHT))
    chipX += width + CHIP_GAP_X
    return rect
  })
  const bodyTop = chipsTop + CHIP_HEIGHT + BODY_TOP_GAP
  let stackY = bodyTop
  const relative = body.map(({ size, framePosition, hasMessage, messageWidth }) => {
    const node = size ?? DEFAULT_BODY_NODE_SIZE
    const nodeSize = new Vec2(
      hasMessage && messageWidth ? Math.max(node.x, messageWidth) : node.x,
      hasMessage ? node.y + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT : node.y,
    )
    const pos =
      framePosition ?
        new Vec2(Math.max(FRAME_PADDING_X, framePosition.x), Math.max(bodyTop, framePosition.y))
      : new Vec2(FRAME_PADDING_X + BODY_INDENT, stackY)
    if (!framePosition) stackY += nodeSize.y + BODY_GAP
    return { rect: new Rect(pos, nodeSize), node }
  })
  const bodyBottom = Math.max(stackY - BODY_GAP, ...relative.map(({ rect }) => rect.bottom))
  const bodyRight = Math.max(0, ...relative.map(({ rect }) => rect.right))
  const last = relative[relative.length - 1]
  const portY = bodyBottom + OUTPUT_GAP
  const width = Math.max(
    MIN_WIDTH,
    hostNode.width + FRAME_PADDING_X,
    chipX - CHIP_GAP_X + FRAME_PADDING_X,
    bodyRight + FRAME_PADDING_X,
  )
  const portX = last ? last.rect.left + last.node.x / 2 : width / 2
  const rect = new Rect(origin, new Vec2(width, portY))
  const hostMessageTop = rect.bottom + HOST_MESSAGE_GAP
  const bottom = hostMessage ? hostMessageTop + NODE_MESSAGE_HEIGHT : rect.bottom
  return {
    rect,
    stepperPos,
    inputs,
    body: relative.map(({ rect }) => origin.add(rect.pos)),
    outputPort: origin.add(new Vec2(portX, portY)),
    hostMessageTop,
    hostVisualizationTop: bottom + HOST_VISUALIZATION_GAP,
    bottom,
  }
}
