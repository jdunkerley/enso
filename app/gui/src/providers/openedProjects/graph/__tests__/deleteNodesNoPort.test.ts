/**
 * @file Deleting a node whose use has no registered port (no widget tree for it) blanks the use,
 * where develop failed the whole deletion with "Port not registered".
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { expect, test } from 'vitest'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    a = foo 1
    b = a + 2
    b
`

test('an ordinary graph: a use of the deleted node with no port is blanked, and the node goes', async () => {
  const from = CODE.indexOf('foo 1')
  const { store, nodeId, ast } = setupFrameStore(
    CODE,
    { host: SourceRange.unsafeFromBounds(from, from + 5) },
    'host',
    undefined,
  )
  assert(store.db.nodeIdToNode.get(nodeId('host')) != null)
  const result = await store.deleteNodes([nodeId('host')])
  expect(result.ok).toBe(true)
  expect(ast.code()).not.toContain('a = foo 1')
  expect(ast.code()).toContain('b = _ + 2')
})
