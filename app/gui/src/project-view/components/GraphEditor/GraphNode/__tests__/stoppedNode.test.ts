/** @file What a stopped node says: where the Stop hit, and on the nodes waiting for it. */
import type { NodeId } from '$/providers/openedProjects/graph'
import { useStoppedNode } from '@/components/GraphEditor/GraphNode/stoppedNode'
import { describe, expect, test } from 'vitest'
import type { ExpressionUpdatePayload } from 'ydoc-shared/languageServerTypes'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const id = (name: string) => name as NodeId

const stopped = (
  wasRunning: boolean,
  written: boolean | null = false,
): ExpressionUpdatePayload => ({
  type: 'Stopped',
  wasRunning,
  written,
})

/**
 * `joined = orders.join rates`, `summary = joined.aggregate`, each node's expression being
 * `<name>.inner`, with these payloads.
 */
function node(
  payloads: Record<string, ExpressionUpdatePayload>,
  name: string,
  { runWrote = false } = {},
) {
  const inputs: Record<string, string[]> = { joined: ['orders'], summary: ['joined'] }
  const graph = {
    nodeIdToNode: new Map(
      ['orders', 'joined', 'summary'].map((name) => [
        id(name),
        { pattern: { code: () => name }, innerExpr: { externalId: `${name}.inner` as ExternalId } },
      ]),
    ),
    nodeDependents: { reverseLookup: (node: NodeId) => (inputs[node] ?? []).map(id) },
    getExpressionInfo: (expression: ExternalId) => {
      const payload = payloads[expression]
      return payload && { payload }
    },
  }
  return useStoppedNode(graph, runWrote, id(name)).value
}

const STOPPED = { 'joined.inner': stopped(true), 'summary.inner': stopped(false) }

test('a node that did not stop says nothing', () => {
  expect(node(STOPPED, 'orders')).toBeUndefined()
})

test('where the Stop hit, the node says so and offers to run', () => {
  expect(node(STOPPED, 'joined')).toEqual({ message: 'Stopped', action: 'Run', alwaysShown: true })
})

test('a node waiting for a stopped one shows its message only when asked', () => {
  expect(node(STOPPED, 'summary')).toEqual({
    message: 'Stopped: waits for joined',
    alwaysShown: false,
  })
})

test('a node that waited for its turn, with no stopped input, says so always', () => {
  expect(node({ 'summary.inner': stopped(false) }, 'summary')?.alwaysShown).toBe(true)
})

test("a node's own id stops it as its expression's does", () => {
  expect(node({ joined: stopped(true) }, 'joined')?.message).toBe('Stopped')
})

describe('what is said of a write', () => {
  test.each`
    written  | runWrote | message                                   | action
    ${false} | ${true}  | ${'Stopped · nothing was written'}        | ${'Write'}
    ${false} | ${false} | ${'Stopped'}                              | ${'Run'}
    ${true}  | ${true}  | ${'Stopped · something was written'}      | ${'Write'}
    ${null}  | ${true}  | ${'Stopped · not known what was written'} | ${'Write'}
    ${null}  | ${false} | ${'Stopped · not known what was written'} | ${'Write'}
  `('written: $written in a run that could write: $runWrote', ({ written, runWrote, ...said }) => {
    expect(node({ 'joined.inner': stopped(true, written) }, 'joined', { runWrote })).toMatchObject(
      said,
    )
  })
})
