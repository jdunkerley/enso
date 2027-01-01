<script setup lang="ts">
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { isRequiredArgument } from '$/providers/openedProjects/suggestionDatabase/entry'
import {
  Score,
  WidgetInput,
  defineWidget,
  widgetProps,
} from '$/providers/openedProjects/widgetRegistry'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import RequiredArgumentArrow from '@/components/GraphEditor/widgets/WidgetArgumentName/RequiredArgumentArrow.vue'
import KindChip from '@/components/GraphEditor/widgets/WidgetKindPicker/KindChip.vue'
import { NoteAfterNameKey } from '@/components/GraphEditor/widgets/WidgetQueryNote/noteAfterNameKey'
import QueryNoteMarker from '@/components/GraphEditor/widgets/WidgetQueryNote/QueryNoteMarker.vue'
import {
  KindChipKey,
  chipReplacesValue,
} from '@/components/GraphEditor/widgets/WidgetKindPicker/kindChipKey'
import WidgetMultiSelection from '@/components/GraphEditor/widgets/WidgetMultiSelection.vue'
import WidgetSelection from '@/components/GraphEditor/widgets/WidgetSelection.vue'
import { injectArgumentRow, provideArgumentRow } from '@/providers/argumentRow'
import { injectPortInfo } from '@/providers/portInfo'
import { injectWidgetTree } from '@/providers/widgetTree'
import { injectWidgetUsageInfo, usageKeyForInput } from '@/providers/widgetUsageInfo'
import { Ast } from '@/util/ast'
import { ApplicationKind, ArgumentInfoKey } from '@/util/callTree'
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watchPostEffect } from 'vue'
import type { SuggestionEntryArgument } from 'ydoc-shared/languageServerTypes/suggestions'

const props = defineProps(widgetProps(widgetDefinition))

const currentProject = useCurrentProject()
const tree = injectWidgetTree()
const graph = computed(() => currentProject.graph.value)
const portInfo = injectPortInfo(true)
const parentUsageInfo = injectWidgetUsageInfo(true)
const usageKey = computed(() => usageKeyForInput(props.input))
const sameInputParentWidgets = computed(() =>
  parentUsageInfo?.usageKey === usageKey.value ? parentUsageInfo?.previouslyUsed : undefined,
)

const showArgumentValue = computed(() => {
  return (
    portInfo == null ||
    !portInfo.hasPersistedConnection ||
    (WidgetInput.isAst(props.input) && portInfo.portId !== props.input.value?.id)
  )
})

const outerRow = injectArgumentRow(true)
/** This is the name of the row it is on (of the arguments in the row's value it is not). */
const isRowName = computed(() => outerRow?.awaitsName.value ?? false)
const valueBox = useTemplateRef<HTMLElement>('valueBox')
watchPostEffect(() => {
  if (outerRow && isRowName.value) outerRow.valueElement.value = valueBox.value ?? undefined
})
onBeforeUnmount(() => {
  if (outerRow && outerRow.valueElement.value === valueBox.value)
    outerRow.valueElement.value = undefined
})
provideArgumentRow({
  row: outerRow?.row ?? ref(undefined),
  valueElement: outerRow?.valueElement ?? shallowRef(),
  awaitsName: ref(false),
})

const missing = computed(
  () =>
    WidgetInput.isPlaceholder(props.input) && isRequiredArgument(props.input[ArgumentInfoKey].info),
)
const primary = computed(() => props.nesting < 2)

/** The kind picker's chip, handed down to stand between the name and the value. */
const kindChip = computed(() => props.input[KindChipKey])
/** A widget query note's marker, handed down to stand after the name, inside the argument. */
const queryNote = computed(() => props.input[NoteAfterNameKey])
const showValue = computed(
  () =>
    showArgumentValue.value &&
    !(kindChip.value && chipReplacesValue(kindChip.value, tree.showDetails)),
)

const innerInput = computed(() => ({
  ...props.input,
  [ArgumentNameShownKey]: true,
  [KindChipKey]: undefined,
  [NoteAfterNameKey]: undefined,
}))

const childWidgetRef = useTemplateRef<typeof NodeWidget>('childWidgetRef')
const isChildWidgetEmpty = computed(() => !childWidgetRef.value?.isSelected)
const visuallyHideArrow = computed(() => portInfo?.isVisualTarget ?? false)
const showArrow = computed(() => {
  const selectionWidgetsShown =
    sameInputParentWidgets.value?.has(WidgetSelection) ||
    sameInputParentWidgets.value?.has(WidgetMultiSelection)
  const otherWidgetsCanBeShown = showArgumentValue.value && !isChildWidgetEmpty.value
  return missing.value && !selectionWidgetsShown && !otherWidgetsCanBeShown
})
</script>

<script lang="ts">
function hasKnownArgumentName(input: WidgetInput): input is WidgetInput & {
  value: Exclude<WidgetInput['value'], Ast.Token>
  [ArgumentInfoKey]: { info: SuggestionEntryArgument }
} {
  return !WidgetInput.isToken(input) && input[ArgumentInfoKey]?.info != null
}

/**
 * Whether an argument shows its parameter's name: every prefix argument, set or not, positional or
 * named, at any depth. No operand of an infix operator does: an operator chain reads as code
 * (`docs/superpowers/specs/2026-11-19-single-line-nodes-and-operator-chains-design.md`).
 */
function showsArgumentName(
  input: WidgetInput & {
    [ArgumentInfoKey]: { appKind: ApplicationKind; info: SuggestionEntryArgument }
  },
): boolean {
  if (WidgetInput.isPlaceholder(input)) return true
  return input[ArgumentInfoKey].appKind === ApplicationKind.Prefix
}

/** Whether `WidgetArgumentName` draws this input's parameter name (its own score). */
export function argumentNameShown(input: WidgetInput): boolean {
  return hasKnownArgumentName(input) && showsArgumentName(input)
}

export const widgetDefinition = defineWidget(
  hasKnownArgumentName,
  {
    priority: 100,
    score: (props) => (showsArgumentName(props.input) ? Score.Perfect : Score.Mismatch),
  },
  import.meta.hot,
)

export const ArgumentNameShownKey: unique symbol = Symbol.for('WidgetInput:ArgumentNameShown')
</script>

<template>
  <div
    class="WidgetArgumentName widgetParent"
    :class="{ primary, missing, rowName: isRowName, widgetRounded: !isRowName }"
  >
    <RequiredArgumentArrow
      v-if="showArrow"
      :hide="visuallyHideArrow"
      @arrowClick="graph.createEdgeFromPort(props.input.portId, $event)"
    />
    <span class="name widgetSingleLine" :data-testid="isRowName ? 'argument-row-name' : undefined">
      <span class="widgetApplyPadding" :class="{ widgetRounded: missing }">{{
        props.input[ArgumentInfoKey].info.name
      }}</span>
    </span>
    <QueryNoteMarker v-if="queryNote" :note="queryNote" />
    <!-- In a row, the box of the value; on one line it stands for its content. -->
    <div
      v-if="kindChip || showValue || isRowName"
      ref="valueBox"
      class="value"
      :class="{ widgetRounded: isRowName }"
      :data-testid="isRowName ? 'argument-row-value' : undefined"
    >
      <KindChip v-if="kindChip" v-bind="kindChip" />
      <NodeWidget v-if="showValue" ref="childWidgetRef" :input="innerInput" allowEmpty />
    </div>
  </div>
</template>

<style scoped>
/* Each argument is a chip of its own: its parameter's name, small and dim, then its value. */
.WidgetArgumentName {
  gap: var(--widget-token-pad-unit);
  border-radius: var(--node-port-border-radius);
  background-color: color-mix(in srgb, currentColor 12%, transparent);
}

.name {
  /* Centred on the row like the values beside it; a small sans name sits low in a code-height box. */
  align-self: center;
  padding-bottom: 2px;
  opacity: 0.6;
  font-family: var(--font-sans);
  font-size: 12px;
  border-radius: var(--node-port-border-radius);
  transition:
    background-color,
    color,
    opacity 0.2s ease;
  .missing & {
    opacity: 1;
    background-color: var(--color-missing-value);
    color: var(--color-node-text-missing-value);
  }
  /* An empty function argument is not flagged as missing: its `+` says what it takes
     (`WidgetFunctionCreate`), and the name stays quiet beside it. */
  .missing:has(> .value > .WidgetFunctionCreate) & {
    opacity: 0.6;
    background-color: transparent;
    color: inherit;
  }
}

.value {
  display: contents;
}

/* In a row: the name stands on the node, in its column, and the value is the chip. */
.WidgetArgumentName.rowName {
  display: grid;
  grid-template-columns: subgrid;
  grid-column: 1 / -1;
  gap: 0;
  align-items: start;
  border-radius: 0;
  background: none;

  > .name {
    grid-column: 1;
    align-self: start;
    justify-self: start;
    margin-right: 12px;
    padding: 0;
  }
  &.missing > .name {
    --widget-token-pad-left: var(--widget-token-pad-unit);
    --widget-token-pad-right: var(--widget-token-pad-unit);
  }
  &:not(.missing) > .name {
    --widget-token-pad-left: 0px;
    --widget-token-pad-right: 0px;
  }
  > :deep(.QueryNoteMarker) {
    grid-column: 2;
    align-self: start;
    margin-right: var(--widget-token-pad-unit);
  }
  > :deep(.WidgetPortArrow) {
    top: 7px;
    left: -10px;
    transform: translateX(-50%) rotate(-90deg);
  }
  > .value {
    grid-column: 3;
    display: flex;
    align-items: start;
    gap: var(--widget-token-pad-unit);
    justify-self: start;
    border-radius: var(--node-port-border-radius);
    background-color: color-mix(in srgb, currentColor 12%, transparent);
    /* Nothing to show (a connected argument, a required one not set), or a call in rows itself. */
    &:empty,
    &:has(.argumentRows, .listRows) {
      background: none;
    }
  }
}

/* A connected argument: its name is marked, as the whole chip is on one line. */
.WidgetPort.connected .WidgetArgumentName.rowName > .name {
  --widget-token-pad-left: var(--widget-token-pad-unit);
  --widget-token-pad-right: var(--widget-token-pad-unit);
  background: var(--color-widget);
}
</style>
