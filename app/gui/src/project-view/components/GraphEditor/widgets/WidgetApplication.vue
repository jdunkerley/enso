<script setup lang="ts">
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { entryMethodPointer } from '$/providers/openedProjects/suggestionDatabase/entry'
import { WidgetInput, defineWidget, widgetProps } from '$/providers/openedProjects/widgetRegistry'
import ArgumentRowProvider from '@/components/GraphEditor/ArgumentRowProvider'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import ArgumentRowsToggle from '@/components/GraphEditor/widgets/WidgetFunction/ArgumentRowsToggle.vue'
import SizeTransition from '@/components/SizeTransition.vue'
import {
  ARGUMENT_ROW_ATTRIBUTE,
  injectArgumentRow,
  injectCallRows,
  type ArgumentRow,
} from '@/providers/argumentRow'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { ArgumentApplication, ArgumentApplicationKey } from '@/util/callTree'
import { chainRole, type ChainRole } from '@/util/operatorChain'
import { mapOrUndefined } from 'enso-common/src/utilities/data/opt'
import { computed, shallowRef, watch } from 'vue'
import { FunctionName } from './WidgetFunctionName.vue'

const props = defineProps(widgetProps(widgetDefinition))

const application = computed(() => props.input[ArgumentApplicationKey])
const { module } = useCurrentProject()

const targetMaybePort = computed(() => {
  const target = application.value.target
  if (target instanceof Ast.Ast) {
    const input = WidgetInput.FromAst(target)
    input.forcePort = true
    if (input.value instanceof Ast.PropertyAccess || input.value instanceof Ast.Ident) {
      const methodPointer = entryMethodPointer(application.value.calledFunction)
      if (!methodPointer) return input
      const definition = module.value.getMethodAst(methodPointer)
      if (definition.ok) {
        input[FunctionName] = {
          editableNameExpression: definition.value.name.externalId,
          methodPointer,
          requireUserAction: true,
        }
      }
    }

    return input
  } else {
    return {
      ...target.toWidgetInput(),
      forcePort: !(target instanceof ArgumentApplication),
    }
  }
})

/** An infix level's place in its operator chain; a `capsule` is drawn as a tinted capsule. */
const role = computed((): ChainRole | undefined => {
  const appTree = application.value.appTree
  return application.value.infixOperator != null && appTree instanceof Ast.OprApp ?
      chainRole(appTree)
    : undefined
})

const appClass = computed(() => {
  if (application.value.infixOperator == null) return 'prefix'
  return role.value === 'capsule' ? 'infix operatorCapsule widgetRounded' : 'infix'
})

const operatorStyle = computed(() => {
  const appTree = application.value.appTree
  if (appTree instanceof Ast.OprApp || appTree instanceof Ast.PropertyAccess) {
    const [_lhs, opr, rhs] = appTree.concreteChildren({
      verbatim: true,
      indent: '',
    })
    return {
      '--whitespace-pre': `${JSON.stringify(opr?.whitespace ?? '')}`,
      '--whitespace-post': `${JSON.stringify(rhs?.whitespace ?? '')}`,
    }
  }
  return {}
})

const infixWidgetInput = computed(() =>
  mapOrUndefined(application.value.infixOperator, WidgetInput.FromAst),
)
const tree = injectWidgetTree(true)
const call = injectCallRows(true)
/** The call's arguments are in rows: this level only stands between them, and has no box. */
const rows = computed(() => call?.rows.value ?? false)
const showArgument = computed(
  // In rows, an argument that shows only on a selected node always has its row: selecting a node
  // must not change its height.
  () => !application.value.argument.isHidden(rows.value || (tree?.showDetails ?? false)),
)

const outerRow = injectArgumentRow(true)
const rowId = computed(() =>
  rows.value && showArgument.value ? application.value.argument.portId : undefined,
)
/** The row this argument is on: its own, or the one that holds the whole call. */
const row = computed<ArgumentRow | undefined>(() =>
  rowId.value != null ?
    { id: rowId.value, entryY: call?.layout.entryY(rowId.value) }
  : outerRow?.row.value,
)
/** The value's box, once a widget draws the argument's name: the row then has both columns. */
const rowContext = { valueElement: shallowRef<HTMLElement>() }
watch(rowId, () => call?.layout.requestMeasure(), { flush: 'post', immediate: true })
const rowAttributes = computed(() =>
  rowId.value != null ?
    {
      class: { argumentRow: true, named: rowContext.valueElement.value != null },
      'data-testid': 'argument-row',
      [ARGUMENT_ROW_ATTRIBUTE]: rowId.value,
    }
  : {},
)
/** The innermost level of a prefix call, which draws the call's name. */
const isHead = computed(
  () => application.value.isInnermost && application.value.infixOperator == null,
)
/** The call is an argument itself: its name is outlined, as the whole call is on one line. */
const nestedHead = computed(() => call != null && !call.outermost.value)
const argumentWidgetInput = computed(() => {
  return application.value.argument.toWidgetInput()
})
</script>

<script lang="ts">
export const widgetDefinition = defineWidget(
  ArgumentApplicationKey,
  { priority: -20 },
  import.meta.hot,
)
</script>

<template>
  <div
    class="WidgetApplication widgetParent"
    :class="[appClass, { inRows: rows }]"
    :data-chain-role="role"
  >
    <div
      v-if="isHead"
      class="callHead"
      :class="{ inRows: rows, nested: nestedHead, widgetRounded: rows && nestedHead }"
    >
      <NodeWidget :input="targetMaybePort" nest />
      <ArgumentRowsToggle
        v-if="call && rows"
        open
        :label="`Arguments of ${call.name.value} in rows`"
        :atNodeEnd="!nestedHead"
        @toggle="call.toggle()"
      />
    </div>
    <NodeWidget v-else :input="targetMaybePort" :nest="application.isInnermost" />
    <div v-if="infixWidgetInput" class="infixOp widgetParent" :style="operatorStyle">
      <NodeWidget :input="infixWidgetInput" />
    </div>
    <SizeTransition width leftGap :disabled="rows">
      <ArgumentRowProvider
        v-if="showArgument"
        :row="row"
        :own="rowId != null"
        :context="rowContext"
      >
        <NodeWidget :input="argumentWidgetInput" nest v-bind="rowAttributes" />
      </ArgumentRowProvider>
    </SizeTransition>
  </div>
</template>

<style scoped>
.WidgetApplication {
  &.prefix {
    gap: var(--widget-token-pad-unit);
  }
}

.WidgetApplication.inRows {
  display: contents;
}

/* The call's name. On one line it stands where it would without this element. */
.callHead {
  display: contents;

  &.inRows {
    display: flex;
    align-items: center;
    justify-self: start;
    grid-column: 1 / -1;
    height: var(--node-port-height);
    margin-left: calc(-1 * var(--rows-indent));
    /* The room of the arrow at the node's right end. */
    padding-right: calc(var(--node-port-height) + 4px);

    &.nested {
      box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 30%, transparent);
      border-radius: var(--node-port-border-radius);
      padding-right: 0;
    }
  }
}

.WidgetApplication.operatorCapsule {
  /* A darker tint for a chain inside another: same height as a port, padded only at the sides. */
  height: var(--node-port-height);
  padding: 0 3px;
  gap: 4px;
  align-items: center;
  border-radius: var(--node-port-border-radius);
  background: rgb(0 0 0 / 0.2);
}

.infixOp {
  display: flex;

  &:before {
    content: var(--whitespace-pre);
    display: inline;
    white-space: pre;
  }

  &:after {
    content: var(--whitespace-post);
    display: inline;
    white-space: pre;
  }
}
</style>
