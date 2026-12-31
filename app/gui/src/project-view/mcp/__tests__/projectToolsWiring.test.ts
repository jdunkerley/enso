/** @file What `useProjectMcpTools` gives its edit session: whether the layout of the graph is ready. */
import { expect, onTestFinished, test, vi } from 'vitest'
import { effectScope } from 'vue'
import type { EditSessionDeps } from '../editSession'
import { useProjectMcpTools } from '../useProjectMcpTools'

const session = vi.hoisted(() => ({ deps: undefined as EditSessionDeps | undefined }))
vi.mock('../editSession', async (original) => {
  const actual = await original<typeof import('../editSession')>()
  return {
    ...actual,
    EditSession: class {
      constructor(deps: EditSessionDeps) {
        session.deps = deps
      }
      releaseStep() {}
      dispose() {}
    },
  }
})
vi.mock('$/providers/localVersioning', () => ({ useLocalVersioning: () => ({}) }))

test('the edit session waits for the graph of the project that is open now', () => {
  const graph = { value: { isLayoutReady: false } }
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  scope.run(() => useProjectMcpTools({} as never, { graph, id: { value: 'id' } } as never))
  const isReady = () => session.deps!.layout!.isReady()
  expect(isReady()).toBe(false)
  graph.value = { isLayoutReady: true }
  expect(isReady()).toBe(true)
})
