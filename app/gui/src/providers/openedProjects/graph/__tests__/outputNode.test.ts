/**
 * @file Deleting a method's output node, and making a component's value the output (#1183): after
 * a deleted output the method returns `Nothing`.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { expect, test } from 'vitest'
import { SourceRange } from 'ydoc-shared/util/data/text'

/**
 * A store over `code`, in its first method. A line that binds a name is known by that name, a bare
 * line by `line<n>`, counting the body's lines from 0.
 */
function setup(code: string, live = false) {
  // The harness wants a call to hang a frame on; the frame is not used.
  const from = code.indexOf('foo 0')
  const spans: Record<string, SourceRange> = {
    host: SourceRange.unsafeFromBounds(from, from + 'foo 0'.length),
  }
  const lines = [...code.matchAll(/^ {4}(?:(\w+) = )?(.+)$/gm)]
  lines.forEach((line, index) => {
    const [whole, name, expression] = line
    const end = line.index + whole.length
    spans[name ?? `line${index}`] = SourceRange.unsafeFromBounds(end - expression!.length, end)
  })
  const context = setupFrameStore(code, spans, 'host', undefined, undefined, live)
  const id = (name: string) => {
    const id = context.nodeId(name)
    assert(context.store.db.nodeIdToNode.get(id) != null, `No node ${name}`)
    return id
  }
  return {
    ...context,
    id,
    remove: (...names: string[]) => context.store.deleteNodes(names.map(id)),
    use: (name: string) => context.store.useAsOutput(id(name)),
  }
}

test.each`
  what                       | code                                          | names             | expected
  ${'a returned name'}       | ${'f a =\n    r = foo 0\n    r\n'}            | ${['line1']}      | ${'f a =\n    r = foo 0\n'}
  ${'an expression'}         | ${'f a =\n    r = foo 0\n    r + a\n'}        | ${['line1']}      | ${'f a =\n    r = foo 0\n'}
  ${'below a bare line'}     | ${'f a =\n    foo 0\n    a\n'}                | ${['line1']}      | ${'f a =\n    node1 = foo 0\n'}
  ${'the only line'}         | ${'f a =\n    foo 0\n'}                       | ${['line0']}      | ${'f a =\n    Nothing\n'}
  ${'the only line of main'} | ${'main =\n    foo 0\n'}                      | ${['line0']}      | ${'main =\n    Nothing\n'}
  ${'a written Nothing'}     | ${'f a =\n    x = foo 0\n    Nothing\n'}      | ${['line1']}      | ${'f a =\n    x = foo 0\n    Nothing\n'}
  ${'with its component'}    | ${'f a =\n    x = foo 0\n    r = a\n    r\n'} | ${['r', 'line2']} | ${'f a =\n    x = foo 0\n'}
  ${'and all its inputs'}    | ${'f a =\n    r = foo 0\n    r + 1\n'}        | ${['line1', 'r']} | ${'f a =\n    Nothing\n'}
`('deleting the output: $what', async ({ code, names, expected }) => {
  const { ast, remove } = setup(code)
  const result = await remove(...names)
  expect(result.ok).toBe(true)
  expect(ast.code()).toBe(expected)
})

test('deleting an output is one undo step', async () => {
  const code = 'f a =\n    foo 0\n    a + 1\n'
  const { module, remove } = setup(code, true)
  assert('doc' in module)
  const manager = module.undoManager.manager
  await remove('line1')
  expect(module.root.code()).toBe('f a =\n    node1 = foo 0\n')
  expect(manager.undoStack).toHaveLength(1)
  manager.undo()
  expect(module.root.code()).toBe(code)
})

test.each`
  what                                 | code                                          | component  | expected
  ${'no output yet'}                   | ${'f a =\n    x = foo 0\n    y = a\n'}        | ${'x'}     | ${'f a =\n    x = foo 0\n    y = a\n    x\n'}
  ${'another name is the output'}      | ${'f a =\n    x = foo 0\n    y = a\n    y\n'} | ${'x'}     | ${'f a =\n    x = foo 0\n    y = a\n    x\n'}
  ${'a parameter is the output'}       | ${'f a =\n    x = foo 0\n    a\n'}            | ${'x'}     | ${'f a =\n    x = foo 0\n    x\n'}
  ${'a written Nothing is the output'} | ${'f a =\n    x = foo 0\n    Nothing\n'}      | ${'x'}     | ${'f a =\n    x = foo 0\n    x\n'}
  ${'the output computes something'}   | ${'f a =\n    x = foo 0\n    a + 1\n'}        | ${'x'}     | ${'f a =\n    x = foo 0\n    sum1 = a + 1\n    x\n'}
  ${'the component has no name'}       | ${'f a =\n    foo 0\n    y = a\n'}            | ${'line0'} | ${'f a =\n    node1 = foo 0\n    y = a\n    node1\n'}
  ${'neither has a name'}              | ${'f a =\n    foo 0\n    a + 1\n'}            | ${'line0'} | ${'f a =\n    node1 = foo 0\n    sum1 = a + 1\n    node1\n'}
`('use as output: $what', async ({ code, component, expected }) => {
  const { ast, use } = setup(code)
  const result = await use(component)
  expect(result.ok).toBe(true)
  expect(ast.code()).toBe(expected)
})

test('use as output keeps the output node, and is one undo step', async () => {
  const code = 'f a =\n    x = foo 0\n    y = a\n    y\n'
  const { module, store, id, use } = setup(code, true)
  const output = id('line2')
  assert('doc' in module)
  const manager = module.undoManager.manager
  expect(store.methodResultName).toBe('y')
  await use('x')
  expect(store.methodResultName).toBe('x')
  expect(store.db.nodeIdToNode.get(output)?.type).toBe('output')
  expect(manager.undoStack).toHaveLength(1)
  manager.undo()
  expect(module.root.code()).toBe(code)
})
