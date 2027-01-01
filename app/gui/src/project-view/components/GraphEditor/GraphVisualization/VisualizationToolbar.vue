<script setup lang="ts">
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import ActionButton from '@/components/ActionButton.vue'
import ComponentTypeLabel from '@/components/ComponentBrowser/ComponentTypeLabel.vue'
import { itemsThatFit } from '@/components/GraphEditor/GraphVisualization/toolbarFit'
import ToolbarOverflowMenu from '@/components/GraphEditor/GraphVisualization/ToolbarOverflowMenu.vue'
import { useVisualizationSelector } from '@/components/GraphEditor/GraphVisualization/visualizationSelector'
import SelectionDropdown from '@/components/SelectionDropdown.vue'
import SelectionDropdownText from '@/components/SelectionDropdownText.vue'
import SvgButton from '@/components/SvgButton.vue'
import type { ToolbarItem } from '@/components/visualizations/toolbar'
import {
  isActionButton,
  isSelectionMenu,
  isTextSelectionMenu,
  isToggleButton,
} from '@/components/visualizations/toolbar'
import TooltipTrigger from '@/components/TooltipTrigger.vue'
import { useResizeObserver } from '@/composables/events'
import { qnLastSegment } from '@/util/qualifiedName'
import { useResizeObserver as useElementsResizeObserver } from '@vueuse/core'
import { computed, ref, toRef, toValue, useTemplateRef, watch } from 'vue'
import type { VisualizationIdentifier } from 'ydoc-shared/yjsModel'

const currentVis = defineModel<VisualizationIdentifier>('currentVis', { required: true })

const UNKNOWN_TYPE = 'Unknown'
// The layout of `.VisualizationToolbar` and of `.toolbarSection`, in pixels.
const SECTION_GAP = 4
const SECTION_PADDING = 8
const ITEM_GAP = 12
const MORE_BUTTON_WIDTH = 16

const props = defineProps<{
  showControls: boolean
  isFocused: boolean
  allVisualizations: ReadonlyArray<VisualizationIdentifier>
  visualizationDefinedToolbar: ReadonlyArray<Readonly<ToolbarItem>> | undefined
  typeinfo: TypeInfo | undefined
}>()

const visualizationSelector = useVisualizationSelector({
  selectedType: currentVis,
  types: toRef(props, 'allVisualizations'),
})

// A clipped type name is hidden rather than cut short, and shown on hover instead. It stays in the
// layout while hidden, so the sizes compared here do not depend on the outcome.
const areaSize = useResizeObserver(useTemplateRef('typeArea'))
const holderSize = useResizeObserver(useTemplateRef('typeHolder'))
const typeClipped = computed(() => holderSize.value.x > areaSize.value.x + 0.5)

// The items of the visualization's own toolbar that the row has no room for go into a menu. They
// stay rendered, out of the layout, so that the widths measured here do not depend on the outcome.
const bar = useTemplateRef('bar')
const fixedSections = [useTemplateRef('hideSection'), useTemplateRef('selectorSection')]
const itemElements = useTemplateRef<HTMLElement[]>('items')
const shownCount = ref(Infinity)

function measure() {
  if (bar.value == null) return
  const taken = fixedSections.reduce(
    (width, section) => width + (section.value?.offsetWidth ?? 0) + SECTION_GAP,
    2 * SECTION_PADDING,
  )
  // In the order of the items, which the array of a `v-for` ref need not keep.
  const elements = [...(itemElements.value ?? [])].sort(
    (a, b) => Number(a.dataset.index) - Number(b.dataset.index),
  )
  shownCount.value = itemsThatFit(
    elements.map((element) => element.offsetWidth),
    bar.value.clientWidth - taken,
    { gap: ITEM_GAP, more: MORE_BUTTON_WIDTH },
  )
}

useElementsResizeObserver(
  computed(() => [
    bar.value,
    ...fixedSections.map((section) => section.value),
    ...(itemElements.value ?? []),
  ]),
  measure,
)
watch(() => props.visualizationDefinedToolbar?.length, measure, { flush: 'post' })

const overflowing = computed(() => props.visualizationDefinedToolbar?.slice(shownCount.value) ?? [])

const typeNames = computed(() => {
  const info = props.typeinfo
  if (info == null) return UNKNOWN_TYPE
  return [...info.visibleTypes, ...info.hiddenTypes]
    .flatMap((type) => (type.path ? qnLastSegment(type.path) : []))
    .join(', ')
})
</script>

<template>
  <div ref="bar" class="VisualizationToolbar">
    <template v-if="showControls">
      <div ref="hideSection" class="toolbarSection">
        <ActionButton action="component.toggleVisualization" />
      </div>
      <div ref="selectorSection" class="toolbarSection">
        <ActionButton action="panel.fullscreen" />
        <SelectionDropdown v-bind="visualizationSelector" :alwaysShowArrow="isFocused" />
      </div>
      <div v-if="visualizationDefinedToolbar" class="visualization-defined-toolbars toolbarSection">
        <div
          v-for="(item, index) in visualizationDefinedToolbar"
          :key="index"
          ref="items"
          class="toolbarItem"
          :class="{ overflowed: index >= shownCount }"
          :data-index="index"
        >
          <SvgButton
            v-if="isActionButton(item)"
            :modelValue="undefined"
            :name="item.icon"
            :title="item.title"
            :disabled="item.disabled != null ? toValue(item.disabled) : false"
            :data-testid="item.dataTestid"
            @activate="item.onClick"
          />
          <SvgButton
            v-else-if="isToggleButton(item)"
            v-model="item.toggle.value"
            :name="item.icon"
            :title="item.title"
            :disabled="item.disabled != null ? toValue(item.disabled) : false"
            :data-testid="item.dataTestid"
          />
          <SelectionDropdown
            v-else-if="isSelectionMenu(item)"
            v-model="item.selected.value"
            :options="item.options"
            :title="item.title"
            :alwaysShowArrow="isFocused"
          />
          <SelectionDropdownText
            v-else-if="isTextSelectionMenu(item)"
            v-model="item.selectedTextOption.value"
            :options="item.options"
            :title="item.title"
            :heading="item.heading"
            :alwaysShowArrow="isFocused"
          />
          <div v-else>?</div>
        </div>
        <ToolbarOverflowMenu v-if="overflowing.length" :items="overflowing" />
      </div>
    </template>
    <TooltipTrigger :enabled="typeClipped">
      <template #default="triggerProps">
        <div
          ref="typeArea"
          v-bind="triggerProps"
          class="after-toolbars node-type"
          data-testid="visualisationNodeType"
        >
          <div ref="typeHolder" class="typeHolder" :class="{ clipped: typeClipped }">
            <ComponentTypeLabel
              :unknownLabel="UNKNOWN_TYPE"
              :typeInfo="props.typeinfo"
              testId="visualizationNodeTypeLabel"
            />
          </div>
        </div>
      </template>
      <template #tooltip>
        <span v-text="typeNames" />
      </template>
    </TooltipTrigger>
  </div>
</template>

<style scoped>
.VisualizationToolbar {
  flex: 0;
  transition-duration: 100ms;
  transition-property: padding-left;
  width: 100%;
  user-select: none;
  margin-top: 4px;
  display: flex;
  gap: 4px;
}

.after-toolbars {
  margin-left: auto;
  margin-right: 8px;
  min-width: 24px;
  overflow: hidden;
  display: flex;
  align-items: center;
}

.typeHolder {
  flex-shrink: 0;
  white-space: nowrap;

  &.clipped {
    visibility: hidden;
  }
}

.node-type {
  font-weight: bold;
}

.toolbarItem {
  display: flex;
  align-items: center;

  &.overflowed {
    position: absolute;
    top: 0;
    left: 0;
    width: max-content;
    visibility: hidden;
  }
}

.toolbarSection {
  position: relative;
  display: flex;
  gap: 12px;
  padding: 8px;
  border-radius: var(--radius-full);
  background: var(--color-app-bg);
  backdrop-filter: var(--blur-app-bg);
  &:not(:has(> *)) {
    display: none;
  }
}
</style>
