/**
 * @file Creating nodes inside an open function frame: where the new lines go in the lambda, the
 * rewrite of a one-line lambda to block form, and the places the new nodes are saved at.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import {
  insertFrameStatements,
  returnedExpression,
  type CreationTarget,
  type SettledInsertion,
} from '$/providers/openedProjects/graph/frameInsertion'
import { functionFrameOf } from '$/providers/openedProjects/graph/functionFrame'
import { asNodeId as asNodeIdOf, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import {
  makeArgument,
  makeMethod,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import {
  carryCreationTarget,
  comparableCode,
  restoreCreationTarget,
  restoredSourcePort,
} from '@/components/GraphEditor/viewCarryOver'
import { useNodeCreation, type NodeCreationOptions } from '@/composables/nodeCreation'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'

/** The spans of `texts` in `code`. */
function spansIn<T extends Record<string, string>>(code: string, texts: T) {
  const spans = {} as Record<keyof T, SourceRange>
  for (const [name, text] of Object.entries(texts)) {
    const from = code.indexOf(text)
    assert(from >= 0, `${text} in the code`)
    spans[name as keyof T] = SourceRange.unsafeFromBounds(from, from + text.length)
  }
  return spans
}

const method = (host: string, before = '', tail = '') => `main =
    prices = [12.5, 8, 20]
${before}    result = ${host}
    result
${tail}`

/** What a test's module has beyond the host's line, and what the engine says of the host's call. */
interface FrameOptions {
  /** Lines of the method above the host's. */
  before?: string
  /** Module-level code below the method. */
  tail?: string
  /**
   * The parameters of the method the host calls, after `self`, as the engine and the suggestion
   * database say them; `null` when the call is not known. The function is the first argument in
   * every case here, so it fills the first.
   */
  parameters?: readonly string[] | null
}

/**
 * A live store over a method whose `result` line is `host` (a call with a lambda), its frame open,
 * the host placed and its parts measured, with the node creation the editor uses. `texts` name
 * expressions of the code.
 */
async function frameOf<T extends Record<string, string>>(
  host: string,
  texts: T = {} as T,
  options: string | FrameOptions = {},
) {
  const {
    before = '',
    tail = '',
    parameters = ['function', 'on_problems'],
  } = typeof options === 'string' ? { before: options } : options
  const code = method(host, before, tail)
  const spans = spansIn(code, { host, ...texts })
  const ctx = setupFrameStore(
    code,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 }),
    true,
  )
  const hostId = ctx.nodeId('host')
  if (parameters != null) {
    const suggestion = makeMethod('Standard.Base.Data.Vector.Vector.map', {
      args: ['self', ...parameters].map((name) => makeArgument(name)),
    })
    const methodCall = {
      methodPointer: {
        module: stdPath('Standard.Base.Data.Vector'),
        definedOnType: stdPath('Standard.Base.Data.Vector.Vector'),
        name: 'map' as Identifier,
      },
      notAppliedArguments: [],
    }
    // The engine reports the method called for the node's whole expression.
    vi.spyOn(ctx.store.db, 'getMethodCallInfo').mockImplementation((id) =>
      id === ctx.store.db.nodeIdToNode.get(hostId)?.innerExpr.id ?
        { methodCall, methodCallSource: id, suggestion }
      : undefined,
    )
  }
  const measure = () => {
    for (const id of ctx.store.db.nodeIds())
      if (!ctx.store.nodeBareSizes.has(id)) ctx.store.nodeBareSizes.set(id, new Vec2(160, 32))
  }
  measure()
  await nextTick()
  measure()
  await nextTick()
  const created: NodeId[] = []
  const refused: string[] = []
  const creation = ctx.scope.run(() =>
    useNodeCreation(
      ctx.module as never,
      ctx.store,
      new Rect(Vec2.Zero, new Vec2(1000, 800)),
      undefined,
      (nodes) => created.push(...nodes),
      (reason) => refused.push(reason),
    ),
  )!
  const inFrame: CreationTarget = { block: { kind: 'frame', host: hostId } }
  const origin = () => ctx.store.openFrames.get(hostId)!.layout.contentOrigin
  const at = (x: number, y: number): NodeCreationOptions['placement'] => ({
    type: 'fixed',
    position: origin().add(new Vec2(x, y)),
  })
  /** The code of the method's body, without the lines every case shares. */
  const code_ = () => ctx.mod.root()!.code()
  /** The frame as the code now reads. */
  const frame = () => {
    const node = ctx.store.db.nodeIdToNode.get(hostId)
    assert(node != null)
    return functionFrameOf(node.innerExpr)!
  }
  const positionOf = (id: NodeId) => {
    const astId = ctx.store.db.idFromExternal(id)
    assert(astId != null)
    return ctx.mod.get(astId).nodeMetadata.get('position')
  }
  /** Another edit of the module, as the code editor, an undo or another client makes one. */
  const otherEdit = async (change: (edit: Ast.MutableModule) => void) => {
    ctx.module.edit((edit: Ast.MutableModule) => {
      change(edit)
      return Ok()
    })
    await nextTick()
  }
  return {
    ...ctx,
    /** The suggestion database the store reads: empty unless a test fills it. */
    suggestions: ctx.suggestions,
    hostId,
    creation,
    inFrame,
    at,
    code: code_,
    created,
    refused,
    frame,
    positionOf,
    otherEdit,
  }
}

const BLOCK = `prices.map item->
        gross = item * 2
        gross.round`

// === Where the new line goes ===

test('a node created in a block-form body goes before the returned line', async () => {
  const { creation, inFrame, at, code } = await frameOf(BLOCK)
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        sum1 = item + 1
        gross.round`),
  )
})

test('a node created from the returned node does not change the result: the line gains a name, the function returns it by that name', async () => {
  const { creation, at, code, nodeId, store, frame } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'node1' })
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        node1 = gross.round
        node2 = node1.abs
        node1`),
  )
  await nextTick()
  // The line that was returned is the same node, now named, and still what the function returns:
  // by its bare name, the edge into `return`, not a node.
  expect(frame().body.map((line) => line.externalId)).toHaveLength(3)
  expect(frame().body.map((line) => line.externalId)[1]).toBe(returned)
  expect(frame().result).toMatchObject({ kind: 'name', name: 'node1' })
  expect(store.frameOutputEdges.map((edge) => edge.source)).toEqual([
    store.db.nodeIdToNode.get(returned)?.pattern?.id,
  ])
})

test('the node that stays returned keeps its place; the new one is the next line down its column', async () => {
  const { creation, created, positionOf, nodeId, store, placeOf } = await measuredBlock()
  const returned = nodeId('round')
  const before = placeOf('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  creation.createNodes(
    [{ placement: { type: 'source', node: returned }, expression: 'node1.abs' }],
    undefined,
    target,
  )
  await nextTick()
  await nextTick()
  expect(created).toHaveLength(1)
  expect(positionOf(created[0]!)).toEqual({ x: before.x, y: before.y + 32 + 40, inFrame: true })
  expect(placeOf('round')).toEqual(before)
  expect(positionOf(returned)).toEqual({ ...before.xy(), inFrame: true })
})

test('nodes created together from the returned node all go after it, and the result stays', async () => {
  const { creation, at, code, nodeId, store, refused } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  // Only the first reads the returned value: none has to be last.
  creation.createNodes(
    [
      { placement: at(60, 200), expression: 'node1.abs' },
      { placement: at(60, 260), expression: 'item + 3' },
    ],
    undefined,
    target,
  )
  expect(refused).toEqual([])
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        node1 = gross.round
        node2 = node1.abs
        sum1 = item + 3
        node1`),
  )
})

test('a node created from a line that is not returned, or from a parameter, goes before the returned line', async () => {
  const { creation, code, nodeId, store, frame, hostId } = await frameOf(BLOCK, {
    gross: 'item * 2',
  })
  const gross = nodeId('gross')
  const grossPort = store.db.getNodeFirstOutputPort(gross)
  const fromLine = creation.targetFrom(grossPort, gross)
  // Neither is made from the result; each says what the new node is made from, by its name.
  expect(fromLine).toEqual({
    block: { kind: 'frame', host: hostId },
    insertion: undefined,
    source: { name: 'gross', binding: grossPort },
  })
  const item = frame().inputs[0]!.source.id
  const fromParameter = creation.targetFrom(item)
  expect(fromParameter).toEqual({
    block: { kind: 'frame', host: hostId },
    insertion: undefined,
    source: { name: 'item', binding: item },
  })
  creation.createNodes(
    [{ placement: { type: 'source', node: gross }, expression: 'gross + 1' }],
    undefined,
    fromLine,
  )
  expect(code()).toContain(`gross = item * 2
        sum1 = gross + 1
        gross.round`)
})

test('a node created from a value of the method is written in the method', async () => {
  const { creation, nodeId, store } = await frameOf(BLOCK, { prices: '[12.5, 8, 20]' })
  const prices = nodeId('prices')
  const port = store.db.getNodeFirstOutputPort(prices)
  expect(creation.targetFrom(port, prices)).toEqual({
    block: { kind: 'method' },
    source: { name: 'prices', binding: port },
  })
})

// === A one-line lambda ===

test('a one-line lambda is rewritten to block form when it gets a second line', async () => {
  const { creation, inFrame, at, code, nodeId, frame } = await frameOf(
    'prices.map item-> item * 2',
    {
      body: 'item * 2',
    },
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.map item->
        sum1 = item + 1
        item * 2`),
  )
  await nextTick()
  // The line that was the lambda's body keeps its node.
  expect(frame().body.map((line) => line.externalId)[1]).toBe(nodeId('body'))
})

test('a one-line lambda added to from its expression: the expression is named, and still returned by that name', async () => {
  const { creation, at, code, nodeId, store, frame } = await frameOf('prices.map item-> item * 2', {
    body: 'item * 2',
  })
  const body = nodeId('body')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(body), body)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'prod1' })
  creation.createNodes([{ placement: at(60, 200), expression: 'prod1.round' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        prod1 = item * 2
        node1 = prod1.round
        prod1`),
  )
  await nextTick()
  expect(frame().body.map((line) => line.externalId)[0]).toBe(body)
  expect(frame().result).toMatchObject({ kind: 'name', name: 'prod1' })
  expect(store.frameOutputEdges.map((edge) => edge.source)).toEqual([
    store.db.nodeIdToNode.get(body)?.pattern?.id,
  ])
})

test('the arguments after a one-line lambda are kept: the lambda becomes the last argument', async () => {
  const { creation, inFrame, at, code, hostId, store } = await frameOf(
    'prices.map (item-> item * 2) on_problems=..Ignore',
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.map on_problems=..Ignore item->
        sum1 = item + 1
        item * 2`),
  )
  await nextTick()
  // The host is the same node, its frame still open.
  expect(store.db.getOpenNodeFrame(hostId)?.body).toHaveLength(2)
})

test('several named arguments after the lambda keep their order', async () => {
  const { creation, inFrame, at, code } = await frameOf(
    'prices.each_with (item-> item * 2) first=1 second=2',
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.each_with first=1 second=2 item->
        sum1 = item + 1
        item * 2`),
  )
})

test('a one-line lambda in parentheses as the last argument loses the parentheses', async () => {
  const { creation, inFrame, at, code } = await frameOf('prices.fold 0 (acc-> item-> acc + item)')
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.fold 0 acc-> item->
        sum1 = item + 1
        acc + item`),
  )
})

test('a curried lambda whose inner lambda is in parentheses loses them', async () => {
  const { creation, inFrame, at, code } = await frameOf('prices.fold 0 acc-> (item-> acc + item)')
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.fold 0 acc-> item->
        sum1 = item + 1
        acc + item`),
  )
})

test('a one-line lambda followed by a positional argument is not given a line: nothing changes', async () => {
  const host = 'prices.combine (item-> item * 2) 5'
  const { creation, inFrame, at, code, created, refused } = await frameOf(host)
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  await nextTick()
  expect(created).toEqual([])
  expect(refused).toHaveLength(1)
})

test('a one-line lambda of a call written in parentheses is not given a line: nothing changes', async () => {
  const host = '(prices.map item-> item * 2)'
  const { creation, inFrame, at, code, refused } = await frameOf(host)
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  expect(refused).toHaveLength(1)
})

// === A body whose result is a name, or nothing ===

const NAMED = `prices.map item->
        gross = item * 2
        gross`

test('in a body that returns a value by name, a new node goes before the name', async () => {
  const { creation, inFrame, at, code, frame } = await frameOf(NAMED)
  expect(frame().result).toMatchObject({ kind: 'name', name: 'gross' })
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        sum1 = item + 1
        gross`),
  )
})

test('a node created from the value returned by name goes before the name, which stays returned', async () => {
  const { creation, at, code, nodeId, store, frame } = await frameOf(NAMED, { gross: 'item * 2' })
  const gross = nodeId('gross')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(gross), gross)
  expect(target.insertion).toBeUndefined()
  creation.createNodes([{ placement: at(60, 200), expression: 'gross.round' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        node1 = gross.round
        gross`),
  )
  await nextTick()
  expect(frame().result).toMatchObject({ kind: 'name', name: 'gross' })
  expect(store.frameOutputEdges.map((edge) => edge.source)).toEqual([
    store.db.nodeIdToNode.get(gross)?.pattern?.id,
  ])
})

test('a node created from the parameter a pass-through function returns makes it a block that still returns the parameter', async () => {
  const { creation, at, code, frame, store } = await frameOf('prices.map item-> item')
  expect(frame().body).toEqual([])
  const target = creation.targetFrom(frame().inputs[0]!.source.id)
  expect(target.insertion).toBeUndefined()
  creation.createNodes([{ placement: at(60, 200), expression: 'item.round' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        node1 = item.round
        item`),
  )
  await nextTick()
  expect(frame().result).toMatchObject({ kind: 'name', name: 'item' })
  // The edge into `return` still starts at the parameter's chip, on the host's row.
  expect(store.frameOutputEdges.map((edge) => edge.source)).toEqual([frame().inputs[0]!.source.id])
})

test('a node created from the parameter of a pass-through function before a named argument moves the function last, as any first line does', async () => {
  const { creation, at, code, frame } = await frameOf(
    'prices.map (item-> item) on_problems=..Ignore',
  )
  const target = creation.targetFrom(frame().inputs[0]!.source.id)
  creation.createNodes([{ placement: at(60, 200), expression: 'item.round' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map on_problems=..Ignore item->
        node1 = item.round
        item`),
  )
})

test('a node created from the parameter of a pass-through function is refused where the function cannot be a block', async () => {
  const host = 'prices.map (item-> item) on_problems=..Ignore'
  const { creation, at, code, frame, refused } = await frameOf(host, {}, { parameters: null })
  const target = creation.targetFrom(frame().inputs[0]!.source.id)
  creation.createNodes([{ placement: at(60, 200), expression: 'item.round' }], undefined, target)
  expect(code()).toBe(method(host))
  expect(refused).toHaveLength(1)
})

test('a node created with nothing selected in a pass-through function goes before the returned name', async () => {
  const { creation, inFrame, at, code } = await frameOf('prices.map item-> item')
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.map item->
        sum1 = item + 1
        item`),
  )
})

test('in a body that returns nothing, a new node goes at the end and nothing is returned still', async () => {
  const { creation, inFrame, at, code, frame } = await frameOf(`prices.map item->
        gross = item * 2
        net = gross - 1`)
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        net = gross - 1
        sum1 = item + 1`),
  )
  await nextTick()
  expect(frame().result).toEqual({ kind: 'none' })
})

// === Places and undo ===

test('a new node is saved at its place in the frame, with the places of the frame’s other lines', async () => {
  const { creation, inFrame, at, created, positionOf, nodeId, store } = await frameOf(BLOCK, {
    gross: 'item * 2',
    round: 'gross.round',
  })
  const stacked = (name: 'gross' | 'round') => store.db.nodeIdToNode.get(nodeId(name))!.position
  const before = { gross: stacked('gross'), round: stacked('round') }
  creation.createNodes([{ placement: at(80, 240), expression: 'item + 1' }], undefined, inFrame)
  await nextTick()
  await nextTick()
  expect(created).toHaveLength(1)
  expect(positionOf(created[0]!)).toEqual({ x: 80, y: 240, inFrame: true })
  expect(store.db.blockOf(created[0]!)).toEqual(inFrame.block)
  // The lines that were stacked stay where they were drawn, now with saved places.
  expect(positionOf(nodeId('gross'))).toMatchObject({ inFrame: true })
  expect(stacked('gross')).toEqual(before.gross)
  expect(stacked('round')).toEqual(before.round)
})

/** The frame of {@link BLOCK} with its lines measured (160 by 32), as the editor has them. */
async function measuredBlock() {
  const ctx = await frameOf(BLOCK, { gross: 'item * 2', round: 'gross.round' })
  const { store, hostId, nodeId } = ctx
  for (const [id, node] of store.db.nodeIdToNode.entries())
    store.nodeRects.set(id, new Rect(node.position, new Vec2(160, 32)))
  // The host's rectangle is the whole box, as `GraphNode` reports it for an open frame.
  store.nodeRects.set(hostId, store.openFrames.get(hostId)!.layout.rect)
  const layout = () => store.openFrames.get(hostId)!.layout
  /** The place of a line in the frame, as drawn. */
  const placeOf = (name: 'gross' | 'round') =>
    store.db.nodeIdToNode.get(nodeId(name))!.position.sub(layout().contentOrigin)
  return { ...ctx, layout, placeOf }
}

test('a node created below its source in a frame is the next free line down its column', async () => {
  const { creation, created, positionOf, nodeId, store, placeOf } = await measuredBlock()
  const gross = nodeId('gross')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(gross), gross)
  creation.createNodes(
    [{ placement: { type: 'source', node: gross }, expression: 'gross + 1' }],
    undefined,
    target,
  )
  await nextTick()
  // The place below `gross` is taken by `round`: on the graph the node would go right of it; in a
  // frame it goes below it, in the same column, with the gap of the stack (40).
  expect(positionOf(created[0]!)).toEqual({
    x: placeOf('gross').x,
    y: placeOf('round').y + 32 + 40,
    inFrame: true,
  })
})

test('a new node is never left of the column the frame’s lines stand in', async () => {
  const { creation, inFrame, at, created, positionOf, placeOf } = await measuredBlock()
  creation.createNodes([{ placement: at(10, 300), expression: 'item + 1' }], undefined, inFrame)
  await nextTick()
  expect(positionOf(created[0]!)).toEqual({ x: placeOf('gross').x, y: 300, inFrame: true })
})

test('a node put at the pointer too close to a line keeps the gap of the stack from it', async () => {
  const { creation, inFrame, at, created, positionOf, placeOf } = await measuredBlock()
  // 16 px below the last line, and left of it: where a click in the frame and Enter put it.
  const round = placeOf('round')
  creation.createNodes(
    [{ placement: at(round.x - 34, round.y + 48), expression: 'item + 1' }],
    undefined,
    inFrame,
  )
  await nextTick()
  expect(positionOf(created[0]!)).toEqual({ x: round.x, y: round.y + 32 + 40, inFrame: true })
})

test('a node put at the pointer onto a line is moved below it, not left on it', async () => {
  const { creation, inFrame, at, created, positionOf, placeOf } = await measuredBlock()
  const gross = placeOf('gross')
  const round = placeOf('round')
  creation.createNodes(
    [{ placement: at(gross.x + 20, gross.y + 10), expression: 'item + 1' }],
    undefined,
    inFrame,
  )
  await nextTick()
  // Below `gross` is `round`, so it goes below that.
  expect(positionOf(created[0]!)).toEqual({ x: gross.x + 20, y: round.y + 32 + 40, inFrame: true })
})

test('nodes placed together that reach left of the column are moved right as one', async () => {
  const { creation, inFrame, at, created, positionOf, placeOf } = await measuredBlock()
  const column = placeOf('gross').x
  creation.createNodes(
    [
      { placement: at(200, 300), expression: 'item + 1' },
      { placement: at(column - 60, 380), expression: 'item + 2' },
    ],
    undefined,
    inFrame,
  )
  await nextTick()
  // The second would be 60 px left of the column: both move 60 px right, keeping their arrangement.
  expect(created.map(positionOf)).toEqual([
    { x: 260, y: 300, inFrame: true },
    { x: column, y: 380, inFrame: true },
  ])
})

test('nodes created on the graph still go right of a taken place, and where the pointer is', async () => {
  const { creation, created, positionOf, nodeId, store } = await measuredBlock()
  const prices = [...store.db.nodeIdToNode.entries()].find(
    ([, node]) => node.pattern?.code() === 'prices',
  )![0]
  const result = nodeId('host')
  store.nodeRects.set(prices, new Rect(new Vec2(100, -22), new Vec2(160, 32)))
  // Below `prices` is the host: the node goes right of the host's box.
  creation.createNodes([{ placement: { type: 'source', node: prices }, expression: 'prices.sum' }])
  await nextTick()
  const hostRect = store.nodeRects.get(result)!
  expect(positionOf(created[0]!)).toEqual({ x: hostRect.right + 40, y: 50, home: true })
  // A place given by the pointer is taken as it is, even on a node.
  creation.createNodes([
    { placement: { type: 'fixed', position: new Vec2(110, -20) }, expression: 'prices.length' },
  ])
  await nextTick()
  expect(positionOf(created[1]!)).toEqual({ x: 110, y: -20, home: true })
})

test('undoing a node made from the returned line takes the line’s name and the returned name back, and the graph follows', async () => {
  const { creation, at, code, nodeId, store, module, hostId } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  assert('doc' in module)
  // The app's undo manager: the module's `nodes` map, the user's actions (`ModuleStore`).
  const undo = new NodesUndoManager(module.doc.getMap('nodes'))
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  const returned = nodeId('round')
  const bodyIds = () => store.db.getOpenNodeFrame(hostId)!.body.map((line) => line.externalId)
  const linesInDb = () =>
    [...store.db.nodeIdToNode.entries()].filter(([, node]) => node.frameHost === hostId)
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  await nextTick()
  expect(bodyIds()).toHaveLength(3)
  // The line that was returned has a name now, and an output port for it; it is still returned.
  expect(store.db.nodeIdToNode.get(returned)?.pattern?.code()).toBe('node1')
  expect([...store.db.nodeOutputPorts.lookup(returned)]).toHaveLength(1)
  expect(store.frameOutputEdges.map((edge) => edge.source)).toEqual([
    store.db.nodeIdToNode.get(returned)?.pattern?.id,
  ])
  // One step: the name, the new line and the returned name go together.
  undo.undo()
  await nextTick()
  await nextTick()
  expect(code()).toBe(method(BLOCK))
  // The same node is the returned line again, with no name and no port; the new node is gone.
  expect(bodyIds()).toHaveLength(2)
  expect(bodyIds()[1]).toBe(returned)
  expect(linesInDb()).toHaveLength(2)
  expect(store.db.nodeIdToNode.get(returned)?.pattern).toBeUndefined()
  expect([...store.db.nodeOutputPorts.lookup(returned)]).toEqual([])
  expect(store.frameOutputEdges.map((edge) => edge.sourceNodeId)).toEqual([returned])
  undo.redo()
  await nextTick()
  await nextTick()
  expect(bodyIds()).toHaveLength(3)
  expect(store.db.nodeIdToNode.get(returned)?.pattern?.code()).toBe('node1')
})

test.each([
  ['a one-line lambda', 'prices.map item-> item * 2'],
  [
    'a one-line lambda before a named argument',
    'prices.map (item-> item * 2) on_problems=..Ignore',
  ],
])(
  'undoing the first line added to %s brings the one-line lambda and its node back',
  async (_, host) => {
    const { creation, inFrame, at, code, nodeId, store, module, hostId } = await frameOf(host, {
      body: 'item * 2',
    })
    assert('doc' in module)
    const undo = new NodesUndoManager(module.doc.getMap('nodes'))
    for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
    const linesInDb = () =>
      [...store.db.nodeIdToNode.entries()]
        .filter(([, node]) => node.frameHost === hostId)
        .map(([id]) => id)
    expect(linesInDb()).toEqual([nodeId('body')])
    creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
    await nextTick()
    await nextTick()
    // The host is the same node, its frame open, with two lines now.
    expect(store.openFrames.has(hostId)).toBe(true)
    expect(linesInDb()).toHaveLength(2)
    undo.undo()
    await nextTick()
    await nextTick()
    expect(code()).toBe(method(host))
    expect(store.db.nodeIdToNode.has(hostId)).toBe(true)
    expect(store.openFrames.has(hostId)).toBe(true)
    expect(store.db.getOpenNodeFrame(hostId)?.isBlock).toBe(false)
    expect(linesInDb()).toEqual([nodeId('body')])
    undo.redo()
    await nextTick()
    await nextTick()
    expect(store.openFrames.has(hostId)).toBe(true)
    expect(linesInDb()).toHaveLength(2)
  },
)

test('a frame opened by the user stays open when the first line added to its one-line lambda is undone', async () => {
  const host = 'prices.map (item-> item * 2) on_problems=..Ignore'
  const { creation, inFrame, at, code, store, module, hostId } = await frameOf(host)
  assert('doc' in module)
  const undo = new NodesUndoManager(module.doc.getMap('nodes'))
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  // Closed and opened again, as the user opens it: the opening is a step of its own.
  store.setNodeFrame(hostId, { open: false, call: 1 })
  await nextTick()
  undo.stopCapturing()
  store.setNodeFrame(hostId, { open: true, call: 1 })
  await nextTick()
  undo.stopCapturing()
  expect(store.openFrames.has(hostId)).toBe(true)
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  await nextTick()
  await nextTick()
  expect(store.db.getOpenNodeFrame(hostId)?.body).toHaveLength(2)
  undo.stopCapturing()
  undo.undo()
  await nextTick()
  await nextTick()
  expect(code()).toBe(method(host))
  expect(store.db.nodeIdToNode.get(hostId)?.frame).toMatchObject({ open: true })
  expect(store.openFrames.has(hostId)).toBe(true)
})

test('nodes created in the method are unchanged: no target means the method’s body', async () => {
  const { creation, code } = await frameOf(BLOCK)
  creation.createNodes([
    { placement: { type: 'fixed', position: new Vec2(500, 500) }, expression: '1 + 1' },
  ])
  expect(code()).toBe(`main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    sum1 = 1 + 1
    result
`)
})

// === Review round 1 ===

// --- The target is read again when the lines are written ---

test('two creations from the returned line in one tick: the second reads the line by the name the first gave it', async () => {
  const { creation, at, code, nodeId, store, refused } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  // Both are asked for in one handler (a visualization's "create components"), with the target
  // decided before either is written; the graph database reads the first only after the tick.
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  creation.createNodes([{ placement: at(60, 260), expression: 'node1.negate' }], undefined, target)
  expect(refused).toEqual([])
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        node1 = gross.round
        node2 = node1.abs
        node3 = node1.negate
        node1`),
  )
})

test('a node made from the value returned by name, the result changed since, goes before the new result', async () => {
  const { creation, at, code, nodeId, store, module, frame } = await frameOf(NAMED, {
    gross: 'item * 2',
  })
  const gross = nodeId('gross')
  // The component browser opens from `gross`, which the function returns by name...
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(gross), gross)
  expect(target.insertion).toBeUndefined()
  // ... and another edit (an undo, the code editor, another client) changes the returned line.
  module.edit((edit: Ast.MutableModule) => {
    edit.getVersion(returnedExpression(frame())!).replace(Ast.parseExpression('item * 7', edit)!)
    return Ok()
  })
  await nextTick()
  creation.createNodes([{ placement: at(60, 200), expression: 'gross.round' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        node1 = gross.round
        item * 7`),
  )
})

test('a name chosen for the returned line and taken since is replaced by a free one', async () => {
  const { creation, at, code, nodeId, store } = await frameOf(BLOCK, { round: 'gross.round' })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'node1' })
  // While the browser is open, another edit binds the name.
  creation.createNodes([
    {
      placement: { type: 'fixed', position: new Vec2(500, 500) },
      expression: '5',
      binding: 'node1',
    },
  ])
  await nextTick()
  expect(code()).toContain('    node1 = 5\n')
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  expect(code()).toContain(`prices.map item->
        gross = item * 2
        node2 = gross.round
        node3 = node2.abs
        node2`)
})

test('a creation from the result of another function than the frame has now is refused: its source is not there to read', async () => {
  const { creation, at, code, nodeId, store, refused, created } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  assert(target.insertion?.kind === 'fromResult')
  const stale = { ...target, insertion: { ...target.insertion, lambda: 'ast:gone' as Ast.AstId } }
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, stale)
  // Written before the result, `node1.abs` would read a name nothing defines.
  expect(code()).toBe(method(BLOCK))
  await nextTick()
  expect(created).toEqual([])
  expect(refused).toHaveLength(1)
})

// --- Nothing is named for a node not made from the returned value ---

test('a node created from the returned node whose code does not read it goes before the returned line, which gets no name', async () => {
  const { creation, at, code, nodeId, store, frame } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  // The browser is opened from the returned node; the user clears the input and types other code.
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  creation.createNodes([{ placement: at(60, 200), expression: 'item * 3' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        prod1 = item * 3
        gross.round`),
  )
  await nextTick()
  expect(frame().result).toEqual({ kind: 'node', id: returned })
})

test('a node created from the value returned by name whose code does not read it leaves the name returned', async () => {
  const { creation, at, code, nodeId, store } = await frameOf(NAMED, { gross: 'item * 2' })
  const gross = nodeId('gross')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(gross), gross)
  creation.createNodes([{ placement: at(60, 200), expression: 'item * 3' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        prod1 = item * 3
        gross`),
  )
})

// --- Nothing to create ---

test.each([
  [
    'a one-line lambda before a named argument',
    'prices.map (item-> item * 2) on_problems=..Ignore',
  ],
  ['a block', BLOCK],
])('a creation in which no expression parses changes nothing in %s', async (_, host) => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { creation, inFrame, at, code, created, refused, store, hostId } = await frameOf(host)
    const frame = store.db.getOpenNodeFrame(hostId)!
    const returned = frame.output && asNodeIdOf(frame.output.externalId)
    const target =
      returned ? creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned) : inFrame
    creation.createNodes([{ placement: at(60, 200), expression: '' }], undefined, inFrame)
    creation.createNodes([{ placement: at(60, 200), expression: '' }], undefined, target)
    expect(code()).toBe(method(host))
    await nextTick()
    expect(created).toEqual([])
    // An expression that does not parse is no refusal of the frame's.
    expect(refused).toEqual([])
  } finally {
    error.mockRestore()
  }
})

// --- The names `inSameEdit` is given ---

test('`inSameEdit` is given a name for every new node, also for nodes made from the returned value', async () => {
  const { creation, at, nodeId, store, inFrame } = await frameOf(BLOCK, { round: 'gross.round' })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  const names: string[][] = []
  const nodes = (first: string, second: string) => [
    { placement: at(60, 200), expression: first },
    { placement: at(60, 260), expression: second },
  ]
  creation.createNodes(nodes('item + 1', 'item + 2'), (_, given) => names.push([...given]), inFrame)
  creation.createNodes(
    nodes('node1.abs', 'node1.negate'),
    (_, given) => names.push([...given]),
    target,
  )
  expect(names).toEqual([
    ['sum1', 'sum2'],
    ['node2', 'node3'],
  ])
})

// --- Undo ---

test('two creations in a row inside the undo manager’s capture window undo together, in a frame as in the method', async () => {
  const { creation, inFrame, at, code, module } = await frameOf(BLOCK)
  assert('doc' in module)
  const undo = new NodesUndoManager(module.doc.getMap('nodes'))
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  const inMethod = (expression: string) =>
    creation.createNodes([
      { placement: { type: 'fixed', position: new Vec2(500, 500) }, expression },
    ])
  inMethod('1 + 1')
  inMethod('2 + 2')
  const methodSteps = undo.undoStack.length
  undo.undo()
  expect(code()).toBe(method(BLOCK))
  undo.stopCapturing()
  const before = undo.undoStack.length
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  creation.createNodes([{ placement: at(60, 260), expression: 'item + 2' }], undefined, inFrame)
  // The frame's creations are captured as the method's are: no more steps, no fewer.
  expect(undo.undoStack.length - before).toBe(methodSteps)
  undo.undo()
  expect(code()).toBe(method(BLOCK))
})

// --- The call's other arguments when a one-line lambda becomes a block ---

test.each([
  ['an application', '(on_problems = choose_policy 0)', 'on_problems=(choose_policy 0)'],
  ['an operator expression', '(on_problems = 1 + 2)', 'on_problems=(1 + 2)'],
  ['a negative number', '(on_problems = -1)', 'on_problems=(-1)'],
  ['a nested named argument', '(on_problems = f (x = 1))', 'on_problems=(f (x = 1))'],
  ['a value in parentheses already', 'on_problems=(f 1)', 'on_problems=(f 1)'],
  ['two named arguments', '(a = f 1) (b = g 2)', 'a=(f 1) b=(g 2)'],
  ['a plain value written in parentheses', '(on_problems = ..Ignore)', 'on_problems=..Ignore'],
])(
  'a named argument moved before the function keeps its value whole: %s',
  async (_, written, moved) => {
    const host = `prices.map (item-> item * 2) ${written}`
    const { creation, inFrame, at, code } = await frameOf(host)
    creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
    expect(code()).toBe(
      method(`prices.map ${moved} item->
        sum1 = item + 1
        item * 2`),
    )
    // The call reads back with the same arguments, the function last.
    const call = hostCall(code())
    expect(argumentsOf(call)).toEqual([...argumentsOf(Ast.parseExpression(host)!).slice(1), 'fn'])
  },
)

test('a function followed by a named argument whose value is a function is not given a line: nothing changes', async () => {
  // Moved before it, the other function would be the call's first, and so the frame.
  const host = 'prices.map (item-> item * 2) (on_problems = x-> x)'
  const { creation, inFrame, at, code, refused } = await frameOf(host)
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  expect(refused).toHaveLength(1)
})

/** The call of the `result` line in `code`. */
function hostCall(code: string): Ast.Expression {
  const root = Ast.parseModule(code)
  let call: Ast.Expression | undefined
  Ast.visitRecursive(root, (ast) => {
    if (ast instanceof Ast.Assignment && ast.pattern.code() === 'result') call = ast.expression
    return call == null
  })
  assert(call != null)
  return call
}

/** The call's arguments, `name=value` or `value` without its parentheses; `fn` for a lambda. */
function argumentsOf(call: Ast.Ast): string[] {
  const args: string[] = []
  for (; call instanceof Ast.App; call = call.function) {
    const value = Ast.unwrapGroups(call.argument)
    const code = value.code().includes('->') ? 'fn' : value.code()
    const name = call.argumentName?.code()
    args.unshift(name != null ? `${name}=${code}` : code)
  }
  return args
}

// --- A one-line body continued on the next line ---

test.each([
  ['at the body’s indentation', 'prices.map item-> item\n        . round'],
  ['deeper', 'prices.map item-> item\n            . round'],
])(
  'a one-line function continued on the next line by an operator (%s) is not given a line: nothing changes',
  async (_, host) => {
    const { creation, inFrame, at, code, refused, created } = await frameOf(host)
    creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
    expect(code()).toBe(method(host))
    await nextTick()
    expect(created).toEqual([])
    expect(refused).toHaveLength(1)
  },
)

// --- Indentation ---

/**
 * Insert the line `extra = 1` into the function of the `result` line of `code`, and return the
 * module's code. Asserts that the function's lines read back as `lines`, in that order.
 */
function insertLine(
  code: string,
  lines: string[],
  insertion: SettledInsertion = { kind: 'beforeResult' },
): string {
  const root = Ast.parseModule(code)
  const edit = root.module
  const call = edit.getVersion(hostCall2(root))
  const frame = functionFrameOf(call)
  assert(frame != null)
  const line =
    insertion.kind === 'beforeResult' ?
      Ast.Assignment.new('extra' as Ast.Identifier, Ast.parseExpression('1', edit)!, { edit })
    : Ast.Assignment.new('more' as Ast.Identifier, Ast.parseExpression('extra.abs', edit)!, {
        edit,
      })
  const inserted = insertFrameStatements(edit, frame, call, [line], insertion)
  expect(inserted.ok).toBe(true)
  const written = edit.root()!.code()
  const reparsed = functionFrameOf(hostCall(written))
  expect([...(reparsed?.block?.statements() ?? [])].map((statement) => statement.code())).toEqual(
    lines,
  )
  return written
}

function hostCall2(root: Ast.Ast): Ast.Expression {
  let call: Ast.Expression | undefined
  Ast.visitRecursive(root, (ast) => {
    if (ast instanceof Ast.Assignment && ast.pattern.code() === 'result') call = ast.expression
    return call == null
  })
  assert(call != null)
  return call
}

test('a line added to a body indented by six under a call indented by four stands with the body’s lines', () => {
  expect(
    insertLine(
      'main =\n    result = xs.map item->\n          gross = item * 2\n          gross.round\n    result\n',
      ['gross = item * 2', 'extra = 1', 'gross.round'],
    ),
  ).toBe(
    'main =\n    result = xs.map item->\n          gross = item * 2\n          extra = 1\n          gross.round\n    result\n',
  )
})

test('a line added to a body in a module indented by two stands with the body’s lines', () => {
  expect(
    insertLine(
      'main =\n  result = xs.map item->\n    gross = item * 2\n    gross.round\n  result\n',
      ['gross = item * 2', 'extra = 1', 'gross.round'],
    ),
  ).toBe(
    'main =\n  result = xs.map item->\n    gross = item * 2\n    extra = 1\n    gross.round\n  result\n',
  )
})

test('a line added to the function of a call in a deeper block stands with the body’s lines', () => {
  expect(
    insertLine(
      'main =\n    if x then y else\n        result = xs.map item->\n              gross = item * 2\n              gross.round\n        result\n',
      ['gross = item * 2', 'extra = 1', 'gross.round'],
    ),
  ).toBe(
    'main =\n    if x then y else\n        result = xs.map item->\n              gross = item * 2\n              extra = 1\n              gross.round\n        result\n',
  )
})

test('the lines made from a result in a body indented by six stand with the body’s lines, and so does the returned name', () => {
  expect(
    insertLine(
      'main =\n    result = xs.map item->\n          gross = item * 2\n          gross.round\n    result\n',
      ['gross = item * 2', 'extra = gross.round', 'more = extra.abs', 'extra'],
      { kind: 'afterResult', binding: 'extra' as Ast.Identifier },
    ),
  ).toBe(
    'main =\n    result = xs.map item->\n          gross = item * 2\n          extra = gross.round\n          more = extra.abs\n          extra\n    result\n',
  )
})

test('the lines made from the result of a one-line lambda under an indented call: the block keeps the result', () => {
  expect(
    insertLine(
      'main =\n    if x then y else\n        result = xs.map a-> a + 1\n        result\n',
      ['extra = a + 1', 'more = extra.abs', 'extra'],
      { kind: 'afterResult', binding: 'extra' as Ast.Identifier },
    ),
  ).toBe(
    'main =\n    if x then y else\n        result = xs.map a->\n            extra = a + 1\n            more = extra.abs\n            extra\n        result\n',
  )
})

test('the block of a one-line lambda is indented under a call that is itself indented', () => {
  expect(
    insertLine(
      'main =\n    if x then y else\n        result = xs.map a-> a + 1\n        result\n',
      ['extra = 1', 'a + 1'],
    ),
  ).toBe(
    'main =\n    if x then y else\n        result = xs.map a->\n            extra = 1\n            a + 1\n        result\n',
  )
})

// --- A name read where the edited line is ---

test('a name is resolved where the line that reads it is, not to a later line of the frame that binds it', async () => {
  const { store, nodeId, hostId } = await frameOf(
    `prices.map item->
        early = rate.abs
        rate = "late"
        early`,
    { early: 'rate.abs', late: '"late"', rate: '222' },
    '    rate = 222\n',
  )
  const block = { kind: 'frame', host: hostId } as const
  // Among the frame's lines alone, `rate` is the line below `early`...
  expect(store.db.resolveIdentifier('rate', block)).toEqual({ node: nodeId('late') })
  // ... but `early` reads the method's `rate`: the component browser editing `early` filters by
  // the type of that one.
  expect(store.db.resolveIdentifier('rate', block, nodeId('early'))).toEqual({
    node: nodeId('rate'),
  })
  // A line below the binding reads the frame's.
  expect(store.db.resolveIdentifier('item', block, nodeId('early'))).toMatchObject({
    parameter: expect.anything(),
  })
})

// --- The target of an open component browser over a replaced session ---

test('the target of a creation is carried over a session by external ids, and found again', async () => {
  const { creation, nodeId, store, inFrame, hostId } = await frameOf(BLOCK, {
    round: 'gross.round',
    gross: 'item * 2',
  })
  const lambda = store.db.getOpenNodeFrame(hostId)!.lambdaId
  const code = 'item -> gross = item * 2 gross . round'
  const returned = nodeId('round')
  const returnedPort = store.db.getNodeFirstOutputPort(returned)!
  const fromReturned = creation.targetFrom(returnedPort, returned)
  assert(fromReturned.insertion?.kind === 'fromResult')
  const carried = carryCreationTarget(fromReturned, store.db)
  expect(carried).toEqual({
    frame: { host: hostId, lambda, code },
    source: { name: 'node1', named: false, binding: undefined },
    fromResult: { binding: 'node1', returned, code: 'gross . round' },
  })
  const restored = restoreCreationTarget(carried, store.db)
  expect(restored).toEqual(fromReturned)
  // The browser is opened from the line again: its edge starts there, its type filters.
  expect(restoredSourcePort(restored!)).toBe(returnedPort)
  // Every draft of a frame says which function it was written in.
  expect(carryCreationTarget(inFrame, store.db)).toEqual({ frame: { host: hostId, lambda, code } })
  expect(restoreCreationTarget(carryCreationTarget(inFrame, store.db), store.db)).toEqual(inFrame)
  expect(restoredSourcePort(inFrame)).toBeUndefined()
  // A draft made from a value says which, by the identifier that binds its name.
  const gross = nodeId('gross')
  const grossPort = store.db.getNodeFirstOutputPort(gross)!
  const fromLine = creation.targetFrom(grossPort, gross)
  const carriedFromLine = carryCreationTarget(fromLine, store.db)
  expect(carriedFromLine).toEqual({
    frame: { host: hostId, lambda, code },
    source: {
      name: 'gross',
      named: true,
      binding: store.db.idToExternal(grossPort),
      at: { line: 'item * 2' },
    },
  })
  expect(restoreCreationTarget(carriedFromLine, store.db)).toEqual(fromLine)
  expect(restoredSourcePort(fromLine)).toBe(grossPort)
  // The method needs no keeping, unless the draft is made from one of its values.
  expect(carryCreationTarget({ block: { kind: 'method' } }, store.db)).toBeUndefined()
  expect(restoreCreationTarget(undefined, store.db)).toEqual({ block: { kind: 'method' } })
  const prices = [...store.db.nodeIdToNode.entries()].find(
    ([, node]) => node.pattern?.code() === 'prices',
  )![0]
  const fromPrices = creation.targetFrom(store.db.getNodeFirstOutputPort(prices), prices)
  expect(restoreCreationTarget(carryCreationTarget(fromPrices, store.db), store.db)).toEqual(
    fromPrices,
  )
})

test('a carried target is found again in a tree whose ids are new: the function and the result by their code, the source by its name', async () => {
  // A session replacement gives back the external ids of the ASTs that have node metadata only
  // (`module/carryOver.ts`): a function, an identifier and a line with no saved place get new ones.
  const { creation, nodeId, store, inFrame, hostId, frame } = await frameOf(BLOCK, {
    round: 'gross.round',
    gross: 'item * 2',
  })
  const lost = (n: number) => `00000000-0000-0000-0000-0000000dead${n}` as NodeId
  const code = 'item -> gross = item * 2 gross . round'
  const returned = nodeId('round')
  const fromReturned = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(
    restoreCreationTarget(
      {
        frame: { host: hostId, lambda: lost(1), code },
        source: { name: 'node1' as Ast.Identifier, named: false, binding: undefined },
        fromResult: {
          binding: 'node1' as Ast.Identifier,
          returned: lost(2),
          code: 'gross . round',
        },
      },
      store.db,
    ),
  ).toEqual(fromReturned)
  expect(
    restoreCreationTarget({ frame: { host: hostId, lambda: lost(1), code } }, store.db),
  ).toEqual(inFrame)
  const gross = nodeId('gross')
  const fromLine = creation.targetFrom(store.db.getNodeFirstOutputPort(gross), gross)
  expect(
    restoreCreationTarget(
      {
        frame: { host: hostId, lambda: lost(1), code },
        source: {
          name: 'gross' as Ast.Identifier,
          named: true,
          binding: lost(3),
          at: { line: 'item * 2' },
        },
      },
      store.db,
    ),
  ).toEqual(fromLine)
  const item = frame().inputs[0]!.source.id
  expect(
    restoreCreationTarget(
      {
        frame: { host: hostId, lambda: lost(1), code },
        source: {
          name: 'item' as Ast.Identifier,
          named: true,
          binding: lost(4),
          at: { parameter: 0 },
        },
      },
      store.db,
    ),
  ).toEqual(creation.targetFrom(item))
})

test('a carried target whose frame is closed or gone is no target: the draft is not written into the method', async () => {
  const { store, inFrame, hostId } = await frameOf(BLOCK)
  const carried = carryCreationTarget(inFrame, store.db)
  store.setNodeFrame(hostId, { open: false, call: 1 })
  await nextTick()
  expect(restoreCreationTarget(carried, store.db)).toBeUndefined()
  const gone = '00000000-0000-0000-0000-00000000dead' as NodeId
  expect(
    restoreCreationTarget({ frame: { ...carried!.frame!, host: gone } }, store.db),
  ).toBeUndefined()
})

test('a carried target whose frame holds another function now is no target: the draft is not written into the new one', async () => {
  const { store, inFrame, hostId, otherEdit, frame, code } = await frameOf(
    'prices.map item-> item * 2',
  )
  const carried = carryCreationTarget(inFrame, store.db)
  expect(carried?.frame?.code).toBe('item -> item * 2')
  expect(restoreCreationTarget(carried, store.db)).toEqual(inFrame)
  // The session's changes replace the host's function by another.
  await otherEdit((edit) =>
    edit.getVersion(frame().lambda).replace(Ast.parseExpression('other-> other + 1', edit)!),
  )
  await nextTick()
  expect(code()).toBe(method('prices.map other-> other + 1'))
  expect(store.db.getOpenNodeFrame(hostId)?.inputs.map((input) => input.name)).toEqual(['other'])
  expect(restoreCreationTarget(carried, store.db)).toBeUndefined()
})

test('a carried draft whose source, or the result it is made from, cannot be found again is dropped', async () => {
  const { store, hostId } = await frameOf(BLOCK)
  const lost = '00000000-0000-0000-0000-00000000dead' as NodeId
  const open = store.db.getOpenNodeFrame(hostId)!
  const frame = { host: hostId, lambda: open.lambdaId, code: undefined }
  // Written without them, the draft would read a name that means nothing, or another value.
  expect(
    restoreCreationTarget(
      {
        frame,
        source: { name: 'node1' as Ast.Identifier, named: false, binding: undefined },
        // Neither the id nor the code is the function's result now.
        fromResult: { binding: 'node1' as Ast.Identifier, returned: lost, code: 'gross.floor' },
      },
      store.db,
    ),
  ).toBeUndefined()
  expect(
    restoreCreationTarget(
      { frame, source: { name: 'missing' as Ast.Identifier, named: true, binding: lost } },
      store.db,
    ),
  ).toBeUndefined()
})

test('a carried draft whose source no longer has the name the draft reads it by is dropped', async () => {
  const { creation, store, nodeId, otherEdit } = await frameOf(BLOCK, { gross: 'item * 2' })
  const gross = nodeId('gross')
  const port = store.db.getNodeFirstOutputPort(gross)!
  const carried = carryCreationTarget(creation.targetFrom(port, gross), store.db)
  // The function reads the same but for the name: the draft's `gross` means nothing in it.
  await otherEdit((edit) => {
    const pattern = edit.getVersion(store.db.nodeIdToNode.get(gross)!.pattern!)
    assert(pattern instanceof Ast.MutableIdent)
    pattern.setToken('total' as Ast.Identifier)
  })
  await nextTick()
  expect(restoreCreationTarget(carried, store.db)).toBeUndefined()
  // Found by its id, the identifier is not looked for by name: a `gross` elsewhere is another value.
  expect(
    restoreCreationTarget(
      { ...carried!, frame: { ...carried!.frame!, code: undefined } },
      store.db,
    ),
  ).toBeUndefined()
})

// --- What a refusal logs ---

test('a refused creation is an edit logged as a warning: the user is told by the toast', async () => {
  const host = 'prices.combine (item-> item * 2) 5'
  const { creation, inFrame, at, refused, module } = await frameOf(host)
  const edit = vi.spyOn(module, 'edit')
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(refused).toHaveLength(1)
  // `ModuleStore.edit` logs a failed edit at the level it is given (an error by default).
  expect(edit).toHaveBeenLastCalledWith(
    expect.any(Function),
    expect.objectContaining({ logLevel: 'warn' }),
  )
})

// === Review round 2 ===

// --- 1. A draft reads its source, or is not written ---

test('a draft made from the returned line that is gone since is refused: nothing is written', async () => {
  const { creation, at, code, nodeId, store, frame, otherEdit, created, refused } = await frameOf(
    BLOCK,
    { round: 'gross.round' },
  )
  const returned = nodeId('round')
  // The browser opens from the returned line, which has no name: the draft reads it as `node1`...
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'node1' })
  // ... and another edit replaces the line.
  await otherEdit((edit) =>
    edit.getVersion(returnedExpression(frame())!).replace(Ast.parseExpression('item * 7', edit)!),
  )
  const before = code()
  expect(before).toContain('item * 7')
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  expect(code()).toBe(before)
  await nextTick()
  expect(created).toEqual([])
  expect(refused).toHaveLength(1)
})

test('a draft that does not read its source is written though the source is gone', async () => {
  const { creation, at, code, nodeId, store, frame, otherEdit, refused } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  await otherEdit((edit) =>
    edit.getVersion(returnedExpression(frame())!).replace(Ast.parseExpression('item * 7', edit)!),
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item * 3' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        prod1 = item * 3
        item * 7`),
  )
  expect(refused).toEqual([])
})

test('a draft made from the returned line whose name another edit took, the line gone, is refused', async () => {
  const { creation, at, code, nodeId, store, frame, otherEdit, refused } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  // `node1` now names another value, and the line the draft was made from is gone: written, the
  // draft would read the other value.
  creation.createNodes([
    {
      placement: { type: 'fixed', position: new Vec2(500, 500) },
      expression: '5',
      binding: 'node1',
    },
  ])
  await otherEdit((edit) =>
    edit.getVersion(returnedExpression(frame())!).replace(Ast.parseExpression('item * 7', edit)!),
  )
  const before = code()
  expect(before).toContain('    node1 = 5\n')
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  expect(code()).toBe(before)
  expect(refused).toHaveLength(1)
})

test('the line a draft was made from, still unnamed but no longer returned, is named and read by the draft', async () => {
  const { creation, at, code, nodeId, store, frame, otherEdit, refused } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  // Another edit adds a line below the one the browser was opened from.
  await otherEdit((edit) =>
    edit.getVersion(frame().block!).push(Ast.parseExpression('item * 9', edit)!),
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map item->
        gross = item * 2
        node1 = gross.round
        node2 = node1.abs
        item * 9`),
  )
  expect(refused).toEqual([])
})

test('a draft made from a value returned by name is refused when a later line took the name since', async () => {
  const { creation, at, code, nodeId, store, frame, otherEdit, refused } = await frameOf(NAMED, {
    gross: 'item * 2',
  })
  const gross = nodeId('gross')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(gross), gross)
  expect(target.insertion).toBeUndefined()
  // A line that binds the name again is written between the value and the line that returns it.
  await otherEdit((edit) =>
    edit
      .getVersion(frame().block!)
      .insert(
        1,
        Ast.Assignment.new('gross' as Ast.Identifier, Ast.parseExpression('5', edit)!, { edit }),
      ),
  )
  const before = code()
  expect(before).toContain('gross = item * 2\n        gross = 5\n        gross')
  creation.createNodes([{ placement: at(60, 200), expression: 'gross.round' }], undefined, target)
  expect(code()).toBe(before)
  expect(refused).toHaveLength(1)
})

test('on the graph, a node made from a value whose name a later line binds again is refused', async () => {
  const { creation, code, nodeId, store, refused, created } = await frameOf(
    BLOCK,
    { first: '111', second: '222' },
    '    a = 111\n    a = 222\n',
  )
  const first = nodeId('first')
  const fromFirst = creation.targetFrom(store.db.getNodeFirstOutputPort(first), first)
  expect(fromFirst.block).toEqual({ kind: 'method' })
  const before = code()
  // Written where new nodes go, `a.abs` would read the second `a`.
  creation.createNodes(
    [{ placement: { type: 'source', node: first }, expression: 'a.abs' }],
    undefined,
    fromFirst,
  )
  expect(code()).toBe(before)
  expect(refused).toHaveLength(1)
  // From the second, the name means the source.
  const second = nodeId('second')
  creation.createNodes(
    [{ placement: { type: 'source', node: second }, expression: 'a.abs' }],
    undefined,
    creation.targetFrom(store.db.getNodeFirstOutputPort(second), second),
  )
  expect(code()).toContain('    node1 = a.abs\n')
  await nextTick()
  expect(created).toHaveLength(1)
})

// --- 4. A read is a free occurrence of the name ---

test('a function whose parameter has the source’s name does not read the source: the result stays', async () => {
  const { creation, at, code, frame } = await frameOf('prices.map item-> item')
  // From the `item` chip, the user types `-> item + 1`: the draft is a function of its own `item`.
  const target = creation.targetFrom(frame().inputs[0]!.source.id)
  expect(target.insertion).toBeUndefined()
  creation.createNodes(
    [{ placement: at(60, 200), expression: 'item -> item + 1' }],
    undefined,
    target,
  )
  expect(code()).toBe(
    method(`prices.map item->
        node1 = item -> item + 1
        item`),
  )
  await nextTick()
  expect(frame().result).toMatchObject({ kind: 'name', name: 'item' })
})

test('a name taken since is replaced where the draft reads the source, by a name the draft does not use', async () => {
  const { creation, at, code, nodeId, store } = await frameOf(BLOCK, { round: 'gross.round' })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'node1' })
  creation.createNodes([
    {
      placement: { type: 'fixed', position: new Vec2(500, 500) },
      expression: '5',
      binding: 'node1',
    },
  ])
  await nextTick()
  // The draft has a function with parameters `node2`, and `node1`, which is not the source there.
  creation.createNodes(
    [
      {
        placement: at(60, 200),
        expression: 'node1 + ((node2 -> node1 + node2) 1) + ((node1 -> node1) 2)',
      },
    ],
    undefined,
    target,
  )
  expect(code()).toContain(`prices.map item->
        gross = item * 2
        node3 = gross.round
        sum1 = node3 + ((node2 -> node3 + node2) 1) + ((node1 -> node1) 2)
        node3`)
})

// --- 5. A new line's name ---

test('a new line of a frame is not given a name its function reads from outside', async () => {
  // `node1` is a value of the module, read by the function.
  const { creation, inFrame, at, code } = await frameOf(
    `prices.map item->
        item + node1`,
    {},
    { tail: 'node1 = 42\n' },
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item.round' }], undefined, inFrame)
  expect(code()).toContain(`prices.map item->
        node2 = item.round
        item + node1`)
})

test('the name chosen for the returned line is not one its function reads from outside', async () => {
  const { creation, nodeId, store } = await frameOf(
    `prices.map item->
        gross = item * node1
        gross.round`,
    { round: 'gross.round' },
    { tail: 'node1 = 42\n' },
  )
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'node2' })
})

test('a name another method uses for a value of its own is free here: the draft keeps the name it was written with', async () => {
  const { creation, at, code, nodeId, store } = await frameOf(
    BLOCK,
    { round: 'gross.round' },
    { tail: 'other =\n    node1 = 1\n    node1\n' },
  )
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'node1' })
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  expect(code()).toContain(`prices.map item->
        gross = item * 2
        node1 = gross.round
        node2 = node1.abs
        node1`)
})

// --- 7. A one-line function that returns its parameter, given a line from it ---

test('a one-line function written without spaces, given a line from its parameter, is a block that still returns the parameter', async () => {
  const { creation, at, code, frame } = await frameOf('prices.map (x->x)')
  const target = creation.targetFrom(frame().inputs[0]!.source.id)
  expect(target.insertion).toBeUndefined()
  creation.createNodes([{ placement: at(60, 200), expression: 'x + 1' }], undefined, target)
  expect(code()).toBe(
    method(`prices.map x->
        sum1 = x + 1
        x`),
  )
  await nextTick()
  expect(frame().result).toMatchObject({ kind: 'name', name: 'x' })
  expect(frame().inputs.map((input) => input.name)).toEqual(['x'])
})

// --- 2. The function moved behind the call's named arguments ---

test('a function is not moved behind an argument named as the parameter it fills: nothing changes', async () => {
  // `wrap f = add (f 1)`, `add n f = n + f`: `f=10` after the function is `add`'s; before it, `wrap`'s.
  const host = 'prices.wrap (x-> x + 1) f=10'
  const { creation, inFrame, at, code, refused, created } = await frameOf(
    host,
    {},
    { parameters: ['f'] },
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'x + 2' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  await nextTick()
  expect(created).toEqual([])
  expect(refused).toHaveLength(1)
})

test('a function is moved behind named arguments that are not the parameter it fills', async () => {
  const { creation, inFrame, at, code, refused } = await frameOf(
    'prices.wrap (x-> x + 1) g=10',
    {},
    { parameters: ['f', 'g'] },
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'x + 2' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.wrap g=10 x->
        sum1 = x + 2
        x + 1`),
  )
  expect(refused).toEqual([])
})

test('a function given without a name is not moved behind named arguments while its call is not known', async () => {
  const host = 'prices.map (item-> item * 2) on_problems=..Ignore'
  const { creation, inFrame, at, code, refused } = await frameOf(host, {}, { parameters: null })
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  expect(refused).toHaveLength(1)
})

test('a last argument needs no call information to become a block: nothing moves', async () => {
  const { creation, inFrame, at, code, refused } = await frameOf(
    'prices.map on_problems=..Ignore (item-> item * 2)',
    {},
    { parameters: null },
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(
    method(`prices.map on_problems=..Ignore item->
        sum1 = item + 1
        item * 2`),
  )
  expect(refused).toEqual([])
})

// --- 11. Nodes placed together move together ---

test('nodes placed side by side onto a line move down as one', async () => {
  const { creation, inFrame, at, created, positionOf, placeOf } = await measuredBlock()
  const gross = placeOf('gross')
  const round = placeOf('round')
  // The first is over `gross`; the second, 220 px right of it, is clear of every line.
  creation.createNodes(
    [
      { placement: at(gross.x, gross.y + 10), expression: 'item + 1' },
      { placement: at(gross.x + 220, gross.y + 10), expression: 'item + 2' },
    ],
    undefined,
    inFrame,
  )
  await nextTick()
  const below = round.y + 32 + 40
  expect(created.map(positionOf)).toEqual([
    { x: gross.x, y: below, inFrame: true },
    { x: gross.x + 220, y: below, inFrame: true },
  ])
})

test('nodes asked for the same place in a frame are still put one below the other', async () => {
  const { creation, inFrame, at, created, positionOf } = await measuredBlock()
  creation.createNodes(
    [
      { placement: at(60, 300), expression: 'item + 1' },
      { placement: at(60, 300), expression: 'item + 2' },
    ],
    undefined,
    inFrame,
  )
  await nextTick()
  const [first, second] = created.map(positionOf)
  expect(second!.x).toBe(first!.x)
  expect(second!.y).toBe(first!.y + 32 + 40)
})

// --- 8. A name read by a host is not one its own function binds ---

test('a name the host’s code reads is not resolved through the lines of its own function', async () => {
  const { store, nodeId, hostId } = await frameOf(
    `prices.map row->
        data = row.x
        data`,
    { outer: '222', inner: 'row.x' },
    '    data = 222\n',
  )
  // Among the frame's lines, `data` is the line that binds it...
  expect(store.db.resolveIdentifier('data', { kind: 'frame', host: hostId })).toEqual({
    node: nodeId('inner'),
  })
  // ... but the host is a line of the method: edited, its `data` (typed before the call, say) is
  // the method's, though the only `data` its code reads so far is inside its function.
  expect(store.db.resolveIdentifier('data', { kind: 'method' }, hostId)).toEqual({
    node: nodeId('outer'),
  })
})

test('a name a line reads that is bound to a local function is no value: an outer value of that name is not taken for it', async () => {
  const { store, nodeId, hostId } = await frameOf(
    `prices.map item->
        f n = n + 1
        early = f item
        early`,
    { outer: '222', early: 'f item' },
    '    f = 222\n',
  )
  const block = { kind: 'frame', host: hostId } as const
  // Where `early` reads it, `f` is the function defined above it, which has no port and no type.
  expect(store.db.resolveIdentifier('f', block, nodeId('early'))).toBeUndefined()
  expect(store.db.getTypeOfIdentifier('f', block, nodeId('early'))).toBeUndefined()
  // With no reading to go by, the block's lookup finds the value of the method, as before.
  expect(store.db.resolveIdentifier('f', block)).toEqual({ node: nodeId('outer') })
})

// --- 9. The type of a parameter the function only returns ---

test('the type of a parameter that only the returned name reads is the one the frame’s call has for that name', async () => {
  const { store, hostId, frame, executionContext } = await frameOf('prices.map item-> item')
  const block = { kind: 'frame', host: hostId } as const
  expect(store.db.getTypeOfIdentifier('item', block)).toBeUndefined()
  const lambdaId = store.db.getOpenNodeFrame(hostId)!.lambdaId
  // The engine reports the returned `item` in its sample of the call. That name is no node of the
  // frame (it is the edge into `return`), so its expression is among the host's.
  const read = frame().bodyAst.externalId
  const float = TypeInfo.fromParsedTypes([stdPath('Standard.Base.Data.Numbers.Float')], [])
  executionContext.frameSamples.set(
    lambdaId,
    answeredFrameSample(
      callSampleEntry(lambdaId, 1, 3),
      new Map([
        [
          read,
          {
            typeInfo: float,
            methodCall: undefined,
            payload: { type: 'Value' },
            profilingInfo: [],
            evaluationId: 1,
          },
        ],
      ]),
    ),
  )
  await nextTick()
  expect(store.db.getTypeOfIdentifier('item', block)).toBe(float)
})

// --- 6. Where a node can be made from a value ---

test('a node is made from a value of a frame only in its frame; from a value of the method, anywhere', async () => {
  const { store, nodeId, frame, at, hostId } = await frameOf(BLOCK, {
    gross: 'item * 2',
    prices: '[12.5, 8, 20]',
  })
  const inside = (at(60, 200) as { position: Vec2 }).position
  const outside = new Vec2(-500, -500)
  expect(store.blockAt(inside)).toEqual({ kind: 'frame', host: hostId })
  expect(store.blockAt(outside)).toEqual({ kind: 'method' })
  const gross = store.db.getNodeFirstOutputPort(nodeId('gross'))!
  const item = frame().inputs[0]!.source.id
  const prices = store.db.getNodeFirstOutputPort(nodeId('prices'))!
  // What `GraphEdges` asks before it lets go of an edge dragged to empty space, and
  // `handleEdgeDrop` before it opens the browser.
  expect(store.canCreateFrom(gross, inside)).toBe(true)
  expect(store.canCreateFrom(gross, outside)).toBe(false)
  expect(store.canCreateFrom(item, inside)).toBe(true)
  expect(store.canCreateFrom(item, outside)).toBe(false)
  expect(store.canCreateFrom(prices, outside)).toBe(true)
  expect(store.canCreateFrom(prices, inside)).toBe(true)
})

// === Real-engine run 2 and review round 3 ===

// --- R3. A returned line changed in the code editor while the browser is open ---

test('a draft made from the returned line that the code editor replaced since is refused with the message, not by an exception', async () => {
  const { creation, at, code, nodeId, store, otherEdit, created, refused } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  expect(target.insertion).toMatchObject({ kind: 'fromResult', binding: 'node1' })
  // The code editor replaces the line: the whole module is synchronized to the new text, and the
  // line, of which nothing is left, is a new statement with a new expression. The old ones stay in
  // the module, still saying the block is their parent.
  await otherEdit((edit) => edit.syncToCode(code().replace('gross.round', '7')))
  const before = code()
  expect(before).not.toContain('gross.round')
  expect(() =>
    creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target),
  ).not.toThrow()
  await nextTick()
  expect(code()).toBe(before)
  expect(created).toEqual([])
  expect(refused).toEqual([
    'The value it was made from is no longer there: the function changed while the component was being written.',
  ])
})

test('a draft made from the returned line is made from it as the code editor changed it since', async () => {
  const { creation, at, code, nodeId, store, otherEdit, created, refused } = await frameOf(BLOCK, {
    round: 'gross.round',
  })
  const returned = nodeId('round')
  const target = creation.targetFrom(store.db.getNodeFirstOutputPort(returned), returned)
  await otherEdit((edit) => edit.syncToCode(code().replace('gross.round', 'gross.floor')))
  creation.createNodes([{ placement: at(60, 200), expression: 'node1.abs' }], undefined, target)
  await nextTick()
  expect(refused).toEqual([])
  expect(created).toHaveLength(1)
  const lines = code()
    .split('\n')
    .map((line) => line.trim())
  const first = lines.indexOf('node1 = gross.floor')
  expect(lines.slice(first, first + 3)).toEqual([
    'node1 = gross.floor',
    'node2 = node1.abs',
    'node1',
  ])
})

test('a creation that fails with an exception writes nothing and tells the user', async () => {
  const { creation, at, code, inFrame, created, refused, store } = await frameOf(BLOCK)
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(store, 'newBodyNodePlaces').mockImplementation(() => {
    throw new Error('Assertion failed: Expected 1, got 0.')
  })
  const before = code()
  expect(() =>
    creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame),
  ).not.toThrow()
  await nextTick()
  expect(code()).toBe(before)
  expect(created).toEqual([])
  expect(refused).toHaveLength(1)
  expect(error).toHaveBeenCalled()
  error.mockRestore()
})

// --- A call the engine has not reported is not guessed at ---

const UNKNOWN_CALL_TOLD =
  'What the component calls is not known, so its function cannot be moved behind the named arguments after it. Run the component first, or move the function to the end of the call yourself.'

test('with nothing reported for the call the refusal says what to do', async () => {
  const host = 'nope.map (item-> item * 2) on_problems=..Ignore'
  const { creation, inFrame, at, code, refused } = await frameOf(host, {}, { parameters: null })
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  expect(refused).toEqual([UNKNOWN_CALL_TOLD])
})

test('a call that failed is not read by its name: a method of that name may be another type’s', async () => {
  // `nope` is no name, so the engine never says what the line calls. The only `map` the suggestion
  // database has is an unrelated type's; what `nope` would be is not known.
  const host = 'nope.map (item-> item * 2) on_problems=..Ignore'
  const { creation, inFrame, at, code, refused, suggestions } = await frameOf(
    host,
    {},
    { parameters: null },
  )
  suggestions.set(
    1,
    makeMethod('Standard.Base.Other.Other.map', {
      args: ['self', 'function', 'on_problems'].map((name) => makeArgument(name)),
    }),
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  expect(refused).toEqual([UNKNOWN_CALL_TOLD])
})

test('a call that has not run is not read as a function of the module: a local of that name shadows it', async () => {
  // `wrap` is the local function here, not the module's `wrap callback other`: its parameter is
  // `other`, which the module's function would say is another one.
  const host = 'wrap (x-> x + 1) other=10'
  const options = {
    before: '    wrap = other-> other\n',
    tail: 'wrap callback other=0 = callback other\n',
    parameters: null,
  }
  const { creation, inFrame, at, code, refused } = await frameOf(host, {}, options)
  creation.createNodes([{ placement: at(60, 200), expression: 'x + 2' }], undefined, inFrame)
  expect(code()).toBe(method(host, options.before, options.tail))
  expect(refused).toEqual([UNKNOWN_CALL_TOLD])
})

test('a call the engine reported is moved although another line of the file does not compile', async () => {
  // What the engine said of the call before the error was typed is kept (the registry is keyed by
  // the expression, which did not change), so the move needs no guess.
  const options = { tail: 'broken = (1 +\n' }
  const { creation, inFrame, at, code, refused } = await frameOf(
    'prices.map (item-> item * 2) on_problems=..Ignore',
    {},
    options,
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'item + 1' }], undefined, inFrame)
  expect(refused).toEqual([])
  expect(code()).toBe(
    method(
      `prices.map on_problems=..Ignore item->
        sum1 = item + 1
        item * 2`,
      '',
      options.tail,
    ),
  )
})

// --- S1. A function given by name ---

test('a function given by name is not moved behind a later argument of the same name: nothing changes', async () => {
  // `wrap f = add (f 1)`, `add n f = n + f`: the first `f` is `wrap`'s, the second is `add`'s.
  // Behind `f=10`, the function would be `add`'s and `10` would be `wrap`'s.
  const host = 'prices.wrap f=(x-> x + 1) f=10'
  const { creation, inFrame, at, code, refused, created } = await frameOf(
    host,
    {},
    { parameters: ['f'] },
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'x + 2' }], undefined, inFrame)
  expect(code()).toBe(method(host))
  await nextTick()
  expect(created).toEqual([])
  expect(refused).toEqual([
    'A function followed by an argument that has its own name (f) cannot be given more lines.',
  ])
})

test('a function given by name is moved behind arguments of other names, whatever is known of the call', async () => {
  const { creation, inFrame, at, code, refused } = await frameOf(
    'prices.wrap f=(x-> x + 1) g=10',
    {},
    { parameters: null },
  )
  creation.createNodes([{ placement: at(60, 200), expression: 'x + 2' }], undefined, inFrame)
  expect(refused).toEqual([])
  expect(code()).toBe(
    method(`prices.wrap g=10 f=x->
        sum1 = x + 2
        x + 1`),
  )
})

// --- S3. What is changed with a creation is discarded with it ---

test('a change made in the edit of a scheduled creation is not made when the creation is refused, on the graph as in a frame', async () => {
  const { creation, code, nodeId, store, refused } = await frameOf(
    BLOCK,
    { first: '111', second: '222' },
    '    a = 111\n    b = a + 1\n    a = 222\n',
  )
  const first = nodeId('first')
  const fromFirst = creation.targetFrom(store.db.getNodeFirstOutputPort(first), first)
  const before = code()
  // As a node made from an edge whose end was lifted off `b`: the edge is disconnected in the
  // edit that creates the node.
  const disconnect = (edit: Ast.MutableModule) => {
    const root = edit.root()!
    root.syncToCode(root.code().replace('b = a + 1', 'b = _ + 1'))
  }
  // Written where new nodes go, `a.abs` would read the second `a`: refused.
  creation.scheduleCreateNode(
    { placement: { type: 'source', node: first }, expression: 'a.abs' },
    fromFirst,
    disconnect,
  )
  await nextTick()
  expect(refused).toHaveLength(1)
  expect(code()).toBe(before)
  // A creation that is written takes the change with it, in one edit.
  creation.scheduleCreateNode(
    { placement: { type: 'source', node: first }, expression: '5' },
    fromFirst,
    disconnect,
  )
  await nextTick()
  expect(refused).toHaveLength(1)
  expect(code()).toContain('    b = _ + 1\n')
  expect(code()).toContain('    integer1 = 5\n')
})

// --- S4. A pasted reference is renamed once, from the name it was copied with ---

const COPIED: NodeCreationOptions[] = [
  { placement: { type: 'fixed', position: new Vec2(500, 500) }, expression: '1', binding: 'x' },
  {
    placement: { type: 'fixed', position: new Vec2(500, 600) },
    expression: 'x + 1',
    binding: 'x1',
  },
  // Reads both: each by the name it had when copied.
  {
    placement: { type: 'fixed', position: new Vec2(500, 700) },
    expression: 'x + x1',
    binding: 'y',
  },
]

test('nodes pasted on the graph where the first must be renamed read each other as they did when copied', async () => {
  const { creation, code } = await frameOf(BLOCK, {}, '    x = 0\n')
  // `x` is taken: the first is `x1`, so the second, copied as `x1`, is `x2`.
  creation.createNodes(COPIED)
  expect(code()).toContain('    x1 = 1\n    x2 = x1 + 1\n    y1 = x1 + x2\n')
})

test('nodes pasted into a frame where the first must be renamed read each other as they did when copied', async () => {
  const { creation, inFrame, code } = await frameOf(BLOCK, {}, '    x = 0\n')
  creation.createNodes(COPIED, undefined, inFrame)
  // A frame line gets no name the new lines write, so `x1` is not taken for the first either.
  expect(code()).toContain('        x2 = 1\n        x3 = x2 + 1\n        y1 = x2 + x3\n')
})

// --- Paste does not depend on the order the nodes were selected in ---

/** `y = x + 1` selected before `x = 1`: copied, and so pasted, in that order. */
const COPIED_READER_FIRST: NodeCreationOptions[] = [
  {
    placement: { type: 'fixed', position: new Vec2(500, 600) },
    expression: 'x + 1',
    binding: 'y',
  },
  { placement: { type: 'fixed', position: new Vec2(500, 500) }, expression: '1', binding: 'x' },
]

test('a node pasted before the node it reads still reads that node’s copy, on the graph', async () => {
  const { creation, code } = await frameOf(BLOCK, {}, '    x = 0\n')
  creation.createNodes(COPIED_READER_FIRST)
  // `x` is taken, so its copy is `x1`: the copy of `y` reads `x1`, written above it.
  expect(code()).toContain('    x1 = 1\n    y1 = x1 + 1\n')
})

test('a node pasted before the node it reads still reads that node’s copy, in a frame', async () => {
  const { creation, inFrame, code } = await frameOf(BLOCK, {}, '    x = 0\n')
  creation.createNodes(COPIED_READER_FIRST, undefined, inFrame)
  expect(code()).toMatch(/ {8}(x\d) = 1\n {8}y\d? = \1 \+ 1\n/)
})

test('nodes pasted in any order are written so that each stands below those it reads', async () => {
  const { creation, code } = await frameOf(BLOCK)
  // The names are free here (a copy is given a new one all the same): the order is at stake.
  const at = (y: number) => ({ type: 'fixed' as const, position: new Vec2(500, y) })
  creation.createNodes([
    { placement: at(700), expression: 'b + a', binding: 'c' },
    { placement: at(600), expression: 'a + 1', binding: 'b' },
    { placement: at(500), expression: '1', binding: 'a' },
  ])
  expect(code()).toContain('    a1 = 1\n    b1 = a1 + 1\n    c1 = b1 + a1\n')
})

// --- S5. Nodes pasted together are moved until every one of them is clear of every line ---

test('nodes pasted one above the other onto a line go down until the highest of them is clear too', async () => {
  const { creation, inFrame, at, created, positionOf, placeOf, store, layout } =
    await measuredBlock()
  const x = placeOf('gross').x
  // One line in the way, at 400; the nodes are pasted at 390, 260 and 130. Each move down for one
  // of them puts the next one onto the line.
  vi.spyOn(store, 'frameBodyAreas').mockReturnValue([
    new Rect(layout().contentOrigin.add(new Vec2(x, 400)), new Vec2(160, 32)),
  ])
  creation.createNodes(
    [
      { placement: at(x, 390), expression: 'item + 1' },
      { placement: at(x, 260), expression: 'item + 2' },
      { placement: at(x, 130), expression: 'item + 3' },
    ],
    undefined,
    inFrame,
  )
  await nextTick()
  const ys = created.map((id) => positionOf(id)!.y)
  // As they were arranged, 130 apart, and the highest a gap (40) below the line (400 + 32).
  expect(ys).toEqual([732, 602, 472])
})

// --- S2. A carried source is found again by what it was, not by its name alone ---

/** `carried` as a session whose tree has new ids finds it: no id of it is in the tree. */
function withLostIds(carried: ReturnType<typeof carryCreationTarget>) {
  assert(carried != null)
  const lost = (n: number) => `00000000-0000-0000-0000-0000000dead${n}` as NodeId
  return {
    frame: carried.frame && { ...carried.frame, lambda: lost(1) },
    source: carried.source && {
      ...carried.source,
      binding: carried.source.binding && lost(2),
    },
    fromResult: carried.fromResult && { ...carried.fromResult, returned: lost(3) },
  }
}

const SHADOWED = `prices.map item->
        item = 10
        item`

test('a draft made from a parameter is found again as the parameter, though a line of the function binds its name', async () => {
  const { creation, store, frame, nodeId } = await frameOf(SHADOWED, { ten: '10' })
  const chip = frame().inputs[0]!.source.id
  const fromChip = creation.targetFrom(chip)
  expect(fromChip.source).toEqual({ name: 'item', binding: chip })
  const carried = carryCreationTarget(fromChip, store.db)
  expect(carried?.source?.at).toEqual({ parameter: 0 })
  const restored = restoreCreationTarget(withLostIds(carried), store.db)
  expect(restored).toEqual(fromChip)
  expect(restoredSourcePort(restored!)).toBe(chip)
  // And a draft made from the line is found again as the line.
  const line = nodeId('ten')
  const fromLine = creation.targetFrom(store.db.getNodeFirstOutputPort(line), line)
  const carriedLine = carryCreationTarget(fromLine, store.db)
  expect(carriedLine?.source?.at).toEqual({ line: '10' })
  expect(restoreCreationTarget(withLostIds(carriedLine), store.db)?.source).toEqual(fromLine.source)
})

test('a parameter that no longer has the name in its place is not found again: the draft is dropped', async () => {
  const { creation, store, frame, otherEdit } = await frameOf(
    'prices.fold 0 acc-> item-> acc + item',
  )
  const item = frame().inputs[1]!.source.id
  const carried = carryCreationTarget(creation.targetFrom(item), store.db)
  expect(carried?.source?.at).toEqual({ parameter: 1 })
  // The parameters change places: the function is another one, and by its id alone it would not
  // be seen (the host kept its frame).
  await otherEdit((edit) =>
    edit.getVersion(frame().lambda).replace(Ast.parseExpression('item-> acc-> acc + item', edit)!),
  )
  expect(
    restoreCreationTarget(
      { ...withLostIds(carried), frame: { ...carried!.frame!, code: undefined } },
      store.db,
    ),
  ).toBeUndefined()
})

const WITH_BONUS = `prices.map item->
        gross = item * 2
        bonus = item + 2
        gross.round`

test('a draft whose source was renamed while another line took its name is dropped, not made from the other line', async () => {
  const { creation, store, nodeId, otherEdit, frame, hostId } = await frameOf(WITH_BONUS, {
    bonus: 'item + 2',
  })
  const bonus = nodeId('bonus')
  const fromBonus = creation.targetFrom(store.db.getNodeFirstOutputPort(bonus), bonus)
  const carried = carryCreationTarget(fromBonus, store.db)
  expect(carried?.source).toMatchObject({ name: 'bonus', at: { line: 'item + 2' } })
  // Unchanged, the line is found again in a tree whose ids are new.
  expect(restoreCreationTarget(withLostIds(carried), store.db)).toEqual(fromBonus)
  // During the restart `bonus` is renamed, and another line takes the name.
  await otherEdit((edit) => {
    const pattern = edit.getVersion(store.db.nodeIdToNode.get(bonus)!.pattern!)
    assert(pattern instanceof Ast.MutableIdent)
    pattern.setToken('extra' as Ast.Identifier)
    edit.getVersion(frame().block!).insert(
      2,
      Ast.Assignment.new('bonus' as Ast.Identifier, Ast.parseExpression('item * 100', edit)!, {
        edit,
      }),
    )
  })
  await nextTick()
  expect(store.db.bindingsIn('bonus', { kind: 'frame', host: hostId })).toHaveLength(1)
  // The function is found by its host's frame (its code changed, as its id): the draft's `bonus`
  // is not the line that has the name now.
  expect(
    restoreCreationTarget(
      { ...withLostIds(carried), frame: { ...carried!.frame!, code: undefined } },
      store.db,
    ),
  ).toBeUndefined()
})

test('two lines that bind the name with the same code cannot be told apart: the draft is dropped', async () => {
  const { creation, store, nodeId, otherEdit, frame } = await frameOf(WITH_BONUS, {
    bonus: 'item + 2',
  })
  const bonus = nodeId('bonus')
  const carried = carryCreationTarget(
    creation.targetFrom(store.db.getNodeFirstOutputPort(bonus), bonus),
    store.db,
  )
  await otherEdit((edit) =>
    edit.getVersion(frame().block!).insert(
      2,
      Ast.Assignment.new('bonus' as Ast.Identifier, Ast.parseExpression('item + 2', edit)!, {
        edit,
      }),
    ),
  )
  await nextTick()
  expect(
    restoreCreationTarget(
      { ...withLostIds(carried), frame: { ...carried!.frame!, code: undefined } },
      store.db,
    ),
  ).toBeUndefined()
})

test('a function is the same code whatever its spacing, but not whatever the spacing in its text', async () => {
  const parse = (code: string) => Ast.parseExpression(code)!
  expect(comparableCode(parse('item->  item  +  1'))).toBe(comparableCode(parse('item-> item + 1')))
  expect(comparableCode(parse('item-> item + "a  b"'))).not.toBe(
    comparableCode(parse('item-> item + "a b"')),
  )
  expect(comparableCode(parse("item-> item + 'a  b'"))).not.toBe(
    comparableCode(parse("item-> item + 'a b'")),
  )
  // A carried draft of a function whose text changed by a space is not written into it.
  const { store, inFrame, otherEdit, frame } = await frameOf('prices.map item-> item + "a  b"')
  const carried = carryCreationTarget(inFrame, store.db)
  expect(restoreCreationTarget(withLostIds(carried), store.db)).toEqual(inFrame)
  await otherEdit((edit) =>
    edit.getVersion(frame().lambda).replace(parse('item-> item + "a b"') as never),
  )
  await nextTick()
  expect(restoreCreationTarget(withLostIds(carried), store.db)).toBeUndefined()
})
