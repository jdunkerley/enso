<script setup lang="ts">
/**
 * @file A help (or info) icon button that opens a popover with more detail. The content is the
 * default slot.
 *
 * The popover opens while the mouse rests on the button and while the keyboard has its focus, and a
 * press keeps it open until the next press, Escape or a press elsewhere. It never takes the focus.
 */
import Button from '$/components/Button/Button.vue'
import { POPOVER_MOTION, POPOVER_STYLES } from '$/components/Dialog/variants'
import { placementToSideAlign, type Placement } from '$/components/placement'
import { portalTarget } from '$/components/portal'
import { hasNonKeyboardFocus } from '$/utils/inputModality'
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from 'reka-ui'
import { computed, onScopeDispose, ref, useId, useTemplateRef } from 'vue'

/** How long the mouse rests on the button before the popover opens. */
const OPEN_DELAY_MS = 300
/** How long after the mouse leaves before it closes: time to move onto the popover. */
const CLOSE_DELAY_MS = 200

defineOptions({ inheritAttrs: false })

const {
  placement = 'top',
  variant = 'help',
  label,
  testId,
  class: className,
} = defineProps<{
  placement?: Placement | undefined
  variant?: 'help' | 'info' | undefined
  /** The button's accessible name. */
  label?: string | undefined
  testId?: string | undefined
  class?: string | undefined
}>()

const open = ref(false)
/** Opened by a press: the pointer leaving or the focus moving on does not close it. */
const pinned = ref(false)
const anchor = useTemplateRef<HTMLElement>('anchor')
const content = useTemplateRef<HTMLElement>('content')
const contentId = useId()
const sideAlign = computed(() => placementToSideAlign(placement))
const styles = POPOVER_STYLES({ size: 'small' })

let timer: ReturnType<typeof setTimeout> | undefined
function cancelPending() {
  clearTimeout(timer)
}
onScopeDispose(cancelPending)

function show() {
  cancelPending()
  open.value = true
}

function hide() {
  cancelPending()
  open.value = false
  pinned.value = false
}

function onPointerEnter(event: PointerEvent) {
  // A touch is a press, not a rest.
  if (event.pointerType !== 'mouse') return
  cancelPending()
  if (!open.value) timer = setTimeout(show, OPEN_DELAY_MS)
}

function onPointerLeave(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return
  cancelPending()
  if (!pinned.value) timer = setTimeout(hide, CLOSE_DELAY_MS)
}

function onPress() {
  if (pinned.value) hide()
  else {
    pinned.value = true
    show()
  }
}

function onFocusIn(event: FocusEvent) {
  const target = event.target
  if (target instanceof Element && !hasNonKeyboardFocus(target)) show()
}

function onFocusOut(event: FocusEvent) {
  const next = event.relatedTarget
  if (!pinned.value && !(next instanceof Node && content.value?.contains(next))) hide()
}

/** The button is not "outside": Reka would close the popover under the press that is for it. */
function keepForButton(event: CustomEvent<{ originalEvent: Event }>) {
  const target = event.detail.originalEvent.target
  if (target instanceof Node && anchor.value?.contains(target)) event.preventDefault()
}
</script>

<template>
  <PopoverRoot :open="open" @update:open="(value) => (value ? show() : hide())">
    <PopoverAnchor asChild>
      <span
        ref="anchor"
        class="inline-flex"
        :class="className"
        @pointerenter="onPointerEnter"
        @pointerleave="onPointerLeave"
        @focusin="onFocusIn"
        @focusout="onFocusOut"
      >
        <Button
          :testId="testId"
          :icon="variant === 'help' ? 'help' : 'info'"
          variant="icon"
          :tooltip="false"
          :aria-label="label"
          :aria-expanded="open"
          :aria-controls="open ? contentId : undefined"
          @press="onPress"
        />
      </span>
    </PopoverAnchor>
    <PopoverPortal :to="portalTarget()">
      <PopoverContent
        :id="contentId"
        :side="sideAlign.side"
        :align="sideAlign.align"
        :sideOffset="8"
        :collisionPadding="12"
        :aria-label="label"
        :class="[styles.base(), POPOVER_MOTION, 'max-w-[min(20rem,calc(100vw-24px))]']"
        @openAutoFocus.prevent
        @closeAutoFocus.prevent
        @pointerDownOutside="keepForButton"
        @focusOutside="keepForButton"
      >
        <div
          ref="content"
          :class="styles.dialog()"
          @pointerenter="cancelPending"
          @pointerleave="onPointerLeave"
          @pointerdown="pinned = true"
        >
          <slot />
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
