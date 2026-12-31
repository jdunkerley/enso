import { provideArgumentRow, type ArgumentRow } from '@/providers/argumentRow'
import { defineComponent, toRef, type PropType, type ShallowRef } from 'vue'

/**
 * Says which row the widget in its slot is on. It draws nothing of its own, so that an argument on
 * one line is where it is without it.
 */
export default defineComponent({
  name: 'ArgumentRowProvider',
  props: {
    row: { type: Object as PropType<ArgumentRow | undefined>, default: undefined },
    /** The row is the argument's own, not the one that holds the whole call. */
    own: { type: Boolean, required: true },
    /** Set by the widget that draws the argument's name. */
    context: {
      type: Object as PropType<{ valueElement: ShallowRef<HTMLElement | undefined> }>,
      required: true,
    },
  },
  setup(props, { slots }) {
    provideArgumentRow({
      row: toRef(() => props.row),
      valueElement: props.context.valueElement,
      awaitsName: toRef(() => props.own),
    })
    return () => slots.default?.()[0]
  },
})
