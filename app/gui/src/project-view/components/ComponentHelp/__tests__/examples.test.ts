import { exampleCodeText, exampleToNodes } from '@/components/ComponentHelp/examples'
import { expect, test } from 'vitest'

const EXAMPLE = [
  'start = Date.new 2020 1 1',
  'end = Date.new 2020 2 1',
  'start.work_days_until end',
  '# → 23',
].join('\n')

test('each statement becomes a node; assignments keep their names', () => {
  const nodes = exampleToNodes(EXAMPLE)!
  expect(nodes.map(({ binding, expression }) => ({ binding, expression }))).toEqual([
    { binding: 'start', expression: 'Date.new 2020 1 1' },
    { binding: 'end', expression: 'Date.new 2020 2 1' },
    { binding: undefined, expression: 'start.work_days_until end' },
  ])
})

test('nodes are stacked downwards, one under the other', () => {
  const ys = exampleToNodes(EXAMPLE)!.map((n) => n.metadata!.position!.y)
  expect(ys[0]).toBe(0)
  expect(ys[1]).toBeGreaterThan(ys[0]!)
  expect(ys[2]).toBeGreaterThan(ys[1]!)
})

test('comments and the result line are not nodes', () => {
  expect(exampleToNodes('# a note\nx = 1\n# → 1')).toHaveLength(1)
})

test('an example that does not parse, or is empty, gives no nodes', () => {
  expect(exampleToNodes('x = = 1')).toBeUndefined()
  expect(exampleToNodes('# only a comment')).toBeUndefined()
})

test('the text drops the result line', () => {
  expect(exampleCodeText(EXAMPLE)).toBe(EXAMPLE.split('\n').slice(0, 3).join('\n'))
})

test('import lines are no nodes; each node carries them all', () => {
  const imports = ['import Standard.Examples', 'from Standard.Image import Image, Matrix']
  const code = [...imports, '', 'path = Examples.scratch_file', 'path.exists', '# → False'].join(
    '\n',
  )
  const nodes = exampleToNodes(code)!
  expect(nodes.map(({ expression }) => expression)).toEqual([
    'Examples.scratch_file',
    'path.exists',
  ])
  for (const node of nodes) expect(node.imports).toEqual(imports)
  expect(nodes[0]!.metadata!.position).toEqual({ x: 0, y: 0 })
  // A text editor gets the example with its imports.
  expect(exampleCodeText(code)).toBe(code.replace('\n# → False', ''))
  expect(exampleToNodes(EXAMPLE)![0]).not.toHaveProperty('imports')
})

test('imports alone are no example to copy', () => {
  expect(exampleToNodes('import Standard.Examples')).toBeUndefined()
})

test('the indentation that a doc comment gives an example is not part of it', () => {
  const code = [
    '     import Standard.Examples',
    '',
    '     path = Examples.scratch_file',
    '     [1, 2].map x->',
    '         x + 1',
    '     # → [2, 3]',
    '',
  ].join('\n')
  expect(exampleCodeText(code)).toBe(
    [
      'import Standard.Examples',
      '',
      'path = Examples.scratch_file',
      '[1, 2].map x->',
      '    x + 1',
    ].join('\n'),
  )
  expect(exampleToNodes(code)!.map(({ expression }) => expression)).toEqual([
    'Examples.scratch_file',
    '[1, 2].map x->\n    x + 1',
  ])
})
