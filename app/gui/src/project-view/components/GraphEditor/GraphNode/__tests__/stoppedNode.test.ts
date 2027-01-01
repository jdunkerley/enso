/** @file What a stopped node says: where the Stop hit, and on the nodes waiting for it. */
import type { NodeId } from '$/providers/openedProjects/graph'
import { createRunModel, type StoppedExpression } from '$/providers/openedProjects/project/runs'
import { useStoppedNode } from '@/components/GraphEditor/GraphNode/stoppedNode'
import { describe, expect, test } from 'vitest'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const id = (name: string) => name as NodeId

/** `joined = orders.join rates`, `summary = joined.aggregate`: each node's expression is `<name>.inner`. */
function graph() {
  const inputs: Record<string, string[]> = { joined: ['orders'], summary: ['joined'] }
  return {
    nodeIdToNode: new Map(
      ['orders', 'joined', 'summary'].map((name) => [
        id(name),
        { pattern: { code: () => name }, innerExpr: { externalId: `${name}.inner` as ExternalId } },
      ]),
    ),
    nodeDependents: { reverseLookup: (node: NodeId) => (inputs[node] ?? []).map(id) },
  }
}

function stopped(expressions: StoppedExpression[], { writes = false } = {}) {
  const runs = createRunModel(async () => true)
  runs.started({ writes })
  runs.stoppedExpressions(expressions)
  runs.ended()
  return (name: string) => useStoppedNode(graph(), runs, () => id(name)).value
}

const expression = (name: string) => `${name}.inner` as ExternalId

test('a node that did not stop says nothing', () => {
  expect(stopped([{ id: expression('joined') }])('orders')).toBeUndefined()
})

test('where the Stop hit, the node says so and offers to run', () => {
  const node = stopped([{ id: expression('joined') }, { id: expression('summary') }])
  expect(node('joined')).toEqual({ message: 'Stopped', action: 'Run', alwaysShown: true })
})

test('a node waiting for a stopped one shows its message only when asked', () => {
  const node = stopped([{ id: expression('joined') }, { id: expression('summary') }])
  expect(node('summary')).toEqual({ message: 'Stopped: waits for joined', alwaysShown: false })
})

test("a node's own id stops it as its expression's does", () => {
  expect(stopped([{ id: 'joined' as ExternalId }])('joined')?.message).toBe('Stopped')
})

describe('a node that could have written', () => {
  test('says nothing was written only when the engine says so, and offers to write', () => {
    const node = stopped([{ id: expression('joined'), write: 'undone' }], { writes: true })
    expect(node('joined')).toEqual({
      message: 'Stopped · nothing was written',
      action: 'Write',
      alwaysShown: true,
    })
  })

  test('says it is not known, where the engine does not say', () => {
    const node = stopped([{ id: expression('joined') }], { writes: true })
    expect(node('joined')).toEqual({
      message: 'Stopped · not known if written',
      action: 'Write',
      alwaysShown: true,
    })
  })

  test('says so also while it waits for another', () => {
    const node = stopped(
      [{ id: expression('joined') }, { id: expression('summary'), write: 'undone' }],
      { writes: true },
    )
    expect(node('summary')?.message).toBe('Stopped: waits for joined · nothing was written')
  })
})
