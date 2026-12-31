<script setup lang="ts">
/**
 * @file The text behind an (i), for `aria-describedby`: a control is described by it even while it
 * is hidden. It shows in place while a search is after it (`helpSearch.ts`).
 */
import { useHelpIsSought } from '$/components/Form/helpSearch'
import { FIELD_STYLES } from '$/components/Form/variants'

const { id, text, subject } = defineProps<{
  id: string
  text: string
  subject: string
}>()

const shown = useHelpIsSought(
  () => text,
  () => subject,
)
</script>

<template>
  <span
    :id="id"
    :class="shown ? FIELD_STYLES().description() : undefined"
    :hidden="!shown"
    data-testid="help-text"
  >
    {{ text }}
  </span>
</template>
