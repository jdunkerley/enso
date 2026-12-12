import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'

const NODE_READONLY: InjectionKey<Readonly<Ref<boolean>>> = Symbol('node read-only')
const NEVER = ref(false)

/**
 * A node inside a function frame is read-only. `GraphNode` provides whether it is, and everything
 * under it that can edit consumes it at its edit entry point (the comment's editor, the message's
 * actions, the table's menus). The graph store also refuses to write for a body node's id
 * (`isFrameBodyNode`), so a control that forgets to ask cannot write.
 */
export function provideNodeReadonly(readonly: Readonly<Ref<boolean>>) {
  provide(NODE_READONLY, readonly)
}

/** Whether the node the component is drawn in is read-only; false outside any node. */
export function injectNodeReadonly(): Readonly<Ref<boolean>> {
  return inject(NODE_READONLY, NEVER)
}
