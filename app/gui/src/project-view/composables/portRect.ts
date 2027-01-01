/** @file The place of a port in its node. */
import { useRaf } from '@/composables/animation'
import { useResizeObserver } from '@/composables/events'
import type { NavigatorComposable } from '@/composables/navigator'
import { injectCallRows } from '@/providers/argumentRow'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Rect } from '@/util/data/rect'
import {
  nextTick,
  onMounted,
  onUpdated,
  shallowRef,
  toRef,
  watch,
  type Ref,
  type ShallowRef,
} from 'vue'

/**
 * The rectangle of `element` in its node, in the node's coordinates: where edges go. It is measured
 * again whenever the element, the node or the rows of the node change.
 */
export function usePortRect(
  element: Readonly<Ref<HTMLElement | null | undefined>>,
  enabled: () => boolean = () => true,
): ShallowRef<Rect | undefined> {
  const navigator = injectGraphNavigator(true)
  const tree = injectWidgetTree()
  const portSize = useResizeObserver(element)
  // The lines of an open node: a port moves without changing its size when a line above it grows.
  const rowsLayout = injectCallRows(true)?.layout
  const portRect = shallowRef<Rect>()

  /**
   * NOTE: Reactive dependencies of this function are enforced externally in a `watch` below. This is
   * necessary, since we don't want to introduce very noisy dependencies through `clientToSceneRect`
   * call. Since this function calls `getBoundingClientRect`, it can't automatically track all its
   * dependencies anyway and external refresh mechanisms are required.
   */
  function updateRect() {
    const oldRect = portRect.value
    const newRect = navigator ? relativePortSceneRect(navigator) : undefined
    if (
      oldRect !== newRect &&
      (oldRect == null || newRect == null || !oldRect.equalsApproximately(newRect, 0.01))
    ) {
      portRect.value = newRect
    }
  }

  function relativePortSceneRect(navigator: NavigatorComposable): Rect | undefined {
    const domNode = element.value
    const rootDomNode = tree.rootElement
    if (domNode == null || rootDomNode == null) return
    if (!enabled()) return
    const exprClientRect = Rect.FromDomRect(domNode.getBoundingClientRect())
    const nodeClientRect = Rect.FromDomRect(rootDomNode.getBoundingClientRect())
    const exprSceneRect = navigator.clientToSceneRect(exprClientRect)
    const exprNodeRect = navigator.clientToSceneRect(nodeClientRect)
    const rect = exprSceneRect.offsetBy(exprNodeRect.pos.inverse())
    return rect.isFinite() ? rect : undefined
  }

  watch(() => [portSize.value, element.value, tree.rootElement, enabled()], updateRect)
  watch(() => rowsLayout?.measured.value, updateRect, { flush: 'post' })
  onUpdated(() => nextTick(updateRect))
  onMounted(() => nextTick(updateRect))
  useRaf(toRef(tree, 'hasActiveAnimations'), updateRect)

  return portRect
}
