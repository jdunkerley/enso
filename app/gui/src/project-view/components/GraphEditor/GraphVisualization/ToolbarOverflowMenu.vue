<script setup lang="ts">
/** @file The menu of the toolbar items that the row has no room for. */
import DropdownMenu from '$/components/Menu/DropdownMenu.vue'
import { MENU_ITEM_STYLES, MENU_STYLES } from '$/components/Menu/variants'
import { portalTarget } from '$/components/portal'
import SvgIcon from '@/components/SvgIcon.vue'
import type {
  SelectionMenu,
  TextSelectionMenu,
  ToolbarItem,
} from '@/components/visualizations/toolbar'
import {
  isActionButton,
  isSelectionMenu,
  isTextSelectionMenu,
  isToggleButton,
} from '@/components/visualizations/toolbar'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from 'reka-ui'
import { ref, toValue } from 'vue'

const LABEL = 'More visualization tools'

defineProps<{ items: readonly Readonly<ToolbarItem>[] }>()

const open = ref(false)
const styles = MENU_ITEM_STYLES()
const menuClass = MENU_STYLES()
const checkedClass = 'data-[state=checked]:bg-primary/10'

const disabled = (item: object) => 'disabled' in item && toValue(item.disabled) === true

/** The options of a picker, as its menu in the row lists them. */
function options(item: Readonly<SelectionMenu | TextSelectionMenu>) {
  return Object.entries(item.options).filter(
    ([, option]) => !('hidden' in option && toValue(option.hidden)),
  )
}

const selectedKey = (item: Readonly<SelectionMenu | TextSelectionMenu>) =>
  'selectedTextOption' in item ? item.selectedTextOption.value : item.selected.value

function select(item: Readonly<SelectionMenu | TextSelectionMenu>, key: string) {
  const model = 'selectedTextOption' in item ? item.selectedTextOption : item.selected
  model.value = key
}

/** The text of a picker's row: as its button reads, or its title where that is only an icon. */
const pickerLabel = (item: Readonly<SelectionMenu | TextSelectionMenu>) =>
  isTextSelectionMenu(item) ?
    `${item.heading}${item.options[item.selectedTextOption.value]?.label ?? ''}`
  : (item.title ?? '')
</script>

<template>
  <DropdownMenu v-model:open="open" placement="bottom-end">
    <template #trigger>
      <!-- A click reaching the document would drop a visualization's selection. -->
      <button
        type="button"
        class="moreButton clickable"
        :aria-label="LABEL"
        :title="LABEL"
        @click.stop
        @keydown.enter.stop
      >
        <SvgIcon name="menu_dots" />
      </button>
    </template>
    <div class="flex flex-col" @click.stop>
      <template v-for="(item, index) in items" :key="index">
        <DropdownMenuItem
          v-if="isActionButton(item)"
          :class="styles.base()"
          :disabled="disabled(item)"
          :data-testid="item.dataTestid"
          @select="item.onClick()"
        >
          <div :class="styles.row()">
            <SvgIcon v-if="item.icon" :name="item.icon" :class="styles.icon()" />
            <span :class="styles.title()">{{ item.title }}</span>
          </div>
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem
          v-else-if="isToggleButton(item)"
          :class="[styles.base(), checkedClass]"
          :disabled="disabled(item)"
          :modelValue="item.toggle.value"
          :data-testid="item.dataTestid"
          @update:modelValue="item.toggle.value = $event === true"
        >
          <div :class="styles.row()">
            <SvgIcon v-if="item.icon" :name="item.icon" :class="styles.icon()" />
            <span :class="styles.title()">{{ item.title }}</span>
            <SvgIcon v-if="item.toggle.value" name="check" :class="styles.icon()" />
          </div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuSub v-else-if="isSelectionMenu(item) || isTextSelectionMenu(item)">
          <DropdownMenuSubTrigger :class="styles.base()" :aria-label="pickerLabel(item)">
            <div :class="styles.row()">
              <SvgIcon
                v-if="isSelectionMenu(item) && item.options[item.selected.value]"
                :name="item.options[item.selected.value]!.icon!"
                :class="styles.icon()"
              />
              <span :class="styles.title()">{{ pickerLabel(item) }}</span>
              <SvgIcon name="arrow_right_head_only" :class="styles.submenuIndicator()" />
            </div>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal :to="portalTarget()">
            <DropdownMenuSubContent
              :sideOffset="8"
              :class="[menuClass, 'max-h-80 overflow-y-auto']"
              loop
            >
              <DropdownMenuRadioGroup
                :modelValue="selectedKey(item)"
                @update:modelValue="select(item, String($event))"
                @click.stop
              >
                <DropdownMenuRadioItem
                  v-for="[key, option] in options(item)"
                  :key="key"
                  :value="key"
                  :class="[styles.base(), checkedClass]"
                  :disabled="disabled(option)"
                  :data-testid="option.dataTestid"
                >
                  <div :class="styles.row()">
                    <SvgIcon
                      v-if="'icon' in option && option.icon"
                      :name="option.icon"
                      :class="styles.icon()"
                    />
                    <span :class="styles.title()">{{ option.label ?? option.title }}</span>
                    <SvgIcon v-if="key === selectedKey(item)" name="check" :class="styles.icon()" />
                  </div>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      </template>
    </div>
  </DropdownMenu>
</template>

<style scoped>
.moreButton {
  display: flex;
  justify-content: center;
  align-items: center;
  height: var(--button-height);
  margin: -4px;
  padding: 4px;
  border: none;
  border-radius: var(--radius-full);

  &:hover,
  &:focus-visible,
  &[data-state='open'] {
    background-color: var(--color-menu-entry-hover-bg);
  }
}
</style>
