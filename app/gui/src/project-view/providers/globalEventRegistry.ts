import { isEditableElement, isFieldKey, isTextControl, isTextControlShortcut } from '$/utils/event'
import type { WindowEventTarget } from '@/composables/events'
import { createContextStore } from '@/providers'

/** A {@link WindowEventTarget} whose listeners may also be added for the capture phase. */
export interface RegistryEventTarget extends WindowEventTarget {
  addEventListener: <K extends keyof WindowEventMap>(
    event: K,
    callback: (e: WindowEventMap[K]) => void,
    options?: { capture?: boolean },
  ) => void
  removeEventListener: <K extends keyof WindowEventMap>(
    event: K,
    callback: (e: WindowEventMap[K]) => void,
    options?: { capture?: boolean },
  ) => void
}

export interface GlobalEventRegistry {
  /** The main registry for global event handlers. */
  globalEventRegistry: RegistryEventTarget
  /** Maintains event handlers to be run before the handlers set in {@link globalEventRegistry}. */
  globalEventRegistryPre: RegistryEventTarget
}

/**
 * Registry for capture-mode event handlers for the `window` object. This is used instead of
 * attaching handlers to `window` directly to enable controlling the order of handlers.
 */
export const [provideGlobalEventRegistry, useGlobalEventRegistry] = createContextStore(
  'GlobalEvent',
  (): GlobalEventRegistry => {
    const globalEventRegistry = eventRegistry(window)
    const globalEventRegistryPre: typeof globalEventRegistry = {
      addEventListener: (event, callback, options = {}) =>
        globalEventRegistry.addEventListener(event, callback, { ...options, phase: 'pre' }),
      removeEventListener: (event, callback, options = {}) =>
        globalEventRegistry.removeEventListener(event, callback, { ...options, phase: 'pre' }),
      dispatchEvent: globalEventRegistry.dispatchEvent,
    }
    return { globalEventRegistry, globalEventRegistryPre }
  },
)

/**
 * Marks every open Reka UI overlay: the content of a dialog, popover, menu, select or combobox
 * (`DismissableLayer`).
 */
const OVERLAY_LAYER_SELECTOR = '[data-dismissable-layer]'

/**
 * Whether the event is a key press inside an open overlay (a dialog, popover or menu).
 *
 * Such a key belongs to the overlay, so none of these window-level handlers runs for it. They are
 * the app's global shortcuts (the graph's `Enter`, `Escape`, `Delete`, arrows and so on), and
 * overlays are portalled outside the graph's DOM, so without this a key pressed in a menu reached
 * both: `Enter` on a user-menu entry also opened the component browser. Worse, Reka listens for
 * `Escape` on `window` too, after these handlers, so the graph's `Escape` (deselect all, which
 * stops the event) kept every overlay from closing on `Escape` while a project was open (#170).
 *
 * `keyup` is not filtered, so modifier state (`useGlobalKeyboard`) cannot stick.
 */
function isKeydownInOverlay(event: Event) {
  return (
    event.type === 'keydown' &&
    event.target instanceof Element &&
    event.target.closest(OVERLAY_LAYER_SELECTOR) != null
  )
}

/**
 * Whether the event is a key press that the focused field uses itself, so none of these
 * window-level handlers runs for it and it reaches the field unchanged:
 * - in any editable element (an `input`, `textarea`, `select` or `contenteditable`, which includes
 *   CodeMirror), a key that types, edits or moves the caret, `Ctrl`/`Cmd` caret and word keys
 *   included ({@link isFieldKey});
 * - in a native text control (an `input` or `textarea`), also its editing shortcuts: select all,
 *   the clipboard, undo and redo ({@link isTextControlShortcut}).
 *
 * Otherwise the graph's shortcuts take such a key from any field that does not stop it itself, and
 * prevent its default: `Space` (show the visualization) would be dropped from the engine logs'
 * filter, `Backspace` would delete the selected components, the arrow keys would pan the scene, and
 * `Mod+Z` would undo a graph edit instead of the typing.
 *
 * Other `Ctrl`/`Cmd` shortcuts (`Mod+S`, `Mod+L`, …), `Escape` (which ends the interaction and
 * leaves the field) and the function keys still reach the handlers. So do the editing shortcuts
 * from `contenteditable` content: the code editor has no undo of its own, and relies on `Mod+Z`
 * reaching the graph's undo, which covers its edits.
 *
 * The target is the first element of the composed path, so a field inside a visualization's
 * shadow root counts too. `keyup` is not filtered, as in {@link isKeydownInOverlay}. Nor are the
 * keydowns of modifier keys pressed alone, so the modifier tracking (`useGlobalKeyboard`) still
 * sees every modifier change, though not a character keydown typed in a field.
 */
function isKeydownInField(event: Event) {
  if (event.type !== 'keydown' || !(event instanceof KeyboardEvent)) return false
  const target = event.composedPath()[0] ?? event.target
  return (
    (isFieldKey(event) && isEditableElement(target)) ||
    (isTextControlShortcut(event) && isTextControl(target))
  )
}

export type EventRegistryPhase = 'pre' | 'main'
export type EventRegistryOptions = {
  capture: boolean
  phase: EventRegistryPhase
}

function normalizeOptions(options?: Partial<EventRegistryOptions>): EventRegistryOptions {
  return {
    capture: options?.capture ?? false,
    phase: options?.phase ?? 'main',
  }
}

function eventRegistry(source?: EventTarget) {
  type HandlerSet = Set<(e: Event) => void>
  type AllHandlerTypes = { [K in EventRegistryPhase]: HandlerSet }
  type EventRegistry = Map<keyof WindowEventMap, AllHandlerTypes>

  const registryBubble: EventRegistry = new Map()
  const registryCapture: EventRegistry = new Map()

  function addEventListener<K extends keyof WindowEventMap>(
    event: K,
    callback: (e: WindowEventMap[K]) => void,
    options?: Partial<EventRegistryOptions>,
  ) {
    const opt = normalizeOptions(options)
    const registry = opt.capture ? registryCapture : registryBubble
    const dispatcher = registry.get(event) ?? { pre: new Set(), main: new Set() }
    if (source && dispatcher.pre.size === 0 && dispatcher.main.size === 0) {
      source.addEventListener(event, dispatchEvent, { capture: opt.capture })
    }
    dispatcher[opt.phase].add(callback as (e: Event) => void)
    registry.set(event, dispatcher)
  }

  function removeEventListener<K extends keyof WindowEventMap>(
    event: K,
    callback: (e: WindowEventMap[K]) => void,
    options?: Partial<EventRegistryOptions>,
  ) {
    const opt = normalizeOptions(options)
    const registry = opt.capture ? registryCapture : registryBubble
    const dispatcher = registry.get(event)
    dispatcher?.[opt.phase].delete(callback as any)
    if (source && dispatcher && dispatcher.pre.size === 0 && dispatcher.main.size === 0) {
      source.removeEventListener(event, dispatchEvent, { capture: opt.capture })
    }
  }

  function dispatchEvent(event: Event) {
    if (isKeydownInOverlay(event) || isKeydownInField(event)) return true
    const registry = event.eventPhase === Event.CAPTURING_PHASE ? registryCapture : registryBubble
    const handlers = registry.get(event.type as any)
    for (const handler of handlers?.pre ?? []) handler(event)
    for (const handler of handlers?.main ?? []) handler(event)
    return !event.cancelable || !event.defaultPrevented
  }

  return { addEventListener, removeEventListener, dispatchEvent }
}
