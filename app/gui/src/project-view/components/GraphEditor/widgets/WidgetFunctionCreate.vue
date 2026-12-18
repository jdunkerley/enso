<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  newFunctionCode,
  parenthesiseBeforeLaterArguments,
} from '$/providers/openedProjects/graph/newFunction'
import {
  Score,
  WidgetInput,
  defineWidget,
  widgetProps,
  type UpdateResult,
} from '$/providers/openedProjects/widgetRegistry'
import { injectFunctionInfo } from '@/providers/functionInfo'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { ArgumentInfoKey } from '@/util/callTree'
import { functionTypeParameters } from '@/util/typeText'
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
  // A name is taken when a node of the graph has it: that is what the new function could shadow.
  // The parameters of other nodes' functions are not in scope here, so two `map`s both get `item`.
  const code = newFunctionCode(
    props.input[ArgumentInfoKey].info.reprType,
    (name) => graph.db.getIdentDefiningNode(name) != null,
  )
  if (hostId == null || code == null) return
  return graph.createNodeFrame(asNodeId(hostId), (edit) => {
    const lambda = Ast.parseExpression(code, edit)
    if (lambda == null) return Err(`Cannot parse the new function \`${code}\`.`)
    const written = (result: UpdateResult) => {
      if (result.ok) parenthesiseBeforeLaterArguments(edit, lambda)
      return result
    }
    const result = props.updateCallback({
      edit,
      portUpdate: { value: lambda, origin: props.input.portId },
      directInteraction: true,
    })
    return result instanceof Promise ? result.then(written) : written(result)
  })
}
</script>

<script lang="ts">
/** An unset argument whose declared type is a function type. */
function isEmptyFunctionArgument(input: WidgetInput): input is WidgetInput & {
  value: string | undefined
  [ArgumentInfoKey]: { info: { reprType: string } }
} {
  return (
    WidgetInput.isPlaceholder(input) &&
    functionTypeParameters(input[ArgumentInfoKey]?.info?.reprType) != null
  )
}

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
      const tree = injectWidgetTree(true)
      if (!tree?.externalId) return Score.Mismatch
      const hostId = asNodeId(tree.externalId)
      const host = db.nodeIdToNode.get(hostId)
      if (host == null || host.frameHost != null) return Score.Mismatch
      if (db.getNodeFrame(hostId) != null) return Score.Mismatch
      // The call this argument is of: the frame is read off the node's outermost call only.
      const call = injectFunctionInfo(true)
      const outermost = Ast.unwrapGroups(host.innerExpr)
      return call?.prefixCalls.has(outermost.id) ? Score.Perfect : Score.Mismatch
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
    @pointerdown.stop
    @click.stop="create"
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
