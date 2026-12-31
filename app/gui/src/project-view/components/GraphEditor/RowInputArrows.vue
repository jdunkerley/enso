<script setup lang="ts">
/**
 * @file The ends of the edges into an open node's rows: in the node's left margin, a short line and
 * an arrow pointing at each connected row. The edge itself ends at the node's border (it is drawn
 * behind the nodes). A press on the arrow is a press on the end of the edge drawn over the others.
 */
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import type { NodeId } from '$/providers/openedProjects/graph'
import type { RowEnd } from '$/providers/openedProjects/graph/graph'
import { EDGE_ARROW_PATH } from '@/components/GraphEditor/GraphEdges.vue'

const { nodeId } = defineProps<{ nodeId: NodeId }>()
const graph = useGraphStore()

function press({ edge }: RowEnd, event: PointerEvent) {
  if (edge) graph.disconnectTarget(edge, event)
}
</script>

<template>
  <template v-for="end in graph.rowEnds(nodeId)" :key="end.row.id">
    <svg
      v-if="end.row.entryY != null"
      class="RowInputArrow"
      :class="{ clickable: end.edge }"
      data-testid="row-input-arrow"
      viewBox="0 0 28 14"
      aria-hidden="true"
      :style="{ top: `${end.row.entryY}px` }"
      @pointerdown.stop="press(end, $event)"
    >
      <path class="line" d="M 0 7 h 16" />
      <path class="head" :d="EDGE_ARROW_PATH" transform="translate(15 13) rotate(-90)" />
    </svg>
  </template>
</template>

<style scoped>
.RowInputArrow {
  position: absolute;
  left: 0;
  width: 28px;
  height: 14px;
  transform: translateY(-50%);
  z-index: var(--z-index-component);
  color: var(--color-node-text);
  /* The whole box takes a press, not only what is painted. */
  pointer-events: all;
}

/* An edge being dragged is dropped on what is under the arrow. */
.GraphEditor.draggingEdge .RowInputArrow {
  pointer-events: none;
}

.line {
  fill: none;
  stroke: currentColor;
  stroke-width: 4;
}

.head {
  fill: currentColor;
}
</style>
