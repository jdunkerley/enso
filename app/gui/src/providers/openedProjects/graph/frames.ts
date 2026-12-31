/** @file The graph store's side of function frames: their layout and where their edges start. */
import {
  BODY_ROW_HEIGHT,
  DEFAULT_BODY_NODE_SIZE,
  layoutFrame,
  MAX_FRAME_SIDE,
  NODE_MESSAGE_HEIGHT,
  type FrameLayout,
} from '$/providers/openedProjects/graph/frameLayout'
import type { FunctionFrame } from '$/providers/openedProjects/graph/functionFrame'
import { asNodeId, type GraphDb, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { nodeBox } from '$/providers/openedProjects/graph/nodeBox'
import { visualizationSize } from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import type { PortId } from '@/providers/portInfo'
import type { AstId } from '@/util/ast/abstract'
import type { Opt } from '@/util/data/opt'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { computed, shallowReactive, watchEffect } from 'vue'
import type { ExternalId, VisualizationMetadata } from 'ydoc-shared/yjsModel'

/**
 * Visualization metadata to use instead of the saved one when sizing a frame's body nodes: the
 * change about to be written (it is not in the node database until the edit commits).
 */
export type VisualizationOverrides = ReadonlyMap<NodeId, Opt<VisualizationMetadata>>

/** A change of a frame that is not saved yet, to know its size once it is. */
export interface FrameChange {
  /** The size the user gives it (`undefined`: automatic). */
  userSize?: { width: number; height: number } | undefined
  /** New places of its lines, relative to its content origin. */
  places?: ReadonlyMap<NodeId, Vec2>
  /** Lines that go. */
  removed?: ReadonlySet<NodeId>
  /** Leave out what a drag of the user has not saved yet: the size of the frame, places of lines. */
  withoutDrafts?: boolean
  /** Leave out the width that a node has only while it is the one selected. */
  withoutSelection?: boolean
}

/** An open frame: its host, the frame and where its parts are drawn. */
export interface OpenFrame {
  hostId: NodeId
  frame: FunctionFrame
  layout: FrameLayout
}

/** The edge from the value a frame's function returns to the frame's `return` chip. */
export interface FrameOutputEdge {
  hostId: NodeId
  /**
   * What the edge starts at: the expression of the returned line, or for a function that returns
   * one of its values by name, that value (the identifier a line binds, or a parameter's source).
   */
  source: AstId
  /**
   * The node the edge starts from, when its source is not one of a node's output ports: the
   * returned line (it has no name). Undefined for a value returned by name.
   */
  sourceNodeId: NodeId | undefined
  /** The port of `return`: the edge's target. */
  port: PortId
}

const RETURN_PORT_PREFIX = 'frame-return:'

/**
 * The port of the `return` chip of a host's open frame. `return` is a drawn part of the frame, not a
 * node, so its port stands at no expression: a value dropped on it becomes what the function
 * returns (`GraphStore.setFrameResult`).
 */
export function frameReturnPort(hostId: NodeId): PortId {
  return `${RETURN_PORT_PREFIX}${hostId}` as PortId
}

/** The host whose frame's `return` the port is, if it is one (see {@link frameReturnPort}). */
export function frameOfReturnPort(port: PortId | undefined): NodeId | undefined {
  return port?.startsWith(RETURN_PORT_PREFIX) ?
      asNodeId(port.slice(RETURN_PORT_PREFIX.length) as ExternalId)
    : undefined
}

/**
 * The open function frames of the graph, laid out below their hosts. Keeps the positions of the
 * body nodes in the graph database on their laid-out places: their saved places in the frame
 * (relative to its content origin, `Node.framePosition`) made absolute, moved down where a line
 * above has grown into them, and the stack for the others.
 */
export function useFrames(
  db: GraphDb,
  bareSize: (id: NodeId) => Vec2 | undefined,
  hasMessage: (id: NodeId) => boolean,
  messageWidth: (id: NodeId) => number | undefined,
  /**
   * Whether the body of a host's frame did not run, so that its nodes draw no visualization (and
   * show no value): nothing is reserved for one.
   */
  bodyNotRun: (hostId: NodeId) => boolean = () => false,
  /** Whether the user is dragging the node: a dragged line pushes no other and is not pushed. */
  isDragged: (id: NodeId) => boolean = () => false,
  /** The room the edges into the node's argument rows need left of it. */
  laneWidth: (id: NodeId) => number = () => 0,
  /** `bareSize` for {@link FrameChange.withoutSelection}. */
  unselectedSize: (id: NodeId) => Vec2 | undefined = bareSize,
) {
  /**
   * The measured place of each frame's parameter chips in the host's row (left edge from the node's
   * left, width, in scene px), by host and position: two parameters may have the same name
   * (`_-> _-> …`). A chip that changes its parameter is measured again.
   */
  const inputPlaces = shallowReactive(new Map<NodeId, ReadonlyMap<number, InputPlace>>())

  /** Record the measured place of the chip of a frame's parameter; `undefined` when it is gone. */
  function setInputPlace(hostId: NodeId, index: number, place: InputPlace | undefined) {
    const old = inputPlaces.get(hostId)
    const was = old?.get(index)
    if (was?.x === place?.x && was?.width === place?.width && was?.top === place?.top) return
    const places = new Map(old)
    if (place == null) places.delete(index)
    else places.set(index, place)
    if (places.size === 0) inputPlaces.delete(hostId)
    else inputPlaces.set(hostId, places)
  }

  /**
   * The size the user is giving a frame by dragging its edges, before it is saved: it stands for the
   * saved size meanwhile, so the frame (and what it pushes) follows the pointer.
   */
  const draftSizes = shallowReactive(new Map<NodeId, { width: number; height: number }>())
  /** Whether the user is resizing the frame, or dragging a line of it. */
  function hasDrafts(hostId: NodeId, frame: FunctionFrame): boolean {
    if (draftSizes.has(hostId)) return true
    if (draftPlaces.size === 0) return false
    return frame.body.some((line) => draftPlaces.has(asNodeId(line.externalId)))
  }
  function setDraftSize(hostId: NodeId, size: { width: number; height: number } | undefined) {
    if (size) draftSizes.set(hostId, clampFrameSize(size))
    else draftSizes.delete(hostId)
  }

  /**
   * The places of a frame's lines while some are dragged, before anything is saved (relative to the
   * content origin, as saved places are): they stand for the saved places meanwhile. A dragged line
   * is drawn at its draft, under the pointer; a line with no saved place keeps its place in the
   * stack (see {@link bodyHomes}), as the first saved move will save it.
   */
  const draftPlaces = shallowReactive(new Map<NodeId, Vec2>())
  function setDraftPlaces(places: ReadonlyMap<NodeId, Vec2>) {
    draftPlaces.clear()
    for (const [id, place] of places) draftPlaces.set(id, place)
  }
  /** The line has left the drag: it is at its saved place again. */
  function dropDraftPlace(id: NodeId) {
    draftPlaces.delete(id)
  }
  /** Change the drafts of some lines (see {@link setDraftPlaces}). */
  function moveDraftPlaces(places: ReadonlyMap<NodeId, Vec2>) {
    for (const [id, place] of places)
      if (!draftPlaces.get(id)?.equals(place)) draftPlaces.set(id, place)
  }

  /**
   * Whether every part of the host's frame that has a size of its own has been measured: the host,
   * each body node and each input chip. Until then the layout uses estimates for the rest.
   */
  function isMeasured(hostId: NodeId): boolean {
    const frame = db.getNodeFrame(hostId)
    if (!frame || !bareSize(hostId)) return false
    const places = inputPlaces.get(hostId)
    return (
      frame.body.every((line) => bareSize(asNodeId(line.externalId)) != null) &&
      frame.inputs.every((_, index) => places?.has(index))
    )
  }

  function nodeSize(
    id: NodeId,
    overrides?: VisualizationOverrides,
    bare = bareSize(id),
  ): Vec2 | undefined {
    const node = db.nodeIdToNode.get(id)
    if (!node || !bare) return undefined
    const notRun = node.frameHost != null && bodyNotRun(node.frameHost)
    const vis = overrides?.has(id) ? overrides.get(id) : node.vis
    const box = nodeBox(Vec2.Zero, bare, notRun ? undefined : vis)
    return new Vec2(box.right - box.left, box.bottom - box.top)
  }

  /**
   * Lay out the frame of `hostId`, whether or not it is open. With `withVisualization` false the
   * host's visualization is left out (see {@link frameExtent}). `at` is where the host is.
   */
  function layoutOf(
    hostId: NodeId,
    frame: FunctionFrame,
    overrides?: VisualizationOverrides,
    withVisualization = true,
    at = db.nodeIdToNode.get(hostId)?.position,
    change: FrameChange = {},
  ): FrameLayout | undefined {
    const host = db.nodeIdToNode.get(hostId)
    if (!host || !at?.isFinite()) return undefined
    const sizeOf = change.withoutSelection ? unselectedSize : bareSize
    const bare = sizeOf(hostId) ?? DEFAULT_BODY_NODE_SIZE
    const draftPlace = (id: NodeId) => (change.withoutDrafts ? undefined : draftPlaces.get(id))
    return layoutFrame({
      hostNode: new Rect(at, bare),
      hostMessage: hasMessage(hostId),
      hostVisualization:
        withVisualization && host.vis?.visible ?
          visualizationSize(host.vis.width, host.vis.height, bare.x)
        : undefined,
      inputCount: frame.inputs.length,
      inputPlaces: frame.inputs.map((_, index) => inputPlaces.get(hostId)?.get(index)),
      userSize:
        'userSize' in change ? change.userSize
        : change.withoutDrafts ? host.frameSize
        : (draftSizes.get(hostId) ?? host.frameSize),
      body: (change.removed ?
        frame.body.filter((line) => !change.removed!.has(asNodeId(line.externalId)))
      : frame.body
      ).map((line) => {
        const id = asNodeId(line.externalId)
        const node = db.nodeIdToNode.get(id)
        const bare = sizeOf(id)
        return {
          size: nodeSize(id, overrides, bare),
          // Argument rows are growth, as a visualization is: the lines below return when they close.
          bareSize: bare && node?.argumentRows ? new Vec2(bare.x, BODY_ROW_HEIGHT) : bare,
          position: change.places?.get(id) ?? draftPlace(id) ?? node?.framePosition,
          laneWidth: laneWidth(id),
          hasMessage: hasMessage(id),
          messageWidth: messageWidth(id),
          dragged: !change.withoutDrafts && isDragged(id),
        }
      }),
    })
  }

  const openFrames = computed(() => {
    const frames = new Map<NodeId, OpenFrame>()
    for (const [hostId, node] of db.nodeIdToNode.entries()) {
      if (node.frameHost != null || !node.frame?.open) continue
      const frame = db.getNodeFrame(hostId)
      const layout = frame && layoutOf(hostId, frame)
      if (frame && layout) frames.set(hostId, { hostId, frame, layout })
    }
    return frames
  })

  // A frame that goes (closed from elsewhere, an undo) takes its resize draft with it: reopened, it
  // is laid out by its saved size.
  watchEffect(() => {
    for (const hostId of [...draftSizes.keys()])
      if (!openFrames.value.has(hostId)) draftSizes.delete(hostId)
  })

  watchEffect(() => {
    for (const { frame, layout } of openFrames.value.values()) {
      frame.body.forEach((line, index) => {
        const node = db.nodeIdToNode.get(asNodeId(line.externalId))
        const position = layout.body[index]
        if (node && position && !node.position.equals(position)) node.position = position
      })
    }
  })

  /** The host's message under its box, when it is shown in full. */
  function messageBelow(hostId: NodeId, layout: FrameLayout): Rect | undefined {
    const host = db.nodeIdToNode.get(hostId)
    const message = hasMessage(hostId) ? messageWidth(hostId) : undefined
    if (!host || message == null) return undefined
    return new Rect(
      new Vec2(host.position.x, layout.hostMessageTop),
      new Vec2(message, NODE_MESSAGE_HEIGHT),
    )
  }

  /**
   * Where an edge starts whose source is in an open frame: a lambda parameter starts at the bottom
   * centre of its input chip, and the host's own value at the host's output port on the bottom edge
   * of its box (the frame, or the visualization attached under it), at the x of the node's own
   * port, as an edge from a closed node with a visualization starts below the visualization. When
   * the host's message is shown in full under the box, the host's value starts below it: it never
   * runs through it. Nothing in the frame is linked to the port.
   */
  const hostPortSources = computed(() => {
    const sources = new Set<AstId>()
    for (const { hostId } of openFrames.value.values()) {
      for (const source of db.nodeOutputPorts.lookup(hostId)) sources.add(source)
      const root = db.idFromExternal(hostId)
      if (root) sources.add(root)
    }
    return sources
  })

  const sourceRects = computed(() => {
    const rects = new Map<AstId, Rect>()
    for (const { hostId, frame, layout } of openFrames.value.values()) {
      frame.inputs.forEach((input, index) => {
        const chip = layout.inputs[index]
        if (chip) rects.set(input.source.id, chip)
      })
      const host = db.nodeIdToNode.get(hostId)
      if (!host) continue
      const bare = bareSize(hostId) ?? DEFAULT_BODY_NODE_SIZE
      // A rectangle as wide as the node, starting on the box's bottom edge: an edge leaves from
      // that edge, under the node's own port x, never from inside the frame or its visualization.
      // (A rectangle as tall as the box would start a sideways edge half a corner radius inside it.)
      const top = layout.outline.bottom
      const below = messageBelow(hostId, layout)
      const vizWidth =
        host.vis?.visible ? visualizationSize(host.vis.width, host.vis.height, bare.x).x : 0
      const port = new Rect(
        new Vec2(host.position.x, top),
        new Vec2(Math.max(bare.x, vizWidth), below ? below.bottom - top : 0),
      )
      for (const source of db.nodeOutputPorts.lookup(hostId)) rects.set(source, port)
      const root = db.idFromExternal(hostId)
      if (root) rects.set(root, port)
    }
    return rects
  })

  /** The host of each lambda parameter shown as an input chip. */
  const inputHosts = computed(() => {
    const hosts = new Map<AstId, NodeId>()
    for (const { hostId, frame } of openFrames.value.values())
      for (const input of frame.inputs) hosts.set(input.source.id, hostId)
    return hosts
  })

  const outputEdges = computed(() => {
    const edges: FrameOutputEdge[] = []
    for (const { hostId, frame } of openFrames.value.values()) {
      const port = frameReturnPort(hostId)
      const result = frame.result
      // A body ending in an assignment returns nothing: no edge into `return`.
      if (result.kind === 'node' && frame.output) {
        const source = frame.output.expression.id
        edges.push({ hostId, source, sourceNodeId: asNodeId(result.id), port })
      } else if (result.kind === 'name') {
        edges.push({ hostId, source: result.binding, sourceNodeId: undefined, port })
      }
    }
    return edges
  })

  /** Where an edge into each open frame's `return` ends: the middle of the chip's top edge. */
  const returnTargets = computed(() => {
    const targets = new Map<PortId, Vec2>()
    for (const { hostId, layout } of openFrames.value.values())
      targets.set(
        frameReturnPort(hostId),
        layout.returnChip.pos.add(new Vec2(layout.returnChip.width / 2, 0)),
      )
    return targets
  })

  /**
   * The extent of a host with its frame open, from the node's top, for the layout of the nodes
   * around it: the node, the frame attached to it and the room of the host's message, without the
   * host's visualization. `nodeBox` adds that: attached under the frame, at least as wide, so the
   * box is as tall as the two and the message, and as wide as the wider. The displacement sees the
   * visualization appear, change or go as any node's. It is measured from the body nodes, with
   * their visualizations; `overrides` say which of these are about to change. It does not depend on
   * where the host is, or whether it has a place yet. `change` is what is about to be saved of the
   * frame besides.
   */
  function frameExtent(
    hostId: NodeId,
    overrides?: VisualizationOverrides,
    change?: FrameChange,
  ): Vec2 | undefined {
    const frame = db.getNodeFrame(hostId)
    const layout = frame && layoutOf(hostId, frame, overrides, false, Vec2.Zero, change)
    if (!layout) return undefined
    // The host's message hangs below the box and may be wider than it: it is part of the extent.
    const message = hasMessage(hostId) ? (messageWidth(hostId) ?? 0) : 0
    return new Vec2(Math.max(layout.rect.width, message), layout.bottom)
  }

  /**
   * {@link frameExtent} of a host that has a place. `undefined` for one that has none yet, so that
   * its frame is laid out once it has.
   */
  function frameSize(hostId: NodeId, overrides?: VisualizationOverrides): Vec2 | undefined {
    if (!db.nodeIdToNode.get(hostId)?.position.isFinite()) return undefined
    return frameExtent(hostId, overrides)
  }

  /**
   * The place in its frame of each body node of the host's open frame, relative to the frame's
   * content origin, as drawn now: the saved ones (moved down where a line above has grown into
   * them), and where the stack puts the others.
   */
  function bodyPlaces(hostId: NodeId): Map<NodeId, Vec2> {
    const places = new Map<NodeId, Vec2>()
    const open = openFrames.value.get(hostId)
    if (!open) return places
    open.frame.body.forEach((line, index) => {
      const position = open.layout.body[index]
      if (position) places.set(asNodeId(line.externalId), position.sub(open.layout.contentOrigin))
    })
    return places
  }

  /**
   * The place in its frame of each body node of the host's open frame, relative to the frame's
   * content origin, as it is when nothing has grown: the saved ones, and for the others their place
   * in the stack laid out at their bare sizes. From these places the layout draws every line where
   * it is drawn now, so saving them moves nothing, and the lines a grown line pushes come back when
   * it shrinks.
   */
  function bodyHomes(hostId: NodeId): Map<NodeId, Vec2> {
    const places = new Map<NodeId, Vec2>()
    const open = openFrames.value.get(hostId)
    if (!open) return places
    open.frame.body.forEach((line, index) => {
      const place = open.layout.places[index]
      if (place) places.set(asNodeId(line.externalId), place)
    })
    return places
  }

  return {
    openFrames,
    bodyPlaces,
    bodyHomes,
    sourceRects,
    hostPortSources,
    inputHosts,
    outputEdges,
    returnTargets,
    frameExtent,
    hasDrafts,
    frameSize,
    isMeasured,
    setInputPlace,
    setDraftSize,
    setDraftPlaces,
    dropDraftPlace,
    moveDraftPlaces,
  }
}

/** A frame size within what is saved: resizing cannot give a size the project would not read. */
export function clampFrameSize(size: { width: number; height: number }) {
  return {
    width: Math.min(size.width, MAX_FRAME_SIDE),
    height: Math.min(size.height, MAX_FRAME_SIDE),
  }
}

/**
 * Where a parameter chip is in its host's row: its left and top edges from the node's, and its
 * width.
 */
export interface InputPlace {
  x: number
  width: number
  top?: number | undefined
}
