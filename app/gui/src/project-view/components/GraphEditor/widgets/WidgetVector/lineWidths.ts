/** @file How wide the items of a list on one line are drawn. */
import type { ListWidths } from '@/providers/lineRoom'

/**
 * Measure `list`, the element of its `DraggableList`, and the `count` after its items. In CSS pixels,
 * which are those of the scene: not scaled with it. `undefined` while an item is being dragged.
 */
export function widthsOfList(
  list: HTMLElement | undefined,
  count: HTMLElement | null | undefined,
): ListWidths | undefined {
  if (!list || list.classList.contains('animate')) return undefined
  let [separator, buttons] = [0, 0]
  const elements = [...list.querySelectorAll<HTMLElement>(':scope > .item')]
  const items = elements.map((item) => {
    const content = item.querySelector<HTMLElement>(':scope > .draggableContent')
    const width = content?.offsetWidth ?? item.offsetWidth
    separator = Math.max(separator, item.offsetWidth - width)
    let ownButtons = 0
    for (const button of content?.querySelectorAll<HTMLElement>(
      ':scope > .handleWrapper, :scope > .iconWrapper',
    ) ?? [])
      if (getComputedStyle(button).position !== 'absolute') ownButtons += button.offsetWidth
    buttons += ownButtons
    return width - ownButtons
  })
  return {
    items,
    separator,
    buttons,
    count: count?.isConnected ? count.offsetWidth : undefined,
    withoutText: (element, width) => {
      const index = element ? elements.findIndex((item) => item.contains(element)) : -1
      if (index >= 0) items[index]! -= width
    },
  }
}
