<script setup lang="ts">
/**
 * @file A section of a settings tab, with its heading and entries. It is hidden when none of its
 * entries is visible. A section with an explanation has an (i) beside its heading.
 */
import HelpButton from '$/components/Form/HelpButton.vue'
import HelpText from '$/components/Form/HelpText.vue'
import Heading from '$/components/Text/Heading.vue'
import type { SettingsSectionData } from '$/configurations/settings'
import { useSettingsContext } from '$/providers/settingsContext'
import { useText } from '$/providers/text'
import { computed, useId } from 'vue'
import SettingsFormEntry from './SettingsFormEntry.vue'

const { data } = defineProps<{ data: SettingsSectionData }>()

const context = useSettingsContext()
const { getText } = useText()

const help = computed(() => (data.helpId != null ? getText(data.helpId) : undefined))
const headingId = useId()
const helpId = useId()

const isVisible = computed(() =>
  data.entries.some((entry) => entry.getVisible?.(context.value) ?? true),
)
</script>

<template>
  <div v-if="isVisible" class="flex w-full flex-1 flex-col gap-2.5">
    <div v-if="data.heading !== false" class="flex items-center gap-1.5">
      <Heading :id="headingId" :level="2" weight="bold" class="cursor-default">
        {{ getText(data.nameId) }}
      </Heading>
      <HelpButton v-if="help != null" :text="help" :subject="getText(data.nameId)" />
    </div>
    <HelpText v-if="help != null" :id="helpId" :text="help" :subject="getText(data.nameId)" />
    <div
      class="flex min-h-0 flex-1 flex-col justify-start gap-2"
      :role="help != null ? 'group' : undefined"
      :aria-labelledby="help != null ? headingId : undefined"
      :aria-describedby="help != null ? helpId : undefined"
    >
      <template v-for="(entry, i) in data.entries" :key="i">
        <SettingsFormEntry v-if="entry.type === 'form'" :data="entry" />
        <component
          :is="entry.component"
          v-else-if="entry.getVisible?.(context) ?? true"
          v-bind="entry.props"
        />
      </template>
    </div>
  </div>
</template>
