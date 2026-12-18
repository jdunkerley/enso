/** @file Where pasted nodes are asked to be placed (`useGraphEditorClipboard`). */
import type { NodeId } from '$/providers/openedProjects/graph'
import { METHOD_TARGET, type CreationTarget } from '$/providers/openedProjects/graph/frameInsertion'
import { clipboardNodeData, useGraphEditorClipboard } from '@/components/GraphEditor/graphClipboard'
import type { NodeCreationOptions } from '@/composables/nodeCreation'
import { Vec2 } from '@/util/data/vec2'
import { Blob } from 'node:buffer'
import { afterEach, expect, test, vi } from 'vitest'

/** Three nodes as copied: the second right of the first, the third below it. */
const COPIED = [
  { expression: '1', binding: 'a', metadata: { position: { x: 100, y: 200 } } },
  { expression: '2', binding: 'b', metadata: { position: { x: 300, y: 200 } } },
  { expression: '3', binding: 'c', metadata: { position: { x: 100, y: 290 } } },
]

/** A clipboard of this test's own, holding `COPIED`: the system clipboard is not read. */
function stubClipboard() {
  const data = clipboardNodeData(COPIED)
  const item = {
    types: Object.keys(data),
    getType: (type: string) => Promise.resolve(new Blob([data[type as keyof typeof data]!])),
  }
  vi.stubGlobal('navigator', { clipboard: { read: () => Promise.resolve([item]) } })
}

afterEach(() => vi.unstubAllGlobals())

async function paste(where: { target: CreationTarget; anchor?: Vec2 | undefined }) {
  stubClipboard()
  const createNodes = vi.fn()
  const { createNodesFromClipboard } = useGraphEditorClipboard(createNodes, () => where)
  await createNodesFromClipboard()
  expect(createNodes).toHaveBeenCalledOnce()
  const [options, , target] = createNodes.mock.calls[0] as [NodeCreationOptions[], unknown, unknown]
  return { placements: options.map((node) => node.placement), target }
}

test('pasted nodes are placed at the pointer, each as far from the first as it was copied', async () => {
  const { placements, target } = await paste({ target: METHOD_TARGET })
  expect(target).toBe(METHOD_TARGET)
  expect(placements).toEqual([
    { type: 'mouseRelative', posOffset: new Vec2(0, 0) },
    { type: 'mouseRelative', posOffset: new Vec2(200, 0) },
    { type: 'mouseRelative', posOffset: new Vec2(0, 90) },
  ])
})

test('pasted where the pointer is not (below a selected line of a frame), the nodes keep their arrangement from one place', async () => {
  const target: CreationTarget = { block: { kind: 'frame', host: 'host' as NodeId } }
  const { placements } = await paste({ target, anchor: new Vec2(64, 500) })
  expect(placements).toEqual([
    { type: 'fixed', position: new Vec2(64, 500) },
    { type: 'fixed', position: new Vec2(264, 500) },
    { type: 'fixed', position: new Vec2(64, 590) },
  ])
})
