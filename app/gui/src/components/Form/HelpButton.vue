<script setup lang="ts">
/** @file The (i) beside a setting or heading, which opens its explanation. */
import ContextualHelp from '$/components/ContextualHelp/ContextualHelp.vue'
import Text from '$/components/Text/Text.vue'
import { useText } from '$/providers/text'

defineProps<{
  text: string
  /** What the text explains, for the button's name. */
  subject: string
}>()

const { getText } = useText()
</script>

<template>
  <ContextualHelp
    variant="info"
    placement="bottom-start"
    :label="getText('aboutSetting', subject)"
    class="shrink-0 opacity-60 focus-within:opacity-100 hover:opacity-100"
  >
    <Text elementType="p">{{ text }}</Text>
  </ContextualHelp>
</template>
