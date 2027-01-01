/**
 * @file Edits of a list by its items. The AST has a slot for each comma, also with nothing before or
 * after it (`[1,, 2,]`): an item is drawn for those that hold one only, so an item's index is not
 * its slot's.
 */
import type { Ast } from '@/util/ast'

/** The slot of each item. */
function itemSlots(list: Ast.Vector): number[] {
  return Array.from(list.enumerate()).flatMap(([slot, item]) => (item ? [slot] : []))
}

/** The slot a new item goes to so as to be drawn at `index`; after the last item, before a trailing comma. */
function slotAt(slots: readonly number[], index: number): number {
  return slots[index] ?? (slots.at(-1) ?? -1) + 1
}

/** Remove the item at `index`. */
export function removeItem(list: Ast.MutableVector, index: number) {
  const slot = itemSlots(list)[index]
  if (slot != null) list.splice(slot, 1)
}

/** Move the item at `from`, to be at `to` when it is done. */
export function moveItem(list: Ast.MutableVector, from: number, to: number) {
  const slots = itemSlots(list)
  const [slot] = slots.splice(from, 1)
  if (slot == null) return
  const target = slotAt(slots, to)
  list.move(slot, target > slot ? target - 1 : target)
}

/** Insert `items` before the item at `index`, or after the last. */
export function insertItems(
  list: Ast.MutableVector,
  items: Ast.Owned[],
  index: number = Number.POSITIVE_INFINITY,
) {
  list.insert(slotAt(itemSlots(list), index), items)
}
