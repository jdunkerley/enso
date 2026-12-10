<script setup lang="ts">
import { useGraphStore } from '$/components/WithCurrentProject.vue'
import GraphFrame from '@/components/GraphEditor/GraphFrame.vue'
import { injectGraphNavigator } from '@/providers/graphNavigator'
import { computed } from 'vue'

/** The layer of open function frames, under the edges and the nodes. */
const graph = useGraphStore()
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
  z-index: -2;
  pointer-events: none;
}
</style>
