<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import GraphFrame from '@/components/GraphEditor/GraphFrame.vue'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import type { AstId } from '@/util/ast/abstract'
import type { Vec2 } from '@/util/data/vec2'
import { computed } from 'vue'

/**
 * The layer of open function frames: above the edges, as the content of a node is, so an edge
 * crossing the frame never hides the stepper or a chip (the frame's tint is faint enough to see
 * the edge through it), and under the nodes.
 */
const graph = useGraphStore()
const emit = defineEmits<{
  /** A parameter's "add component" button was clicked (see `GraphFrame`). */
  createNodeFromParameter: [source: AstId, position: Vec2]
}>()
const navigator = injectGraphNavigator()

const layerStyle = computed(() => ({
  transform: navigator.transform,
  willChange: navigator.transformChanging ? 'transform' : 'initial',
}))
</script>

<template>
  <div class="GraphFrames" :style="layerStyle">
    <GraphFrame
      v-for="openFrame in graph.openFrames.values()"
      :key="openFrame.hostId"
      :openFrame="openFrame"
      @createNodeFromParameter="
        (source, position) => emit('createNodeFromParameter', source, position)
      "
    />
  </div>
</template>

<style scoped>
.GraphFrames {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  z-index: 0;
  pointer-events: none;
}
</style>
