import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'

const NODE_READONLY: InjectionKey<Readonly<Ref<boolean>>> = Symbol('node read-only')
const NEVER = ref(false)

/**
 * Whether a node is read-only: provided under a `GraphNode` that must not be edited, and consumed
 * by everything under it that can edit, at its edit entry point (the comment's editor, the message's
 * actions). No node is read-only at present (the lines of a function frame are edited as any node),
 * so nothing provides it and it is false everywhere.
 */
export function provideNodeReadonly(readonly: Readonly<Ref<boolean>>) {
  provide(NODE_READONLY, readonly)
}

/** Whether the node the component is drawn in is read-only; false outside any node. */
export function injectNodeReadonly(): Readonly<Ref<boolean>> {
  return inject(NODE_READONLY, NEVER)
}
