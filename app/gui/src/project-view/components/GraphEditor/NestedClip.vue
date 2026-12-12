<script lang="ts">
/**
 * Applies each of `clips` (CSS `clip-path` values) to its content, one inside the other: what shows
 * is inside all of them. A recursive component, since a template cannot nest a variable number of
 * groups.
 */
export default {}
</script>

<script setup lang="ts">
defineProps<{ clips: readonly string[] }>()
</script>

<template>
  <g v-if="clips.length > 0" :clip-path="clips[0]">
    <NestedClip :clips="clips.slice(1)"><slot /></NestedClip>
  </g>
  <slot v-else />
</template>
