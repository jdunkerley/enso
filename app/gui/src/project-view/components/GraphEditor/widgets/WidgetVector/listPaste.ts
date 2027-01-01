/** @file The paste shortcut on a list that has the keyboard focus. */
import { isEditableElement } from '$/utils/event'
import { modKey } from '@/composables/events'

/**
 * Whether the key pastes into the list that `event` was pressed in. The event is then taken: the
 * graph would paste nodes. A text field that has the focus keeps its own paste.
 */
export function isListPaste(event: KeyboardEvent): boolean {
  if (!modKey(event) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'v')
    return false
  if (isEditableElement(event.target)) return false
  event.preventDefault()
  event.stopPropagation()
  return true
}
