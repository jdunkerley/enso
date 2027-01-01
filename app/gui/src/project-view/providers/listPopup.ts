/** @file The pop-up of a list: what the widgets drawn in it have to know. */
import type { WidgetEditHandler } from '$/providers/openedProjects/widgetRegistry/editHandler'
import { createContextStore } from '@/providers'
import type { ShallowRef } from 'vue'

interface ListPopupContext {
  /** The pop-up's interaction. A menu opened from the pop-up is a part of it, so that it stays open. */
  interaction: ShallowRef<WidgetEditHandler>
}

/** The innermost pop-up around a widget. */
export const [provideListPopup, injectListPopup] = createContextStore(
  'List pop-up',
  (context: ListPopupContext) => context,
)
