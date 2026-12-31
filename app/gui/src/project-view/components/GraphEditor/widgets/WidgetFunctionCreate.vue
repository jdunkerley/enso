<script setup lang="ts">
import { isNodeClick, keepPressUnlessNodeClick } from '@/bindings'
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { newFunctionCode } from '$/providers/openedProjects/graph/newFunction'
import { Score, defineWidget, widgetProps } from '$/providers/openedProjects/widgetRegistry'
import {
  functionWouldBeFrame,
  isEmptyFunctionArgument,
} from '@/components/GraphEditor/widgets/WidgetFunctionCreate/createMatch'
import { injectFunctionInfo } from '@/providers/functionInfo'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { ArgumentInfoKey } from '@/util/callTree'
import { Err } from 'enso-common/src/utilities/data/result'

const props = defineProps(widgetProps(widgetDefinition))
const graph = useGraphStore()
const tree = injectWidgetTree()

/**
 * Write the function into the argument and open its frame, in one edit. The value is written by
 * the update every widget sends for its port, so `WidgetFunction` puts it in the argument's place
 * in the call, positional or named, as it does any value.
 */
function create() {
  const hostId = tree.externalId
  // A name is taken when the method binds it where the function is written: a line's name, a
  // parameter of the method, a function defined in it. The parameters of other nodes' functions
  // are not in scope here, so two `map`s both get `item`.
  const code = newFunctionCode(props.input[ArgumentInfoKey].info.reprType, (name) =>
    graph.db.isNameBoundInMethodScope(name),
  )
  if (hostId == null || code == null) return
  return graph.createNodeFrame(asNodeId(hostId), (edit) => {
    const lambda = Ast.parseExpression(code, edit)
    if (lambda == null) return Err(`Cannot parse the new function \`${code}\`.`)
    return props.updateCallback({
      edit,
      portUpdate: { value: lambda, origin: props.input.portId },
      directInteraction: true,
    })
  })
}

function onClick(event: MouseEvent) {
  if (isNodeClick(event)) return
  event.stopPropagation()
  return create()
}
</script>

<script lang="ts">
/**
 * The `+` of an empty function argument (`prices.map`'s `function`): it stands after the
 * argument's name, where the parameter chips of the frame will be, and pressing it writes a
 * function that returns its first parameter (`item-> item`) and opens its frame.
 *
 * It is offered only where the function would be the node's frame (`functionFrameOf`): an argument
 * of the node's outermost call, on a node that has no frame yet and is not itself a line of a
 * frame (no nesting yet). Elsewhere the argument is drawn as any unset argument.
 */
export const widgetDefinition = defineWidget(
  isEmptyFunctionArgument,
  {
    // After `WidgetArgumentName` (100), which draws the name around it.
    priority: 104,
    score: (_props, db) => {
      const hostId = injectWidgetTree(true)?.externalId
      const call = injectFunctionInfo(true)
      return (
          functionWouldBeFrame(db, hostId != null ? asNodeId(hostId) : undefined, call?.prefixCalls)
        ) ?
          Score.Perfect
        : Score.Mismatch
    },
  },
  import.meta.hot,
)
</script>

<template>
  <button
    class="WidgetFunctionCreate clickable"
    type="button"
    data-testid="frame-create"
    aria-label="Create the function"
    @pointerdown="keepPressUnlessNodeClick"
    @click="onClick"
  >
    <!-- Drawn, not a "+" glyph: a glyph sits where its font's metrics put it, off-centre in some. -->
    <svg class="plus" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M5 1.5v7M1.5 5h7" />
    </svg>
  </button>
</template>

<style scoped>
/* Quiet, like the arrow of a frame: in the node's text colour, with no disc of its own. */
.WidgetFunctionCreate {
  flex: none;
  display: grid;
  place-items: center;
  align-self: center;
  padding: 0;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-full);
  color: inherit;
  opacity: 0.8;

  &:hover,
  &:focus-visible {
    opacity: 1;
    background-color: color-mix(in srgb, currentColor 18%, transparent);
  }
}

.plus {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
</style>
