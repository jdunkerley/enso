<script setup lang="ts">
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { proxyRefs } from '$/utils/reactivity'
import { visualizationBindings } from '@/bindings'
import type { RawDataSource } from '@/components/GraphEditor/GraphVisualization/visualizationData'
import { useVisualizationData } from '@/components/GraphEditor/GraphVisualization/visualizationData'
import {
  handleResize,
  visualizationSize,
  type VisualizationResize,
} from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import VisualizationToolbar from '@/components/GraphEditor/GraphVisualization/VisualizationToolbar.vue'
import type { NodeCreationOptions } from '@/components/GraphEditor/nodeCreation'
import { useResizeHandles } from '@/components/resizeHandles'
import ResizeHandles from '@/components/ResizeHandles.vue'
import SvgIcon from '@/components/SvgIcon.vue'
import LoadingSpinner from '@/components/shared/LoadingSpinner.vue'
import WithFullscreenMode from '@/components/WithFullscreenMode.vue'
import { focusIsIn, useEvent, useResizeObserver } from '@/composables/events'
import { registerVisualization } from '@/mcp/visualizationRegistry'
import { registerHandlers } from '@/providers/action'
import type { VisualizationDataSource } from '@/stores/visualization'
import { hostKeyFor } from '@/stores/visualization/moduleStyles'
import type { Opt } from '@/util/data/opt'
import { Vec2 } from '@/util/data/vec2'
import { computed, nextTick, ref, toRef, watch } from 'vue'
import { visIdentifierEquals, type VisualizationIdentifier } from 'ydoc-shared/yjsModel'

const props = defineProps<{
  show: boolean
  currentType?: Opt<VisualizationIdentifier>
  isFullscreenAllowed: boolean
  isResizable: boolean
  isPreview?: boolean
  nodePosition: Vec2
  nodeSize: Vec2
  /**
   * Where the panel starts, from the node's top, when it does not start at the node's bottom: under
   * the node's open function frame.
   */
  panelTop?: number | undefined
  /**
   * The width of the node's open function frame, when the panel is attached under it as the bottom
   * part of the same box: the panel takes it (the frame is at least as wide as the visualization
   * needs), and its outline continues the frame's. Its right edge is the frame's continued: its
   * right handle sets the frame's width (`resizeFrameWidth`), and the saved width is left as it is;
   * its bottom handle sets its height; it has no left handle (the frame's left edge is the host's).
   */
  attachedWidth?: number | undefined
  width: Opt<number>
  height: Opt<number>
  scale: number
  isFocused: boolean
  typeinfo?: TypeInfo | undefined
  dataSource: VisualizationDataSource | RawDataSource | undefined
}>()
// # Effective sizes:
//
// The visualization has two types of dimensions:
// - The `width`/`height` props are the configured dimensions. They are only set by user action, and they are persisted.
// - The `effectiveWidth`/`effectiveHeight` values report the dimensions at which the visualization is rendered. They
//   may differ from the configured dimensions, e.g., if the node's widget-based size has become larger than the
//   configured size.
const emit = defineEmits<{
  'update:effectiveWidth': [width: number]
  'update:effectiveHeight': [height: number]
  'update:id': [id: VisualizationIdentifier]
  'update:enabled': [visible: boolean]
  /** A step of a handle drag. The left handle changes the width and the position together. */
  resize: [change: VisualizationResize]
  /**
   * Attached under a frame, whether the right handle (or the corner) is being dragged, and its width
   * at each step: the frame's (see `attachedWidth`).
   */
  'update:resizingFrameWidth': [resizing: boolean]
  resizeFrameWidth: [width: number]
  'update:hovered': [hovered: boolean]
  'update:resizing': [resizing: boolean]
  createNodes: [options: NodeCreationOptions[]]
}>()

// ===================================
// === Visualization-Specific Data ===
// ===================================

const {
  effectiveVisualization,
  effectiveVisualizationData,
  status,
  isVisualizationShown,
  refreshing,
  fromBeforeStop,
  finishedRuns,
  preprocessorArguments,
  updatePreprocessor,
  allVisualizations,
  currentVisualization,
  setToolbarDefinition,
  visualizationDefinedToolbar,
  toolbarOverlay,
  canExecuteExpression,
  executeExpression,
} = useVisualizationData({
  selectedVis: toRef(props, 'currentType'),
  dataSource: toRef(props, 'dataSource'),
  typeinfo: toRef(props, 'typeinfo'),
  shown: toRef(props, 'show'),
})

// ===========
// === DOM ===
// ===========

/** Includes content and toolbars. */
const panelElement = ref<HTMLElement>()

/** Contains only the visualization itself. */
const contentElement = ref<HTMLElement>()
const contentElementSize = useResizeObserver(contentElement)

// === Events ===

const isFullscreen = ref(false)

// === MCP ===

const currentProject = useCurrentProject()
// A node's visualization can be found by the MCP `get_visualization` tool while it is shown.
// A Ctrl-hover preview and the Component Browser's preview are not registered.
watch(
  () =>
    (
      props.show &&
      !props.isPreview &&
      props.dataSource?.type === 'node' &&
      !props.dataSource.preview
    ) ?
      props.dataSource.nodeId
    : undefined,
  (nodeId, _previous, onCleanup) => {
    if (nodeId == null) return
    onCleanup(
      registerVisualization(currentProject.id.value, nodeId, {
        panel: () => panelElement.value,
        status: () => status.value,
        name: () => currentVisualization.value.name,
        data: () => effectiveVisualizationData.value,
        fromBeforeStop: () => fromBeforeStop.value,
        fullscreen: () => isFullscreen.value,
      }),
    )
  },
  { immediate: true },
)

const actionHandlers = registerHandlers({
  'visualization.exitFullscreen': {
    action: () => (isFullscreen.value = false),
  },
  'component.toggleVisualization': {
    available: () => !isFullscreen.value,
    action: () => emit('update:enabled', false),
  },
  'visualization.nextType': {
    action: () => {
      const currentIndex = allVisualizations.value.findIndex((type) =>
        visIdentifierEquals(type, currentVisualization.value),
      )
      const nextIndex = (currentIndex + 1) % allVisualizations.value.length
      emit('update:id', allVisualizations.value[nextIndex]!)
    },
  },
})

const keydownHandler = visualizationBindings.handler({
  'visualization.nextType': () => {
    if (props.isFocused || focusIsIn(panelElement.value)) {
      actionHandlers['visualization.nextType'].action()
    } else {
      return false
    }
  },
  'panel.fullscreen': () => {
    if (props.isFocused || focusIsIn(panelElement.value)) {
      isFullscreen.value = !isFullscreen.value
    } else {
      return false
    }
  },
  'visualization.exitFullscreen': () => {
    if (isFullscreen.value) {
      actionHandlers['visualization.exitFullscreen'].action()
    } else {
      return false
    }
  },
})

// TODO[ao]: we use `globalEventRegistryPre` to make sure it takes precedence before GraphEditor handlers
//  (deselectAllNodes in particular). But this is quick workaround, the proper solution
//  should be soon delivered as part of https://github.com/enso-org/enso/issues/13695
const { globalEventRegistryPre } = useGlobalEventRegistry()
useEvent(globalEventRegistryPre, 'keydown', keydownHandler)

// =============================
// === Sizing and Fullscreen ===
// =============================

const vizSize = computed<Vec2>(() => visualizationSize(props.width, props.height, props.nodeSize.x))
const vizWidth = computed<number>(() => vizSize.value.x)
const vizHeight = computed<number>(() => vizSize.value.y)

// Attached under an open function frame, the panel is drawn at the frame's width: that is the
// width reported, while resizing still works from the visualization's own size.
watch(
  () => props.attachedWidth ?? vizWidth.value,
  (width) => emit('update:effectiveWidth', width),
  { immediate: true },
)
watch(vizHeight, (height) => emit('update:effectiveHeight', height), { immediate: true })

const attached = computed(() => props.attachedWidth != null)
const resizeHandles = useResizeHandles({
  // Attached, the drag starts from the width drawn: the frame's.
  size: () =>
    props.attachedWidth != null ? new Vec2(props.attachedWidth, vizHeight.value) : vizSize.value,
  position: toRef(props, 'nodePosition'),
  scale: toRef(props, 'scale'),
})
resizeHandles.onBoundsChange((bounds, sides) => {
  if (!attached.value) {
    emit('resize', handleResize(bounds, sides, props.nodeSize.x))
    return
  }
  if (sides.bottom) emit('resize', handleResize(bounds, { bottom: true }, props.nodeSize.x))
  if (sides.right) emit('resizeFrameWidth', bounds.width)
})

const handlesShown = computed(() => props.show && !props.isPreview && props.isResizable)
const handlesResizing = ref(false)
const frameWidthResizing = ref(false)
resizeHandles.onResizingChange((resizing) => {
  handlesResizing.value = !!resizing.top || !!resizing.bottom || !!resizing.left || !!resizing.right
  frameWidthResizing.value = attached.value && !!resizing.right
})
// Handles removed mid-drag report its end as they unmount, but that report may not arrive: a drag
// cannot outlive its handles either way.
watch(handlesShown, (shown) => {
  if (!shown) {
    handlesResizing.value = false
    frameWidthResizing.value = false
  }
})

// Only a handle drag counts: the graph makes room for a visualization that opens when its
// metadata is written, not when it is drawn.
watch(handlesResizing, (resizing) => emit('update:resizing', resizing))
watch(frameWidthResizing, (resizing) => emit('update:resizingFrameWidth', resizing))
const style = computed(() => {
  // Under a frame, the element starts at the panel: it does not cover the frame above it.
  if (props.panelTop != null) {
    return {
      top: `${props.panelTop}px`,
      width: `${props.attachedWidth ?? vizSize.value.x}px`,
      height: `${vizSize.value.y}px`,
    }
  }
  return {
    'padding-top': `${props.nodeSize.y}px`,
    width: `${vizSize.value.x}px`,
    height: `${vizSize.value.y + props.nodeSize.y}px`,
  }
})

const fullscreenAnimating = ref(false)

watch(
  () => isFullscreen,
  (f) => f && nextTick(() => panelElement.value?.focus()),
)

const nodeType = computed(() => props.typeinfo?.primaryType ?? undefined)
/**
 * The visualization's custom element is made anew for each visualization component: the CSS of a
 * component stays in the shadow root it was mounted in, so a reused element would keep the rules of
 * a visualization it no longer shows (or of the version before a recompile). The loading and error
 * views come and go and are not a reason to start over, so the key is that of the last visualization
 * shown.
 */
const hostKey = computed<number | undefined>((previous) =>
  hostKeyFor(isVisualizationShown.value, effectiveVisualization.value, previous),
)
// Use proxy object instead of computed to keep granular reactive updates across the `params` prop fields.
const visParams: VisualizationHostParams = proxyRefs({
  visualization: effectiveVisualization,
  data: effectiveVisualizationData,
  size: contentElementSize,
  nodeType,
  preprocessorArguments,
  canExecuteExpression,
  executeExpression,
  finishedRuns,
})
</script>

<script lang="ts">
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import VisualizationHost, {
  type VisualizationHostParams,
} from '@/components/visualizations/VisualizationHost.vue'
import { useGlobalEventRegistry } from '@/providers/globalEventRegistry'
import { defineCustomElement } from 'vue'

// ==========================
// === Visualization Host ===
// ==========================

let definitionNumber = 0
// (Vitest has `hot` without `data`.)
if (import.meta.hot?.data) {
  import.meta.hot.data.graphVizDefinitionNumber =
    (import.meta.hot.data.graphVizDefinitionNumber ?? 0) + 1
  definitionNumber = import.meta.hot.data.graphVizDefinitionNumber
}
const ensoVisualizationHost = `enso-visualization-host-${definitionNumber}`
customElements.define(ensoVisualizationHost, defineCustomElement(VisualizationHost))
</script>

<template>
  <div
    v-if="props.show"
    class="GraphVisualization"
    :style="style"
    :class="{ isFocused, attached }"
    :data-attached="attached || undefined"
    @pointerenter="emit('update:hovered', true)"
    @pointerleave="emit('update:hovered', false)"
  >
    <WithFullscreenMode
      v-model="isFullscreen"
      :enabled="isFullscreenAllowed"
      @update:animating="fullscreenAnimating = $event"
    >
      <div
        ref="panelElement"
        class="VisualizationPanel"
        :class="{
          nonInteractive: isPreview,
        }"
        tabindex="-1"
      >
        <VisualizationToolbar
          :currentVis="currentVisualization"
          :showControls="!isPreview"
          :isFocused="isFocused"
          :allVisualizations="allVisualizations"
          :visualizationDefinedToolbar="visualizationDefinedToolbar"
          :typeinfo="typeinfo"
          :class="{ overlay: toolbarOverlay }"
          @update:currentVis="emit('update:id', $event)"
        />
        <div
          ref="contentElement"
          class="VisualizationHostContainer content scrollable"
          :class="{ fromBeforeStop }"
          :aria-busy="refreshing || undefined"
        >
          <component
            :is="ensoVisualizationHost"
            :key="hostKey"
            :params="visParams"
            @updatePreprocessor="
              updatePreprocessor($event.detail[0], $event.detail[1], ...$event.detail.slice(2))
            "
            @updateToolbar="setToolbarDefinition($event.detail[0])"
            @updateToolbarOverlay="toolbarOverlay = $event.detail[0]"
            @createNodes="emit('createNodes', $event.detail[0])"
          />
          <!-- Over the data shown until the data asked for comes. -->
          <div v-if="refreshing" class="refreshing" data-testid="visualization-refreshing">
            <LoadingSpinner phase="loading-medium" />
          </div>
        </div>
        <div v-if="fromBeforeStop" class="beforeStopLine" data-testid="visualization-before-stop">
          <SvgIcon name="workflow_stop" />
          From before the Stop
        </div>
      </div>
    </WithFullscreenMode>
    <ResizeHandles
      v-if="handlesShown"
      :key="String(attached)"
      :left="!attached"
      right
      bottom
      v-on="resizeHandles.events"
    />
  </div>
</template>

<style scoped>
.GraphVisualization {
  --resize-handle-inside: var(--visualization-resize-handle-inside);
  --resize-handle-outside: var(--visualization-resize-handle-outside);
  --resize-handle-radius: var(--radius-default);
  position: absolute;
  border-radius: var(--radius-default);
  opacity: 0.9;
  overflow: hidden;
  transition: opacity 0.2s;
  &.isFocused {
    opacity: 1;
  }
}

/* Attached under an open function frame: the bottom part of the frame's box. The frame's outline
   runs on around it (the frame's bottom border is the line between them), and its bottom corners
   are the frame's. */
.GraphVisualization.attached {
  box-sizing: border-box;
  border: 2px solid color-mix(in oklab, var(--node-group-color) 55%, transparent);
  border-top: none;
  border-radius: 0 0 var(--node-border-radius) var(--node-border-radius);
}

.VisualizationPanel {
  --permanent-toolbar-width: 240px;
  color: var(--color-text);
  cursor: default;
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--color-visualization-bg);
}

.content {
  overflow: auto;
  contain: strict;
  isolation: isolate;
  border-radius: 0 0 var(--radius-default) var(--radius-default);
  height: 100%;
  overscroll-behavior: contain;
}

.nonInteractive {
  pointer-events: none;
}

/* Data from before a Stop: still scrolled and selected in, but seen to be old. */
.content.fromBeforeStop {
  opacity: 0.5;
}

.beforeStopLine {
  display: flex;
  flex: none;
  gap: 6px;
  place-content: center;
  place-items: center;
  height: 20px;
  font-size: 11px;
  color: white;
  background: var(--color-stopped);
  border-radius: 0 0 var(--radius-default) var(--radius-default);
}

/* Where the loading view has its spinner. Late, so that a quick answer does not make it flash. */
.refreshing {
  position: absolute;
  inset: 0;
  display: flex;
  place-content: center;
  place-items: center;
  pointer-events: none;
  animation: refreshing-appears 0.2s 0.3s both;
}

@keyframes refreshing-appears {
  from {
    opacity: 0;
  }
}

.overlay {
  position: absolute;
  z-index: 1;
}
</style>
