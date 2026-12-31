/** @file `useNodesDragging`: however a drag ends, the graph knows that its nodes are not dragged. */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { useNodesDragging } from '@/components/GraphEditor/nodesDragging'
import { Vec2 } from '@/util/data/vec2'
import { beforeEach, expect, test, vi } from 'vitest'
import { effectScope } from 'vue'

const NODE = 'node' as NodeId

const { project } = vi.hoisted(() => ({ project: { value: undefined as any } }))
vi.mock('$/components/WithCurrentProject.vue', () => ({ useCurrentProject: () => project.value }))
vi.mock('@/providers/graphSelection', () => ({ useGraphSelection: () => undefined }))

const releaseUndoStep = vi.fn()
const graph = {
  db: { nodeIdToNode: new Map([[NODE, { position: Vec2.Zero, frameHost: undefined }]]) },
  nodeRects: new Map(),
  nodePositionFloor: () => undefined,
  savedPlaceOf: () => Vec2.Zero,
  startNodesDrag: vi.fn(),
  endNodesDrag: vi.fn(),
  dragNodePositions: vi.fn(),
}

beforeEach(() => {
  vi.resetAllMocks()
  const module = {
    undoManager: { holdStep: () => releaseUndoStep },
    batchEdits: (f: () => void) => f(),
  }
  project.value = { module: { value: module }, graph: { value: graph } }
})

test.each(['finishDrag', 'cancelDrag'] as const)(
  '%s ends the drag also when the last positions cannot be written',
  (end) => {
    const scope = effectScope()
    const dragging = scope.run(() => useNodesDragging())!
    dragging.startOrUpdate(NODE, new Vec2(10, 10))
    expect(graph.startNodesDrag).toHaveBeenCalledOnce()
    graph.dragNodePositions.mockImplementationOnce(() => {
      throw new Error('The edit failed.')
    })
    expect(() => dragging[end]()).toThrow('The edit failed.')
    expect(graph.endNodesDrag).toHaveBeenCalledExactlyOnceWith([])
    expect(releaseUndoStep).toHaveBeenCalledOnce()
    // The next drag is a new one.
    dragging.startOrUpdate(NODE, new Vec2(5, 5))
    expect(graph.startNodesDrag).toHaveBeenCalledTimes(2)
    scope.stop()
  },
)
