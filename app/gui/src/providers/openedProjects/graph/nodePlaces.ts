/**
 * @file Where the nodes of the method are drawn, with their saved positions as their homes: the graph
 * store's side of `derivePushes`, `layoutEdit` and `solveSavedPicture`
 * (`docs/superpowers/specs/2026-12-30-pushed-nodes-are-derived-design.md`).
 *
 * Nothing here is saved but what an edit of the user changes ({@link useNodePlaces}' `edit`). What the
 * nodes push follows from the homes and the present sizes, on each client.
 */
import { BODY_ROW_HEIGHT } from '$/providers/openedProjects/graph/frameLayout'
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
import { sanitizeCachedAppearance } from '@/util/cachedAppearance'
import type { Opt } from '@/util/data/opt'
import { Vec2 } from '@/util/data/vec2'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import type { CachedSize, DeepReadonly, NodeDisplacementMetadata } from 'ydoc-shared/ast'
import type { VisualizationMetadata } from 'ydoc-shared/yjsModel'

/** How long a node must be measured smaller before those that it pushed come back. */
export const SHRINK_SETTLE_MS = 500
/**
 * How long after its first measurement a node may still get the rest of its rows and widgets, as the
 * engine answers for it: until then it is where the graph stands.
 */
export const ARRIVAL_MS = 5000

/** A node of the method, as it is saved and measured now. */
export interface PlacesNode {
  id: NodeId
  /** Its saved position; `undefined`: it is not placed yet. */
  home: SavedPosition | undefined
  /** Where an old layout pushed it from. */
  displaced: DeepReadonly<NodeDisplacementMetadata> | undefined
  /**
   * Its measured size with nothing open on it, without what only selecting it adds. With its arguments
   * in rows: its first line, as wide as the whole node on one line. With a {@link height}, what is
   * measured includes that.
   */
  bare: Vec2 | undefined
  /** The height the user gave it; `undefined` also while its arguments are in rows. */
  height?: number | undefined
  /**
   * The width the user gave it, or what it needs, where that is more: open on its line, as the height
   * is. Of no account with its frame open or its arguments in rows.
   */
  width?: number | undefined
  /** Its measured size while its arguments are in rows: what is open on it hangs below that. */
  rows?: Vec2 | undefined
  vis: Opt<VisualizationMetadata>
  /** The extent of its open function frame (`frames.frameExtent`), without the drafts of a drag. */
  frame: Vec2 | undefined
  /** The extent of the frame as it is drawn while the user resizes it or drags a line in it. */
  draftFrame?: Vec2 | undefined
  /** Whether all that its size depends on is measured. */
  isMeasured: boolean
  /** Whether its arguments are in rows, also when it is not measured. */
  inRows?: boolean
  /** Whether the user is changing its rows: a smaller size counts at once. */
  isChanging?: boolean
  /** The sizes saved when it was last measured. Read only while it is not. */
  cached?: CachedSizes | undefined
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
  /** Its size in rows; `undefined`: on one line. */
  rows?: Vec2 | undefined
  /** Its height and width as the user gives it. */
  height?: number | undefined
  width?: number | undefined
  /** It is going to have another size, which is not known yet. */
  resizes?: boolean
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
  /** Give the nodes of a method saved with places their homes, though the layout is as it was. */
  converts?: boolean
}

/** What is saved of a node's sizes (`cachedAppearance`); neither: nothing. */
export interface CachedSizes {
  bareSize?: CachedSize | undefined
  openSize?: CachedSize | undefined
}

interface Size {
  bare: Point
  size: Point
  open: boolean
  /** Taller than a row with nothing open on it (see `PushNode.covers`). */
  covers?: boolean | undefined
  /** Of these, its frame or its rows, without the visualization under them. */
  extent?: Point | undefined
}
const UNPLACED: Point = { x: Infinity, y: Infinity }
const UNMEASURED: Size = { bare: Vec2.Zero, size: Vec2.Zero, open: false }

/** The size the user gave a node. */
type Given = Pick<PlacesNode, 'height' | 'width'>

/**
 * A node with a height given by hand has a line of the usual height, and the rest is open on it. So has
 * one with a width: its line is as wide as without it.
 */
function sizeOf(
  measured: Point | undefined,
  vis: Opt<VisualizationMetadata>,
  frame: Vec2 | undefined,
  rows?: Vec2 | undefined,
  { height, width }: Given = {},
): Size {
  if (!measured) return UNMEASURED
  const bare = height == null ? measured : new Vec2(measured.x, BODY_ROW_HEIGHT)
  const given = larger(bare, { x: width ?? 0, y: height ?? 0 })
  const isLarger = !isSame(given, bare)
  // (A frame hangs from one line: a node has no rows with it, and its extent has the height.)
  const node = frame ? Vec2.FromXY(bare) : (rows ?? Vec2.FromXY(given))
  const box = nodeBox(Vec2.Zero, node, vis, frame)
  const open = vis?.visible === true || frame != null || rows != null || isLarger
  return {
    bare,
    size: { x: box.right - box.left, y: box.bottom - box.top },
    open,
    // By its own widgets alone: a table that is typed in, a text of several lines.
    covers: !open && height == null && bare.y > BODY_ROW_HEIGHT + 1,
    extent: frame ?? rows,
  }
}

/** As a layout saved with the places of nodes was made: nothing moved for a node merely tall. */
const uncovered = <T extends { covers?: boolean | undefined }>(node: T) => ({
  ...node,
  covers: false,
})

/** The size as it was saved, for a node that is not measured; `undefined` when it does not say. */
function savedSizeOf(node: PlacesNode): Size | undefined {
  const { bare: measured, cached, vis, frame, inRows } = node
  if (!cached?.bareSize) return undefined
  const bare = measured ?? pointOfSize(cached.bareSize)
  // The size of a visualization and the height are in their own metadata, which may have changed.
  if (!frame && !inRows) return sizeOf(bare, vis, undefined, undefined, node)
  const extent = cached.openSize && Vec2.FromXY(pointOfSize(cached.openSize))
  return (
    extent &&
    (frame ? sizeOf(bare, vis, extent, undefined, node) : sizeOf(bare, vis, undefined, extent))
  )
}
const pointOfSize = ({ width, height }: CachedSize): Point => ({ x: width, y: height })

/**
 * In whole pixels. A size that the file format does not accept is left out. The open size is that of a
 * frame or of rows: what follows from the metadata is worked out ({@link savedSizeOf}).
 */
function sizesToSave({ bare, extent }: Size): CachedSizes {
  const cachedSize = ({ x, y }: Point) => ({ width: Math.round(x), height: Math.round(y) })
  const sizes = { bareSize: cachedSize(bare), ...(extent ? { openSize: cachedSize(extent) } : {}) }
  return sanitizeCachedAppearance(sizes) ?? {}
}

/** Whether the change leaves the node's size as it is. */
function isSameChange({ vis, frame, rows }: PlacesNode, change: PlacesChange): boolean {
  if (change.resizes) return false
  const [newVis, newFrame, newRows] = [
    'vis' in change ? change.vis : vis,
    'frame' in change ? change.frame : frame,
    'rows' in change ? change.rows : rows,
  ]
  const isSameSize = (a: Vec2 | undefined, b: Vec2 | undefined) => a?.x === b?.x && a?.y === b?.y
  const sizeOf = (vis: Opt<VisualizationMetadata>) => (vis?.visible ? [vis.width, vis.height] : '')
  return (
    `${sizeOf(vis)}` === `${sizeOf(newVis)}` &&
    isSameSize(frame, newFrame) &&
    isSameSize(rows, newRows)
  )
}

const pointOf = ({ x, y }: Point): Point => ({ x, y })
const isKnown = ({ size }: Size) => size.x > 0 && size.y > 0
const isSame = (a: Point, b: Point) => a.x === b.x && a.y === b.y
const larger = (a: Point, b: Point = a) => ({ x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) })

/** See the file comment. `draw` is given where each placed node is drawn. */
export function useNodePlaces(
  nodesNow: () => Iterable<PlacesNode>,
  draw: (places: ReadonlyMap<NodeId, Vec2>) => void,
  {
    arrivalEnd = () => -Infinity,
    method = () => undefined,
  }: {
    /**
     * Until when nodes may still get the sizes they were saved with, as the engine answers, though they
     * were measured first at `measuredAt`. Reactive.
     */
    arrivalEnd?: (measuredAt: number) => number
    /** Which method the nodes are of. */
    method?: () => string | undefined
  } = {},
) {
  const input = computed(() => [...nodesNow()])

  // === Sizes ===

  /**
   * The sizes the graph is laid out for, also of nodes that are gone: they may come back. `shrinkAt` is
   * when a smaller size counts that only a measurement brought about. `isCached`: it was saved, and
   * the first measurement takes its place at once.
   */
  interface UsedSize extends Size {
    savedSize: string
    shrinkAt?: number | undefined
    isCached?: boolean
    /**
     * The size its frame or rows were saved with: they are not laid out for a smaller one before the
     * nodes have arrived. `measuredAt` is when the node was measured first.
     */
    floor?: { extent: Point; measuredAt?: number } | undefined
  }
  const used = new Map<NodeId, UsedSize>()
  let shrinkTimer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(shrinkTimer))

  /** Take over the sizes of now. */
  function takeSizes() {
    const now = Date.now()
    let next = Infinity
    for (const node of input.value) {
      const { id, bare, vis, frame, rows, isMeasured, isChanging, savedSize } = node
      const last = used.get(id)
      // Not measured (any more, when it was away): as it was last.
      if (!isMeasured && last?.savedSize === savedSize && isKnown(last)) {
        // But for its row, if that is measured before the rest.
        if (last.isCached && bare) used.set(id, { ...last, ...(savedSizeOf(node) ?? { bare }) })
        continue
      }
      const saved = isMeasured || (last && isKnown(last)) ? undefined : savedSizeOf(node)
      if (saved) {
        const floor = saved.extent && { extent: saved.extent }
        used.set(id, { ...saved, savedSize, isCached: true, floor })
        continue
      }
      let size = sizeOf(
        bare ?? (last && isKnown(last) ? last.bare : undefined),
        ...([vis, frame, rows, node] as const),
      )
      const lastFloor = isMeasured && last?.savedSize === savedSize ? last.floor : undefined
      const measuredAt = lastFloor?.measuredAt ?? now
      const end = arrivalEnd(measuredAt)
      const floor = lastFloor && now < end ? { ...lastFloor, measuredAt } : undefined
      if (floor && size.extent) {
        const extent = Vec2.FromXY(larger(floor.extent, size.extent))
        if (!isSame(extent, size.extent)) {
          size =
            frame ?
              sizeOf(bare, vis, extent, undefined, node)
            : sizeOf(bare, vis, undefined, extent)
          next = Math.min(next, end)
        }
      }
      // What was saved gives way at once.
      const isFirst = isMeasured && (last?.isCached || (lastFloor && !floor))
      const old = isFirst ? undefined : last
      const isSaved = old?.savedSize === savedSize
      const largest = {
        bare: larger(size.bare, old?.bare),
        size: larger(size.size, old?.size),
        extent: size.extent && larger(size.extent, old?.extent),
      }
      const isSmaller = !isSame(largest.bare, size.bare) || !isSame(largest.size, size.size)
      const shrinkAt =
        isSaved && isSmaller && !isChanging ? (old.shrinkAt ?? now + SHRINK_SETTLE_MS) : undefined
      const waits = shrinkAt != null && now < shrinkAt
      if (waits) next = Math.min(next, shrinkAt)
      used.set(id, {
        ...size,
        ...(waits ? { ...largest, covers: size.covers === true || old?.covers === true } : {}),
        savedSize,
        shrinkAt: waits ? shrinkAt : undefined,
        isCached: !isMeasured && old?.isCached === true,
        floor,
      })
    }
    clearTimeout(shrinkTimer)
    if (next < Infinity) shrinkTimer = setTimeout(derive, next - now)
  }

  // === Methods saved with the places where nodes were drawn ===

  /** The homes of the nodes that are saved with places, and what they were found from. */
  interface Solution {
    /** What was saved of each node. */
    saved: ReadonlyMap<string, string>
    sizes: string
    isComplete: boolean
    /** When all were measured first. */
    measuredAt: number
    /** Whether the nodes had their sizes: what has changed since is no arrival. */
    hasArrived: boolean
    places: ReadonlyMap<string, NodePlace>
  }
  /** Of the last methods that were shown: the user may come back to them, or undo what converted one. */
  const solutions = new Map<string | undefined, Solution>()
  const MAX_SOLUTIONS = 20

  const isUnmarked = ({ home }: PlacesNode) => home != null && !home.home
  /** (Not the size a node was given: that says nothing of its place.) */
  const savedOf = ({ home, displaced }: PlacesNode) =>
    JSON.stringify([{ ...home, h: undefined, w: undefined }, displaced])

  /** The homes found before, if the same is saved now. (A node that is deleted takes nothing along.) */
  function solvedBefore(nodes: readonly PlacesNode[]): Solution | undefined {
    const old = solutions.get(method())
    const isSame = ({ id, ...node }: PlacesNode) => old?.saved.get(id) === savedOf({ id, ...node })
    return nodes.filter(isUnmarked).every(isSame) ? old : undefined
  }

  /**
   * The homes of the unmarked nodes. They are kept while the same is saved of these. When sizes change,
   * or what is open, they are found again only as long as the graph looks as it was saved, so that they
   * fit the sizes it is then left with; once something has been pushed since, finding them again would
   * make it jump back. While nodes arrive (`arrivalEnd`) nothing has been: they grow into the sizes they
   * were saved with.
   */
  function solve(nodes: readonly PlacesNode[]): ReadonlyMap<string, NodePlace> {
    const isComplete = isAllMeasured(nodes)
    const old = solvedBefore(nodes)
    if (old?.isComplete && !isComplete) return old.places
    const sizes = JSON.stringify(
      nodes.map(({ id }) => [id, used.get(id)!.bare, used.get(id)!.size]),
    )
    const measuredAt = old?.isComplete ? old.measuredAt : Date.now()
    const hasArrived = old?.hasArrived || (isComplete && Date.now() >= arrivalEnd(measuredAt))
    if (old && old.isComplete === isComplete) {
      old.hasArrived = hasArrived
      if (old.sizes === sizes || (hasArrived && !looksAsSaved(nodes, old.places))) return old.places
    }
    const places = solveSavedPicture(nodes.map(savedNode))
    const saved = new Map(nodes.filter(isUnmarked).map((node) => [node.id, savedOf(node)]))
    solutions.delete(method())
    solutions.set(method(), { saved, sizes, isComplete, measuredAt, hasArrived, places })
    if (solutions.size > MAX_SOLUTIONS) solutions.delete([...solutions.keys()][0])
    return places
  }

  function looksAsSaved(nodes: readonly PlacesNode[], homes: ReadonlyMap<string, NodePlace>) {
    const { places } = derivePushes(withHomes(nodes, homes).map(uncovered))
    return nodes.every(
      (node) => !isUnmarked(node) || isSamePlace(places.get(node.id), pointOf(node.home!)),
    )
  }

  function savedNode({ id, home, displaced, fixed }: PlacesNode): SavedNode {
    const { bare, size, open } = used.get(id)!
    const { contacts, earlier } = home ?? {}
    return {
      ...{ id, bare, size, open, fixed, contacts, earlier },
      saved: home ? pointOf(home) : UNPLACED,
      marked: home?.home === true,
      displaced,
    }
  }

  const isAllMeasured = (nodes: readonly PlacesNode[]) =>
    nodes.every(({ home, isMeasured }) => home == null || isMeasured)

  /**
   * The nodes with their homes. Until all are measured, or `now`, unmarked ones stay as saved, unless
   * their homes were found on an earlier visit.
   */
  function placedNodes(now: boolean): PlacedNode[] {
    const nodes = input.value
    const isOld = nodes.some(isUnmarked)
    return withHomes(
      nodes,
      isOld && (now || isAllMeasured(nodes) || solvedBefore(nodes)?.isComplete) ?
        solve(nodes)
      : undefined,
    )
  }

  function withHomes(
    nodes: readonly PlacesNode[],
    solved: ReadonlyMap<string, NodePlace> | undefined,
  ): PlacedNode[] {
    return nodes.map((node) => {
      const { id, home, fixed } = node
      const place = (isUnmarked(node) ? solved?.get(id) : undefined) ?? {
        home: home ? pointOf(home) : UNPLACED,
        contacts: home?.contacts ?? [],
        earlier: home?.earlier,
      }
      const { bare, size, open, covers } = used.get(id)!
      const isFixed = fixed || (!solved && isUnmarked(node))
      return { id, bare, size, open, covers, fixed: isFixed, ...place }
    })
  }

  // === Saved sizes ===

  /**
   * The sizes to save of each node, for the next first picture: of what is open, of what covers
   * another, and of what is pushed. `undefined` while they are not known: before all is measured, during a drag, and in a
   * method that is saved with places, whose first picture is these.
   */
  const sizes = shallowRef<ReadonlyMap<NodeId, CachedSizes>>()

  function sizesOf(
    nodes: readonly PlacedNode[],
    { places, pushes }: ReturnType<typeof derivePushes>,
  ) {
    const covering = new Set(pushes.flatMap((push) => (push.covering ? [push.by] : [])))
    return new Map(
      nodes.map((node): [NodeId, CachedSizes] => {
        const isPushed = !isSamePlace(places.get(node.id), node.home)
        return [
          node.id as NodeId,
          node.open || isPushed || covering.has(node.id) ?
            sizesToSave(used.get(node.id as NodeId)!)
          : {},
        ]
      }),
    )
  }

  /**
   * Whether the sizes that the picture depends on are known, measured or saved: none, when nothing is
   * open, since then nothing is pushed.
   */
  const areSizesKnown = computed(() => {
    const placed = input.value.filter(({ home }) => home)
    return (
      !placed.some(
        ({ vis, frame, inRows, height, width, cached }) =>
          vis?.visible ||
          frame ||
          inRows ||
          height != null ||
          width != null ||
          // Saved only of a node that is open, covers another or was pushed.
          (cached?.bareSize?.height ?? 0) > BODY_ROW_HEIGHT,
      ) || placed.every((node) => node.isMeasured || savedSizeOf(node) != null)
    )
  })

  // === The picture ===

  /** Work out where the nodes are drawn. To be called after an edit, before anything reads it. */
  function derive() {
    takeSizes()
    // What the user drags is drawn at its draft size, which nothing else takes for its size.
    const drafts = new Map<string, Size>()
    for (const node of input.value) {
      const { id, vis, draftFrame } = node
      if (draftFrame) drafts.set(id, sizeOf(used.get(id)!.bare, vis, draftFrame, undefined, node))
    }
    const nodes = placedNodes(false).map((node) => ({ ...node, ...drafts.get(node.id) }))
    const picture = derivePushes(nodes)
    const derived = picture.places
    if (drafts.size === 0)
      sizes.value =
        isAllMeasured(input.value) && !input.value.some(isUnmarked) ?
          sizesOf(nodes, picture)
        : undefined
    const places = new Map<NodeId, Vec2>()
    for (const [id, { x, y }] of derived)
      if (Number.isFinite(x) && Number.isFinite(y)) places.set(id as NodeId, new Vec2(x, y))
    draw(places)
  }
  watch(input, () => derive(), { immediate: true })
  // Nodes that have arrived are laid out for the sizes they have.
  watch(
    () => arrivalEnd(-Infinity),
    () => derive(),
  )

  // === Edits ===

  /**
   * What an edit of the user changes, from the graph before it. Every node of a method that was saved
   * with places is in the result of the first edit, with its home.
   */
  function edit(edit: PlacesEdit): Map<NodeId, NodePlace> {
    const { changed, moved, created, removed, converts } = edit
    const result = new Map<NodeId, NodePlace>()
    takeSizes()
    const before = placedNodes(true)
    const { places: drawn } = derivePushes(before)
    const nodes = new Map(input.value.map((node) => [node.id as string, node]))
    const after = before.flatMap((node): PlacedNode[] => {
      const id = node.id as NodeId
      if (removed?.has(id)) return []
      const change = changed?.get(id)
      if (!change) return [node]
      const { vis, frame, rows, height, width } = nodes.get(id)!
      const size = sizeOf(
        isKnown(node) ? node.bare : undefined,
        'vis' in change ? change.vis : vis,
        'frame' in change ? change.frame : frame,
        'rows' in change ? change.rows : rows,
        {
          height: 'height' in change ? change.height : height,
          width: 'width' in change ? change.width : width,
        },
      )
      const by = change.left != null ? change.left - drawn.get(id)!.x : 0
      if (by === 0) return [{ ...node, ...size }]
      const home = { x: Math.round(node.home.x + by), y: node.home.y }
      result.set(id, { home, contacts: node.contacts ?? [], earlier: node.earlier })
      return [{ ...node, ...size, home }]
    })
    const placed = new Map<string, Point>(moved)
    for (const [id, { place, size, vis }] of created ?? []) {
      after.push({ id, home: UNPLACED, ...sizeOf(size, vis, undefined) })
      placed.set(id, place)
    }
    for (const [id, place] of layoutEdit(before, after, placed)) result.set(id as NodeId, place)
    // (By what is asked for: a node that is not measured has no size that could change.)
    const isResized = ([id, change]: [NodeId, PlacesChange]) => {
      const node = nodes.get(id)
      return node != null && !isSameChange(node, change)
    }
    const changesNothing =
      !converts &&
      result.size === 0 &&
      after.length === before.length &&
      ![...(changed ?? [])].some(isResized) &&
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

  /** Whether the method is saved with places, and something is open in it, so that something is pushed. */
  const isOpenAndOld = () =>
    input.value.some(isUnmarked) && input.value.some(({ id }) => used.get(id)?.open === true)

  return { derive, edit, isReady, isOpenAndOld, sizes, areSizesKnown }
}
