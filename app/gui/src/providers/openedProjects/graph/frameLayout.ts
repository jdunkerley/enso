/** @file Where the parts of an open function frame are drawn, given its host's box. */
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'

/** Space between the host node's box and the frame's top edge. */
export const FRAME_MARGIN_TOP = 12
/**
 * Where a node's message (an error, a panic, a warning) hangs: this far under the node's box, and
 * this tall (`GraphNodeMessage.vue`, `GraphNode.vue`'s `.afterNode`).
 */
export const NODE_MESSAGE_GAP = 5
export const NODE_MESSAGE_HEIGHT = 24
/** Inner horizontal padding of the frame. */
export const FRAME_PADDING_X = 16
/** From the frame's top edge to the stepper row. */
const STEPPER_TOP = 10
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
/** From the lowest body node to the output port, on the frame's bottom edge. */
const OUTPUT_GAP = 28
const MIN_WIDTH = 240
/** A body node's size until it is measured. */
export const DEFAULT_BODY_NODE_SIZE = new Vec2(160, 32)

/** Width of an input chip showing `name`, until it is measured. */
export function chipWidth(name: string): number {
  return Math.max(48, 20 + name.length * 8)
}

/** What the layout of one frame needs. */
export interface FrameLayoutInput {
  /** The host node's box: the node and its visualization. */
  hostBox: Rect
  /**
   * Whether the host has a message below its box. The frame then hangs under the message: the
   * message's height is reserved whether or not it is expanded, so hovering the host moves nothing.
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
}

/**
 * Lay out an open frame below its host: the stepper, then the input chips in a row, then the body
 * nodes. A body node with a saved position is put there, relative to the frame's top-left corner,
 * but never left of the padding nor above the body's area (a saved position may come from when the
 * line was an ordinary node); the others are stacked top to bottom in code order. The output port
 * sits on the bottom edge, under the last body node. The frame is the union of its parts: it
 * contains every chip and body node, wherever they are.
 */
export function layoutFrame({
  hostBox,
  hostMessage,
  inputNames,
  inputWidths,
  body,
}: FrameLayoutInput): FrameLayout {
  const messageSpace = hostMessage ? NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT : 0
  const origin = new Vec2(hostBox.left, hostBox.bottom + messageSpace + FRAME_MARGIN_TOP)
  const stepperPos = origin.add(new Vec2(FRAME_PADDING_X, STEPPER_TOP))
  const chipsTop = STEPPER_TOP + STEPPER_HEIGHT + CHIPS_GAP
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
    hostBox.width,
    chipX - CHIP_GAP_X + FRAME_PADDING_X,
    bodyRight + FRAME_PADDING_X,
  )
  const portX = last ? last.rect.left + last.node.x / 2 : width / 2
  return {
    rect: new Rect(origin, new Vec2(width, portY)),
    stepperPos,
    inputs,
    body: relative.map(({ rect }) => origin.add(rect.pos)),
    outputPort: origin.add(new Vec2(portX, portY)),
  }
}
