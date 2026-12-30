/** @file Where the parts of an open function frame are drawn, given its host node's box. */
import { assert } from '@/util/assert'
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
 * From the bottom of the host's box (the frame, or the visualization attached under it) to the
 * host's message under it: as far as a message hangs under a node, whose output port band (up to
 * 6px wide, centred on its outline) the message clears the same way.
 */
export const HOST_MESSAGE_GAP = NODE_MESSAGE_GAP
/** Inner horizontal padding of the frame, left of the body nodes' indent. */
export const FRAME_PADDING_X = 16
/** The height of the call picker (and of the labels and the failed chip beside it). */
export const STEPPER_HEIGHT = 24
/**
 * Room reserved for the call picker with its longest labels (`call 120 of 120`, `112 failed`)
 * docked on the frame's bottom edge, left of the `return` chip.
 */
const CONTROLS_WIDTH = 210
/** Between the call picker (and the labels and chip that share its place) and the `return` chip. */
export const CONTROLS_GAP = 8
export const CHIP_HEIGHT = 24
/**
 * A parameter's "add component" button hangs straight down from its chip, as a component's hangs
 * from the component (`CreateNodeFromPortButton.vue`), smaller and on a shorter stem: under the
 * centre of the chip's left round end, clear of the edges that leave the chip's bottom centre (the
 * narrowest chip, 48 px wide, leaves 2 px between the button and the edge's start). This is the
 * stem's visible length, from the bottom edge of the node's row to the top of the button (a
 * component's is 55 px, from its resting offset of 49 and display offset of 6).
 */
export const INPUT_BUTTON_STEM = 24
/** The radius of a parameter's "add component" button (a component's is 10). */
export const INPUT_BUTTON_RADIUS = 8
/**
 * A parameter chip's port band, as a node's output port band is along the node's bottom edge: from
 * this far above the bottom edge of the node's row to {@link INPUT_PORT_BAND_DEPTH} below it (a
 * node's hover band reaches 20 px each side of its outline). In a row of one line it covers the last
 * 6 px of the chip; in a taller one it is where the parameter's edges start, wherever in the row the
 * chip stands. The pointer in it shows the arrow stub under it, which is pressed and dragged to draw
 * an edge from the parameter.
 */
export const INPUT_PORT_BAND_RISE = 10
/** How far a parameter chip's port band reaches below the bottom edge of the node's row. */
export const INPUT_PORT_BAND_DEPTH = 12
/**
 * Room under the node's row before the first body node: the parameters' "add component" buttons
 * hang in it (their stem and the button, {@link INPUT_BUTTON_STEM} and {@link INPUT_BUTTON_RADIUS}),
 * with a clearance above the body node's input arrow (9 px above the node) of 7 px. The arrow
 * stubs of the port bands end above the buttons. The edges from the chips are single curves from
 * the row's bottom edge to the port they feed, which need no more room than that.
 */
export const BODY_TOP_GAP = INPUT_BUTTON_STEM + 2 * INPUT_BUTTON_RADIUS + 16
/** Room between stacked body nodes for the edges between them. */
const BODY_GAP = 40
/** Body nodes are indented, so that an edge from a chip bends into them. */
const BODY_INDENT = 24
/**
 * The body's left edge, from the frame's: clear of the host's component menu (under its left end).
 * The column the stacked lines stand in; a new line is never put left of it.
 */
export const BODY_LEFT = FRAME_PADDING_X + BODY_INDENT + BODY_INDENT
/**
 * How far below a node the bottom of its "add component" button is (`CreateNodeFromPortButton.vue`:
 * its resting offset of 49, its display offset of 6 and its diameter of 20).
 */
const CREATE_BUTTON_REACH = 75
/**
 * From the lowest body node to the top of the bottom row (the `return` chip, the call picker): room
 * for the edge into `return` and for the node's "add component" button, which hangs below it and
 * must be inside the frame and clear of the bottom row for any line, wherever it was put.
 */
const RETURN_GAP = CREATE_BUTTON_REACH + 5
/**
 * The radius of the frame's corners: the node's (`--node-border-radius`, half of
 * `--node-base-height`), since the node sits flush in the frame's top-left corner.
 */
export const FRAME_CORNER_RADIUS = 16
/**
 * The gap between the node's left edge and its icon (`NODE_CONTENT_PADDING` in `GraphNode.vue`):
 * where a parameter chip that is not measured yet is estimated to start in the node's row.
 */
const NODE_CONTENT_INSET = 4
/**
 * From the frame's right edge to the `return` chip's: past the bottom-right corner's curve (the
 * chip's bottom is the frame's bottom edge, so a chip any nearer pokes out of the rounded corner),
 * and then the gap between the node's left edge and its icon. The same with the corners square (a
 * visualization attached under the frame), so that the chip does not move when it is shown.
 */
export const FRAME_RETURN_INSET = FRAME_CORNER_RADIUS + NODE_CONTENT_INSET
/** The largest side of a frame the user can give it: the saved size is read only up to this too. */
export const MAX_FRAME_SIDE = 20000
/** The frame's border, inside its rectangle: what the parts docked on its edges are measured past. */
export const FRAME_BORDER_WIDTH = 2
/**
 * The least `x` of a body node's place the GUI saves (relative to the frame's content origin): its
 * left edge is clear of the frame's border. Never zero, so that a saved `(0, 0)` always means the
 * file's placeholder for a node with no position (see `bodyPositionFromMetadata`).
 */
export const BODY_MIN_X = FRAME_BORDER_WIDTH
/** The `return` chip's label. */
export const RETURN_LABEL = 'return'
/** A body node's size until it is measured. */
export const DEFAULT_BODY_NODE_SIZE = new Vec2(160, 32)
/**
 * The part of a body node's box that never pushes another line: the node's row at its base height
 * (`--node-base-height`). What is below it (a resized node's extra height, its visualization, its
 * message) is growth, and pushes down the lines placed below the row (see {@link layoutFrame}); a
 * line put onto the row itself simply overlaps it, as a node dropped on a node does on the graph.
 */
export const BODY_ROW_HEIGHT = DEFAULT_BODY_NODE_SIZE.y
/**
 * The largest gap a pushed line keeps below the line pushing it: the stack's gap between lines, so
 * that a grown line pushes the stacked lines below it exactly as far as the stack at their drawn
 * sizes would put them, and saving the stack's places moves no line.
 */
export const BODY_PUSH_GAP = BODY_GAP
const EPS = 1e-6

/**
 * The size of a host node's box as the graph sees it (selection, fitting to the view, tidy up): the
 * node with its visualization, and with its frame open the frame, the visualization attached under
 * it (both as wide as the frame, see {@link layoutFrame}) and the message hanging under them (which
 * may be wider than the frame). With the frame open the visualization is the layout's, laid out
 * from its metadata: the drawn one (`visualizationWidth`, `visualizationHeight`) counts only for a
 * closed node.
 */
export function hostBoxSize(options: {
  nodeSize: Vec2
  nodeTop: number
  visualizationWidth: number
  visualizationHeight: number
  frame: Pick<FrameLayout, 'rect' | 'bottom'> | undefined
  messageWidth: number | undefined
}): Vec2 {
  const { nodeSize, nodeTop, visualizationWidth, visualizationHeight, frame, messageWidth } =
    options
  if (frame) {
    return new Vec2(
      Math.max(nodeSize.x, frame.rect.width, messageWidth ?? 0),
      frame.bottom - nodeTop,
    )
  }
  return new Vec2(Math.max(nodeSize.x, visualizationWidth), nodeSize.y + visualizationHeight)
}

/** Width of a chip showing `name`, until it is measured. */
export function chipWidth(name: string): number {
  return Math.max(48, 20 + name.length * 8)
}

/** What the layout of one frame needs. */
export interface FrameLayoutInput {
  /**
   * The host node's box in its natural size (the width its row's content needs, not the frame's),
   * without its visualization: with the frame open the node spans the frame and is its header. The
   * host's visualization is attached below the frame.
   */
  hostNode: Rect
  /**
   * Whether the host has a message. It hangs under the frame and the visualization attached to it;
   * its height is reserved whether or not it is expanded, so hovering the host moves nothing.
   */
  hostMessage?: boolean | undefined
  /**
   * The size the host's own visualization is drawn at when it is shown (`visualizationSize`), else
   * undefined. It is attached under the frame, as the bottom part of the same box: the frame is at
   * least as wide as it, and it takes the frame's width.
   */
  hostVisualization?: Vec2 | undefined
  /** The number of parameter chips: they sit in the node's row. */
  inputCount: number
  /**
   * The measured place of each parameter chip in the node's row: its left and top edges from the
   * node's, and its width, in scene px. A chip not measured yet is estimated at the row's left.
   */
  inputPlaces?:
    readonly ({ x: number; width: number; top?: number | undefined } | undefined)[] | undefined
  /** The body nodes in code order, each with its measured size and saved relative position. */
  body: readonly FrameLayoutBodyNode[]
  /** The size the user gave the frame: the frame is never smaller, and is the larger of the two. */
  userSize?: { width: number; height: number } | undefined
}

/** One body node of a frame. */
export interface FrameLayoutBodyNode {
  /** The node's measured size with its visualization. */
  size: Vec2 | undefined
  /**
   * The node's measured size without its visualization (with the height the user gave it): what
   * the stack is laid out with, so that a line's growth is drawn by the make-room pass and never
   * moves a stacked line's place. Defaults to `size`.
   */
  bareSize?: Vec2 | undefined
  /**
   * The node's saved place, relative to the frame's content origin (the top-left of the area under
   * the node's row). A negative coordinate counts as zero. A node without one is stacked.
   */
  position?: Vec2 | undefined
  /**
   * Whether the node has a message below it. The frame reserves its height and, when `messageWidth`
   * is known, its width, so the message is never drawn across the frame's border or the edge below.
   */
  hasMessage?: boolean | undefined
  /** The measured width of the node's message, if it is shown in full. */
  messageWidth?: number | undefined
  /**
   * Whether the user is dragging the node: it is drawn at its place (under the pointer), and pushes
   * no other line until it is dropped.
   */
  dragged?: boolean | undefined
  /**
   * The room the edges into the node's argument rows need left of it (`argumentRows.ts`): it is
   * drawn no nearer the frame's left edge than this. Its place stays as it is.
   */
  laneWidth?: number | undefined
}

/** Where the parts of a frame are, in scene coordinates. */
export interface FrameLayout {
  /** The frame's border. The host node spans its width: its left, top and right edges are these. */
  rect: Rect
  /** The smallest size the frame can have: what fits its content (a user size is never below it). */
  contentSize: Vec2
  /**
   * The top of the call picker (and its labels and the failed chip): on the frame's bottom edge,
   * vertically centred on the `return` chip.
   */
  controlsTop: number
  /** From the frame's right edge to the right edge of the call picker's place: left of `return`. */
  controlsRight: number
  /**
   * One point (an empty rectangle) per parameter chip, where its edges start: the bottom centre of
   * the chip, on the bottom edge of the node's row. An edge leaves it downwards, in one curve.
   */
  inputs: Rect[]
  /**
   * The column of each parameter chip in the node's row: its left and right edges, from the node's
   * top to the bottom of the row (the chip's own height is not measured).
   */
  inputChips: Rect[]
  /**
   * The centre of each parameter's "add component" button: straight below the centre of its chip's
   * left round end, {@link INPUT_BUTTON_STEM} below the node's row.
   */
  inputButtons: Vec2[]
  /**
   * Each parameter chip's port band ({@link INPUT_PORT_BAND_RISE}, {@link INPUT_PORT_BAND_DEPTH}):
   * as wide as the chip, along the bottom edge of the node's row.
   */
  inputBands: Rect[]
  /**
   * The top of each port band from the top of its chip, which draws it: read from where the chip was
   * measured, since a row taller than one line does not say where in it the chip stands. `undefined`
   * until then.
   */
  inputBandTops: (number | undefined)[]
  /**
   * One position (top-left) per body node: where it is drawn. A node with a saved place is drawn
   * there, or below it when a line above has grown into it (see {@link layoutFrame}).
   */
  body: Vec2[]
  /**
   * One place per body node, relative to the content origin: where it is when nothing has grown,
   * before the make-room pass draws it below the lines grown into it. A node's saved place, or for
   * the others their place in the stack laid out at their bare sizes.
   */
  places: Vec2[]
  /**
   * The frame's content origin: the top-left of the area under the node's row, which the saved
   * places of the body nodes are relative to.
   */
  contentOrigin: Vec2
  /**
   * The `return` chip, docked on the frame's bottom edge at its right end: its bottom edge is the
   * frame's, and its right edge is {@link FRAME_RETURN_INSET} from the frame's right edge, clear of
   * the rounded corner. The edge from the lambda's result ends in the middle of its top edge.
   */
  returnChip: Rect
  /**
   * The host's visualization, when it is shown: attached directly under the frame's bottom edge, as
   * wide as the frame and left-aligned with it.
   */
  hostVisualization: Rect | undefined
  /** The frame with the visualization attached under it: one box, with one outline. */
  outline: Rect
  /** The top of the host's message, under the frame and its visualization. */
  hostMessageTop: number
  /** The bottom of the host's box: the frame, its visualization and the host's message. */
  bottom: number
}

/**
 * Lay out an open frame attached to its host: the host node spans the frame, flush with its top,
 * left and right edges, and is its header; its row holds the parameter chips, so they are not laid
 * out here, only reported by where they are measured. Below the row come the body nodes: a node
 * with a saved place is put there, relative to the content origin (the left end of the row's bottom
 * edge), never left of it or above it; the others are stacked in code order below them, or from the
 * row's bottom edge plus a gap for the chips' edges when none has a place. The stack is laid out
 * with every line at its bare size (no visualization, no message), below the placed lines as they
 * are at their bare sizes: the stack's places are those of a frame where nothing has grown.
 *
 * A placed node is drawn lower than its place when a line above it has grown into it, as a node
 * on the graph is pushed from its home: a line `A` pushes a line `B` when `B`'s place is at least
 * {@link BODY_ROW_HEIGHT} below `A`'s (it was put below `A`'s row, not onto it), their boxes
 * share some width, and `A`'s box as drawn (node, visualization and message) reaches `B` with the
 * gap `B` had below `A`'s row, up to {@link BODY_PUSH_GAP}; `B` is then drawn just that far below
 * `A`'s box. A line drawn lower pushes in turn. Nothing is saved: when `A` shrinks, `B` is drawn at
 * its place again. A dragged line neither pushes nor is pushed. A line whose arguments are in rows
 * is drawn right of its place when the lanes of the edges into its rows need the room. The stacked lines are drawn by the
 * same pass, from their places in the stack, so that a frame drawn from saved places equal to the
 * stack's is drawn exactly as the stack is. The `return` chip and the call picker are docked on
 * the frame's bottom edge, `return` at the right end. The frame is at least as wide as the node's
 * natural content, as its body nodes and as the bottom row, and at least as
 * tall as the body with `return`; the user's size can only make it larger. The host's output port
 * is on the bottom edge of the box, under the node's own port's x; nothing inside the frame is
 * linked to it. The host's visualization is attached under the frame as the bottom part of the same
 * box: as wide as the frame, which widens to the visualization when it needs more. The host's
 * message hangs below the box, as under a closed node's visualization. Both describe the result of
 * the whole call.
 */
export function layoutFrame({
  hostNode,
  hostMessage,
  hostVisualization,
  inputCount,
  inputPlaces,
  body,
  userSize,
}: FrameLayoutInput): FrameLayout {
  const origin = hostNode.pos
  const rowHeight = hostNode.height
  const inputChips = Array.from({ length: inputCount }, (_, index) => {
    const place = inputPlaces?.[index]
    const left = place?.x ?? NODE_CONTENT_INSET
    const width = place?.width ?? chipWidth('')
    return new Rect(origin.add(new Vec2(left, 0)), new Vec2(width, rowHeight))
  })
  // The chip's bottom centre: an edge leaves it downwards and curves to the port it feeds. (A
  // rectangle as wide as the chip would let the edge leave anywhere along it.)
  const inputs = inputChips.map(
    (chip) => new Rect(new Vec2(chip.center().x, chip.bottom), Vec2.Zero),
  )
  const inputButtons = inputChips.map(
    (chip) =>
      new Vec2(chip.left + CHIP_HEIGHT / 2, chip.bottom + INPUT_BUTTON_STEM + INPUT_BUTTON_RADIUS),
  )
  const inputBands = inputChips.map(
    (chip) =>
      new Rect(
        new Vec2(chip.left, chip.bottom - INPUT_PORT_BAND_RISE),
        new Vec2(chip.width, INPUT_PORT_BAND_RISE + INPUT_PORT_BAND_DEPTH),
      ),
  )
  const inputBandTops = inputChips.map((_, index) => {
    const top = inputPlaces?.[index]?.top
    return top != null ? rowHeight - INPUT_PORT_BAND_RISE - top : undefined
  })
  // Relative to the frame's top edge, which is the node's.
  const bodyTop = rowHeight + BODY_TOP_GAP
  const boxSize = ({ size, hasMessage, messageWidth }: FrameLayoutBodyNode) => {
    const node = size ?? DEFAULT_BODY_NODE_SIZE
    return new Vec2(
      hasMessage && messageWidth ? Math.max(node.x, messageWidth) : node.x,
      hasMessage ? node.y + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT : node.y,
    )
  }
  const bareBoxSize = ({ size, bareSize }: FrameLayoutBodyNode) =>
    bareSize ?? size ?? DEFAULT_BODY_NODE_SIZE
  const savedPlaces = body.map((node) =>
    node.position ?
      new Vec2(Math.max(0, node.position.x), rowHeight + Math.max(0, node.position.y))
    : undefined,
  )
  // The placed nodes at their bare sizes: the nodes without a place are stacked below them.
  const placedBare = pushGrown(
    body.map((node, index) => {
      const place = savedPlaces[index]
      return place && { rect: new Rect(place, bareBoxSize(node)), dragged: node.dragged ?? false }
    }),
  )
  let stackY = Math.max(bodyTop, ...placedBare.map((rect) => (rect ? rect.bottom + BODY_GAP : 0)))
  const places = body.map((node, index) => {
    const known = savedPlaces[index]
    if (known) return known
    const pos = new Vec2(BODY_LEFT, stackY)
    stackY += bareBoxSize(node).y + BODY_GAP
    return pos
  })
  const relative = pushGrown(
    makeRoomForLanes(
      body.map((node, index) => ({
        rect: new Rect(places[index]!, boxSize(node)),
        dragged: node.dragged ?? false,
        laneWidth: node.laneWidth ?? 0,
      })),
    ),
  ).map((rect) => {
    assert(rect != null)
    return { rect }
  })
  const bodyBottom = Math.max(
    relative.length > 0 ? 0 : bodyTop - BODY_GAP,
    ...relative.map(({ rect }) => rect.bottom),
  )
  const bodyRight = Math.max(0, ...relative.map(({ rect }) => rect.right))
  const returnWidth = chipWidth(RETURN_LABEL)
  const bottomRow =
    FRAME_PADDING_X + CONTROLS_WIDTH + CONTROLS_GAP + returnWidth + FRAME_RETURN_INSET
  const contentSize = new Vec2(
    Math.max(hostNode.width, bodyRight + FRAME_PADDING_X, bottomRow, hostVisualization?.x ?? 0),
    bodyBottom + RETURN_GAP + CHIP_HEIGHT,
  )
  const size = new Vec2(
    Math.max(contentSize.x, userSize?.width ?? 0),
    Math.max(contentSize.y, userSize?.height ?? 0),
  )
  const rect = new Rect(origin, size)
  const returnRelative = new Rect(
    new Vec2(size.x - FRAME_RETURN_INSET - returnWidth, size.y - CHIP_HEIGHT),
    new Vec2(returnWidth, CHIP_HEIGHT),
  )
  const visualization =
    hostVisualization &&
    new Rect(new Vec2(rect.left, rect.bottom), new Vec2(rect.width, hostVisualization.y))
  const outline = visualization ? Rect.Bounding(rect, visualization) : rect
  const hostMessageTop = outline.bottom + HOST_MESSAGE_GAP
  const bottom = hostMessage ? hostMessageTop + NODE_MESSAGE_HEIGHT : outline.bottom
  return {
    rect,
    contentSize,
    controlsTop: rect.bottom - STEPPER_HEIGHT,
    controlsRight: FRAME_RETURN_INSET + returnWidth + CONTROLS_GAP,
    inputs,
    inputChips,
    inputButtons,
    inputBands,
    inputBandTops,
    body: relative.map(({ rect }) => origin.add(rect.pos)),
    places: places.map((place) => place.sub(new Vec2(0, rowHeight))),
    contentOrigin: origin.add(new Vec2(0, rowHeight)),
    returnChip: new Rect(origin.add(returnRelative.pos), returnRelative.size),
    hostVisualization: visualization,
    outline,
    hostMessageTop,
    bottom,
  }
}

/**
 * The body nodes moved right by what their lanes lack of the frame's left edge, and those beside them
 * by what that takes of the space between. A dragged line is under the pointer, wherever that is.
 */
function makeRoomForLanes<Line extends { rect: Rect; dragged: boolean; laneWidth: number }>(
  lines: readonly Line[],
): Line[] {
  const now = lines.map(({ rect }) => rect)
  const fromTheLeft = lines
    .map((line, index) => ({ ...line, index }))
    .filter(({ dragged }) => !dragged)
    .sort((a, b) => a.rect.left - b.rect.left)
  const moved: { home: Rect; now: Rect }[] = []
  for (const { rect: home, laneWidth, index } of fromTheLeft) {
    let left = Math.max(home.left, laneWidth)
    for (const pusher of moved) {
      const gap = home.left - pusher.home.right
      const besideIt = home.top < pusher.home.bottom - EPS && pusher.home.top < home.bottom - EPS
      if (gap >= -EPS && besideIt)
        left = Math.max(left, pusher.now.right + Math.min(BODY_PUSH_GAP, Math.max(0, gap)))
    }
    if (left === home.left) continue
    now[index] = new Rect(new Vec2(left, home.top), home.size)
    moved.push({ home, now: now[index] })
  }
  return lines.map((line, index) => ({ ...line, rect: now[index]! }))
}

/**
 * The rectangles of the body nodes given (with a place) as drawn: each at its place, moved down
 * below the lines above it that have grown into it (see {@link layoutFrame}). The lines are visited
 * from the top, so a line's pushers are drawn where they end up before it is.
 */
function pushGrown(
  placed: readonly ({ rect: Rect; dragged: boolean } | undefined)[],
): (Rect | undefined)[] {
  const drawn: (Rect | undefined)[] = placed.map((line) => line?.rect)
  const order = placed
    .flatMap((line, index) => (line && !line.dragged ? [{ home: line.rect, index }] : []))
    .sort((a, b) => a.home.top - b.home.top || a.index - b.index)
  const done: { home: Rect; now: Rect }[] = []
  for (const { home, index } of order) {
    let top = home.top
    for (const pusher of done) {
      const below = home.top - (pusher.home.top + BODY_ROW_HEIGHT)
      if (below < -EPS) continue
      const sharesWidth = pusher.now.left < home.right - EPS && home.left < pusher.now.right - EPS
      if (!sharesWidth) continue
      top = Math.max(top, pusher.now.bottom + Math.min(BODY_PUSH_GAP, Math.max(0, below)))
    }
    const now = top === home.top ? home : new Rect(new Vec2(home.left, top), home.size)
    drawn[index] = now
    done.push({ home, now })
  }
  return drawn
}
