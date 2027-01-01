<script setup lang="ts">
import type { ToValue } from '$/utils/reactivity'
import type { NodeCreationOptions } from '@/components/GraphEditor/nodeCreation'
import LoadingVisualization from '@/components/visualizations/LoadingVisualization.vue'
import type { ToolbarItem } from '@/components/visualizations/toolbar'
import { initializeActions } from '@/providers/action'
import { provideVisualizationConfig } from '@/providers/visualizationConfig'
import { Ast } from '@/util/ast'
import type { Vec2 } from '@/util/data/vec2'
import { ProjectPath } from '@/util/projectPath'
import { useHost } from 'vue'

export interface VisualizationHostParams {
  visualization?: string | object
  data?: any
  size: Vec2
  nodeType?: ProjectPath | undefined
  preprocessorArguments?: readonly string[]
  overflow?: boolean
  toolbarOverflow?: boolean
  canExecuteExpression?: boolean
  getSetting?: (name: string) => unknown
  setSetting?: (name: string, value: unknown) => void
  executeExpression: (
    expressionFunction: (nodeIdentifier: string) => Ast.Owned<Ast.Expression>,
    timeoutMs?: number | null,
  ) => any
}

// A single prop `params` is important to mitigate a bug in Vue that causes
// inconsistent state when multiple props are present on the custom elements component.
// TODO[ib]: Add a link to the issue.
const props = defineProps<{
  params: VisualizationHostParams
}>()

const emit = defineEmits<{
  updatePreprocessor: [
    visualizationModule: string,
    expression: string,
    ...positionalArgumentsExpressions: string[],
  ]
  updateToolbar: [items: ToValue<Readonly<ToolbarItem[]>>]
  updateToolbarOverlay: [enable: boolean]
  createNodes: [nodes: NodeCreationOptions[]]
}>()

// =========================
// === Visualization API ===
// =========================

provideVisualizationConfig({
  get size() {
    return props.params.size
  },
  get nodeType() {
    return props.params.nodeType
  },
  get preprocessorArguments() {
    return props.params.preprocessorArguments ?? []
  },
  get canExecuteExpression() {
    return props.params.canExecuteExpression ?? true
  },
  getSetting: (name: string) => props.params.getSetting?.(name),
  setSetting: (name: string, value: unknown) => props.params.setSetting?.(name, value),
  setPreprocessor: (
    visualizationModule: string,
    expression: string,
    ...positionalArgumentsExpressions: string[]
  ) =>
    emit('updatePreprocessor', visualizationModule, expression, ...positionalArgumentsExpressions),
  setToolbar: (items) => emit('updateToolbar', items),
  setToolbarOverlay: (overlay) => emit('updateToolbarOverlay', overlay),
  createNodes: (...nodes) => emit('createNodes', nodes),
  executeExpression: (
    expressionFunction: (nodeIdentifier: string) => Ast.Owned<Ast.Expression>,
    timeoutMs?: number | null,
  ) => props.params.executeExpression(expressionFunction, timeoutMs),
})

initializeActions()

/**
 * The custom element this runs in. An element that is removed from the page unmounts its app only
 * a tick later, and a render queued before then would mount the visualization it is about to be
 * given inside the removed element: its `setup` would run, and the listeners still on the removed
 * element would act on what it requests, a second time. See the `key` in `GraphVisualization`.
 */
const host = useHost()
</script>

<template>
  <Suspense v-if="host?.isConnected !== false">
    <template #fallback><LoadingVisualization /></template>
    <component
      :is="props.params.visualization"
      v-if="props.params.visualization && props.params.data"
      :data="props.params.data"
    />
    <LoadingVisualization v-else />
  </Suspense>
</template>

<style>
:host {
  display: block;
  width: 100%;
  height: 100%;
}

:host([hidden]) {
  display: none;
}

/* Base style for visualizations. `--font-sans`/`--font-mono` are deliberately not redeclared:
   custom properties inherit into this shadow root from the host element's ancestors, so the
   values on `:root` in `assets/base.css` apply. */
:host {
  --color-text: rgba(0, 0, 0, 0.9);
  color: var(--color-text);
  font-family: var(--font-sans);
  font-weight: 500;
  font-size: 11.5px;
  line-height: 20px;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  pointer-events: all;
  cursor: default;
}

*,
*::before,
*::after {
  box-sizing: border-box;
  margin: 0;
}

/* Scrollbar style definitions for textual visualizations which need support for scrolling.
 *
 * The 11px width/height (depending on scrollbar orientation)
 * is set so that it resembles macOS default scrollbar.
 */

.scrollable {
  scrollbar-color: rgba(190 190 190 / 50%) transparent;
  &::-webkit-scrollbar {
    -webkit-appearance: none;
  }
  &::-webkit-scrollbar-track {
    -webkit-box-shadow: none;
  }
  &::-webkit-scrollbar:vertical {
    width: 11px;
  }
  &::-webkit-scrollbar:horizontal {
    height: 11px;
  }
  &::-webkit-scrollbar-thumb {
    border-radius: 8px;
    border: 1px solid rgba(220, 220, 220, 0.5);
    background-color: rgba(190, 190, 190, 0.5);
  }
  &::-webkit-scrollbar-corner {
    background: rgba(0, 0, 0, 0);
  }
  &::-webkit-scrollbar-button {
    height: 8px;
    width: 8px;
  }
}

.draggable {
  cursor: grab;
}

.clickable {
  cursor: pointer;
}
</style>
