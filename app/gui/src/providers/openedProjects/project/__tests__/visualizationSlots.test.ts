import { expect, test } from 'vitest'
import { ref } from 'vue'
import type { Uuid } from 'ydoc-shared/languageServerTypes'
import {
  Visualizations,
  type VisRequestId,
  type VisualizationId,
  type VisualizationSlotSpec,
} from 'ydoc-shared/visualizations'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import {
  keyedConfiguration,
  reconcileVisualizationSlots,
  withSampleKey,
  type NodeVisualizationConfiguration,
  type VisualizationSlotState,
} from '../executionContext'

const VIS_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' as Uuid
const OTHER_VIS_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd' as Uuid
const NODE_ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc' as ExternalId

function config(args: string[]): NodeVisualizationConfiguration {
  return {
    expressionId: NODE_ID,
    visualizationModule: 'Standard.Base.Metadata.Widget_Query',
    expression: 'resolve_call',
    positionalArgumentsExpressions: args,
  }
}

function spec(visId: Uuid, cfg: NodeVisualizationConfiguration): VisualizationSlotSpec {
  return {
    visualizationId: visId as VisualizationId,
    contextId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' as VisualizationSlotSpec['contextId'],
    nodeExternalId: cfg.expressionId,
    request: {
      visualizationModule: cfg.visualizationModule,
      expression: cfg.expression as string,
      positionalArgumentsExpressions: cfg.positionalArgumentsExpressions ?? [],
    },
  }
}

function setup() {
  const doc = new Y.Doc()
  const vis = new Visualizations(doc)
  const state: VisualizationSlotState = {
    visualizationSlotByVisId: new Map(),
    visualizations: new Map(),
  }
  // y-websocket sends one message per update, and the ydoc server reconciles once per update.
  const updates: Uint8Array[] = []
  doc.on('update', (update: Uint8Array) => updates.push(update))
  const slotIds = () => Array.from(vis.slots.keys()) as VisRequestId[]
  return { vis, state, updates, slotIds }
}

// Note [A Modify Is One Transaction] in `executionContext.ts` (#634).
test('A changed configuration replaces its slot in a single update', () => {
  const { vis, state, updates, slotIds } = setup()
  reconcileVisualizationSlots(vis, state, new Map([[VIS_ID, config(['.cross_tab'])]]), spec)
  const [first] = slotIds()
  expect(first).toBeDefined()
  updates.length = 0

  reconcileVisualizationSlots(
    vis,
    state,
    new Map([[VIS_ID, config(['.cross_tab', '["names"]'])]]),
    spec,
  )

  expect(updates).toHaveLength(1)
  const [second] = slotIds()
  expect(slotIds()).toHaveLength(1)
  expect(second).not.toBe(first)
  expect(state.visualizationSlotByVisId.get(VIS_ID)).toBe(second)
  expect(vis.getSlot(second!)?.visualizationId).toBe(VIS_ID)
  expect(vis.getSlot(second!)?.request?.positionalArgumentsExpressions).toEqual([
    '.cross_tab',
    '["names"]',
  ])
})

test('One sync that adds, changes and removes slots is a single update', () => {
  const { vis, state, updates, slotIds } = setup()
  reconcileVisualizationSlots(vis, state, new Map([[VIS_ID, config(['a'])]]), spec)
  updates.length = 0

  reconcileVisualizationSlots(vis, state, new Map([[OTHER_VIS_ID, config(['b'])]]), spec)

  expect(updates).toHaveLength(1)
  expect(slotIds()).toEqual([state.visualizationSlotByVisId.get(OTHER_VIS_ID)])
  expect(state.visualizations.has(VIS_ID)).toBe(false)
})

test('An unchanged configuration writes nothing', () => {
  const { vis, state, updates } = setup()
  reconcileVisualizationSlots(vis, state, new Map([[VIS_ID, config(['a'])]]), spec)
  updates.length = 0

  reconcileVisualizationSlots(vis, state, new Map([[VIS_ID, config(['a'])]]), spec)

  expect(updates).toHaveLength(0)
})

// A body expression's visualization asks for one call's data: its slot is created for that call, so
// that the data in it is the data of the call shown (#977, call samples).
test('A new sample key replaces the slot, the same one writes nothing', () => {
  const { vis, state, updates, slotIds } = setup()
  const keyed = (sampleKey: string) => ({ ...config(['a']), sampleKey })
  reconcileVisualizationSlots(vis, state, new Map([[VIS_ID, keyed('lambda:3')]]), spec)
  const [first] = slotIds()
  updates.length = 0

  reconcileVisualizationSlots(vis, state, new Map([[VIS_ID, keyed('lambda:3')]]), spec)
  expect(updates).toHaveLength(0)

  reconcileVisualizationSlots(vis, state, new Map([[VIS_ID, keyed('lambda:5')]]), spec)
  expect(updates).toHaveLength(1)
  expect(slotIds()).toHaveLength(1)
  expect(slotIds()[0]).not.toBe(first)
  // The key is the client's own: nothing of it is in the slot.
  expect(JSON.stringify(vis.getSlot(slotIds()[0]!))).not.toContain('lambda:5')
})

test('A configuration given up (the frame is not sampled) loses its slot', () => {
  const { vis, state, slotIds } = setup()
  reconcileVisualizationSlots(
    vis,
    state,
    new Map([[VIS_ID, { ...config(['a']), sampleKey: 'lambda:3' }]]),
    spec,
  )
  expect(slotIds()).toHaveLength(1)
  reconcileVisualizationSlots(vis, state, new Map(), spec)
  expect(slotIds()).toHaveLength(0)
})

test('withSampleKey: not a body node, not sampled, sampled', () => {
  const plain = config(['a'])
  // `undefined`: not in a frame's body, the configuration is as it was.
  expect(withSampleKey(plain, undefined)).toBe(plain)
  // `null`: in the body of a frame that is not sampled: no data to ask for, so no slot.
  expect(withSampleKey(plain, null)).toBeUndefined()
  expect(withSampleKey(plain, 'lambda:3')).toEqual({ ...plain, sampleKey: 'lambda:3' })
})

test('keyedConfiguration keys every visualization of a body expression, whoever asks, as the key changes', () => {
  const key = ref<string | null | undefined>(undefined)
  const asked = ref<NodeVisualizationConfiguration | null>(config(['a']))
  const keyed = keyedConfiguration(asked, () => (id) => (id === NODE_ID ? key.value : undefined))
  // Not a body expression: the configuration as asked, the same object.
  expect(keyed.value).toBe(asked.value)
  // A body expression of a frame without a sampled call: no slot.
  key.value = null
  expect(keyed.value).toBeUndefined()
  // Sampled: the call's key; the next call, the next key.
  key.value = 'lambda:3'
  expect(keyed.value?.sampleKey).toBe('lambda:3')
  key.value = 'lambda:5'
  expect(keyed.value?.sampleKey).toBe('lambda:5')
  // A configuration given up stays given up.
  asked.value = null
  expect(keyed.value).toBeNull()
})
