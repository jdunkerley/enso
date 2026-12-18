import type { GraphStore } from '$/providers/openedProjects/graph'
import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import {
  GraphDb,
  nodeIdFromOuterAst,
  type NodeId,
} from '$/providers/openedProjects/graph/graphDatabase'
import { assert, assertDefined } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import * as iter from 'enso-common/src/utilities/data/iter'
import { expect, test, vi } from 'vitest'
import { watchEffect } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { buildForest } from '../streamLayout'
import { buildTidyModel, useGraphTidy } from '../useGraphTidy'

const CODE = `main =
    data = Data.read
    other = Data.read
    filtered = data.filter
    joined = filtered.join other
    lonely = 42
`

/** Give every node a distinct, finite position, since freshly-created nodes default to `Infinity`. */
function assignPositions(db: GraphDb) {
  let i = 0
  for (const id of db.nodeIdToNode.keys())
    db.nodeIdToNode.get(id)!.position = new Vec2(i++ * 200, 0)
}

/**
 * A `pickInCodeOrder` matching the real one exposed by the graph store (`graph.ts`), but reading
 * the body straight from `func` instead of `getExecutedMethodAst()` — no execution context is
 * needed to test that `buildTidyModel` orders by this rather than by `db.nodeIdToNode`'s
 * insertion order.
 */
function pickInCodeOrder(func: Ast.FunctionDef) {
  return (ids: Set<NodeId>): NodeId[] => {
    const result: NodeId[] = []
    for (const expr of func.bodyExpressions()) {
      const nodeId = nodeIdFromOuterAst(expr)
      if (nodeId && ids.has(nodeId)) result.push(nodeId)
    }
    return result
  }
}

/** A `GraphDb` built from the fixture, following the pattern in `graphDatabase.test.ts`. */
function setUpDb(code: string = CODE) {
  const { ast, getSpan } = parseWithSpans(code, {})
  const db = GraphDb.Mock()
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  db.updateNodes(func, { watchEffect })
  db.updateBindings(func, { text: code, getSpan })
  assignPositions(db)
  const nodeId = (ident: string) => {
    const id = db.getIdentDefiningNode(ident)
    assertDefined(id)
    return id
  }
  return { db, func, nodeId }
}

/** A minimal fake `GraphStore` exposing only what `useGraphTidy` uses. */
function setUpStores(db: GraphDb, func: Ast.FunctionDef) {
  const setNodePosition = vi.fn()
  const setNodePositions = vi.fn((moves: Iterable<readonly [NodeId, Vec2]>) => {
    for (const [id, position] of moves) setNodePosition(id, position)
  })
  const graphStore = {
    db,
    visibleArea: () => undefined,
    openFrames: new Map(),
    setNodePosition,
    setNodePositions,
    pickInCodeOrder: pickInCodeOrder(func),
  } as unknown as GraphStore
  return { graphStore, setNodePosition, setNodePositions }
}

test('buildTidyModel: one component per node, in code order', () => {
  const { db, func, nodeId } = setUpDb()
  const model = buildTidyModel(
    db,
    undefined,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  )
  expect(model.map((c) => c.id)).toEqual(
    ['data', 'other', 'filtered', 'joined', 'lonely'].map(nodeId),
  )
  expect(model.map((c) => c.order)).toEqual([0, 1, 2, 3, 4])
})

test('buildTidyModel: code order reflects the real line, not db.nodeIdToNode insertion order', () => {
  const { db, func, nodeId } = setUpDb()
  const otherId = nodeId('other')
  // `other` reaching the db last, as happens when a mid-function node is (re-)discovered after the
  // others: `ReactiveDb.set` always deletes before inserting, so it always ends up last in `Map`
  // iteration order (graphDatabase.ts), regardless of which line it is actually on.
  db.nodeIdToNode.set(otherId, db.nodeIdToNode.get(otherId)!)
  expect([...db.nodeIdToNode.keys()].indexOf(otherId)).toBe(4)

  const model = buildTidyModel(
    db,
    undefined,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  )
  // `other` is still second: its code line, not its (now-last) map position.
  expect(model.map((c) => c.id)).toEqual(
    ['data', 'other', 'filtered', 'joined', 'lonely'].map(nodeId),
  )
  expect(model.map((c) => c.order)).toEqual([0, 1, 2, 3, 4])
})

test('buildTidyModel: model ids are unique', () => {
  const { db, func } = setUpDb()
  const model = buildTidyModel(
    db,
    undefined,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  )
  expect(new Set(model.map((c) => c.id)).size).toBe(model.length)
})

test('buildTidyModel: self source and inputs follow the primary application', () => {
  const { db, func, nodeId } = setUpDb()
  const model = buildTidyModel(
    db,
    undefined,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  )
  const byId = new Map(model.map((c) => [c.id, c]))
  const data = nodeId('data')
  const other = nodeId('other')
  const filtered = nodeId('filtered')
  const joined = nodeId('joined')
  const lonely = nodeId('lonely')

  expect(byId.get(filtered)?.selfSource).toBe(data)
  expect(byId.get(filtered)?.inputs).toEqual([data])

  expect(byId.get(joined)?.selfSource).toBe(filtered)
  expect(byId.get(joined)?.inputs).toEqual([filtered, other])

  expect(byId.get(data)?.inputs).toEqual([])
  expect(byId.get(data)?.selfSource).toBeUndefined()
  expect(byId.get(other)?.inputs).toEqual([])
  expect(byId.get(lonely)?.inputs).toEqual([])
})

test('buildTidyModel: scope excludes out-of-scope inputs and other components', () => {
  const { db, func, nodeId } = setUpDb()
  const filtered = nodeId('filtered')
  const joined = nodeId('joined')
  const scope = new Set<NodeId>([filtered, joined])
  const model = buildTidyModel(
    db,
    scope,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  )
  const byId = new Map(model.map((c) => [c.id, c]))

  expect(new Set(model.map((c) => c.id))).toEqual(scope)
  expect(byId.get(joined)?.inputs).toEqual([filtered])
  expect(byId.get(filtered)?.inputs).toEqual([])
})

test('buildTidyModel: sizeOf returning undefined falls back to defaultSize', () => {
  const { db, func, nodeId } = setUpDb()
  const defaultSize = new Vec2(123, 45)
  const dataId = nodeId('data')
  const model = buildTidyModel(
    db,
    undefined,
    (id) => (id === dataId ? undefined : new Vec2(1, 1)),
    defaultSize,
    pickInCodeOrder(func),
  )
  const dataComponent = model.find((c) => c.id === dataId)
  expect(dataComponent?.size).toEqual(defaultSize)
})

test('buildTidyModel: a function argument becomes a root input component, wired via iterateConnections', () => {
  const code = `main x =
    data = x.parse
    other = data.next
`
  const { db, func, nodeId } = setUpDb(code)
  const inputId = [...db.nodeIdToNode].find(([, node]) => node.type === 'input')?.[0]
  assertDefined(inputId)
  const dataId = nodeId('data')
  const otherId = nodeId('other')

  const model = buildTidyModel(
    db,
    undefined,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  )
  const byId = new Map(model.map((c) => [c.id, c]))

  // The argument has no inputs of its own, so it becomes a root of the stream forest.
  expect(byId.get(inputId)?.inputs).toEqual([])
  expect(byId.get(inputId)?.selfSource).toBeUndefined()
  const forest = buildForest(model)
  expect(forest.initialOrder.roots).toContain(inputId)

  // `data`'s self source is the argument, wired the same way as any other connection.
  expect(byId.get(dataId)?.selfSource).toBe(inputId)
  expect(byId.get(dataId)?.inputs).toEqual([inputId])
  expect(byId.get(otherId)?.selfSource).toBe(dataId)
})

test('useGraphTidy: tidies the whole graph when nothing (or one node) is selected', () => {
  const { db, func, nodeId } = setUpDb()
  const { graphStore, setNodePosition, setNodePositions } = setUpStores(db, func)

  useGraphTidy(graphStore).tidy()
  expect(setNodePositions).toHaveBeenCalledTimes(1)
  expect(setNodePosition).toHaveBeenCalledTimes(5)

  setNodePosition.mockClear()
  setNodePositions.mockClear()

  // A single selected node is the same as no selection: the whole graph is tidied, not just it.
  useGraphTidy(graphStore).tidy([nodeId('data')])
  expect(setNodePositions).toHaveBeenCalledTimes(1)
  expect(setNodePosition).toHaveBeenCalledTimes(5)
})

test('useGraphTidy: tidies only the selection when more than one node is selected', () => {
  const { db, func, nodeId } = setUpDb()
  const { graphStore, setNodePosition, setNodePositions } = setUpStores(db, func)

  useGraphTidy(graphStore).tidy([nodeId('filtered'), nodeId('joined')])

  expect(setNodePositions).toHaveBeenCalledTimes(1)
  expect(setNodePosition).toHaveBeenCalledTimes(2)
})

test('useGraphTidy: writes real column positions — the child continuing a column shares its parent’s left x and sits below it', () => {
  const { db, func, nodeId } = setUpDb()
  const { graphStore, setNodePosition } = setUpStores(db, func)
  // Components are left-aligned in their column, so this holds regardless of size; a fixed size
  // for every component just keeps the fixture simple.
  const size = new Vec2(100, 32)
  vi.spyOn(graphStore, 'visibleArea').mockReturnValue({ size } as any)

  useGraphTidy(graphStore).tidy()

  const written = new Map(setNodePosition.mock.calls.map(([id, pos]) => [id, pos as Vec2]))
  const dataPos = written.get(nodeId('data'))
  const filteredPos = written.get(nodeId('filtered'))
  assertDefined(dataPos)
  assertDefined(filteredPos)
  // `filtered`'s self source is `data`, so it continues `data`'s column.
  expect(filteredPos.x).toBe(dataPos.x)
  expect(filteredPos.y).toBeGreaterThan(dataPos.y)
})

test('useGraphTidy: a non-finite position is not written and does not crash the layout', () => {
  const { db, func, nodeId } = setUpDb()
  const { graphStore, setNodePosition, setNodePositions } = setUpStores(db, func)
  const lonelyId = nodeId('lonely')
  // As a freshly-created, never-placed node would be (see `assignPositions`'s docstring above).
  db.nodeIdToNode.get(lonelyId)!.position = new Vec2(Infinity, Infinity)

  expect(() => useGraphTidy(graphStore).tidy()).not.toThrow()

  expect(setNodePositions).toHaveBeenCalledTimes(1)
  expect(setNodePosition).toHaveBeenCalledTimes(4)
  expect(setNodePosition.mock.calls.map(([id]) => id)).not.toContain(lonelyId)
})

test('useGraphTidy: does nothing with fewer than two in-scope components', () => {
  const { db, func } = setUpDb(`main =
    lonely = 42
`)
  const { graphStore, setNodePosition, setNodePositions } = setUpStores(db, func)

  useGraphTidy(graphStore).tidy()

  expect(setNodePositions).not.toHaveBeenCalled()
  expect(setNodePosition).not.toHaveBeenCalled()
})

const FRAME_CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    result
`

test('buildTidyModel: the body nodes of an open function frame are not laid out', () => {
  const from = FRAME_CODE.indexOf('prices.map')
  const to = FRAME_CODE.indexOf('\n    result\n')
  const { ast, id, getSpan } = parseWithSpans(FRAME_CODE, {
    host: SourceRange.unsafeFromBounds(from, to),
  })
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  host.mutableNodeMetadata().set('frame', { open: true, call: 1 })
  const db = GraphDb.Mock()
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  db.updateNodes(func, { watchEffect })
  db.updateBindings(func, { text: FRAME_CODE, getSpan })
  assignPositions(db)
  expect([...db.nodeIdToNode.values()].filter((n) => n.frameHost != null)).toHaveLength(2)
  const model = buildTidyModel(
    db,
    undefined,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  )
  expect(model.map((c) => db.nodeIdToNode.get(c.id)?.frameHost)).toEqual([
    undefined,
    undefined,
    undefined,
  ])
})

const FRAME_RATE_CODE = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        gross.round
    result
`

/** The tidy model of {@link FRAME_RATE_CODE}, with the frame of `result` open or closed. */
function frameRateModel(open: boolean) {
  const from = FRAME_RATE_CODE.indexOf('prices.map')
  const to = FRAME_RATE_CODE.indexOf('\n    result\n')
  const { ast, id, getSpan } = parseWithSpans(FRAME_RATE_CODE, {
    host: SourceRange.unsafeFromBounds(from, to),
  })
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  host.mutableNodeMetadata().set('frame', { open, call: 1 })
  const db = GraphDb.Mock()
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  db.updateNodes(func, { watchEffect })
  db.updateBindings(func, { text: FRAME_RATE_CODE, getSpan })
  assignPositions(db)
  expect([...db.nodeIdToNode.values()].some((n) => n.frameHost != null)).toBe(open)
  const name = (nodeId: NodeId) => db.nodeIdToNode.get(nodeId)?.pattern?.code()
  return buildTidyModel(
    db,
    undefined,
    () => new Vec2(100, 32),
    new Vec2(100, 32),
    pickInCodeOrder(func),
  ).map((c) => ({
    name: name(c.id),
    inputs: c.inputs.map(name),
    selfSource: c.selfSource && name(c.selfSource),
  }))
}

test('buildTidyModel: a name captured by a frame body is an input of the host, as when closed', () => {
  const closed = frameRateModel(false)
  expect([...(closed.find((c) => c.name === 'result')?.inputs ?? [])].sort()).toEqual([
    'prices',
    'rate',
  ])
  expect(frameRateModel(true)).toEqual(closed)
})

/**
 * Tidy up the graph of {@link FRAME_CODE} with the frame of `result` open: attached to its node, and
 * reaching down to `bottom` (the frame, or the host's message under it), with `area` the room the
 * host's node reports. Checks that no other node is put over the host's box.
 */
function tidyAroundOpenFrame(hostArea: (pos: Vec2) => Rect, extraBelowFrame: number) {
  const from = FRAME_CODE.indexOf('prices.map')
  const to = FRAME_CODE.indexOf('\n    result\n')
  const { ast, id, getSpan } = parseWithSpans(FRAME_CODE, {
    host: SourceRange.unsafeFromBounds(from, to),
  })
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  host.mutableNodeMetadata().set('frame', { open: true, call: 1 })
  const db = GraphDb.Mock()
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  db.updateNodes(func, { watchEffect })
  db.updateBindings(func, { text: FRAME_CODE, getSpan })
  assignPositions(db)
  const hostId = db.getIdentDefiningNode('result')
  assertDefined(hostId)
  const NODE_SIZE = new Vec2(100, 32)
  const hostNode = db.nodeIdToNode.get(hostId)!
  // The frame is attached to the node (its top edge through the node's middle) and is much taller
  // than the gap tidy up leaves between nodes.
  const frameAt = (pos: Vec2) => new Rect(pos.add(new Vec2(0, NODE_SIZE.y / 2)), new Vec2(300, 400))
  const frameRect = frameAt(hostNode.position)
  const { graphStore, setNodePosition } = setUpStores(db, func)
  Object.assign(graphStore, {
    visibleArea: (nodeId: NodeId) => {
      const node = db.nodeIdToNode.get(nodeId)
      if (!node) return undefined
      return nodeId === hostId ? hostArea(node.position) : new Rect(node.position, NODE_SIZE)
    },
    openFrames: new Map([
      [hostId, { layout: { rect: frameRect, bottom: frameRect.bottom + extraBelowFrame } }],
    ]),
  })

  useGraphTidy(graphStore).tidy()

  const moved = new Map(setNodePosition.mock.calls.map(([nodeId, pos]) => [nodeId, pos as Vec2]))
  const hostPos = moved.get(hostId) ?? hostNode.position
  const frame = frameAt(hostPos)
  const occupied = Rect.Bounding(
    hostArea(hostPos),
    new Rect(hostPos, new Vec2(frame.width, frame.bottom + extraBelowFrame - hostPos.y)),
  )
  expect(moved.size).toBeGreaterThan(1)
  for (const [nodeId, pos] of moved) {
    if (nodeId === hostId) continue
    expect(new Rect(pos, NODE_SIZE).intersects(occupied), `${nodeId} is on the host`).toBe(false)
  }
}

test('tidy: a host with an open frame occupies its node and its frame, so nothing is put over it', () => {
  tidyAroundOpenFrame((pos) => new Rect(pos, new Vec2(100, 32)), 0)
})

test("tidy: what hangs under the host's open frame (its message) is part of its box", () => {
  // Far more than a message's room, so that the gap tidy up leaves cannot hide a miss.
  tidyAroundOpenFrame((pos) => new Rect(pos, new Vec2(100, 32)), 200)
})

test("tidy: the host's visualization under its open frame is part of its box", () => {
  // The node reports the whole: node, frame, message and the visualization under them.
  tidyAroundOpenFrame((pos) => new Rect(pos, new Vec2(320, 16 + 400 + 8 + 200)), 0)
})

test.each([1, 2])(
  'useGraphTidy: with %i line(s) of an open frame selected, tidy up does nothing',
  (count) => {
    const from = FRAME_RATE_CODE.indexOf('prices.map')
    const to = FRAME_RATE_CODE.indexOf('\n    result\n')
    const { ast, id, getSpan } = parseWithSpans(FRAME_RATE_CODE, {
      host: SourceRange.unsafeFromBounds(from, to),
    })
    const host = ast.module.get(id('host'))
    assert(host instanceof Ast.MutableApp)
    host.mutableNodeMetadata().set('frame', { open: true, call: 1 })
    const db = GraphDb.Mock()
    const func = iter.first(ast.statements())
    assert(func instanceof Ast.FunctionDef)
    db.updateExternalIds(ast)
    db.updateNodes(func, { watchEffect })
    db.updateBindings(func, { text: FRAME_RATE_CODE, getSpan })
    assignPositions(db)
    const lines = [...db.nodeIdToNode.entries()]
      .filter(([, node]) => node.frameHost != null)
      .map(([nodeId]) => nodeId)
    expect(lines).toHaveLength(2)
    const { graphStore, setNodePositions } = setUpStores(db, func)
    // The keyboard shortcut runs tidy up whatever the selection; the menu hides it for a line.
    useGraphTidy(graphStore).tidy(lines.slice(0, count))
    expect(setNodePositions).not.toHaveBeenCalled()
  },
)
