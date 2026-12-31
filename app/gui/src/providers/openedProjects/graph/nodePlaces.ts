/**
 * @file Where the nodes of the method are drawn, with their saved positions as their homes: the graph
 * store's side of `derivePushes`, `layoutEdit` and `solveSavedPicture`
 * (`docs/superpowers/specs/2026-12-30-pushed-nodes-are-derived-design.md`).
 *
 * Nothing here is saved but what an edit of the user changes ({@link useNodePlaces}' `edit`). What the
 * nodes push follows from the homes and the present sizes, on each client.
 */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import type { SavedPosition } from '$/providers/openedProjects/graph/lastPlaces'
import { nodeBox } from '$/providers/openedProjects/graph/nodeBox'
import {
  isSamePlace,
  layoutEdit,
  type NodePlace,
  type PlacedNode,
} from '@/components/GraphEditor/layoutEdit'
import { derivePushes, type Point } from '@/components/GraphEditor/nodePushes'
import { solveSavedPicture, type SavedNode } from '@/components/GraphEditor/savedPicture'
import type { Opt } from '@/util/data/opt'
import { Vec2 } from '@/util/data/vec2'
import { computed, onScopeDispose, watch } from 'vue'
import type { DeepReadonly, NodeDisplacementMetadata } from 'ydoc-shared/ast'
import type { VisualizationMetadata } from 'ydoc-shared/yjsModel'

/** How long a node must be measured smaller before those that it pushed come back. */
export const SHRINK_SETTLE_MS = 500

/** A node of the method, as it is saved and measured now. */
export interface PlacesNode {
  id: NodeId
  /** Its saved position; `undefined`: it is not placed yet. */
  home: SavedPosition | undefined
  /** Where an old layout pushed it from. */
  displaced: DeepReadonly<NodeDisplacementMetadata> | undefined
  /** Its measured size with nothing open on it. */
  bare: Vec2 | undefined
  vis: Opt<VisualizationMetadata>
  /** The extent of its open function frame (`frames.frameExtent`). */
  frame: Vec2 | undefined
  /** Whether all that its size depends on is measured. */
  isMeasured: boolean
  /** Never pushed: an input node. */
  fixed: boolean
  /**
   * What is saved of its size (what is open on it, and the sizes the user gave). When this changes,
   * the new size is used at once; when only a measurement does, a smaller one waits.
   */
  savedSize: string
}

/** What an edit does to a node that stays: an absent key leaves that part as it is. */
export interface PlacesChange {
  vis?: Opt<VisualizationMetadata>
  frame?: Vec2 | undefined
  /** Its new left edge, as drawn: the left handle of a visualization. It is not moved by hand. */
  left?: number | undefined
}

export interface PlacesEdit {
  changed?: ReadonlyMap<NodeId, PlacesChange> | undefined
  /** Places where nodes were put, as they are to be drawn. */
  moved?: ReadonlyMap<NodeId, Vec2> | undefined
  /** New nodes, with their places. Their size is an estimate. */
  created?: ReadonlyMap<NodeId, { place: Vec2; size: Vec2; vis: Opt<VisualizationMetadata> }>
  removed?: ReadonlySet<NodeId> | undefined
}

interface Size {
  bare: Point
  size: Point
  open: boolean
}
const UNPLACED: Point = { x: Infinity, y: Infinity }
const UNMEASURED: Size = { bare: Vec2.Zero, size: Vec2.Zero, open: false }

function sizeOf(
  bare: Point | undefined,
  vis: Opt<VisualizationMetadata>,
  frame: Vec2 | undefined,
): Size {
  if (!bare) return UNMEASURED
  const box = nodeBox(Vec2.Zero, Vec2.FromXY(bare), vis, frame)
  return {
    bare,
    size: { x: box.right - box.left, y: box.bottom - box.top },
    open: vis?.visible === true || frame != null,
  }
}

const isKnown = ({ size }: Size) => size.x > 0 && size.y > 0
const isSame = (a: Point, b: Point) => a.x === b.x && a.y === b.y
const larger = (a: Point, b: Point = a) => ({ x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) })

/** See the file comment. `draw` is given where each placed node is drawn. */
export function useNodePlaces(
  nodesNow: () => Iterable<PlacesNode>,
  draw: (places: ReadonlyMap<NodeId, Vec2>) => void,
) {
  const input = computed(() => [...nodesNow()])

  // === Sizes ===

  /** The sizes the graph is laid out for, also of nodes that are gone: they may come back. */
  const used = new Map<NodeId, Size & { savedSize: string }>()
  let shrinkTimer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(shrinkTimer))

  /** Take over the sizes of now. One that only a measurement made smaller waits, unless `shrinks`. */
  function takeSizes(shrinks: boolean) {
    let isWaiting = false
    for (const { id, bare, vis, frame, isMeasured, savedSize } of input.value) {
      const old = used.get(id)
      const isSaved = old?.savedSize === savedSize
      // Not measured (any more, when it was away): as it was last.
      if (!isMeasured && isSaved && isKnown(old)) continue
      const now = sizeOf(bare ?? (old && isKnown(old) ? old.bare : undefined), vis, frame)
      const [bareSize, size] = [larger(now.bare, old?.bare), larger(now.size, old?.size)]
      const waits = isSaved && !shrinks && !(isSame(bareSize, now.bare) && isSame(size, now.size))
      isWaiting ||= waits
      used.set(id, { ...now, ...(waits ? { bare: bareSize, size } : {}), savedSize })
    }
    clearTimeout(shrinkTimer)
    if (isWaiting) shrinkTimer = setTimeout(() => derive(true), SHRINK_SETTLE_MS)
  }

  // === Methods saved with the places where nodes were drawn ===

  /** The homes of the nodes that are saved with places, and what they were found from. */
  let solution:
    { from: string; isComplete: boolean; places: ReadonlyMap<string, NodePlace> } | undefined

  const isUnmarked = ({ home }: PlacesNode) => home != null && !home.home

  /**
   * The homes of the unmarked nodes, found once and kept while the same is saved: they are not found
   * again for other sizes, or a node pushed since would jump back.
   */
  function solve(nodes: readonly PlacesNode[]): ReadonlyMap<string, NodePlace> {
    const from = JSON.stringify(
      nodes
        .filter(({ home }) => home != null)
        .map(({ id, home, displaced }) => [id, home, displaced, used.get(id)!.open])
        .sort(([a], [b]) => (a! < b! ? -1 : 1)),
    )
    const isComplete = isAllMeasured(nodes)
    if (solution?.from !== from || (isComplete && !solution.isComplete))
      solution = { from, isComplete, places: solveSavedPicture(nodes.map(savedNode)) }
    return solution.places
  }

  function savedNode({ id, home, displaced, fixed }: PlacesNode): SavedNode {
    const { bare, size, open } = used.get(id)!
    const { contacts, earlier } = home ?? {}
    return {
      ...{ id, bare, size, open, fixed, contacts, earlier },
      saved: home ? { x: home.x, y: home.y } : UNPLACED,
      marked: home?.home === true,
      displaced,
    }
  }

  const isAllMeasured = (nodes: readonly PlacesNode[]) =>
    nodes.every(({ home, isMeasured }) => home == null || isMeasured)

  /** The nodes with their homes. Until all are measured, or `now`, unmarked ones stay as saved. */
  function placedNodes(now: boolean): PlacedNode[] {
    const nodes = input.value
    const isOld = nodes.some(isUnmarked)
    const solved = isOld && (now || isAllMeasured(nodes)) ? solve(nodes) : undefined
    return nodes.map((node) => {
      const { id, home, fixed } = node
      const place = solved?.get(id) ?? {
        home: home ? { x: home.x, y: home.y } : UNPLACED,
        contacts: home?.contacts ?? [],
        earlier: home?.earlier,
      }
      const { bare, size, open } = used.get(id)!
      return { id, bare, size, open, fixed: fixed || (!solved && isUnmarked(node)), ...place }
    })
  }

  // === The picture ===

  /** Work out where the nodes are drawn. To be called after an edit, before anything reads it. */
  function derive(shrinks = false) {
    takeSizes(shrinks)
    const places = new Map<NodeId, Vec2>()
    for (const [id, { x, y }] of derivePushes(placedNodes(false)).places)
      if (Number.isFinite(x) && Number.isFinite(y)) places.set(id as NodeId, new Vec2(x, y))
    draw(places)
  }
  watch(input, () => derive(), { immediate: true })

  // === Edits ===

  /**
   * What an edit of the user changes, from the graph before it. Every node of a method that was saved
   * with places is in the result of the first edit, with its home.
   */
  function edit({ changed, moved, created, removed }: PlacesEdit): Map<NodeId, NodePlace> {
    const result = new Map<NodeId, NodePlace>()
    takeSizes(false)
    const before = placedNodes(true)
    const { places: drawn } = derivePushes(before)
    const nodes = new Map(input.value.map((node) => [node.id as string, node]))
    const after = before.flatMap((node): PlacedNode[] => {
      const id = node.id as NodeId
      if (removed?.has(id)) return []
      const change = changed?.get(id)
      if (!change) return [node]
      const { vis, frame } = nodes.get(id)!
      const now = sizeOf(
        isKnown(node) ? node.bare : undefined,
        'vis' in change ? change.vis : vis,
        'frame' in change ? change.frame : frame,
      )
      const by = change.left != null ? change.left - drawn.get(id)!.x : 0
      if (by === 0) return [{ ...node, ...now }]
      const home = { x: Math.round(node.home.x + by), y: node.home.y }
      result.set(id, { home, contacts: node.contacts ?? [], earlier: node.earlier })
      return [{ ...node, ...now, home }]
    })
    const placed = new Map<string, Point>(moved)
    for (const [id, { place, size, vis }] of created ?? []) {
      after.push({ id, home: UNPLACED, ...sizeOf(size, vis, undefined) })
      placed.set(id, place)
    }
    for (const [id, place] of layoutEdit(before, after, placed)) result.set(id as NodeId, place)
    const isResized = (node: PlacedNode, i: number) => {
      const old = before[i]!
      return node.open !== old.open || node.size.x !== old.size.x || node.size.y !== old.size.y
    }
    const changesNothing =
      result.size === 0 &&
      after.length === before.length &&
      !after.some(isResized) &&
      [...placed].every(([id, place]) => isSamePlace(place, drawn.get(id)))
    // The first edit of a method saved with places gives all of its nodes their homes.
    if (!changesNothing)
      for (const { id, home, contacts = [], earlier } of before)
        if (isUnmarked(nodes.get(id)!) && !result.has(id as NodeId))
          result.set(id as NodeId, { home, contacts, earlier })
    return result
  }

  /**
   * Whether an edit can be made that keeps the picture of a method saved with places: every node of it
   * is measured.
   */
  const isReady = computed(() => !input.value.some(isUnmarked) || isAllMeasured(input.value))

  return { derive, edit, isReady }
}
