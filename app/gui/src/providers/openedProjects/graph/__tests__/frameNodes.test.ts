/** @file The body nodes of an open function frame in the graph database. */
import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import { asNodeId, GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import * as iter from 'enso-common/src/utilities/data/iter'
import { expect, test } from 'vitest'
import { nextTick, watchEffect } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        gross.round
    result
`

/** The source range of the `occurrence`-th (0-based) appearance of `text` in {@link CODE}. */
function rangeOf(text: string, occurrence = 0): SourceRange {
  let from = -1
  for (let i = 0; i <= occurrence; i++) from = CODE.indexOf(text, from + 1)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  prices: rangeOf('[12.5, 8, 20]'),
  rateBinding: rangeOf('rate'),
  rate: rangeOf('1.2'),
  host: rangeOf(`prices.map item->
        gross = item * rate
        gross.round`),
  lambda: rangeOf(`item->
        gross = item * rate
        gross.round`),
  itemParam: rangeOf('item'),
  grossBinding: rangeOf('gross'),
  grossExpr: rangeOf('item * rate'),
  itemUsage: rangeOf('item', 1),
  rateUsage: rangeOf('rate', 1),
  roundExpr: rangeOf('gross.round'),
  grossUsage: rangeOf('gross', 1),
  output: rangeOf('result', 1),
} satisfies Record<string, SourceRange>

/**
 * The graph of `main`, with the host node's `frame` metadata set to `frame`; the nodes are scanned
 * in an effect, as the graph store does.
 */
function setup(frame: { open: boolean; call: number } | undefined) {
  const { ast, id, eid, getSpan } = parseWithSpans(CODE, spans)
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  if (frame) host.mutableNodeMetadata().set('frame', frame)
  const db = GraphDb.Mock()
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  watchEffect(() => db.updateNodes(func, { watchEffect }))
  db.updateBindings(func, { text: CODE, getSpan })
  return { db, id, eid, host }
}

test('an open frame: a node per body line, marked with its host', () => {
  const { db, eid } = setup({ open: true, call: 1 })
  expect(Array.from(db.nodeIdToNode.keys())).toEqual([
    eid('prices'),
    eid('rate'),
    eid('host'),
    eid('grossExpr'),
    eid('roundExpr'),
    eid('output'),
  ])
  const hostId = asNodeId(eid('host'))
  expect(db.nodeIdToNode.get(asNodeId(eid('grossExpr')))?.frameHost).toBe(hostId)
  expect(db.nodeIdToNode.get(asNodeId(eid('roundExpr')))?.frameHost).toBe(hostId)
  expect(db.nodeIdToNode.get(hostId)?.frameHost).toBeUndefined()
  expect(db.nodeIdToNode.get(asNodeId(eid('grossExpr')))?.pattern?.code()).toBe('gross')
  expect(db.nodeIdToNode.get(asNodeId(eid('roundExpr')))?.pattern).toBeUndefined()
})

test('the host node exposes its frame, open or closed', () => {
  for (const open of [true, false]) {
    const { db, eid } = setup({ open, call: 1 })
    const frame = db.getNodeFrame(asNodeId(eid('host')))
    expect(frame?.lambdaId).toBe(eid('lambda'))
    expect(frame?.inputs.map((input) => input.name)).toEqual(['item'])
    expect(frame?.body.map((node) => node.externalId)).toEqual([eid('grossExpr'), eid('roundExpr')])
    expect(db.getNodeFrame(asNodeId(eid('rate')))).toBeUndefined()
  }
})

test('an open frame: connections from the input, between body nodes and from outside', () => {
  const { db, id, eid } = setup({ open: true, call: 1 })
  expect([...db.connections.lookup(id('itemParam'))]).toEqual([id('itemUsage')])
  expect(db.getExpressionNodeId(id('itemUsage'))).toBe(eid('grossExpr'))
  expect([...db.connections.lookup(id('grossBinding'))]).toEqual([id('grossUsage')])
  expect(db.getExpressionNodeId(id('grossUsage'))).toBe(eid('roundExpr'))
  expect([...db.connections.lookup(id('rateBinding'))]).toEqual([id('rateUsage')])
  expect(db.getExpressionNodeId(id('rateUsage'))).toBe(eid('grossExpr'))
  // The host keeps its own expression and the lambda's parameter.
  expect(db.getExpressionNodeId(id('host'))).toBe(eid('host'))
  expect(db.getExpressionNodeId(id('itemParam'))).toBe(eid('host'))
})

test.each([
  ['closed', { open: false, call: 2 }],
  ['without frame metadata', undefined],
])('%s: no body nodes, and the capture ends at the host', (_, frame) => {
  const { db, id, eid } = setup(frame)
  expect(Array.from(db.nodeIdToNode.keys())).toEqual([
    eid('prices'),
    eid('rate'),
    eid('host'),
    eid('output'),
  ])
  expect([...db.connections.lookup(id('rateBinding'))]).toEqual([id('rateUsage')])
  expect(db.getExpressionNodeId(id('rateUsage'))).toBe(eid('host'))
  expect(db.connections.lookup(id('itemParam')).size).toBe(0)
})

test('closing and opening the frame through the metadata removes and adds the body nodes', async () => {
  const { db, eid, host } = setup({ open: true, call: 1 })
  expect(db.nodeIdToNode.has(asNodeId(eid('grossExpr')))).toBe(true)
  host.mutableNodeMetadata().set('frame', { open: false, call: 1 })
  db.updateMetadata(host.id, host.nodeMetadata)
  await nextTick()
  expect(db.nodeIdToNode.has(asNodeId(eid('grossExpr')))).toBe(false)
  expect(db.nodeIdToNode.get(asNodeId(eid('host')))?.frame).toEqual({ open: false, call: 1 })
  host.mutableNodeMetadata().set('frame', { open: true, call: 3 })
  db.updateMetadata(host.id, host.nodeMetadata)
  await nextTick()
  expect(db.nodeIdToNode.get(asNodeId(eid('grossExpr')))?.frameHost).toBe(eid('host'))
  expect(db.nodeIdToNode.get(asNodeId(eid('host')))?.frame).toEqual({ open: true, call: 3 })
})

/** A name bound inside the lambda, and (optionally) by a node of the method too. */
const SHADOW_CODE = (outer: boolean) => `main =
    result = [1, 2].map item->
        gross = item * 2
        gross.round
    ${outer ? 'gross = result.length' : 'other = result.length'}
    gross
`

function setupShadow(outer: boolean, open: boolean) {
  const code = SHADOW_CODE(outer)
  const from = code.indexOf('[1, 2].map')
  const to = code.indexOf('\n    ' + (outer ? 'gross = result' : 'other'))
  const { ast, id, eid, getSpan } = parseWithSpans(code, {
    host: SourceRange.unsafeFromBounds(from, to),
  })
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  host.mutableNodeMetadata().set('frame', { open, call: 1 })
  const db = GraphDb.Mock()
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  watchEffect(() => db.updateNodes(func, { watchEffect }))
  db.updateBindings(func, { text: code, getSpan })
  return { db, eid }
}

test.each([true, false])(
  'a name bound only inside the lambda defines no node (frame open: %s)',
  (open) => {
    const { db } = setupShadow(false, open)
    expect(db.getIdentDefiningNode('gross')).toBeUndefined()
    // The name is bound in the method, with the frame open or closed.
    expect(db.identifierUsed('gross')).toBe(true)
    expect(db.identifierUsed('item')).toBe(true)
  },
)

test('a name bound both inside the lambda and by a node of the method finds the node', () => {
  const { db } = setupShadow(true, true)
  const found = db.getIdentDefiningNode('gross')
  expect(found).toBeDefined()
  expect(db.nodeIdToNode.get(found!)?.frameHost).toBeUndefined()
  expect(db.nodeIdToNode.get(found!)?.innerExpr.code()).toBe('result.length')
})

test('a body expression is a frame body expression by membership, whatever its sample key', () => {
  const { db, eid } = setup({ open: true, call: 1 })
  // Nothing sampled this frame, and no sample known: the key is no basis for the decision.
  expect(db.isFrameBodyExpression(eid('grossExpr'))).toBe(true)
  expect(db.isFrameBodyExpression(eid('roundExpr'))).toBe(true)
  expect(db.isFrameBodyExpression(eid('host'))).toBe(false)
  expect(db.isFrameBodyExpression(eid('rate'))).toBe(false)
  expect(setup({ open: false, call: 1 }).db.isFrameBodyExpression(eid('grossExpr'))).toBe(false)
})

test('a body line that leaves its frame is placed as a new node, from its saved position or none', () => {
  const { db, eid } = setup({ open: true, call: 1 })
  const bodyId = asNodeId(eid('grossExpr'))
  const body = db.nodeIdToNode.get(bodyId)!
  // In the frame it is placed by the layout, never as a node to place by itself.
  expect(body.position.equals(Vec2.Infinity)).toBe(false)
  // The code edit outdents the line: the same node is now a line of the method.
  const rescan = (statement: Ast.Ast) =>
    (db as any).updateNodeStructure(bodyId, statement, false, false, undefined, undefined)
  rescan(body.outerAst)
  expect(db.nodeIdToNode.get(bodyId)?.frameHost).toBeUndefined()
  expect(db.nodeIdToNode.get(bodyId)?.position.equals(Vec2.Infinity)).toBe(true)
})
