/** @file What is known of a visualization's data while its slots are answered, replaced and removed. */
import { VisualizationDataRegistry } from '$/providers/openedProjects/project/visualizationDataRegistry'
import { beforeEach, expect, test, vi } from 'vitest'
import { computed, watchEffect } from 'vue'
import type { ContextId, ExpressionId, Uuid } from 'ydoc-shared/languageServerTypes'
import {
  Visualizations,
  type VisRequestId,
  type VisualizationId,
  type VisualizationSlotSpec,
} from 'ydoc-shared/visualizations'
import { DistributedProject } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

const VIS = 'vis' as VisualizationId
const id = VIS as Uuid

let vis: Visualizations
let registry: VisualizationDataRegistry
beforeEach(() => {
  const project = new DistributedProject(new Y.Doc())
  const doc = new Y.Doc()
  project.adoptVisualizationsDoc(doc)
  registry = new VisualizationDataRegistry(project)
  vis = new Visualizations(doc)
})

const spec = (rows: string, change: Partial<VisualizationSlotSpec> = {}) => ({
  visualizationId: VIS,
  contextId: 'context' as ContextId,
  nodeExternalId: 'node' as ExpressionId,
  request: {
    visualizationModule: 'Table',
    expression: 'prepare',
    positionalArgumentsExpressions: [rows],
  },
  ...change,
})
const attach = (rows: string, change?: Partial<VisualizationSlotSpec>) =>
  vis.createSlot(spec(rows, change))
/** Replace a slot as the execution context does: in one transaction. */
const replace = (old: VisRequestId, rows: string, change?: Partial<VisualizationSlotSpec>) =>
  vis.doc.transact(() => {
    vis.removeSlot(old)
    return attach(rows, change)
  })
const answer = (slot: VisRequestId, text: string) =>
  // Copied, for Yjs takes only an array of its own realm, and jsdom's `TextEncoder` makes another.
  vis.recordResponse(slot, Uint8Array.from(new TextEncoder().encode(text)))

const value = () => {
  const data = registry.getRawData(id)
  return data && (data.ok ? data.value : `error: ${data.error.payload}`)
}
const latest = () => {
  const { data, pending } = registry.getLatestData(id)
  return [data && (data.ok ? data.value : `error: ${data.error.payload}`), pending]
}

test('while a visualization asks with other arguments, its last data is known, as pending', () => {
  expect(latest()).toEqual([null, false])
  const first = attach('1000')
  expect(latest()).toEqual([null, false])
  answer(first, 'a')
  expect(latest()).toEqual(['a', false])
  const second = replace(first, '2500')
  expect(latest()).toEqual(['a', true])
  // One who needs the answer to its own question has none yet.
  expect(value()).toBeNull()
  answer(second, 'b')
  expect(latest()).toEqual(['b', false])
  expect(value()).toBe('b')
})

test('a late answer to a request that was replaced is not taken', () => {
  const first = attach('1000')
  answer(first, 'a')
  const second = replace(first, '2500')
  const third = replace(second, '5000')
  answer(second, 'late')
  expect(latest()).toEqual(['a', true])
  answer(third, 'c')
  answer(second, 'later')
  expect(latest()).toEqual(['c', false])
})

test('an error is the answer; so is the value of the node computed again', () => {
  const first = attach('1000')
  answer(first, 'a')
  const second = replace(first, '2500')
  vis.recordFailure(second, { message: 'too many' })
  expect(latest()).toEqual(['error: too many', false])
  answer(second, 'b')
  expect(latest()).toEqual(['b', false])
  answer(second, 'another value')
  expect(latest()).toEqual(['another value', false])
})

test.each([
  { what: 'another node', change: { nodeExternalId: 'other' as ExpressionId } },
  { what: 'another function', change: { request: { ...spec('').request, expression: 'other' } } },
  {
    what: 'another module',
    change: { request: { ...spec('').request, visualizationModule: 'M' } },
  },
])('the data is not kept for $what', ({ change }) => {
  const first = attach('1000')
  answer(first, 'a')
  replace(first, '1000', change)
  expect(latest()).toEqual([null, false])
})

test('the data goes with the last slot', () => {
  const first = attach('1000')
  answer(first, 'a')
  const second = replace(first, '2500')
  vis.removeSlot(second)
  expect(latest()).toEqual([null, false])
})

test('the same answer again ends the wait, and is no new data', () => {
  const first = attach('1000')
  answer(first, 'a')
  const latestData = computed(() => registry.getLatestData(id).data)
  const own = computed(() => registry.getRawData(id))
  const before = latestData.value
  const second = replace(first, '2500')
  expect(own.value).toBeNull()
  answer(second, 'a')
  expect(latest()).toEqual(['a', false])
  expect(latestData.value).toBe(before)
  expect(own.value).not.toBeNull()
})

test('an effect that writes a slot does not run again for the answers to it', () => {
  const run = vi.fn(() => void attach('1000', { visualizationId: 'other' as VisualizationId }))
  const first = attach('1000')
  answer(first, 'a')
  watchEffect(run, { flush: 'sync' })
  answer(first, 'b')
  answer(replace(first, '2500'), 'c')
  expect(run).toHaveBeenCalledOnce()
})
