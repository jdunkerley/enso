import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import { GraphDb, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  COLLAPSED_FUNCTION_NAME,
  performCollapseImpl,
  prepareCollapsedInfo,
} from '@/components/GraphEditor/collapsing'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { findExpressions } from '@/util/ast/__tests__/testCase'
import { tryIdentifier } from '@/util/qualifiedName'
import * as iter from 'enso-common/src/utilities/data/iter'
import { unwrap } from 'enso-common/src/utilities/data/result'
import { expect, test } from 'vitest'
import { watchEffect } from 'vue'
import type { Identifier } from 'ydoc-shared/ast'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { nodeIdFromOuterAst } from '../../../../providers/openedProjects/graph/graphDatabase'

// ===============================
// === Collapse Analysis Tests ===
// ===============================

function setupGraphDb(code: string, graphDb: GraphDb) {
  const { root, getSpan } = Ast.parseUpdatingIdMap(code)
  const func = iter.first(root.statements())
  assert(func instanceof Ast.FunctionDef)
  graphDb.updateExternalIds(root)
  graphDb.updateNodes(func, { watchEffect })
  graphDb.updateBindings(func, { text: code, getSpan })
}

interface TestCase {
  description: string
  initialNodes: string[]
  selectedNodesRange: { start: number; end: number }
  expected: {
    extracted: {
      inputs: string[]
      nodes: string[]
      output: string
    }
    refactored: {
      replace: string
      with: { pattern: string; arguments: string[] }
    }
  }
}

const testCases: TestCase[] = [
  {
    description: 'Basic',
    initialNodes: ['a = 1', 'b = 2', 'c = A + B', 'd = a + b', 'e = c + 7'],
    selectedNodesRange: { start: 1, end: 4 },
    expected: {
      extracted: {
        inputs: ['a'],
        nodes: ['b = 2', 'c = A + B', 'd = a + b'],
        output: 'c',
      },
      refactored: {
        replace: 'c = A + B',
        with: { pattern: 'c', arguments: ['a'] },
      },
    },
  },
  {
    description: 'Refactoring a single assignment',
    initialNodes: ['a = 1', 'b = 2', 'c = A + B', 'd = a + b', 'e = c + 7'],
    selectedNodesRange: { start: 3, end: 4 },
    expected: {
      extracted: {
        inputs: ['a', 'b'],
        nodes: ['d = a + b'],
        output: 'd',
      },
      refactored: {
        replace: 'd = a + b',
        with: { pattern: 'd', arguments: ['a', 'b'] },
      },
    },
  },
  {
    description: 'No arguments and multiple result usages',
    initialNodes: ['c = 50 + d', 'x = c + c + 10'],
    selectedNodesRange: { start: 0, end: 1 },
    expected: {
      extracted: {
        inputs: [],
        nodes: ['c = 50 + d'],
        output: 'c',
      },
      refactored: {
        replace: 'c = 50 + d',
        with: { pattern: 'c', arguments: [] },
      },
    },
  },
  {
    description: 'Regression https://github.com/enso-org/ide/issues/1234',
    initialNodes: [
      'number1 = 1',
      'number2 = 2',
      'range = number1.up_to number2',
      'vector = range.to_vector',
    ],
    selectedNodesRange: { start: 2, end: 4 },
    expected: {
      extracted: {
        inputs: ['number1', 'number2'],
        nodes: ['range = number1.up_to number2', 'vector = range.to_vector'],
        output: 'vector',
      },
      refactored: {
        replace: 'vector = range.to_vector',
        with: { pattern: 'vector', arguments: ['number1', 'number2'] },
      },
    },
  },
  {
    description: 'Handle lambda arguments https://github.com/enso-org/enso/issues/9412',
    initialNodes: [
      'number1 = 1',
      'number2 = 2',
      'lambda = number1 -> x -> number1 + number2 + x',
      'sum = lambda 1 2',
    ],
    selectedNodesRange: { start: 2, end: 4 },
    expected: {
      extracted: {
        inputs: ['number2'],
        nodes: ['lambda = number1 -> x -> number1 + number2 + x', 'sum = lambda 1 2'],
        output: 'sum',
      },
      refactored: {
        replace: 'sum = lambda 1 2',
        with: { pattern: 'sum', arguments: ['number2'] },
      },
    },
  },
  {
    description: 'Single input used twice https://github.com/enso-org/enso/issues/9412',
    initialNodes: ['number1 = 1', 'sum = number1 + number1'],
    selectedNodesRange: { start: 1, end: 2 },
    expected: {
      extracted: {
        inputs: ['number1'],
        nodes: ['sum = number1 + number1'],
        output: 'sum',
      },
      refactored: {
        replace: 'sum = number1 + number1',
        with: { pattern: 'sum', arguments: ['number1'] },
      },
    },
  },
]

test.each(testCases)('Collapsing nodes, $description', (testCase) => {
  const initialCode =
    'main = \n' + testCase.initialNodes.map((code) => ' '.repeat(4) + code).join('\n')
  const graphDb = GraphDb.Mock()
  setupGraphDb(initialCode, graphDb)
  const expectedExtracted = testCase.expected.extracted
  const expectedRefactored = testCase.expected.refactored
  const nodes = Array.from(graphDb.nodeIdToNode.entries())
  expect(nodes.length).toEqual(testCase.initialNodes.length)
  const nodeCodeToId = new Map<string, NodeId>()
  const nodePatternToId = new Map<string, NodeId>()
  for (const code of testCase.initialNodes) {
    const [pattern, expr] = code.split(/\s*=\s*/)
    const [id, _] = nodes.find(([_id, node]) => node.innerExpr.code() == expr)!
    nodeCodeToId.set(code, id)
    if (pattern != null) nodePatternToId.set(pattern, id)
  }
  assert(nodeCodeToId.size == nodePatternToId.size)
  const range = testCase.selectedNodesRange
  const selectedNodesCode = testCase.initialNodes.slice(range.start, range.end)
  const selectedNodes = new Set(selectedNodesCode.map((code) => nodeCodeToId.get(code)!))

  const { extracted, refactored } = unwrap(prepareCollapsedInfo(selectedNodes, graphDb))
  const expectedInputs = expectedExtracted.inputs.map((s) => unwrap(tryIdentifier(s)))
  const expectedOutput = unwrap(tryIdentifier(expectedExtracted.output))
  const expectedIds = expectedExtracted.nodes.map((code) => nodeCodeToId.get(code)!)
  const expectedRefactoredId = nodeCodeToId.get(expectedRefactored.replace)!

  expect(extracted.inputs).toEqual(expectedInputs)
  expect(extracted.output).toEqual({
    node: nodePatternToId.get(expectedOutput),
    identifier: expectedOutput,
  })
  expect(extracted.ids).toEqual(new Set(expectedIds))
  expect(refactored.id).toEqual(expectedRefactoredId)
  expect(refactored.pattern).toEqual(expectedRefactored.with.pattern)
  expect(refactored.arguments).toEqual(expectedRefactored.with.arguments)
})

test('Collapsing nodes in collapsed function', () => {
  const initialCode = `
user_defined_component1 input =
    four = 4
    sum = input + four
    sum

main =
    input = 14
    sum = Main.user_defined_component1 input`

  const graphDb = GraphDb.Mock()
  setupGraphDb(initialCode, graphDb)
  const nodes = Array.from(graphDb.nodeIdToNode.keys())
  const { extracted, refactored } = unwrap(
    prepareCollapsedInfo(new Set(nodes.slice(2, 3)), graphDb),
  )
  expect(extracted.ids).toEqual(new Set(nodes.slice(2, 3)))
  expect(extracted.inputs).toEqual(['input', 'four'])
  expect(extracted.output).toEqual({
    node: nodes[2],
    identifier: 'sum',
  })
  expect(refactored.id).toEqual(nodes[2])
  expect(refactored.pattern).toEqual('sum')
  expect(refactored.arguments).toEqual(['input', 'four'])
})

// ================================
// === Collapse Execution Tests ===
// ================================

test('Perform collapse', () => {
  const root = Ast.parseModule(
    [
      'main =',
      '    keep1 = 1',
      '    extract1 = keep1',
      '    keep2 = 2',
      '    extract2 = extract1 + 1',
      '    target = extract2',
    ].join('\n'),
  )
  const before = findExpressions(root, {
    'keep1 = 1': Ast.Assignment,
    'extract1 = keep1': Ast.Assignment,
    'keep2 = 2': Ast.Assignment,
    'extract2 = extract1 + 1': Ast.Assignment,
    'target = extract2': Ast.Assignment,
  })
  const statementsToExtract = new Set<Ast.AstId>()
  const statementToReplace = before['target = extract2'].id
  statementsToExtract.add(before['extract1 = keep1'].id)
  statementsToExtract.add(before['extract2 = extract1 + 1'].id)
  statementsToExtract.add(statementToReplace)
  const { collapsedCallRoot, outputAstId, collapsedNodeIds } = performCollapseImpl(
    root,
    {
      args: ['keep1' as Identifier],
      statementsToExtract,
      statementToReplace: before['target = extract2'].id,
    },
    'main',
  )
  expect(root.code()).toBe(
    [
      '## ---\n   icon: group\n   ---\n   Documentation can be added here.',
      `${COLLAPSED_FUNCTION_NAME} keep1 =`,
      '    extract1 = keep1',
      '    extract2 = extract1 + 1',
      '    target = extract2',
      '    target',
      '',
      'main =',
      '    keep1 = 1',
      '    keep2 = 2',
      `    target = Main.${COLLAPSED_FUNCTION_NAME} keep1`,
    ].join('\n'),
  )
  const after = findExpressions(root, {
    'extract1 = keep1': Ast.Assignment,
    'extract2 = extract1 + 1': Ast.Assignment,
    'target = extract2': Ast.Assignment,
    target: Ast.ExpressionStatement,
    'keep1 = 1': Ast.Assignment,
    'keep2 = 2': Ast.Assignment,
    [`target = Main.${COLLAPSED_FUNCTION_NAME} keep1`]: Ast.Assignment,
  })
  expect(collapsedNodeIds).toStrictEqual(
    [after['target = extract2'], after['extract2 = extract1 + 1'], after['extract1 = keep1']].map(
      nodeIdFromOuterAst,
    ),
  )
  expect(outputAstId).toBe(after['target'].expression.id)
  expect(collapsedCallRoot).toBe(
    after[`target = Main.${COLLAPSED_FUNCTION_NAME} keep1`]!.expression.id,
  )
})

function collapseLastNode(code: string, baseName?: Identifier) {
  const root = Ast.parseModule(code)
  const main = Ast.findModuleMethod(root, 'main')
  assert(main != null)
  const statements = [...main.statement.bodyAsBlock().statements()]
  const target = statements[statements.length - 1]!
  const result = performCollapseImpl(
    root,
    { args: [], statementsToExtract: new Set([target.id]), statementToReplace: target.id },
    'main',
    baseName,
  )
  return { root, result }
}

test('Perform collapse with a base name', () => {
  const { root, result } = collapseLastNode(
    ['main =', '    target = 1'].join('\n'),
    'my_group' as Identifier,
  )
  expect(result.collapsedName).toBe('my_group')
  expect(root.code()).toContain('my_group =\n    target = 1\n    target')
  expect(root.code()).toContain('    target = Main.my_group')
})

test('Perform collapse with a base name already taken', () => {
  const { root, result } = collapseLastNode(
    ['my_group = 0', '', 'main =', '    target = 1'].join('\n'),
    'my_group' as Identifier,
  )
  expect(result.collapsedName).toBe('my_group_1')
  expect(root.code()).toContain('    target = Main.my_group_1')
})

// === A function frame ===

const FRAME_CODE = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        gross.round
    result
`

/** The graph of {@link FRAME_CODE}, with the frame of `result` as given. */
function setUpFrame(frame: { open: boolean; call: number }) {
  const from = FRAME_CODE.indexOf('prices.map')
  const to = FRAME_CODE.indexOf('\n    result\n')
  const { ast, id, getSpan } = parseWithSpans(FRAME_CODE, {
    host: SourceRange.unsafeFromBounds(from, to),
  })
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  host.mutableNodeMetadata().set('frame', frame)
  const db = GraphDb.Mock()
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  db.updateNodes(func, { watchEffect })
  db.updateBindings(func, { text: FRAME_CODE, getSpan })
  const nodeNamed = (ident: string) => {
    const nodeId = db.getIdentDefiningNode(ident)
    assert(nodeId != null)
    return nodeId
  }
  return { db, nodeNamed }
}

/** The information about collapsing the nodes defining `names`, with node ids replaced by names. */
function collapseInfo({ db, nodeNamed }: ReturnType<typeof setUpFrame>, names: string[]) {
  const result = prepareCollapsedInfo(new Set(names.map(nodeNamed)), db)
  if (!result.ok) return { error: result.error.message() }
  const name = (id: NodeId) => db.nodeIdToNode.get(id)?.pattern?.code()
  const { extracted, refactored } = result.value
  return {
    ids: [...extracted.ids].map(name).sort(),
    inputs: extracted.inputs.slice().sort(),
    output: { node: name(extracted.output.node), identifier: extracted.output.identifier },
    replace: name(refactored.id),
    pattern: refactored.pattern,
    arguments: refactored.arguments.slice().sort(),
  }
}

test.each([['result'], ['result', 'rate'], ['rate'], ['prices', 'result']])(
  'Collapsing %s with an open function frame is the same as with it closed',
  (...names) => {
    const open = setUpFrame({ open: true, call: 1 })
    expect([...open.db.nodeIdToNode.values()].some((n) => n.frameHost != null)).toBe(true)
    const closed = setUpFrame({ open: false, call: 1 })
    expect(collapseInfo(open, names)).toEqual(collapseInfo(closed, names))
  },
)

test('Collapsing the host of an open frame takes the names the lambda uses from outside', () => {
  const open = setUpFrame({ open: true, call: 1 })
  expect(collapseInfo(open, ['result'])).toMatchObject({
    ids: ['result'],
    inputs: ['prices', 'rate'],
    output: { node: 'result', identifier: 'result' },
  })
})
