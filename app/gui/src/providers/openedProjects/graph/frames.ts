/** @file The graph store's side of function frames: their layout and where their edges start. */
import { nodeBox } from '$/providers/openedProjects/graph/displacement'
import {
  DEFAULT_BODY_NODE_SIZE,
  layoutFrame,
  type FrameLayout,
} from '$/providers/openedProjects/graph/frameLayout'
import type { FunctionFrame } from '$/providers/openedProjects/graph/functionFrame'
import { asNodeId, type GraphDb, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import type { AstId } from '@/util/ast/abstract'
import type { Opt } from '@/util/data/opt'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { computed, shallowReactive, watchEffect } from 'vue'
import type { VisualizationMetadata } from 'ydoc-shared/yjsModel'

/**
 * Visualization metadata to use instead of the saved one when sizing a frame's body nodes: the
 * change about to be written (it is not in the node database until the edit commits).
 */
export type VisualizationOverrides = ReadonlyMap<NodeId, Opt<VisualizationMetadata>>

/** An open frame: its host, the frame and where its parts are drawn. */
export interface OpenFrame {
  hostId: NodeId
  frame: FunctionFrame
  layout: FrameLayout
}

/** The edge from the last body node to the frame's output port. */
export interface FrameOutputEdge {
  /** The last body node. */
  sourceNodeId: NodeId
  /** Its expression: the edge's source. */
  source: AstId
  outputPort: Vec2
}

/** Half the size of the rectangle an edge leaving the output port starts from. */
const OUTPUT_PORT_HALF_SIZE = new Vec2(8, 4)

function rectOfBox(box: { left: number; top: number; right: number; bottom: number }): Rect {
  return Rect.FromBounds(box.left, box.top, box.right, box.bottom)
}

/**
 * The open function frames of the graph, laid out below their hosts. Keeps the positions of the
 * body nodes in the graph database (not their metadata) on their laid-out places.
 */
export function useFrames(
  db: GraphDb,
  bareSize: (id: NodeId) => Vec2 | undefined,
  hasMessage: (id: NodeId) => boolean,
  messageWidth: (id: NodeId) => number | undefined,
) {
  /**
   * The measured width of each frame's input chips, by host and parameter name: a width stays with
   * its parameter when the parameters are reordered.
   */
  const inputWidths = shallowReactive(new Map<NodeId, ReadonlyMap<string, number>>())

  /** Record the measured width of the chip of a frame's parameter; `undefined` when it is gone. */
  function setInputWidth(hostId: NodeId, name: string, width: number | undefined) {
    const old = inputWidths.get(hostId)
    if (old?.get(name) === width) return
    const widths = new Map(old)
    if (width == null) widths.delete(name)
    else widths.set(name, width)
    if (widths.size === 0) inputWidths.delete(hostId)
    else inputWidths.set(hostId, widths)
  }

  /**
   * Whether every part of the host's frame that has a size of its own has been measured: the host,
   * each body node and each input chip. Until then the layout uses estimates for the rest.
   */
  function isMeasured(hostId: NodeId): boolean {
    const frame = db.getNodeFrame(hostId)
    if (!frame || !bareSize(hostId)) return false
    const widths = inputWidths.get(hostId)
    return (
      frame.body.every((line) => bareSize(asNodeId(line.externalId)) != null) &&
      frame.inputs.every((input) => widths?.has(input.name))
    )
  }

  function nodeSize(id: NodeId, overrides?: VisualizationOverrides): Vec2 | undefined {
    const node = db.nodeIdToNode.get(id)
    const bare = bareSize(id)
    if (!node || !bare) return undefined
    const box = nodeBox(Vec2.Zero, bare, overrides?.has(id) ? overrides.get(id) : node.vis)
    return new Vec2(box.right - box.left, box.bottom - box.top)
  }

  /** Lay out the frame of `hostId`, whether or not it is open. */
  function layoutOf(
    hostId: NodeId,
    frame: FunctionFrame,
    overrides?: VisualizationOverrides,
  ): FrameLayout | undefined {
    const host = db.nodeIdToNode.get(hostId)
    if (!host || !host.position.isFinite()) return undefined
    const bare = bareSize(hostId) ?? DEFAULT_BODY_NODE_SIZE
    return layoutFrame({
      hostBox: rectOfBox(nodeBox(host.position, bare, host.vis)),
      hostMessage: hasMessage(hostId),
      inputNames: frame.inputs.map((input) => input.name),
      inputWidths: frame.inputs.map((input) => inputWidths.get(hostId)?.get(input.name)),
      body: frame.body.map((line) => {
        const id = asNodeId(line.externalId)
        return {
          size: nodeSize(id, overrides),
          framePosition: db.nodeIdToNode.get(id)?.framePosition,
          hasMessage: hasMessage(id),
          messageWidth: messageWidth(id),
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

  watchEffect(() => {
    for (const { frame, layout } of openFrames.value.values()) {
      frame.body.forEach((line, index) => {
        const node = db.nodeIdToNode.get(asNodeId(line.externalId))
        const position = layout.body[index]
        if (node && position && !node.position.equals(position)) node.position = position
      })
    }
  })

  /**
   * Where an edge starts whose source is in an open frame: a lambda parameter starts at its input
   * chip, and the host's own value at the frame's output port.
   */
  const sourceRects = computed(() => {
    const rects = new Map<AstId, Rect>()
    for (const { hostId, frame, layout } of openFrames.value.values()) {
      frame.inputs.forEach((input, index) => {
        const chip = layout.inputs[index]
        if (chip) rects.set(input.pattern.id, chip)
      })
      const port = new Rect(
        layout.outputPort.sub(OUTPUT_PORT_HALF_SIZE),
        OUTPUT_PORT_HALF_SIZE.scale(2),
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
      for (const input of frame.inputs) hosts.set(input.pattern.id, hostId)
    return hosts
  })

  const outputEdges = computed(() => {
    const edges: FrameOutputEdge[] = []
    for (const { frame, layout } of openFrames.value.values()) {
      if (!frame.output) continue
      edges.push({
        sourceNodeId: asNodeId(frame.output.externalId),
        source: frame.output.expression.id,
        outputPort: layout.outputPort,
      })
    }
    return edges
  })

  /**
   * The size of the box a frame adds below its host when open, for the layout of the nodes
   * around it. It is measured from the body nodes, with their visualizations; `overrides` say
   * which of these are about to change.
   */
  function frameSize(hostId: NodeId, overrides?: VisualizationOverrides): Vec2 | undefined {
    const frame = db.getNodeFrame(hostId)
    const host = db.nodeIdToNode.get(hostId)
    const layout = frame && layoutOf(hostId, frame, overrides)
    if (!layout || !host) return undefined
    const bare = bareSize(hostId) ?? DEFAULT_BODY_NODE_SIZE
    const hostBottom = nodeBox(host.position, bare, host.vis).bottom
    return new Vec2(layout.rect.width, layout.rect.bottom - hostBottom)
  }

  return {
    openFrames,
    sourceRects,
    inputHosts,
    outputEdges,
    frameSize,
    isMeasured,
    setInputWidth,
  }
}
