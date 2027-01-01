<script setup lang="ts">
import { isNodeClick } from '@/bindings'
import { useCurrentProject, useGraphStore } from '$/components/WithCurrentProject.vue'
import {
  Score,
  WidgetInput,
  defineWidget,
  widgetProps,
} from '$/providers/openedProjects/widgetRegistry'
import { singleChoiceConfiguration } from '$/providers/openedProjects/widgetRegistry/configuration'
import { isTypeDefault } from '$/providers/openedProjects/widgetRegistry/typeDefaults'
import { WidgetEditHandler } from '$/providers/openedProjects/widgetRegistry/editHandler'
import type { ToValue } from '$/utils/reactivity'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import {
  booleanExpressionTags,
  isBooleanArgument,
} from '@/components/GraphEditor/widgets/WidgetBoolean/booleanValue'
import { isBarePosition } from '@/components/GraphEditor/widgets/WidgetPicker/parentheses'
import {
  choiceKeepingArguments,
  type ChoiceContext,
} from '@/components/GraphEditor/widgets/WidgetSelection/keepArguments'
import SelectionArrow from '@/components/GraphEditor/widgets/WidgetSelection/SelectionArrow.vue'
import SelectionSubmenu from '@/components/GraphEditor/widgets/WidgetSelection/SelectionSubmenu.vue'
import { activityDropdownStyles } from '@/components/GraphEditor/widgets/WidgetSelection/styles'
import {
  ActionTag,
  ExpressionTag,
  NestedChoiceTag,
  useExpressionTags,
  useTagEntries,
  type Actions,
  type CustomDropdownItem,
  type Entry,
} from '@/components/GraphEditor/widgets/WidgetSelection/tags'
import OptionallyKeepAlive from '@/components/OptionallyKeepAlive.vue'
import SizeTransition from '@/components/SizeTransition.vue'
import { unrefElement } from '@/composables/events'
import { usePopoverRoot } from '@/providers/popoverRoot'
import { provideSelectionArrow } from '@/providers/selectionArrow'
import { useRowAnchor } from '@/providers/argumentRow'
import { useTopLevelArgument } from '@/providers/topLevelArgument'
import { injectWidgetTree } from '@/providers/widgetTree'
import { Ast } from '@/util/ast'
import { targetIsOutside } from '@/util/autoBlur'
import { ArgumentInfoKey, getMethodCallInfoRecursively, WidgetSearchKey } from '@/util/callTree'
import { Ok } from 'enso-common/src/utilities/data/result'
import { computed, ref, shallowRef, toRef, toValue, useTemplateRef, type VNode } from 'vue'

const props = defineProps(widgetProps(widgetDefinition))
const { module, projectNames: projectNames, suggestionDb: suggestionDbStore } = useCurrentProject()

const tree = injectWidgetTree()
const graph = useGraphStore()

const widgetRoot = useTemplateRef<HTMLElement>('widgetRoot')
const submenuRef = useTemplateRef('submenuRef')
const activityElement = useTemplateRef<HTMLElement>('activityElement')
const popoverRoot = usePopoverRoot()

const editedWidget = ref<string>()
const editedValue = ref<Ast.Owned<Ast.MutableExpression> | string | undefined>()
const isHovered = ref(false)
/** See {@link Actions.setActivity} */
const activity = shallowRef<ToValue<VNode>>()
const keepActivityAlive = ref(false)

const topLevelArgument = useTopLevelArgument(true)
const floatReference = useRowAnchor(
  widgetRoot,
  () =>
    topLevelArgument?.enclosingTopLevelArgument(widgetRoot.value, tree.rootElement) ??
    widgetRoot.value,
)

const { floatingStyles: activityStyles } = activityDropdownStyles(
  floatReference,
  activityElement,
  popoverRoot,
)

type ExpressionFilter = (tag: ExpressionTag) => boolean
/**
 * The local filter of the typed text: options starting with it, or, in a searchable argument
 * (whose resolver matches anywhere in a name, ignoring case), containing it, ignoring case, so
 * it keeps every option the resolver returned for the text.
 */
function makeExpressionFilter(
  pattern: Ast.Ast | string | undefined,
  contains: boolean,
): ExpressionFilter | undefined {
  if (!pattern) return undefined
  const matches = (value: string, text: string) =>
    contains ? value.toLowerCase().includes(text.toLowerCase()) : value.startsWith(text)
  const editedAst = typeof pattern === 'string' ? Ast.parseExpression(pattern) : pattern
  if (editedAst instanceof Ast.TextLiteral) {
    const text = editedAst.rawTextContent
    if (!text) return undefined
    return (tag: ExpressionTag) =>
      (tag.expressionAst instanceof Ast.TextLiteral &&
        matches(tag.expressionAst.rawTextContent, text)) ||
      (tag.explicitLabel != null && matches(tag.explicitLabel, text))
  }
  const editedCode = pattern instanceof Ast.Ast ? pattern.code() : pattern
  if (editedCode) {
    return (tag: ExpressionTag) =>
      matches(tag.expression, editedCode) ||
      (tag.explicitLabel != null && matches(tag.explicitLabel, editedCode))
  }
  return undefined
}

/** The text typed in the dropdown: a text literal's content, otherwise the code. */
function searchTextOf(pattern: Ast.Ast | string | undefined): string {
  if (!pattern) return ''
  const editedAst = typeof pattern === 'string' ? Ast.parseExpression(pattern) : pattern
  if (editedAst instanceof Ast.TextLiteral) return editedAst.rawTextContent
  return pattern instanceof Ast.Ast ? pattern.code() : pattern
}

/** Tell a searchable argument what is typed (`''`: nothing), so the engine is asked for it. */
function reportSearch(pattern: Ast.Ast | string | undefined) {
  props.input[WidgetSearchKey]?.(searchTextOf(pattern))
}

const configuredTags = useExpressionTags({
  dynamicConfig: () => props.input.dynamicConfig,
  staticTags: () => props.input[ArgumentInfoKey]?.info?.tagValues,
  suggestionDb: () => suggestionDbStore.value.entries,
  projectNames,
  libraryPublicTypes: () => suggestionDbStore.value.libraryPublicTypes,
})
/** A Boolean argument lists `True` and `False` with their imports, whatever its tag values say. */
const expressionTags = computed(() =>
  isBooleanArgument(props.input) && isBooleanDefault(props.input.dynamicConfig) ?
    booleanExpressionTags(suggestionDbStore.value.entries)
  : configuredTags.value,
)

const customTags = computed(
  () =>
    props.input[CustomDropdownItemsKey]?.map((entry) =>
      entry instanceof ExpressionTag ? entry : ActionTag.FromItem(entry),
    ) ?? [],
)

const filteredTags = computed(() => {
  const expressionFilter = makeExpressionFilter(
    editedValue.value,
    props.input[WidgetSearchKey] != null,
  )
  if (expressionFilter) {
    const flattened = expressionTags.value.flatMap((tag) =>
      tag instanceof NestedChoiceTag ? tag.flatten() : [tag],
    )
    const filteredCustomTags = customTags.value.filter(
      (tag) => tag instanceof ExpressionTag && expressionFilter(tag),
    )
    return [...filteredCustomTags, ...flattened.filter(expressionFilter)]
  } else {
    return [...customTags.value, ...expressionTags.value]
  }
})

const removeSurroundingParens = (expr?: string) => expr?.trim().replaceAll(/(^[(])|([)]$)/g, '')

const entries = useTagEntries(filteredTags, (expression) =>
  selectedExpressions.value.has(expression),
)

const selectedExpressions = computed(() => {
  const selected = new Set<string>()
  const code = removeSurroundingParens(WidgetInput.valueRepr(props.input))
  if (code?.includes(' ')) selected.add(code.substring(0, code.indexOf(' ')))
  if (code) selected.add(code)
  return selected
})
const innerWidgetInput = computed<WidgetInput>(() => {
  const dynamicConfig =
    props.input.dynamicConfig?.kind === 'Single_Choice' ?
      singleChoiceConfiguration(props.input.dynamicConfig)
    : props.input.dynamicConfig
  return {
    ...props.input,
    editHandler: dropDownInteraction.value,
    dynamicConfig,
  }
})

const selectionArrow = provideSelectionArrow({
  node: () => props.input.value,
  show: toRef(tree, 'showDetails'),
  isHovered,
})

function onClose() {
  activity.value = undefined
  reportSearch(undefined)
}

const dropDownInteraction = WidgetEditHandler.New(props, {
  cancel: onClose,
  end: onClose,
  pointerdown: (e) => {
    if (
      submenuRef.value?.isTargetOutside(e) &&
      (activityElement.value == null || targetIsOutside(e, unrefElement(activityElement))) &&
      targetIsOutside(e, unrefElement(widgetRoot)) &&
      targetIsOutside(e, document.getElementById('floatingLayer'))
    ) {
      dropDownInteraction.value.end()
      if (editedWidget.value)
        props.updateCallback({
          portUpdate: { origin: props.input.portId, value: editedValue.value },
          directInteraction: false,
        })
    }
  },
  start: () => {
    editedWidget.value = undefined
    editedValue.value = undefined
    reportSearch(undefined)
  },
  edit: (origin, value) => {
    editedWidget.value = origin
    editedValue.value = value
    reportSearch(value)
  },
  childEnded: () => {
    dropDownInteraction.value.end()
  },
})

function toggleDropdownWidget(event: MouseEvent) {
  if (isNodeClick(event)) return
  event.stopPropagation()
  if (!dropDownInteraction.value.isActive()) dropDownInteraction.value.start()
  else dropDownInteraction.value.cancel()
}

const dropdownActions: Actions = {
  setActivity: (newActivity: ToValue<VNode>, keepAlive = false) => {
    activity.value = newActivity
    keepActivityAlive.value = keepAlive
  },
  close: () => dropDownInteraction.value.end(),
}

function onClick(clickedEntry: Entry, keepOpen: boolean) {
  if (clickedEntry.tag instanceof ActionTag) clickedEntry.tag.onClick(dropdownActions)
  else if (clickedEntry.tag instanceof NestedChoiceTag) return
  else expressionTagClicked(clickedEntry.tag)
  if (!(keepOpen || activity.value)) {
    // We cancel interaction instead of ending it to restore the old value in the inner widget;
    // if we clicked already selected entry, there would be no AST change, thus the inner
    // widget's content would not be updated.
    dropDownInteraction.value.cancel()
  }
}

function choiceContext(): ChoiceContext {
  const db = graph.db
  return {
    suggestionDb: suggestionDbStore.value.entries,
    projectNames: projectNames.value,
    methodCallSuggestion: (call) => getMethodCallInfoRecursively(call, db)?.suggestion,
    valueTypes: (value) => {
      const type = db.getExpressionInfo(value.id)?.typeInfo
      return type ? [...type.visibleTypes, ...type.hiddenTypes] : []
    },
    expectedType: props.input.expectedType ?? props.input[ArgumentInfoKey]?.info?.reprType,
  }
}

function expressionTagClicked(tag: ExpressionTag) {
  module.value.edit((edit) => {
    const tagValue = tag.resolveExpression(edit, module.value)
    const current = props.input.value
    // The arguments the new choice also has keep their values.
    const kept =
      current instanceof Ast.Ast && current.isExpression() ?
        choiceKeepingArguments(edit, current, tagValue, choiceContext())
      : undefined
    if (kept === 'unchanged') return Ok()
    let value: Ast.Owned<Ast.MutableExpression> | string = tagValue
    if (kept) {
      // Parentheses that were written stay.
      const bare = !(current instanceof Ast.Group) && isBarePosition(current, props.input.portId)
      value = bare ? kept : Ast.Group.new(edit, kept)
    }
    return props.updateCallback({
      edit,
      portUpdate: { value, origin: props.input.portId },
      directInteraction: true,
    })
  })
}
</script>

<script lang="ts">
/** An entry that can be added to a dropdown list by other parent widgets. */
export type DropdownItem = CustomDropdownItem | ExpressionTag
const CustomDropdownItemsKey: unique symbol = Symbol.for('WidgetInput:CustomDropdownItems')

/** Add extra dropdown items to a widget input. */
export function withDropdownItems(input: WidgetInput, items: Iterable<DropdownItem>): WidgetInput {
  const existingItems = input[CustomDropdownItemsKey] ?? []
  return { ...input, [CustomDropdownItemsKey]: [...existingItems, ...items] }
}

// Tag values win over a type default: a deliberate departure from the spec's literal order,
// kept until a follow-up decides.
function isTypeDefaultOrNone(config: WidgetInput['dynamicConfig']): boolean {
  return config == null || isTypeDefault(config)
}

function isBooleanDefault(config: WidgetInput['dynamicConfig']): boolean {
  return config == null || config.kind === 'Boolean_Input'
}

/**
 * Marks the input the kind picker hands to its chosen kind's widget: the kind's own configuration
 * decides there, so the argument's `tagValues` and Boolean rules do not claim it (an explicit
 * `Single_Choice` still does).
 */
export const UnderKindPickerKey: unique symbol = Symbol.for('WidgetInput:UnderKindPicker')

/** Mark `input` as the kind picker's inner input. */
export function underKindPicker(input: WidgetInput): WidgetInput {
  return { ...input, [UnderKindPickerKey]: true }
}

function selectionScore(input: WidgetInput): Score {
  const underPicker = input[UnderKindPickerKey] === true
  return (
    // We don’t want to show the dropdown until the dynamic config is received
    // to avoid showing stale dropdown items. Custom dropdown items should be displayed without delay, though.
    input[CustomDropdownItemsKey] != null ? Score.Perfect
    : input.dynamicConfig?.kind === 'Pending' ? Score.Mismatch
    : input.dynamicConfig?.kind === 'Single_Choice' ? Score.Perfect
    : (
      isBooleanArgument(input) &&
      isBooleanDefault(input.dynamicConfig) &&
      (!underPicker || input.dynamicConfig?.kind === 'Boolean_Input')
    ) ?
      Score.Perfect
      // TODO[ao] here, instead of checking for an annotation's dynamic config, we should rather return
      // Score.Good. But this does not work with WidgetArgument which would then take precedence
      // over selection (and we want to have name always under it)
    : (
      !underPicker &&
      input[ArgumentInfoKey]?.info?.tagValues != null &&
      isTypeDefaultOrNone(input.dynamicConfig)
    ) ?
      Score.Perfect
    : Score.Mismatch
  )
}

/** Whether this widget draws a dropdown for the input: the widgets with their own menu then stay out. */
export function hasDropdown(input: WidgetInput): boolean {
  return selectionScore(input) !== Score.Mismatch
}

export const widgetDefinition = defineWidget(
  WidgetInput.isAstOrPlaceholder,
  { priority: 50, score: (props) => selectionScore(props.input) },
  import.meta.hot,
)

export { CustomDropdownItemsKey }
declare module '$/providers/openedProjects/widgetRegistry' {
  export interface WidgetInput {
    [CustomDropdownItemsKey]?: readonly DropdownItem[]
    [UnderKindPickerKey]?: boolean
  }
}
</script>

<template>
  <div
    ref="widgetRoot"
    class="WidgetSelection widgetParent clickable"
    @pointerdown.prevent
    @click="toggleDropdownWidget"
    @keydown.enter.stop
    @pointerover="isHovered = true"
    @pointerout="isHovered = false"
  >
    <NodeWidget :input="innerWidgetInput" />
    <SelectionArrow v-if="selectionArrow" v-bind="selectionArrow" />
    <SelectionSubmenu
      ref="submenuRef"
      :floatReference="floatReference"
      :show="dropDownInteraction.isActive() && activity == null && entries.length > 0"
      :entries="entries"
      :topLevel="true"
      @clickedEntry="onClick"
    />

    <OptionallyKeepAlive :when="keepActivityAlive">
      <Teleport v-if="dropDownInteraction.isActive() && activity" :to="popoverRoot">
        <div
          ref="activityElement"
          class="activityElement widgetOutOfLayout"
          :style="activityStyles"
        >
          <SizeTransition height :duration="100">
            <component :is="toValue(activity)" />
          </SizeTransition>
        </div>
      </Teleport>
    </OptionallyKeepAlive>
  </div>
</template>

<style scoped>
.WidgetSelection {
  position: relative;
}

.activityElement {
  z-index: calc(var(--z-index-component-menu) + 1);
  --z-index-file-browser: calc(var(--z-index-component-menu) + 1);
}
</style>
