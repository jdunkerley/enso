/**
 * @file Deleting the component whose value a method returns by name: the name's line goes with it,
 * where it was left as `_` and the method silently returned a function.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { expect, test } from 'vitest'
import { SourceRange } from 'ydoc-shared/util/data/text'

/** A store over `code`, in its first method, and the delete of the lines that bind `names`. */
function setup(code: string, live = false) {
  // The harness wants a call to hang a frame on; the frame is not used.
  const from = code.indexOf('foo 0')
  const lines = [...code.matchAll(/^ +(\w+) = (.+)$/gm)]
  const spans: Record<string, SourceRange> = {
    host: SourceRange.unsafeFromBounds(from, from + 'foo 0'.length),
  }
  for (const line of lines) {
    const [whole, name, expression] = line
    const end = line.index + whole.length
    spans[name!] = SourceRange.unsafeFromBounds(end - expression!.length, end)
  }
  const context = setupFrameStore(code, spans, 'host', undefined, undefined, live)
  const remove = (...names: string[]) =>
    context.store.deleteNodes(
      names.map((name) => {
        const id = context.nodeId(name)
        assert(context.store.db.nodeIdToNode.get(id) != null)
        return id
      }),
    )
  return { ...context, remove }
}

test.each`
  what                                    | code                                                             | names         | expected
  ${'the returned component'}             | ${'f a =\n    x = foo 0\n    r = a * 2\n    r\n'}                | ${['r']}      | ${'f a =\n    x = foo 0\n'}
  ${'with others selected'}               | ${'f a =\n    x = foo 0\n    y = a + 1\n    r = a * 2\n    r\n'} | ${['y', 'r']} | ${'f a =\n    x = foo 0\n'}
  ${'the last component of the body'}     | ${'f a =\n    r = foo 0\n    r\n'}                               | ${['r']}      | ${'f a =\n    Nothing\n'}
  ${'every component'}                    | ${'f a b =\n    x = foo 0\n    r = x + b\n    r\n'}              | ${['x', 'r']} | ${'f a b =\n    Nothing\n'}
  ${'in main'}                            | ${'main =\n    x = foo 0\n    r = x + 1\n    r\n'}               | ${['r']}      | ${'main =\n    x = foo 0\n'}
  ${'in main, emptied'}                   | ${'main =\n    r = foo 0\n    r\n'}                              | ${['r']}      | ${'main =\n    Nothing\n'}
  ${'used elsewhere too'}                 | ${'f a =\n    r = foo 0\n    s = r + 1\n    r\n'}                | ${['r']}      | ${'f a =\n    s = _ + 1\n'}
  ${'in parentheses'}                     | ${'f a =\n    x = foo 0\n    r = a\n    (r)\n'}                  | ${['r']}      | ${'f a =\n    x = foo 0\n'}
  ${'inside a returned expression'}       | ${'f a =\n    r = foo 0\n    r + 1\n'}                           | ${['r']}      | ${'f a =\n    _ + 1\n'}
  ${'a bare expression above the result'} | ${'f a =\n    foo 0\n    r = a\n    r\n'}                        | ${['r']}      | ${'f a =\n    node1 = foo 0\n'}
  ${'emptied with no result'}             | ${'f a =\n    r = foo 0\n'}                                      | ${['r']}      | ${'f a =\n    Nothing\n'}
`('$what', async ({ code, names, expected }) => {
  const { ast, remove } = setup(code)
  const result = await remove(...names)
  expect(result.ok).toBe(true)
  expect(ast.code()).toBe(expected)
})

test('main with no result may be left empty, as selecting all of it and deleting does', async () => {
  const { ast, remove } = setup('main =\n    r = foo 0\n')
  await remove('r')
  expect(ast.code().trimEnd()).toBe('main =')
})

test('one undo brings back the component and the returned line', async () => {
  const code = 'f a =\n    r = foo 0\n    r\n'
  const { module, remove } = setup(code, true)
  assert('doc' in module)
  const manager = module.undoManager.manager
  await remove('r')
  expect(module.root.code()).toBe('f a =\n    Nothing\n')
  expect(manager.undoStack).toHaveLength(1)
  manager.undo()
  expect(module.root.code()).toBe(code)
})
