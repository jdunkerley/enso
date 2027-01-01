/** @file A Vue composable for keeping track of selected DOM elements. */
import type { NodeId } from '$/providers/openedProjects/graph'
import { dataAttribute, selectorHierarchy } from '$/utils/dom'
import { selectionMouseBindings } from '@/bindings'
import { useEvent } from '@/composables/events'
import type { PortId } from '@/providers/portInfo.ts'
import type { Rect } from '@/util/data/rect'
import { intersectionSize } from '@/util/data/set'
import { Vec2 } from '@/util/data/vec2'
import { identity } from '@vueuse/core'
import * as iter from 'enso-common/src/utilities/data/iter'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import * as set from 'lib0/set'
import { computed, ref, shallowReactive, shallowRef } from 'vue'
import type { NavigatorComposable } from './navigator'

interface BaseSelectionOptions<T> {
  margin?: number
  isValid?: (element: T) => boolean
  onSelected?: (element: T) => void
  onSoleSelected?: (element: T) => void
  onDeselected?: (element: T) => void
  toSorted?: (elements: Iterable<T>) => Iterable<T>
  /**
   * Whether a click (a brush that has not been dragged further than `CLICK_SLOP_PX`: a point) in
   * the element's rectangle hits it. A brush that is dragged selects by its overlap with the
   * rectangle, as always. For an element whose rectangle is more than what a click on it means (a
   * node with its frame open).
   */
  pointHit?: (element: T) => boolean
  /**
   * The scope an element is in. A selection holds elements of one scope: a brush selects only the
   * elements of the scope at its starting point (`scopeAt`), and a selection extended by a click or
   * a brush drops what it held of another scope. Scopes are compared with `===`; by default every
   * element is in the same one.
   */
  scopeOf?: (element: T) => unknown
  /** The scope of the area at a point of the scene, where a brush starts: see `scopeOf`. */
  scopeAt?: (point: Vec2) => unknown
}
/** How far, in screen pixels, a press may move and still be a click for `pointHit`. */
const CLICK_SLOP_PX = 4

interface SelectionPackingOptions<T, PackedT> {
  /**
   * The `pack` and `unpack` functions are used to maintain state in a transformed form.
   *
   * If provided, all operations that modify or query state will transparently operate on packed state. This can be
   * used to expose a selection interface based on one element type (`T`), while allowing the selection set to be
   * maintained using a more stable element type (`PackedT`).
   *
   * For example, the selection can expose a `NodeId` API, while internally storing `ExternalId`s.
   */
  pack: (element: T) => PackedT | undefined
  unpack: (packed: PackedT) => T | undefined
}
export type SelectionOptions<T, PackedT> =
  BaseSelectionOptions<T> | (BaseSelectionOptions<T> & SelectionPackingOptions<T, PackedT>)

export function useSelection<T>(
  navigator: NavigatorComposable,
  elementRects: Map<T, Rect>,
  options?: BaseSelectionOptions<T>,
): UseSelection<T, T>
export function useSelection<T, PackedT>(
  navigator: NavigatorComposable,
  elementRects: Map<T, Rect>,
  options: BaseSelectionOptions<T> & SelectionPackingOptions<T, PackedT>,
): UseSelection<T, PackedT>
/** TODO: Add docs */
export function useSelection<T, PackedT>(
  navigator: NavigatorComposable,
  elementRects: Map<T, Rect>,
  options: SelectionOptions<T, PackedT> = {},
): UseSelection<T, PackedT> {
  const BASE_DEFAULTS: Required<BaseSelectionOptions<T>> = {
    margin: 0,
    isValid: () => true,
    onSelected: () => {},
    onSoleSelected: () => {},
    onDeselected: () => {},
    toSorted: identity,
    pointHit: () => true,
    scopeOf: () => undefined,
    scopeAt: () => undefined,
  }
  const PACKING_DEFAULTS: SelectionPackingOptions<T, T> = {
    pack: (element: T) => element,
    unpack: (packed: T) => packed,
  }
  return useSelectionImpl(
    navigator,
    elementRects,
    { ...BASE_DEFAULTS, ...options },
    'pack' in options ? options
      // The function signature ensures that if a `pack` function is not provided, PackedT = T.
    : (PACKING_DEFAULTS as unknown as SelectionPackingOptions<T, PackedT>),
  )
}

type UseSelection<T, PackedT> = ReturnType<typeof useSelectionImpl<T, PackedT>>
function useSelectionImpl<T, PackedT>(
  navigator: NavigatorComposable,
  elementRects: Map<T, Rect>,
  {
    margin,
    isValid,
    onSelected,
    onSoleSelected,
    onDeselected,
    toSorted,
    pointHit,
    scopeOf,
    scopeAt,
  }: Required<BaseSelectionOptions<T>>,
  { pack, unpack }: SelectionPackingOptions<T, PackedT>,
) {
  const anchor = shallowRef<Vec2>()
  const focus = shallowRef<Vec2>()
  let initiallySelected = new Set<T>()
  // Selection, including elements that do not (currently) pass `isValid`.
  const rawSelected = shallowReactive(new Set<PackedT>())

  const unpackedRawSelected = computed(() =>
    set.from(iter.filterDefined(iter.map(rawSelected, unpack))),
  )
  /**
   * The valid elements of `elements` in the scope of the first valid one. An element can change
   * scope while selected (a line re-indented into or out of a frame's lambda keeps its id): a
   * selection keeps to the scope of its first element.
   */
  function validInOneScope(elements: Iterable<T>): T[] {
    const valid = [...iter.filter(elements, isValid)]
    const scope = valid.length > 0 ? scopeOf(valid[0]!) : undefined
    return valid.filter((id) => scopeOf(id) === scope)
  }

  const selected = computed(() => set.from(toSorted(validInOneScope(unpackedRawSelected.value))))
  const isChanging = computed(() => anchor.value != null)
  const committedSelection = computed(() =>
    isChanging.value ? set.from(validInOneScope(initiallySelected)) : selected.value,
  )

  function readInitiallySelected() {
    initiallySelected = unpackedRawSelected.value
  }

  function setSelection(newSelection: Set<T>) {
    for (const id of newSelection) {
      const packed = pack(id)
      if (packed != null && !rawSelected.has(packed)) {
        rawSelected.add(packed)
        onSelected(id)
      }
    }

    for (const packed of rawSelected) {
      const id = unpack(packed)
      if (id == null || !newSelection.has(id)) {
        rawSelected.delete(packed)
        if (id != null) onDeselected(id)
      }
    }
    if (newSelection.size === 1) {
      onSoleSelected(set.first(newSelection)!)
    }
  }

  /**
   * The scope of the change being made: the clicked elements', or the area's where the brush
   * started. `null` while it is not known (a brush that has not moved yet).
   */
  const changeScope = computed<{ scope: unknown } | null>(() => {
    const clicked = overrideElemsToSelect.value
    if (clicked != null) {
      const first = set.first(clicked)
      return first !== undefined ? { scope: scopeOf(first) } : null
    }
    return anchor.value != null ? { scope: scopeAt(anchor.value) } : null
  })

  /**
   * The selection the change starts from, without what it holds of another scope or of no valid
   * element (a line of a frame closed since: its scope is not known, and it would come back with
   * the frame).
   */
  function initialInScope(): Set<T> {
    const change = changeScope.value
    if (change == null) return initiallySelected
    return set.from(
      iter.filter(initiallySelected, (id) => isValid(id) && scopeOf(id) === change.scope),
    )
  }

  function execAdd() {
    setSelection(new Set([...initialInScope(), ...elementsToSelect.value]))
  }

  function execRemove() {
    const newSelection = new Set([...initialInScope()])
    for (const t of elementsToSelect.value) newSelection.delete(t)
    setSelection(newSelection)
  }

  /** Returns the single selected component, or an error. */
  function tryGetSingleSelectedNode(): Result<T, string> {
    if (selected.value.size === 0) {
      return Err('No component selected')
    } else if (selected.value.size > 1) {
      return Err('Multiple components selected')
    } else {
      return Ok(set.first(selected.value)!)
    }
  }

  const selectionEventHandler = selectionMouseBindings.handler({
    replace() {
      setSelection(elementsToSelect.value)
    },
    add: execAdd,
    remove: execRemove,
    toggle() {
      const numCommon = intersectionSize(initialInScope(), elementsToSelect.value)
      const adding = numCommon * 2 <= elementsToSelect.value.size
      if (adding) execAdd()
      else execRemove()
    },
    invert() {
      const initial = initialInScope()
      const newSelection = new Set(initial)
      for (const id of elementsToSelect.value) {
        if (initial.has(id)) newSelection.delete(id)
        else newSelection.add(id)
      }
      setSelection(newSelection)
    },
  })

  const dragging = ref(false)

  const intersectingElements = computed<Set<T>>(() => {
    if (!dragging.value || anchor.value == null || focus.value == null) {
      return new Set()
    }
    const navigatorSpaceMargin = margin / navigator.scale

    const a = focus.value
    const b = anchor.value

    const left = Math.min(a.x, b.x) - navigatorSpaceMargin
    const right = Math.max(a.x, b.x) + navigatorSpaceMargin
    const top = Math.min(a.y, b.y) - navigatorSpaceMargin
    const bottom = Math.max(a.y, b.y) + navigatorSpaceMargin
    const intersectingElements = new Set<T>()
    // A click is a brush that has hardly moved: a press that slips by a pixel or two (a trackpad)
    // is still a click, not a drag over whatever is under it.
    const isPoint = Math.hypot(a.x - b.x, a.y - b.y) * navigator.scale < CLICK_SLOP_PX
    const scope = scopeAt(b)
    for (const [id, rect] of elementRects) {
      if (isPoint && !pointHit(id)) continue
      if (scopeOf(id) !== scope) continue
      const rectLeft = rect.pos.x
      const rectRight = rectLeft + rect.size.x
      const rectTop = rect.pos.y
      const rectBottom = rectTop + rect.size.y
      if (left <= rectRight && right >= rectLeft && top <= rectBottom && bottom >= rectTop) {
        intersectingElements.add(id)
      }
    }
    return intersectingElements
  })

  const overrideElemsToSelect = ref<Set<T>>()
  const elementsToSelect = computed(() => overrideElemsToSelect.value ?? intersectingElements.value)

  function handleSelectionOf(event: MouseEvent, elements: Set<T>) {
    readInitiallySelected()
    overrideElemsToSelect.value = elements
    selectionEventHandler(event)
    overrideElemsToSelect.value = undefined
  }

  navigator.addHoldDragListener((state) => {
    dragging.value = state.dragging

    const eventPosition = navigator.clientToScenePos(Vec2.FromTuple(state.xy))

    if (state.first) {
      readInitiallySelected()
    }
    if (state.last) {
      if (anchor.value == null) {
        // If there was no drag, we want to handle "clicking-off" selected nodes.
        selectionEventHandler(state.event)
      }
      anchor.value = undefined
      focus.value = undefined
      initiallySelected.clear()
    } else if (state.dragging) {
      if (anchor.value == null) {
        anchor.value = eventPosition
      }
      focus.value = eventPosition
      selectionEventHandler(state.event)
    }
  })

  return {
    // === Selected nodes ===
    /** The valid currently-selected elements, in the order defined by `toSorted`, if provided. */
    selected,
    /**
     * Select every element of the scope of the current selection (with nothing selected, those whose
     * scope is `undefined`).
     */
    selectAll: () => {
      const first = set.first(selected.value)
      const scope = first !== undefined ? scopeOf(first) : undefined
      // What is held of another scope, or of no element now (a line of a frame closed since, which
      // would come back with the frame), goes.
      for (const packed of [...rawSelected]) {
        const id = unpack(packed)
        if (id === undefined || !elementRects.has(id) || scopeOf(id) !== scope)
          rawSelected.delete(packed)
      }
      for (const id of elementRects.keys()) {
        if (scopeOf(id) !== scope) continue
        const packed = pack(id)
        if (packed) rawSelected.add(packed)
      }
    },
    deselectAll: () => rawSelected.clear(),
    isSelected: (element: T) => {
      const packed = pack(element)
      // A valid element held of another scope than the selection's is not selected (see `selected`).
      return (
        packed != null &&
        rawSelected.has(packed) &&
        (!isValid(element) || selected.value.has(element))
      )
    },
    isSoleSelection: (element: T) =>
      committedSelection.value.has(element) && committedSelection.value.size === 1,
    committedSelection,
    setSelection,
    tryGetSingleSelectedNode,
    // === Selection changes ===
    anchor,
    focus,
    isChanging,
    // === Mouse events ===
    handleSelectionOf,
  }
}

/** An element that stands for a port when an edge is over it, besides the port itself: its id. */
export const PORT_AREA_ATTRIBUTE = 'data-port-area'
/** An element that takes no edge where nothing inside it does; nor does the port around it. */
export const REFUSES_EDGES_ATTRIBUTE = 'data-refuses-edges'
const PORT_SELECTOR = `[data-port], [${PORT_AREA_ATTRIBUTE}], [${REFUSES_EDGES_ATTRIBUTE}]`

/**
 * Hover tracking for nodes and ports. The port under the pointer is the innermost one that is drawn
 * (`isPortDrawn`); it is `hoveredPort` if it takes the value being dragged (`isPortEnabled`), and
 * `isDropRefused` if it does not, as it is on an element that refuses edges. Neither is passed over
 * for a port around it: the value would land somewhere else than where it is dropped.
 */
export function useGraphHover(
  isPortDrawn: (port: PortId) => boolean,
  isPortEnabled: (port: PortId) => boolean,
) {
  const hoveredElement = shallowRef<Element>()

  useEvent(document, 'pointerover', (event) => {
    hoveredElement.value = event.target instanceof Element ? event.target : undefined
  })

  const portUnderPointer = computed<{ port?: PortId; enabled: boolean } | undefined>(() => {
    if (!hoveredElement.value) return undefined
    for (const element of selectorHierarchy(hoveredElement.value, PORT_SELECTOR)) {
      const port =
        dataAttribute<PortId>(element, 'port') ?? dataAttribute<PortId>(element, 'portArea')
      if (port && isPortDrawn(port)) return { port, enabled: isPortEnabled(port) }
      if (element.hasAttribute(REFUSES_EDGES_ATTRIBUTE)) return { enabled: false }
    }
    return undefined
  })
  const hoveredPort = computed(() =>
    portUnderPointer.value?.enabled ? portUnderPointer.value.port : undefined,
  )
  const isDropRefused = computed(() => portUnderPointer.value?.enabled === false)

  const hoveredNode = computed<NodeId | undefined>(() => {
    const element = hoveredElement.value?.closest('.GraphNode')
    if (!element) return undefined
    return dataAttribute<NodeId>(element, 'nodeId')
  })

  return { hoveredNode, hoveredPort, isDropRefused }
}
