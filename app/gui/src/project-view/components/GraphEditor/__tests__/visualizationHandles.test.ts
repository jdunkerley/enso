/** @file A drag of a visualization's resize handles does not outlive the handles. */
import GraphVisualization from '@/components/GraphEditor/GraphVisualization.vue'
import { Vec2 } from '@/util/data/vec2'
import { mount } from '@vue/test-utils'
import { expect, test, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

vi.mock('@/components/GraphEditor/GraphVisualization/visualizationData', () => ({
  useVisualizationData: () => ({
    effectiveVisualization: ref(),
    effectiveVisualizationData: ref(),
    status: ref(),
    isVisualizationShown: ref(false),
    refreshing: ref(false),
    preprocessorArguments: ref(),
    allVisualizations: ref([]),
    currentVisualization: ref(),
    visualizationDefinedToolbar: ref(),
    toolbarOverlay: ref(false),
    canExecuteExpression: ref(false),
  }),
}))
vi.mock('$/components/WithCurrentProject.vue', () => ({ useCurrentProject: () => ({}) }))
vi.mock('@/providers/action', () => ({ registerHandlers: () => ({}) }))
vi.mock('@/providers/globalEventRegistry', () => ({
  useGlobalEventRegistry: () => ({ globalEventRegistryPre: new EventTarget() }),
}))

/** Handles that, unlike the real ones, do not report the end of a drag when they go. */
const Handles = defineComponent({
  emits: ['update:resizing', 'update:movement'],
  setup: () => () => h('div'),
})

test.each([
  ['hidden', { show: false }],
  ['only previewed', { isPreview: true }],
])(
  'a drag ends when the visualization is %s, also if its handles do not say so',
  async (_, props) => {
    const wrapper = mount(GraphVisualization, {
      props: {
        ...{ show: true, isPreview: false, isFullscreenAllowed: true, isResizable: true },
        ...{ nodePosition: Vec2.Zero, nodeSize: new Vec2(100, 32), scale: 1, isFocused: false },
        // Attached under a frame: the right handle is the frame's too.
        ...{ width: null, height: null, attachedWidth: 300, dataSource: undefined },
      },
      global: {
        stubs: { ResizeHandles: Handles, VisualizationToolbar: true, WithFullscreenMode: true },
      },
    })
    wrapper.getComponent(Handles).vm.$emit('update:resizing', { right: true })
    await nextTick()
    expect(wrapper.emitted('update:resizing')).toEqual([[true]])
    expect(wrapper.emitted('update:resizingFrameWidth')).toEqual([[true]])
    await wrapper.setProps(props)
    expect(wrapper.findComponent(Handles).exists()).toBe(false)
    expect(wrapper.emitted('update:resizing')).toEqual([[true], [false]])
    expect(wrapper.emitted('update:resizingFrameWidth')).toEqual([[true], [false]])
  },
)
