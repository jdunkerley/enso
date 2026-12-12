<script setup lang="ts">
import { PAGE_SIZE, type TreeRow } from '@/components/visualizations/JSONVisualization/lazyTree'
import { isNavigable, rowKey } from '@/components/visualizations/JSONVisualization/treeKeys'
import { svgUseHref } from '@/util/icons'
import { computed } from 'vue'

const { row, tabStop = false } = defineProps<{
  row: TreeRow
  /** Whether this row is the tree's one tab stop (the others are reached with the arrow keys). */
  tabStop?: boolean
}>()
const emit = defineEmits<{
  toggle: []
  more: []
  retry: []
  activate: [all: boolean]
  menu: [event: MouseEvent]
  /** The browser's context menu was asked for by a key, with this row focused. */
  menuKey: []
}>()

/** Entries and the "Show more" and error rows take the focus; the others are not tree items. */
const navigable = computed(() => isNavigable(row))
const expandedState = computed(() =>
  row.kind === 'entry' && row.entry.kind !== 'leaf' ? row.expanded : undefined,
)

/** Indentation per level, in pixels. */
const INDENT_PX = 16

const node = computed(() =>
  row.kind === 'root' ? row.node
  : row.kind === 'entry' ? row.entry
  : undefined,
)
const leafText = computed(() =>
  node.value?.kind === 'leaf' ? JSON.stringify(node.value.value) : undefined,
)
const label = computed(() => (node.value?.kind !== 'leaf' ? node.value?.label : undefined))
const leafClass = computed(() => {
  if (node.value?.kind !== 'leaf') return undefined
  const value = node.value.value
  if (value === null) return 'null'
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ?
      typeof value
    : 'other'
})
const title = computed(() => {
  if (row.kind !== 'entry') return leafText.value ?? ''
  const action =
    row.chain != null ?
      'Double-click, or right-click for a menu, to add a component for this entry; Shift+double-click adds one for each entry beside it.'
    : 'No expression reaches this entry, so double-clicking it adds nothing.'
  return leafText.value != null ? `${leafText.value}\n\n${action}` : action
})
/** A double-click creates a node; stop it also selecting a word. Single-click drags still select. */
function preventWordSelection(event: MouseEvent) {
  if (event.detail > 1) event.preventDefault()
}
const moreText = computed(() =>
  row.kind === 'more' ?
    `Show ${Math.min(PAGE_SIZE, row.total - row.shown)} more (of ${row.total.toLocaleString('en-US')})`
  : '',
)
</script>

<template>
  <!-- The row is the tree item (the buttons inside are mouse conveniences, the keys are in
       `treeKeys.ts`); a keyboard-made `contextmenu` event lands on the row itself, not on `.content`. -->
  <div
    class="TreeRow"
    :class="row.kind"
    :style="{ paddingLeft: `${row.depth * INDENT_PX}px` }"
    :data-row-key="navigable ? rowKey(row) : undefined"
    :role="navigable ? 'treeitem' : undefined"
    :tabindex="
      navigable ?
        tabStop ? 0
        : -1
      : undefined
    "
    :aria-level="navigable ? row.depth : undefined"
    :aria-expanded="expandedState"
    @contextmenu.self.prevent.stop="emit('menuKey')"
  >
    <template v-if="row.kind === 'root' || row.kind === 'entry'">
      <button
        v-if="row.kind === 'entry' && row.entry.kind !== 'leaf'"
        class="arrow"
        :class="{ open: row.expanded }"
        :aria-label="row.expanded ? 'Collapse' : 'Expand'"
        tabindex="-1"
        @click.stop="emit('toggle')"
      >
        <svg class="chevron" viewBox="0 0 16 16"><use :href="svgUseHref('chevron_right')" /></svg>
      </button>
      <span v-else class="arrow" />
      <span
        class="content"
        :title="title"
        @mousedown="preventWordSelection"
        @dblclick.stop="emit('activate', $event.shiftKey)"
        @contextmenu.prevent.stop="emit('menu', $event)"
      >
        <!-- Vue drops the whitespace between these spans (it holds a newline), so the text reads
             `key: value` exactly; the Playwright spec matches it. -->
        <span v-if="row.kind === 'entry'" class="key" v-text="String(row.entry.key)" />
        <span v-if="row.kind === 'entry'" class="sep" v-text="': '" />
        <span v-if="leafText != null" class="value" :class="leafClass" v-text="leafText" />
        <span v-else class="label" v-text="label" />
      </span>
    </template>
    <button
      v-else-if="row.kind === 'more'"
      class="more"
      tabindex="-1"
      @click.stop="emit('more')"
      v-text="moreText"
    />
    <span v-else-if="row.kind === 'loading'" class="loading">Loading…</span>
    <span v-else class="error">
      <span class="errorText" :title="row.message" v-text="`couldn't load: ${row.message}`" />
      <button class="retry" tabindex="-1" @click.stop="emit('retry')">Retry</button>
    </span>
  </div>
</template>

<style scoped>
.TreeRow {
  display: flex;
  align-items: center;
  gap: 2px;
  white-space: nowrap;
  overflow: hidden;
  font-family: var(--font-mono);
}

.TreeRow[tabindex] {
  outline: none;
}

.TreeRow[tabindex]:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.arrow {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  background: none;
}

.chevron {
  width: 12px;
  height: 12px;
}

button.arrow {
  cursor: pointer;
}

.arrow.open .chevron {
  transform: rotate(90deg);
}

.content {
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: text;
}

.key {
  color: blue;
}

.value {
  color: darkgreen;
}

.label,
.loading {
  color: #666;
}

.more,
.retry {
  padding: 0;
  border: none;
  background: none;
  color: blue;
  cursor: pointer;
  font: inherit;
}

.error {
  display: flex;
  /* A flex item does not shrink below its content by default, so the text inside could not give way. */
  min-width: 0;
  gap: 8px;
  color: #b00020;
}

/* Whatever the width, the Retry button stays: the text gives way, and the whole of it is the title. */
.errorText {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
