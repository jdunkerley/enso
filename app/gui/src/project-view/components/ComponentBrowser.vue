<script setup lang="ts">
import {
  useCurrentProject,
  useGraphStore,
  useProjectNames,
  useSuggestionDbStore,
} from '$/components/WithCurrentProject.vue'
import type { RequiredImport } from '$/providers/openedProjects/module/imports'
import { entryIsCallable, type Typename } from '$/providers/openedProjects/suggestionDatabase/entry'
import { debouncedGetter } from '$/utils/reactivity'
import { componentBrowserBindings, listBindings } from '@/bindings'
import ActionButton from '@/components/ActionButton.vue'
import type { Component } from '@/components/ComponentBrowser/component'
import ComponentEditor from '@/components/ComponentBrowser/ComponentEditor.vue'
import ComponentList from '@/components/ComponentBrowser/ComponentList.vue'
import { returnTypeInfo } from '@/components/ComponentBrowser/returnTypeInfo'
import { useComponentBrowserInput, type Usage } from '@/components/ComponentBrowser/input'
import GraphVisualization from '@/components/GraphEditor/GraphVisualization.vue'
import type { CarriedComponentBrowserInput } from '@/components/GraphEditor/viewCarryOver'
import { useResizeObserver } from '@/composables/events'
import type { useNavigator } from '@/composables/navigator'
import { groupColorStyle } from '@/composables/nodeColors'
import { registerHandlers, toggledAction, type Action } from '@/providers/action'
import { injectNodeColors } from '@/providers/graphNodeColors'
import { injectInteractionHandler, type Interaction } from '@/providers/interactionHandler'
import type { VisualizationDataSource } from '@/stores/visualization'
import type { AstId } from '@/util/ast/abstract'
import { isNodeOutside, targetIsOutside } from '@/util/autoBlur'
import { tryGetIndex } from '@/util/data/array'
import type { Opt } from '@/util/data/opt'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import * as objects from 'enso-common/src/utilities/data/object'
import { Ok } from 'enso-common/src/utilities/data/result'
import type { ComponentInstance } from 'vue'
import { computed, onMounted, onUnmounted, ref, toValue, watch, watchEffect } from 'vue'
import type { SuggestionId } from 'ydoc-shared/languageServerTypes/suggestions'
import { Range } from 'ydoc-shared/util/data/range'
import type { ExternalId, VisualizationIdentifier } from 'ydoc-shared/yjsModel'
import { NODE_CONTENT_PADDING } from './GraphEditor/GraphNode.vue'

// Difference in position between the component browser and a node for the input of the component browser to
// be placed at the same position as the node.
const COMPONENT_BROWSER_TO_NODE_OFFSET = new Vec2(0, 0)
const PAN_MARGINS = {
  top: 48,
  bottom: 40,
  left: 80,
  right: 40,
}
const COMPONENT_EDITOR_PADDING = NODE_CONTENT_PADDING
const ICON_WIDTH = 24
// Component editor is larger than a typical node, so the edge should touch it a bit higher.
const EDGE_Y_OFFSET = -8
const MIN_WIDTH = 295

const cssComponentEditorPadding = `${COMPONENT_EDITOR_PADDING}px`

const suggestionDbStore = useSuggestionDbStore()
const graphStore = useGraphStore()
const interaction = injectInteractionHandler()
const projectNames = useProjectNames()
const { typeDefaults } = useCurrentProject()

const props = defineProps<{
  nodePosition: Vec2
  navigator: ReturnType<typeof useNavigator>
  usage: Usage
  graphEditorRoot: Opt<HTMLElement>
  /** An input carried over a session replacement, put in place of the usage's own on mount. */
  restoredInput?: CarriedComponentBrowserInput | undefined
}>()

const emit = defineEmits<{
  accepted: [
    searcherExpression: string,
    requiredImports: RequiredImport[],
    firstAppliedReturnType: Typename | undefined,
  ]
  canceled: []
  selectedSuggestionId: [id: SuggestionId | undefined]
}>()

const cbRoot = ref<HTMLElement>()
const componentList = ref<ComponentInstance<typeof ComponentList>>()

const cbOpen: Interaction = {
  pointerdown: (e: PointerEvent) => {
    if (targetIsOutside(e, cbRoot.value) && !targetIsOutside(e, props.graphEditorRoot)) {
      if (props.usage.type === 'editNode') {
        acceptInput()
      } else {
        emit('canceled')
      }
    }
    return false
  },
  cancel: () => {
    emit('canceled')
  },
  end: () => {
    acceptInput()
  },
}

function scaleValues<T extends Record<any, number>>(
  values: T,
  scale: number,
): { [Key in keyof T]: number } {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, value * scale]),
  ) as any
}

const clientToSceneFactor = computed(() => 1 / props.navigator.targetScale)

const originScenePos = computed(() => {
  return props.nodePosition.add(COMPONENT_BROWSER_TO_NODE_OFFSET.scale(clientToSceneFactor.value))
})

function panIntoView() {
  const origin = originScenePos.value
  const screenRect = cbRoot.value?.getBoundingClientRect()
  if (!screenRect) return
  const area = new Rect(
    origin,
    new Vec2(screenRect.width, screenRect.height).scale(clientToSceneFactor.value),
  )
  const margins = scaleValues(PAN_MARGINS, clientToSceneFactor.value)
  props.navigator.panToThenFollow([
    // Always include the top-left of the input area.
    new Vec2(area.left, area.top),
    // Try to reach the bottom-right corner of the panels.
    new Vec2(area.right, area.bottom),
    // Top (and left) margins are more important than bottom (and right) margins because the screen has controls across
    // the top and on the left.
    new Vec2(area.left - margins.left, area.top - margins.top),
    // If the screen is very spacious, even the bottom right gets some breathing room.
    new Vec2(area.right + margins.right, area.bottom + margins.bottom),
  ])
}

onMounted(() => {
  interaction.setCurrent(cbOpen)
  input.reset(props.usage)
  if (props.restoredInput != null) input.restore(props.restoredInput)
  // Focus synchronously, so that no key typed right after the browser opens reaches the graph (#139).
  inputElement.value?.focus()
  panIntoView()
})

// === Position ===

const transform = computed(() => {
  const nav = props.navigator
  const translate = nav.translate
  const position = props.nodePosition.add(
    COMPONENT_BROWSER_TO_NODE_OFFSET.scale(clientToSceneFactor.value),
  )
  const screenPosition = translate.add(position).scale(nav.scale)
  const x = Math.round(screenPosition.x)
  const y = Math.round(screenPosition.y)

  return `translate(${x}px, ${y}px)`
})

const minWidth = computed(() => {
  if (props.usage.type !== 'editNode') return `${MIN_WIDTH}px`
  const rect = graphStore.nodeRects.get(props.usage.node)
  if (rect == null) return `${MIN_WIDTH}px`
  return `${rect.width * props.navigator.scale}px`
})

// === Selection ===

const selected = ref<Component | null>(null)

const selectedSuggestionId = computed(() => selected.value?.suggestionId)
const selectedSuggestion = computed(() => {
  const id = selectedSuggestionId.value
  if (id == null) return null
  return suggestionDbStore.entries.get(id) ?? null
})

// === Input and Filtering ===

const input = useComponentBrowserInput()

/**
 * The default widgets of the argument types of the entry shown (selected, or applied while its
 * arguments are typed) are asked at once, so that a node placed from it shows its arguments'
 * widgets as soon as the engine says what the node calls, not one more round trip later. Not for
 * the entry selected in the list when a node is edited: the list is not shown then, and each
 * question makes the engine run.
 */
watch(
  () => [
    props.usage.type === 'editNode' ? null : selectedSuggestion.value,
    input.interpretation.mode === 'codeEditing' ? input.interpretation.appliedSuggestion : null,
  ],
  (entries) => {
    for (const entry of entries) {
      if (entry && entryIsCallable(entry))
        typeDefaults.value.prefetch(entry.arguments.map((argument) => argument.reprType))
    }
  },
  { immediate: true },
)

onUnmounted(() => {
  graphStore.cbEditedEdge = undefined
})

// Compute edge, except for the color. The color is set in a separate watch, as it changes more often.
watchEffect(() => {
  const source = sourceOf(input.selfArgument)
  if (!source) {
    graphStore.cbEditedEdge = undefined
    return
  }
  const scenePos = originScenePos.value.add(
    new Vec2(COMPONENT_EDITOR_PADDING + ICON_WIDTH / 2, 0)
      .scale(clientToSceneFactor.value)
      .add(new Vec2(0, EDGE_Y_OFFSET)),
  )
  graphStore.cbEditedEdge = {
    source,
    target: undefined,
    anchor: { type: 'fixed', scenePos },
  }
})

/**
 * What the edge into the browser starts at: the value the self argument names where the new (or
 * edited) node's line is. For a new node made from a port it is that port while the self argument
 * is still its name (also a name it is yet to be given: the line a function frame returns).
 */
function sourceOf(ident: string | undefined): AstId | undefined {
  if (ident == null) return undefined
  const usage = props.usage
  if (usage.type === 'newNode' && usage.sourcePort != null) {
    const name = graphStore.db.getOutputPortIdentifier(usage.sourcePort) ?? usage.sourceName
    if (name === ident) return usage.sourcePort
  }
  const block = usage.type === 'newNode' ? usage.block : graphStore.db.blockOf(usage.node)
  // An edited node reads the name where its line is: see `GraphDb.resolveIdentifier`.
  const resolved = graphStore.db.resolveIdentifier(
    ident,
    block,
    usage.type === 'editNode' ? usage.node : undefined,
  )
  if (resolved == null) return undefined
  return 'node' in resolved ?
      graphStore.db.getNodeFirstOutputPort(resolved.node)
    : resolved.parameter
}

function handleDefocus(e: FocusEvent) {
  const stillInside = !isNodeOutside(e.relatedTarget, cbRoot.value)
  // We want to focus input even when relatedTarget == null, because sometimes defocus event is
  // caused by focused item being removed, for example an entry in visualization chooser.
  if (stillInside || e.relatedTarget == null) {
    inputElement.value?.focus()
  }
}

const inputElement = ref<ComponentInstance<typeof ComponentEditor>>()
// Observe the editor's root element rather than the component instance: `@vueuse/core` types its
// element arguments as the bare `ComponentPublicInstance`, which Vue 3.5's generated instance type
// for a `<script setup>` component is no longer assignable to.
const inputSize = useResizeObserver(() => inputElement.value?.$el as HTMLElement | undefined, false)

const { getNodeColor } = injectNodeColors()
const nodeColor = computed(() => {
  if (props.usage.type === 'editNode') {
    const override = graphStore.db.nodeIdToNode.get(props.usage.node)?.colorOverride
    if (override) return override
  }
  if (selectedSuggestion.value?.groupIndex != null)
    return groupColorStyle(
      tryGetIndex(suggestionDbStore.groups, selectedSuggestion.value.groupIndex),
    )
  if (props.usage.type === 'editNode') {
    const color = getNodeColor(props.usage.node)
    if (color) return color
  }
  return 'var(--node-color-no-type)'
})

// === Preview ===

const previewedCode = debouncedGetter<string>(() => input.code, 200)

// The data source, and the type that suggests its visualization, are made of values that compare
// equal while they mean the same: anything new evaluates the code again, which makes the engine run,
// and the interpretation is a new object for every key typed.

const previewedReturnType = computed(() => {
  const appliedEntry =
    input.interpretation.mode === 'codeEditing' ? input.interpretation.appliedSuggestion : undefined
  const entry =
    appliedEntry ? appliedEntry
    : props.usage.type === 'editNode' ? graphStore.db.getNodeMainSuggestion(props.usage.node)
    : undefined
  return entry?.returnType(projectNames)
})
const previewedSuggestionTypeInfo = computed(() =>
  previewedReturnType.value != null ? returnTypeInfo(previewedReturnType.value) : undefined,
)

const isEditingCode = computed(() => input.interpretation.mode === 'codeEditing')
const methodBodyId = computed(() => {
  const { ast } = graphStore.currentMethod
  return ast.ok ? ast.value.body?.externalId : undefined
})
/** The code of the method, which the previewed code reads: a change of metadata leaves it equal. */
const methodCode = computed(() => {
  const { ast } = graphStore.currentMethod
  return ast.ok ? ast.value.code() : undefined
})
/**
 * The edited node, while the code is still the node's own and the engine has its value, or has had
 * it since the preview shows it and is computing it again.
 */
const unchangedNodeId = computed<ExternalId | undefined>((shown) => {
  if (props.usage.type !== 'editNode') return undefined
  const node = graphStore.db.nodeIdToNode.get(props.usage.node)
  if (node == null || node.innerExpr.code() !== previewedCode.value) return undefined
  const id = node.rootExpr.externalId
  const state = graphStore.db.getExpressionInfo(id)?.payload.type
  return state === 'Value' || (state === 'Pending' && shown === id) ? id : undefined
})

const previewDataSource = computed<VisualizationDataSource | undefined>(() => {
  if (!isEditingCode.value || !previewedCode.value.trim()) return
  // Evaluating code makes the engine run the program; the value of a node it has, and sends again
  // when it changes.
  if (unchangedNodeId.value != null)
    return { type: 'node', nodeId: unchangedNodeId.value, preview: true }
  if (methodBodyId.value == null) return
  // Evaluated again when the method changes: what the code reads may have another value.
  void methodCode.value
  return { type: 'expression', expression: previewedCode.value, contextId: methodBodyId.value }
})

const visualizationSelection = ref<Opt<VisualizationIdentifier>>(
  props.usage.type === 'editNode' ?
    graphStore.db.nodeIdToNode.get(props.usage.node)?.vis?.identifier
  : undefined,
)

const isVisualizationVisible = ref(true)

// === Documentation Panel ===

watch(selectedSuggestionId, (id) => emit('selectedSuggestionId', id))

// === Accepting Entry ===

function applyComponent(component: Opt<Component> = null) {
  component ??= selected.value
  if (component == null) {
    input.switchToCodeEditMode()
    return Ok()
  }
  if (component.suggestionId != null) {
    return input.applySuggestion(
      component.suggestionId,
      component.macroSuffix,
      component.macroContributor,
    )
  } else {
    // Component without suggestion database entry, for example "literal" component.
    input.content = { text: component.label, selection: Range.emptyAt(component.label.length) }
    input.switchToCodeEditMode()
    return Ok()
  }
}

function acceptComponent(component: Opt<Component> = null) {
  const result = applyComponent(component)
  if (result.ok) acceptInput()
  else result.error.log('Cannot apply suggestion')
}

function acceptInput() {
  const appliedReturnType =
    input.interpretation.mode === 'codeEditing' ?
      input.interpretation.appliedSuggestion?.returnType(projectNames)
    : undefined
  emit('accepted', input.code.trim(), input.importsToAdd(), appliedReturnType)
  interaction.ended(cbOpen)
}

// === Action Handlers ===

const insideComponentBrowsing = computed(() => input.interpretation.mode === 'componentBrowsing')
const editSuggestionEnabled = computed(
  () => !input.modeLocked && input.interpretation.mode === 'componentBrowsing',
)
const actions = registerHandlers({
  'componentBrowser.editSuggestion': {
    enabled: editSuggestionEnabled,
    action: () => {
      const result = applyComponent()
      if (!result.ok) result.error.log('Cannot apply component')
    },
  },
  'componentBrowser.acceptSuggestion': {
    enabled: insideComponentBrowsing,
    action: () => acceptComponent(),
  },
  'componentBrowser.acceptInputAsCode': {
    available: () => input.interpretation.mode === 'codeEditing',
    action: acceptInput,
  },
  'componentBrowser.switchToCodeEditMode': {
    enabled: insideComponentBrowsing,
    action: () => input.setSelectedMode('codeEditing'),
  },
  'component.toggleVisualization': {
    ...toggledAction(isVisualizationVisible),
    available: () => input.interpretation.mode === 'codeEditing' && !isVisualizationVisible.value,
  },
  'componentBrowser.acceptInput': {
    action: acceptInput,
  },
  'componentBrowser.switchPanelFocus': { action: () => componentList.value?.switchPanelFocus() },
  'list.moveUp': { action: () => componentList.value?.moveUp() },
  'list.moveDown': { action: () => componentList.value?.moveDown() },
})

function performActionIfNotDisabled(action: Action & { action: () => void }) {
  if (!toValue(action.available ?? true) || !toValue(action.enabled ?? true)) return false
  else return action.action()
}

const handler = componentBrowserBindings.handler(
  objects.mapEntries(
    componentBrowserBindings.bindings,
    (actionName) => () => performActionIfNotDisabled(actions[actionName]),
  ),
)

const listsHandler = listBindings.handler({
  'list.moveUp': actions['list.moveUp'].action,
  'list.moveDown': actions['list.moveDown'].action,
})

defineExpose({
  /** The input, for a session replacement to carry over (`viewCarryOver.ts`). */
  captureInput: () => input.capture(),
})
</script>

<template>
  <div
    ref="cbRoot"
    class="ComponentBrowser"
    data-no-save-shortcut
    :style="{ transform, minWidth }"
    :data-self-argument="input.selfArgument"
    tabindex="-1"
    @focusout="handleDefocus"
    @keydown="handler($event) !== false || listsHandler($event)"
    @pointerdown.stop.prevent
    @pointerup.stop.prevent
    @click.stop.prevent
    @keydown.enter.stop
    @keydown.backspace.stop
    @keydown.delete.stop
    @keydown.arrow-left.stop
    @keydown.arrow-right.stop
  >
    <GraphVisualization
      :show="input.interpretation.mode === 'codeEditing' && isVisualizationVisible"
      class="visualization-preview"
      :nodeSize="inputSize"
      :nodePosition="nodePosition"
      :scale="1"
      :isFullscreen="false"
      :isFullscreenAllowed="false"
      :isResizable="false"
      :isFocused="true"
      :width="null"
      :height="null"
      :dataSource="previewDataSource"
      :typeinfo="previewedSuggestionTypeInfo"
      :currentType="visualizationSelection"
      @update:id="visualizationSelection = $event"
      @update:enabled="isVisualizationVisible = $event"
    />
    <ComponentEditor
      ref="inputElement"
      v-model="input.content"
      :usage="usage"
      :interpretation="input.interpretation"
      :selectedMode="input.selectedMode"
      :modeLocked="input.modeLocked"
      :nodeColor="nodeColor"
      :style="{ '--component-editor-padding': cssComponentEditorPadding }"
      @update:selectedMode="input.setSelectedMode"
    />
    <div class="show-visualization">
      <ActionButton action="component.toggleVisualization" />
    </div>
    <ComponentList
      v-if="input.interpretation.mode === 'componentBrowsing'"
      ref="componentList"
      :filter="input.interpretation.filter"
      :literal="input.interpretation.literal"
      @acceptSuggestion="acceptComponent($event)"
      @update:selectedComponent="selected = $event"
    />
  </div>
</template>

<style scoped>
.ComponentBrowser {
  --radius-default: 20px;
  --background-color: #fff;
  --doc-panel-bottom-clip: 4px;
  width: min-content;
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.show-visualization {
  position: relative;
  display: flex;
  padding: 8px;
  opacity: 30%;
  &:not(:has(> *)) {
    display: none;
  }
}

.ComponentEditor {
  position: relative;
  z-index: 1;
}

.visualization-preview {
  position: absolute;
}
</style>
