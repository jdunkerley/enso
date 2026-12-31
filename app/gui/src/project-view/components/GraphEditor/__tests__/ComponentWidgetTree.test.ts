/** @file The widget updates of a node's widget tree: a body node of a function frame takes them as any node. */
import type { NodeId } from '$/providers/openedProjects/graph'
import type { WidgetUpdate } from '$/providers/openedProjects/widgetRegistry'
import ComponentWidgetTree from '@/components/GraphEditor/ComponentWidgetTree.vue'
import { Ast } from '@/util/ast'
import { mount } from '@vue/test-utils'
import { beforeEach, expect, test, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'

const HOST = 'host' as NodeId
const BODY = 'body' as NodeId

const mocks = vi.hoisted(() => ({
  setSelection: vi.fn(),
  db: undefined as unknown,
  module: {},
}))

vi.mock('$/components/WithCurrentProject.vue', () => ({
  useCurrentProject: () => ({
    module: { value: mocks.module },
    graph: { value: { db: mocks.db } },
  }),
}))
vi.mock('$/providers/openedProjects/widgetRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$/providers/openedProjects/widgetRegistry')>()),
  applyWidgetUpdates: vi.fn(() => ({ ok: true })),
}))
vi.mock('@/providers/graphSelection', () => ({
  useGraphSelection: () => ({ setSelection: mocks.setSelection }),
}))
vi.mock('@/util/getIconName', () => ({
  iconOfNode: () => 'icon',
  useDisplayedIcon: () => ({ displayedIcon: ref('icon') }),
}))

beforeEach(() => {
  mocks.setSelection.mockClear()
  mocks.db = {
    nodeIdToNode: new Map([
      [HOST, { frameHost: undefined }],
      [BODY, { frameHost: HOST }],
    ]),
    isKnownFunctionCall: () => true,
    connections: { hasValue: () => false },
  }
})

/** The update callback the node's widget tree hands to its root. */
function updateCallbackOf(nodeId: NodeId) {
  const wrapper = mount(ComponentWidgetTree, {
    props: {
      ast: { id: 'ast' } as never,
      nodeId,
      rootElement: undefined,
      nodeType: 'component',
      primaryApplication: { function: undefined } as never,
      conditionalPorts: new Set<Ast.AstId>(),
      showDetails: false,
      expanded: true,
      argumentRows: false,
    },
    global: {
      stubs: {
        WidgetTreeRoot: defineComponent({
          name: 'WidgetTreeRoot',
          props: { updateCallback: { type: Function, required: true } },
          render: () => h('div'),
        }),
      },
    },
  })
  return wrapper.findComponent({ name: 'WidgetTreeRoot' }).props('updateCallback') as (
    update: WidgetUpdate,
  ) => { ok: boolean }
}

test('a direct interaction selects an ordinary node', () => {
  const update = updateCallbackOf(HOST)
  expect(update({ directInteraction: true }).ok).toBe(true)
  expect(mocks.setSelection).toHaveBeenCalledExactlyOnceWith(new Set([HOST]))
})

test('an update of a body node of a function frame is applied and selects it, as for any node', () => {
  const update = updateCallbackOf(BODY)
  expect(update({ directInteraction: true }).ok).toBe(true)
  expect(
    update({ directInteraction: true, portUpdate: { origin: 'p' as never, value: '1' } }).ok,
  ).toBe(true)
  expect(mocks.setSelection).toHaveBeenCalledWith(new Set([BODY]))
})
