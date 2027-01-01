/**
 * @file Editing the lines of an open function frame in the graph store: the block a node is in,
 * code order and reordering per block, deletion, and the places of body nodes.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import {
  BODY_MIN_X,
  CHIP_HEIGHT,
  FRAME_PADDING_X,
  layoutFrame,
} from '$/providers/openedProjects/graph/frameLayout'
import { functionFrameOf } from '$/providers/openedProjects/graph/functionFrame'
import { PortViewInstance } from '$/providers/openedProjects/graph/graph'
import {
  bodyPositionFromMetadata,
  inScope,
  type NodeBlock,
  type NodeId,
} from '$/providers/openedProjects/graph/graphDatabase'
import { analyzeConnectAround } from '@/components/GraphEditor/detaching'
import { syntheticPortId } from '@/providers/portInfo'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { Err } from 'enso-common/src/utilities/data/result'
import { expect, test, vi } from 'vitest'
import { nextTick, ref, shallowRef } from 'vue'
import {
  applyNodeMetadataFromFile,
  nodeMetadataToFile,
  tryParseMetadataOrFallback,
} from 'ydoc-server'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'

/** The spans of `texts` in `code`, each the `occurrence`th (default first) match. */
function spansIn<T extends Record<string, string | [string, number]>>(code: string, texts: T) {
  const spans = {} as Record<keyof T, SourceRange>
  for (const [name, text] of Object.entries(texts)) {
    const [search, occurrence] = typeof text === 'string' ? [text, 0] : text
    let from = -1
    for (let i = 0; i <= occurrence; i++) from = code.indexOf(search, from + 1)
    assert(from >= 0, `${search} in the code`)
    spans[name as keyof T] = SourceRange.unsafeFromBounds(from, from + search.length)
  }
  return spans
}

const TWO_FRAMES = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        scaled = gross * 2
        scaled.round
    total = prices.fold 0 acc-> item->
        acc + item
    result
`
const twoFramesSpans = spansIn(TWO_FRAMES, {
  host: `prices.map item->
        gross = item * rate
        scaled = gross * 2
        scaled.round`,
  grossExpr: 'item * rate',
  scaledExpr: 'gross * 2',
  roundExpr: 'scaled.round',
  rate: '1.2',
  foldHost: `prices.fold 0 acc-> item->
        acc + item`,
  sumExpr: 'acc + item',
})

function twoFrames() {
  return setupFrameStore(TWO_FRAMES, twoFramesSpans, 'host', { open: true, call: 1 }, (mod, id) =>
    mod
      .getVersion(mod.get(id('foldHost')))
      .mutableNodeMetadata()
      .set('frame', { open: true }),
  )
}

// === Task 1.1: the block of a node ===

test('a node is in the method, or in the body of the open frame that holds it', () => {
  const { store, nodeId } = twoFrames()
  expect(store.db.blockOf(nodeId('rate'))).toEqual({ kind: 'method' })
  expect(store.db.blockOf(nodeId('host'))).toEqual({ kind: 'method' })
  expect(store.db.blockOf(nodeId('grossExpr'))).toEqual({ kind: 'frame', host: nodeId('host') })
  expect(store.db.blockOf(nodeId('roundExpr'))).toEqual({ kind: 'frame', host: nodeId('host') })
  expect(store.db.blockOf(nodeId('sumExpr'))).toEqual({ kind: 'frame', host: nodeId('foldHost') })
})

test('a value of the method is in scope everywhere, a value of a body only in that body', () => {
  const method: NodeBlock = { kind: 'method' }
  const a: NodeBlock = { kind: 'frame', host: 'a' as NodeId }
  const a2: NodeBlock = { kind: 'frame', host: 'a' as NodeId }
  const b: NodeBlock = { kind: 'frame', host: 'b' as NodeId }
  expect(inScope(method, method)).toBe(true)
  expect(inScope(method, a)).toBe(true)
  expect(inScope(a, a2)).toBe(true)
  expect(inScope(a, method)).toBe(false)
  expect(inScope(a, b)).toBe(false)
})

// === Task 1.2: order, dependents and deletion per block ===

test('code order lists the lines of an open frame after their host, in the body’s order', () => {
  const { store, nodeId } = twoFrames()
  const ids = new Set(
    (['sumExpr', 'roundExpr', 'host', 'grossExpr', 'rate'] as const).map((name) => nodeId(name)),
  )
  expect(store.pickInCodeOrder(ids)).toEqual(
    (['rate', 'host', 'grossExpr', 'roundExpr', 'sumExpr'] as const).map((name) => nodeId(name)),
  )
})

test('in a method that is not there, no node has a place in the code order', () => {
  const { store, module, nodeId } = twoFrames()
  const ids = new Set([nodeId('rate')])
  Object.assign(module, { getMethodAst: () => Err('no such method') })
  expect(store.pickInCodeOrder(ids)).toEqual([])
})

const REORDER = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        a = item * 2
        b = item + 1
        a + b
    rate = 1.2
    result
`
const reorderSpans = spansIn(REORDER, {
  host: `prices.map item->
        a = item * 2
        b = item + 1
        a + b`,
  aExpr: 'item * 2',
  bExpr: 'item + 1',
  sumExpr: 'a + b',
  rate: '1.2',
  result: ['result', 1],
})

test('connecting a later line of a body to an earlier one reorders the lines in the body', () => {
  const { store, nodeId, ast, mod } = setupFrameStore(REORDER, reorderSpans, 'host', {
    open: true,
    call: 1,
  })
  expect(store.ensureCorrectNodeOrder(mod, nodeId('bExpr'), nodeId('aExpr'))).not.toBe('circular')
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        b = item + 1
        a = item * 2
        a + b
    rate = 1.2
    result
`)
})

test('connecting an outside value to a body line moves the host after the value', () => {
  const { store, nodeId, ast, mod } = setupFrameStore(REORDER, reorderSpans, 'host', {
    open: true,
    call: 1,
  })
  expect(store.ensureCorrectNodeOrder(mod, nodeId('rate'), nodeId('aExpr'))).not.toBe('circular')
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        a = item * 2
        b = item + 1
        a + b
    result
`)
})

test('a body value used outside reorders nothing: no line moves between blocks', () => {
  const { store, nodeId, ast, mod } = setupFrameStore(REORDER, reorderSpans, 'host', {
    open: true,
    call: 1,
  })
  const before = ast.code()
  expect(store.ensureCorrectNodeOrder(mod, nodeId('sumExpr'), nodeId('rate'))).toBe(false)
  expect(ast.code()).toBe(before)
})

test('the host’s own value used in its body is a cycle', () => {
  const { store, nodeId, mod } = setupFrameStore(REORDER, reorderSpans, 'host', {
    open: true,
    call: 1,
  })
  expect(store.ensureCorrectNodeOrder(mod, nodeId('host'), nodeId('aExpr'))).toBe('circular')
})

test('dependents: body to body within a frame, and an outside value used in a body is the host’s', () => {
  const { store, nodeId } = twoFrames()
  expect([...store.db.nodeDependents.lookup(nodeId('grossExpr'))]).toEqual([nodeId('scaledExpr')])
  expect([...store.db.nodeDependents.lookup(nodeId('scaledExpr'))]).toEqual([nodeId('roundExpr')])
  expect([...store.db.nodeDependents.lookup(nodeId('rate'))]).toEqual([nodeId('host')])
})

test('deleting a body line removes it from the lambda and blanks its uses', async () => {
  const { store, nodeId, ast } = twoFrames()
  const result = await store.deleteNodes([nodeId('grossExpr')])
  expect(result.ok).toBe(true)
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        scaled = _ * 2
        scaled.round
    total = prices.fold 0 acc-> item->
        acc + item
    result
`)
})

test('deleting the returned line leaves a function that returns nothing', async () => {
  const { store, nodeId, ast, mod, id } = twoFrames()
  await store.deleteNodes([nodeId('roundExpr')])
  expect(ast.code()).toContain(`result = prices.map item->
        gross = item * rate
        scaled = gross * 2
    total`)
  const host = mod.get(id('host'))
  assert(host.isExpression())
  expect(functionFrameOf(host)?.result).toEqual({ kind: 'none' })
})

test('deleting every line of a body leaves the function returning its first parameter', async () => {
  const { store, nodeId, ast } = twoFrames()
  await store.deleteNodes([nodeId('grossExpr'), nodeId('scaledExpr'), nodeId('roundExpr')])
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item-> item
    total = prices.fold 0 acc-> item->
        acc + item
    result
`)
})

test('the first parameter of a curried lambda is returned when its body is emptied', async () => {
  const { store, nodeId, ast } = twoFrames()
  await store.deleteNodes([nodeId('sumExpr')])
  expect(ast.code()).toContain('total = prices.fold 0 acc-> item-> acc\n')
})

test('a body left with one line stays a block', async () => {
  const { store, nodeId, ast } = twoFrames()
  await store.deleteNodes([nodeId('grossExpr'), nodeId('scaledExpr')])
  expect(ast.code()).toContain(`result = prices.map item->
        _.round
    total`)
})

test('every write entry point takes a body node: content, the edited node, a port', async () => {
  const { store, nodeId, ast } = twoFrames()
  expect(store.setNodeContent(nodeId('grossExpr'), 'item * 100').ok).toBe(true)
  expect(ast.code()).toContain('gross = item * 100')
  store.setEditedNode(nodeId('grossExpr'), 0)
  expect(store.editedNodeInfo?.id).toBe(nodeId('grossExpr'))
})

test('colour, display mode and the cached appearance are set on a body node', () => {
  const { store, nodeId, mod } = twoFrames()
  const metadata = () => mod.get(store.db.idFromExternal(nodeId('grossExpr'))!).nodeMetadata
  store.overrideNodeColor(nodeId('grossExpr'), '#ff0000')
  store.setNodeDisplayMode(nodeId('grossExpr'), 'collapsed')
  expect(metadata().get('colorOverride')).toBe('#ff0000')
  expect(metadata().get('displayMode')).toBe('collapsed')
})

// === Task 1.3: places in the frame ===

const HOST_RECT = new Rect(new Vec2(100, 50), new Vec2(180, 32))
const NODE = new Vec2(160, 32)

test('a frame with placed nodes fits their bounding box, the paddings and the bottom row', () => {
  const layout = layoutFrame({
    hostNode: HOST_RECT,
    inputCount: 1,
    body: [
      { size: NODE, position: new Vec2(300, 40) },
      { size: NODE, position: new Vec2(20, 200) },
    ],
  })
  const origin = HOST_RECT.pos.add(new Vec2(0, HOST_RECT.height))
  expect(layout.contentOrigin).toEqual(origin)
  expect(layout.body).toEqual([origin.add(new Vec2(300, 40)), origin.add(new Vec2(20, 200))])
  // Right: the right-most node and the padding; bottom: the lowest node, room for the edge into
  // `return`, and the chip.
  expect(layout.contentSize.x).toBe(300 + NODE.x + FRAME_PADDING_X)
  const fitted = layoutFrame({ hostNode: HOST_RECT, inputCount: 1, body: [] })
  const returnRoom = fitted.contentSize.y - CHIP_HEIGHT
  expect(layout.contentSize.y).toBeGreaterThan(HOST_RECT.height + 200 + NODE.y)
  expect(layout.contentSize.y).toBeGreaterThan(returnRoom)
  const lowest = HOST_RECT.height + 200 + NODE.y
  const tall = layoutFrame({
    hostNode: HOST_RECT,
    inputCount: 1,
    body: [{ size: NODE, position: new Vec2(20, 300) }],
  })
  // 100px lower, 100px taller.
  expect(tall.contentSize.y - layout.contentSize.y).toBe(100)
  expect(layout.rect.bottom).toBeGreaterThan(HOST_RECT.top + lowest)
})

test('nodes without a place are stacked below those with one', () => {
  const layout = layoutFrame({
    hostNode: HOST_RECT,
    inputCount: 1,
    body: [{ size: NODE }, { size: NODE, position: new Vec2(30, 300) }, { size: NODE }],
  })
  const placedBottom = layout.contentOrigin.y + 300 + NODE.y
  expect(layout.body[0]!.y).toBeGreaterThan(placedBottom)
  expect(layout.body[2]!.y).toBeGreaterThan(layout.body[0]!.y + NODE.y)
  // With no place anywhere, the stack starts under the row as it always has.
  const stacked = layoutFrame({ hostNode: HOST_RECT, inputCount: 1, body: [{ size: NODE }] })
  expect(stacked.body[0]!.y).toBeLessThan(placedBottom)
})

test('a negative place is clamped to zero, a saved (0, 0) is no place', () => {
  const layout = layoutFrame({
    hostNode: HOST_RECT,
    inputCount: 1,
    body: [{ size: NODE, position: new Vec2(-40, -10) }],
  })
  expect(layout.body[0]).toEqual(layout.contentOrigin)
  expect(bodyPositionFromMetadata({ x: -5, y: 7, inFrame: true })).toEqual(new Vec2(0, 7))
  expect(bodyPositionFromMetadata({ x: 0, y: 0, inFrame: true })).toBeUndefined()
  // Not marked as a place in a frame: a scene position, no place.
  expect(bodyPositionFromMetadata({ x: 40, y: 7 })).toBeUndefined()
  expect(bodyPositionFromMetadata(undefined)).toBeUndefined()
})

const MOVE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    result
`
const moveSpans = spansIn(MOVE, {
  host: `prices.map item->
        gross = item * 2
        gross.round`,
  grossExpr: 'item * 2',
  roundExpr: 'gross.round',
  prices: '[12.5, 8, 20]',
})

/** A live store with the frame open, the host placed and every part measured. */
async function liveFrame(
  /** Runs on the parsed module after the host is placed: the metadata a file gives the nodes. */
  prepare?: (mod: Ast.MutableModule, id: (name: keyof typeof moveSpans) => Ast.AstId) => void,
) {
  const ctx = setupFrameStore(
    MOVE,
    moveSpans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 })
      prepare?.(mod, id)
    },
    true,
  )
  for (const name of ['host', 'grossExpr', 'roundExpr'] as const)
    ctx.store.nodeBareSizes.set(ctx.nodeId(name), new Vec2(160, 32))
  await nextTick()
  const metadataOf = (name: keyof typeof moveSpans) => {
    const astId = ctx.store.db.idFromExternal(ctx.nodeId(name))
    assert(astId != null)
    return ctx.mod.get(astId).nodeMetadata
  }
  const origin = () => ctx.store.openFrames.get(ctx.nodeId('host'))!.layout.contentOrigin
  return { ...ctx, metadataOf, origin }
}

test('a body node’s place is saved relative to the frame, and follows the host when it moves', async () => {
  const ctx = await liveFrame()
  const { store, nodeId, metadataOf, origin } = ctx
  const target = origin().add(new Vec2(250, 120))
  store.setNodePositions([[nodeId('grossExpr'), target]])
  await nextTick()
  expect(metadataOf('grossExpr').get('position')).toMatchObject({ x: 250, y: 120 })
  expect(store.db.nodeIdToNode.get(nodeId('grossExpr'))?.position).toEqual(target)
  // The other line keeps the place it had: saved as laid out, it does not jump below the moved one.
  const roundBefore = store.db.nodeIdToNode.get(nodeId('roundExpr'))!.position.sub(origin())
  expect(metadataOf('roundExpr').get('position')).toMatchObject(roundBefore.xy())
  // The host moves: nothing is rewritten, the body node goes with it.
  store.setNodePositions([[nodeId('host'), new Vec2(400, 300)]])
  await nextTick()
  expect(metadataOf('grossExpr').get('position')).toMatchObject({ x: 250, y: 120 })
  expect(store.db.nodeIdToNode.get(nodeId('grossExpr'))?.position).toEqual(
    origin().add(new Vec2(250, 120)),
  )
  expect(origin().x).toBe(400)
})

test('a body node is never placed left of the frame or into the row', async () => {
  const { store, nodeId, metadataOf, origin } = await liveFrame()
  expect(store.nodePositionFloor(nodeId('grossExpr'))).toEqual(
    origin().add(new Vec2(BODY_MIN_X, 0)),
  )
  expect(store.nodePositionFloor(nodeId('prices'))).toBeUndefined()
  store.setNodePositions([[nodeId('grossExpr'), origin().add(new Vec2(-100, -100))]])
  await nextTick()
  expect(metadataOf('grossExpr').get('position')).toMatchObject({ x: BODY_MIN_X, y: 0 })
})

test('a frame that is opened and closed without an edit writes nothing but its open flag', async () => {
  const { store, nodeId, metadataOf, module } = await liveFrame()
  const batches = vi.spyOn(module, 'batchEdits')
  store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
  await nextTick()
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  await nextTick()
  expect(metadataOf('host').get('frame')).toEqual({ open: true })
  for (const name of ['grossExpr', 'roundExpr'] as const) {
    const metadata = metadataOf(name)
    expect(metadata.get('position')).toBeUndefined()
    expect(metadata.get('displaced')).toBeUndefined()
  }
  // Two edits: the closing and the opening.
  expect(batches.mock.calls.length).toBeLessThanOrEqual(2)
})

test('the height of a body node with no place is saved with the place it is laid out at', async () => {
  const { store, nodeId, metadataOf, origin } = await liveFrame()
  const laidOut = store.db.nodeIdToNode.get(nodeId('roundExpr'))!.position.sub(origin())
  store.setNodeHeight(nodeId('roundExpr'), 90)
  expect(metadataOf('roundExpr').get('position')).toEqual({ ...laidOut.xy(), h: 90, inFrame: true })
})

test('deleting a body line works on the live module, as the app edits it', async () => {
  const { store, nodeId, mod } = await liveFrame()
  const result = await store.deleteNodes([nodeId('grossExpr')])
  expect(result.ok).toBe(true)
  expect(mod.root()?.code()).toContain(`result = prices.map item->
        _.round`)
})

test('a body node put where it is laid out (a click) writes nothing', async () => {
  const { store, nodeId, metadataOf } = await liveFrame()
  const laidOut = store.db.nodeIdToNode.get(nodeId('grossExpr'))!.position
  store.setNodePositions([[nodeId('grossExpr'), laidOut]])
  await nextTick()
  expect(metadataOf('grossExpr').get('position')).toBeUndefined()
  expect(metadataOf('roundExpr').get('position')).toBeUndefined()
})

test('the first height saved in a frame saves the other lines’ places too, in one update', async () => {
  const { store, nodeId, metadataOf, origin, mod } = await liveFrame()
  const grossPlace = store.db.nodeIdToNode.get(nodeId('grossExpr'))!.position.sub(origin())
  // The metadata changed by each update (`observe` first reports the current state, unchanged).
  const updates: number[] = []
  const handle = mod.observe((update) => {
    if (update.metadataUpdated.length > 0) updates.push(update.metadataUpdated.length)
  })
  store.setNodeHeight(nodeId('roundExpr'), 90)
  mod.unobserve(handle)
  expect(metadataOf('grossExpr').get('position')).toMatchObject(grossPlace.xy())
  expect(metadataOf('roundExpr').get('position')).toMatchObject({ h: 90 })
  // The two lines, and their host: this is its first edit, which saves it as at home.
  expect(updates).toEqual([3])
})

/**
 * The project saved and opened again: every node's metadata written in the file's form (as the
 * server writes it), read back through the file's parser and applied to the module parsed afresh.
 */
async function reopened(ctx: Awaited<ReturnType<typeof liveFrame>>) {
  const node: Record<string, unknown> = {}
  const root = ctx.mod.root()
  assert(root != null)
  Ast.visitRecursive(root, (ast) => {
    const entry = nodeMetadataToFile(ast.nodeMetadata)
    if (entry) node[ast.externalId] = entry
  })
  const file = tryParseMetadataOrFallback(JSON.stringify({ ide: { node, widget: {}, import: {} } }))
  return liveFrame((mod, id) => {
    for (const name of Object.keys(moveSpans) as (keyof typeof moveSpans)[]) {
      const entry = file.ide.node[ctx.eid(name)]
      if (entry) applyNodeMetadataFromFile(mod.get(id(name)).mutableNodeMetadata(), entry)
    }
  })
}

/** Each line's place in its frame, as drawn. */
function bodyPlaces(ctx: Awaited<ReturnType<typeof liveFrame>>) {
  return (['grossExpr', 'roundExpr'] as const).map((name) =>
    ctx.store.db.nodeIdToNode.get(ctx.nodeId(name))!.position.sub(ctx.origin()),
  )
}

test('a colour set on a line of a frame no one edited survives saving and opening again', async () => {
  const ctx = await liveFrame()
  const places = bodyPlaces(ctx)
  ctx.store.overrideNodeColor(ctx.nodeId('roundExpr'), '#ff0000')
  await nextTick()
  const again = await reopened(ctx)
  expect(again.store.db.nodeIdToNode.get(again.nodeId('roundExpr'))?.colorOverride).toBe('#ff0000')
  // Nothing jumps: the lines are where they were drawn.
  expect(bodyPlaces(again)).toEqual(places)
})

test('a display mode set on a line of a frame no one edited survives saving and opening again', async () => {
  const ctx = await liveFrame()
  const places = bodyPlaces(ctx)
  ctx.store.setNodeDisplayMode(ctx.nodeId('grossExpr'), 'collapsed')
  await nextTick()
  const again = await reopened(ctx)
  expect(again.metadataOf('grossExpr').get('displayMode')).toBe('collapsed')
  expect(bodyPlaces(again)).toEqual(places)
})

test('a visualization shown on a line of a frame no one edited survives saving and opening again', async () => {
  const ctx = await liveFrame()
  ctx.store.setNodeVisualization(ctx.nodeId('roundExpr'), { visible: true })
  await nextTick()
  const again = await reopened(ctx)
  expect(again.store.db.nodeIdToNode.get(again.nodeId('roundExpr'))?.vis?.visible).toBe(true)
})

test('a frame no one edited saves nothing: opening it again stacks its lines as before', async () => {
  const ctx = await liveFrame()
  const places = bodyPlaces(ctx)
  const again = await reopened(ctx)
  for (const name of ['grossExpr', 'roundExpr'] as const)
    expect(again.metadataOf(name).get('position')).toBeUndefined()
  expect(bodyPlaces(again)).toEqual(places)
})

test('the first colour set in a frame saves the lines’ places with it, in one update', async () => {
  const { store, nodeId, metadataOf, mod } = await liveFrame()
  const updates: number[] = []
  const handle = mod.observe((update) => {
    if (update.metadataUpdated.length > 0) updates.push(update.metadataUpdated.length)
  })
  store.overrideNodeColor(nodeId('roundExpr'), '#ff0000')
  // The same colour again changes nothing and saves nothing.
  store.overrideNodeColor(nodeId('roundExpr'), '#ff0000')
  mod.unobserve(handle)
  expect(metadataOf('grossExpr').get('position')).toBeDefined()
  expect(metadataOf('roundExpr').get('position')).toBeDefined()
  expect(updates).toEqual([2])
})

const SHADOW = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    item = 7
    result = prices.map item->
        rate = item * 2
        rate + 1
    result
`
const shadowSpans = spansIn(SHADOW, {
  host: `prices.map item->
        rate = item * 2
        rate + 1`,
  rate: '1.2',
  item: '7',
  prices: '[12.5, 8, 20]',
  bodyRate: 'item * 2',
  sumExpr: 'rate + 1',
})

test('an outside value whose name a parameter or a line of the frame takes cannot be connected in it', () => {
  const { store, nodeId } = setupFrameStore(SHADOW, shadowSpans, 'host', { open: true, call: 1 })
  const bindingOf = (name: 'rate' | 'item' | 'prices') => {
    const node = store.db.nodeIdToNode.get(nodeId(name))
    assert(node?.pattern != null)
    return node.pattern.id
  }
  expect(store.canConnect(bindingOf('rate'), nodeId('sumExpr'))).toBe(false)
  expect(store.canConnect(bindingOf('item'), nodeId('sumExpr'))).toBe(false)
  expect(store.canConnect(bindingOf('prices'), nodeId('sumExpr'))).toBe(true)
  // Outside the frame the names mean what they say.
  expect(store.canConnect(bindingOf('rate'), nodeId('host'))).toBe(true)
})

test('the host’s own value cannot be connected in its frame; elsewhere it can', () => {
  const { store, nodeId } = twoFrames()
  const host = store.db.nodeIdToNode.get(nodeId('host'))
  assert(host?.pattern != null)
  expect(store.canConnect(host.pattern.id, nodeId('grossExpr'))).toBe(false)
  expect(store.canConnect(host.pattern.id, nodeId('roundExpr'))).toBe(false)
  // In another frame and on the main graph it is a value like any other.
  expect(store.canConnect(host.pattern.id, nodeId('sumExpr'))).toBe(true)
  expect(store.canConnect(host.pattern.id, nodeId('foldHost'))).toBe(true)
})

const NESTED = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        again = prices.map item-> item + 11
        twice = prices.map gross-> gross + 22
        scaled = prices.map rate-> rate * 33
        scaled
    plain = prices.map rate-> rate + 44
    result
`
const nestedSpans = spansIn(NESTED, {
  host: `prices.map item->
        gross = item * rate
        again = prices.map item-> item + 11
        twice = prices.map gross-> gross + 22
        scaled = prices.map rate-> rate * 33
        scaled`,
  rate: '1.2',
  grossExpr: 'item * rate',
  againExpr: 'prices.map item-> item + 11',
  twiceExpr: 'prices.map gross-> gross + 22',
  scaledExpr: 'prices.map rate-> rate * 33',
  plainExpr: 'prices.map rate-> rate + 44',
  in11: '11',
  in22: '22',
  in33: '33',
  in44: '44',
  againPrices: ['prices', 2],
  twicePrices: ['prices', 3],
  scaledPrices: ['prices', 4],
  plainPrices: ['prices', 5],
})

function nested(frame: { open: boolean; call: number } | undefined) {
  const harness = setupFrameStore(NESTED, nestedSpans, 'host', frame)
  const { store, nodeId } = harness
  const patternOf = (name: 'rate' | 'grossExpr') => {
    const node = store.db.nodeIdToNode.get(nodeId(name))
    assert(node?.pattern != null)
    return node.pattern.id
  }
  return { ...harness, patternOf }
}

test('a frame’s parameter cannot be connected inside a lambda of its body that takes its name', () => {
  const { store, nodeId, id } = nested({ open: true, call: 1 })
  const item = store.db.getOpenNodeFrame(nodeId('host'))?.inputs[0]
  assert(item?.name === 'item')
  const source = item.pattern.id
  expect(store.canConnect(source, nodeId('againExpr'), id('in11'))).toBe(false)
  // Outside the nested lambda the name still means the frame's parameter.
  expect(store.canConnect(source, nodeId('againExpr'), id('againPrices'))).toBe(true)
  expect(store.canConnect(source, nodeId('againExpr'))).toBe(true)
  expect(store.canConnect(source, nodeId('twiceExpr'), id('in22'))).toBe(true)
})

test('a line of a frame cannot be connected inside a lambda of the body that takes its name', () => {
  const { store, nodeId, id, patternOf } = nested({ open: true, call: 1 })
  const gross = patternOf('grossExpr')
  expect(store.canConnect(gross, nodeId('twiceExpr'), id('in22'))).toBe(false)
  expect(store.canConnect(gross, nodeId('twiceExpr'), id('twicePrices'))).toBe(true)
  expect(store.canConnect(gross, nodeId('againExpr'), id('in11'))).toBe(true)
})

test('a value of the method cannot be connected inside a lambda of a frame’s line that takes its name', () => {
  const { store, nodeId, id, patternOf } = nested({ open: true, call: 1 })
  const rate = patternOf('rate')
  expect(store.canConnect(rate, nodeId('scaledExpr'), id('in33'))).toBe(false)
  expect(store.canConnect(rate, nodeId('scaledExpr'), id('scaledPrices'))).toBe(true)
  expect(store.canConnect(rate, nodeId('againExpr'), id('in11'))).toBe(true)
})

test('outside any frame, a value cannot be connected inside a lambda argument that takes its name', () => {
  const { store, nodeId, id, patternOf } = nested(undefined)
  const rate = patternOf('rate')
  expect(store.canConnect(rate, nodeId('plainExpr'), id('in44'))).toBe(false)
  expect(store.canConnect(rate, nodeId('plainExpr'), id('plainPrices'))).toBe(true)
  expect(store.canConnect(rate, nodeId('plainExpr'))).toBe(true)
  expect(store.canConnect(rate, nodeId('host'))).toBe(true)
})

// === Emptying a body ===

const HELPER = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        scale n = n * 2
        scale item
    result
`

test('deleting the only node of a body that also defines a local function keeps the function', async () => {
  const { store, nodeId, ast } = setupFrameStore(
    HELPER,
    spansIn(HELPER, {
      host: `prices.map item->
        scale n = n * 2
        scale item`,
      callExpr: 'scale item',
    }),
    'host',
    { open: true, call: 1 },
  )
  expect(store.db.getOpenNodeFrame(nodeId('host'))?.body.map((line) => line.binding)).toEqual([
    undefined,
  ])
  await store.deleteNodes([nodeId('callExpr')])
  // Only the selected line goes: the helper the user never selected stays, and the function now
  // ends with a definition.
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        scale n = n * 2
    result
`)
})

const SHADOWED = `main =
    prices = [12.5, 8, 20]
    result = prices.fold 0 x-> x->
        x + 1
    other = prices.fold 0 _-> item->
        item + 1
    blank = prices.fold 0 _-> _->
        7
    result
`
const shadowedSpans = spansIn(SHADOWED, {
  host: `prices.fold 0 x-> x->
        x + 1`,
  sumExpr: 'x + 1',
  otherHost: `prices.fold 0 _-> item->
        item + 1`,
  otherExpr: 'item + 1',
  blankHost: `prices.fold 0 _-> _->
        7`,
  blankExpr: '7',
})

function shadowed() {
  return setupFrameStore(SHADOWED, shadowedSpans, 'host', { open: true, call: 1 }, (mod, id) => {
    for (const host of ['otherHost', 'blankHost'] as const)
      mod
        .getVersion(mod.get(id(host)))
        .mutableNodeMetadata()
        .set('frame', { open: true })
  })
}

test('an emptied body returns the first parameter its body can name', async () => {
  const { store, nodeId, ast } = shadowed()
  // The first `x` is hidden by the second: the body can name only the second.
  await store.deleteNodes([nodeId('sumExpr')])
  expect(ast.code()).toContain('result = prices.fold 0 x-> x-> x\n')
  // A wildcard parameter has no name to return.
  await store.deleteNodes([nodeId('otherExpr')])
  expect(ast.code()).toContain('other = prices.fold 0 _-> item-> item\n')
})

test('an emptied body none of whose parameters can be named returns Nothing', async () => {
  const { store, nodeId, ast } = shadowed()
  await store.deleteNodes([nodeId('blankExpr')])
  expect(ast.code()).toContain('blank = prices.fold 0 _-> _-> Nothing\n')
})

// === A local function's name ===

const LOCAL_FUNCTION = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        rate n = n * 2
        bump = item + 1
        bump
    plain = prices.map item->
        rate n = n * 3
        item + 4
    result
`
const localFunctionSpans = spansIn(LOCAL_FUNCTION, {
  host: `prices.map item->
        rate n = n * 2
        bump = item + 1
        bump`,
  rate: '1.2',
  bumpExpr: 'item + 1',
  plainExpr: `prices.map item->
        rate n = n * 3
        item + 4`,
  in1: ['1', 2],
  in4: '4',
})

test('an outside value cannot be connected in a frame whose body defines a local function of its name', () => {
  const { store, nodeId, id } = setupFrameStore(LOCAL_FUNCTION, localFunctionSpans, 'host', {
    open: true,
    call: 1,
  })
  const rate = store.db.nodeIdToNode.get(nodeId('rate'))?.pattern
  assert(rate != null)
  // In the body `rate` is the helper, before its definition as after it.
  expect(store.canConnect(rate.id, nodeId('bumpExpr'))).toBe(false)
  expect(store.canConnect(rate.id, nodeId('bumpExpr'), id('in1'))).toBe(false)
  expect(store.canConnect(rate.id, nodeId('host'))).toBe(true)
})

test('on the main graph, a value cannot be connected inside a lambda whose block defines a local function of its name', () => {
  const { store, nodeId, id } = setupFrameStore(
    LOCAL_FUNCTION,
    localFunctionSpans,
    'host',
    undefined,
  )
  const rate = store.db.nodeIdToNode.get(nodeId('rate'))?.pattern
  assert(rate != null)
  expect(store.canConnect(rate.id, nodeId('plainExpr'), id('in4'))).toBe(false)
  expect(store.canConnect(rate.id, nodeId('plainExpr'))).toBe(true)
})

// === Delete and Connect Around ===

const AROUND = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        step = item.abs
        again = prices.map item-> item + step
        plain = step + 1
        plain
    a = prices.first
    b = a.abs
    c = prices.map a-> a + b
    d = b + 2
    result
`
const aroundSpans = spansIn(AROUND, {
  host: `prices.map item->
        step = item.abs
        again = prices.map item-> item + step
        plain = step + 1
        plain`,
  stepExpr: 'item.abs',
  againExpr: 'prices.map item-> item + step',
  plainExpr: 'step + 1',
  bExpr: 'a.abs',
  cExpr: 'prices.map a-> a + b',
  dExpr: 'b + 2',
})

/** The code after connecting around `selected`, or the error if the action is refused. */
function connectAround(
  harness: ReturnType<typeof setupFrameStore<typeof aroundSpans>>,
  selected: (keyof typeof aroundSpans)[],
) {
  const { store, nodeId, mod, ast } = harness
  const analyzed = analyzeConnectAround(new Set(selected.map(nodeId)), store)
  if (!analyzed.ok) return analyzed
  for (const { port, ident } of analyzed.value) mod.replace(port, Ast.Ident.new(mod, ident))
  return ast.code()
}

test('Delete and Connect Around is refused where the input’s name would mean a nested lambda’s parameter', () => {
  const harness = setupFrameStore(AROUND, aroundSpans, 'host', { open: true, call: 1 })
  // `step`'s input is the frame's `item`, but in `again` that name is the nested lambda's own.
  const result = connectAround(harness, ['stepExpr'])
  assert(typeof result !== 'string')
  expect(result.ok).toBe(false)
  expect(harness.ast.code()).toBe(AROUND)
})

test('on the main graph too, Delete and Connect Around is refused where the input’s name would be rebound', () => {
  const harness = setupFrameStore(AROUND, aroundSpans, 'host', undefined)
  const result = connectAround(harness, ['bExpr'])
  assert(typeof result !== 'string')
  expect(result.ok).toBe(false)
  expect(harness.ast.code()).toBe(AROUND)
})

test('Delete and Connect Around in a frame substitutes the input where its name means it', () => {
  const harness = setupFrameStore(
    AROUND.replace('item-> item + step', 'other-> other + step'),
    {
      ...spansIn(AROUND.replace('item-> item + step', 'other-> other + step'), {
        host: `prices.map item->
        step = item.abs
        again = prices.map other-> other + step
        plain = step + 1
        plain`,
        stepExpr: 'item.abs',
      }),
    },
    'host',
    { open: true, call: 1 },
  )
  const { store, nodeId, mod, ast } = harness
  const analyzed = analyzeConnectAround(new Set([nodeId('stepExpr')]), store)
  assert(analyzed.ok)
  for (const { port, ident } of analyzed.value) mod.replace(port, Ast.Ident.new(mod, ident))
  expect(ast.code()).toContain('again = prices.map other-> other + item\n')
  expect(ast.code()).toContain('plain = item + 1\n')
})

// === Undo of a height ===

test('undoing the first resize of a line in a frame no one edited drops its height', async () => {
  const { store, nodeId, metadataOf, module } = await liveFrame()
  assert('doc' in module)
  const undo = new NodesUndoManager(module.doc.getMap('nodes'), {
    captureTimeout: 0,
    trackedOrigins: new Set(localUserActionOrigins),
  })
  const height = () => store.db.nodeIdToNode.get(nodeId('grossExpr'))!.height
  const frameHeight = () => store.openFrames.get(nodeId('host'))!.layout.rect.height
  const before = frameHeight()
  store.setNodeHeight(nodeId('grossExpr'), 200)
  await nextTick()
  expect(height()).toBe(200)
  undo.undo()
  await nextTick()
  // The place and the height were saved together; undone, the line is as before: unplaced, at its
  // own height, and the frame back to its size.
  expect(metadataOf('grossExpr').get('position')).toBeUndefined()
  expect(height()).toBeUndefined()
  expect(frameHeight()).toBe(before)
  undo.redo()
  await nextTick()
  expect(height()).toBe(200)
})

test('a node of the method whose saved position is removed keeps its place and its height', async () => {
  const { store, nodeId, mod } = await liveFrame((mod, id) =>
    mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50, h: 120 }),
  )
  expect(store.db.nodeIdToNode.get(nodeId('host'))!.height).toBe(120)
  // Another client, or the code editor, removes the position.
  const astId = store.db.idFromExternal(nodeId('host'))!
  mod.transact(() => {
    const metadata = mod.getVersion(mod.get(astId)).mutableNodeMetadata()
    ;(metadata as typeof metadata & Pick<Map<string, unknown>, 'delete'>).delete('position')
  })
  await nextTick()
  // An undo can remove it as well, when two clients wrote it at the same moment (`lastPlaces.ts`).
  expect(store.db.nodeIdToNode.get(nodeId('host'))!.position).toEqual(new Vec2(100, 50))
  expect(store.db.nodeIdToNode.get(nodeId('host'))!.height).toBe(120)
})

// === A line that changes block ===

const MOVED_OUT = `main =
    prices = [12.5, 8, 20]
    gross = prices.length * 2
    result = prices.map item->
        gross.round
    result
`

test('a line re-indented out of a frame is placed by the normal placement, not at its place in the frame', async () => {
  const { store, nodeId, mod, metadataOf } = await liveFrame((mod, id) =>
    mod
      .get(id('grossExpr'))
      .mutableNodeMetadata()
      .set('position', { x: 250, y: 120, inFrame: true }),
  )
  const gross = nodeId('grossExpr')
  expect(store.db.nodeIdToNode.get(gross)?.frameHost).toBe(nodeId('host'))
  // Another client, or the code editor, moves the line out of the lambda, keeping its id.
  mod.transact(() => {
    const line = mod.get(store.db.idFromExternal(gross)!)
    line.syncToCode('prices.length * 2')
    ;(mod.root() as Ast.MutableBodyBlock).syncToCode(MOVED_OUT)
  })
  await nextTick()
  const node = store.db.nodeIdToNode.get(gross)
  assert(node != null, 'the line keeps its id')
  expect(node.frameHost).toBeUndefined()
  // Its place in the frame is no position in the scene: it waits for the normal placement, and
  // nothing is written merely because it moved.
  expect(node.position).toEqual(Vec2.Infinity)
  expect(metadataOf('grossExpr').get('position')).toEqual({ x: 250, y: 120, inFrame: true })
  // The node, drawn unplaced, asks for a place: the normal placement gives it a scene position.
  store.updateNodeRect(gross, new Rect(Vec2.Infinity, new Vec2(160, 32)))
  await nextTick()
  await nextTick()
  const placed = store.db.nodeIdToNode.get(gross)!.position
  expect(placed.equals(Vec2.Infinity)).toBe(false)
  expect(placed.equals(new Vec2(250, 120))).toBe(false)
  expect(metadataOf('grossExpr').get('position')).toMatchObject(placed.xy())
})

const MOVED_IN = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        rate = 3
        gross.round
    result
`

test('a line re-indented into a frame is stacked by it, not placed at its scene position read as a place', async () => {
  const code = MOVE.replace('    result = prices.map', '    rate = 3\n    result = prices.map')
  const { store, nodeId, mod } = setupFrameStore(
    code,
    spansIn(code, {
      host: `prices.map item->
        gross = item * 2
        gross.round`,
      grossExpr: 'item * 2',
      roundExpr: 'gross.round',
      rateExpr: '3',
    }),
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 })
      mod.get(id('rateExpr')).mutableNodeMetadata().set('position', { x: 900, y: 700 })
    },
    true,
  )
  for (const name of ['host', 'grossExpr', 'roundExpr', 'rateExpr'] as const)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  await nextTick()
  const rate = nodeId('rateExpr')
  const metadata = () => mod.get(store.db.idFromExternal(rate)!).nodeMetadata.get('position')
  const frameSize = () => store.openFrames.get(nodeId('host'))!.layout.rect.size
  const before = frameSize()
  mod.transact(() => (mod.root() as Ast.MutableBodyBlock).syncToCode(MOVED_IN))
  await nextTick()
  await nextTick()
  const node = store.db.nodeIdToNode.get(rate)
  assert(node != null, 'the line keeps its id')
  expect(node.frameHost).toBe(nodeId('host'))
  // No place in the frame: it is stacked with the other lines, and the frame grows by one line,
  // not out to (900, 700). Nothing is written merely because it moved.
  expect(node.framePosition).toBeUndefined()
  expect(frameSize().x).toBe(before.x)
  expect(frameSize().y).toBeLessThan(before.y + 200)
  expect(metadata()).toEqual({ x: 900, y: 700 })
  // The first edit of its metadata saves the place it is stacked at, over the scene position.
  const stacked = store.db.nodeIdToNode.get(rate)!.position
  const origin = store.openFrames.get(nodeId('host'))!.layout.contentOrigin
  store.setNodeHeight(rate, 50)
  await nextTick()
  expect(metadata()).toEqual({ ...stacked.sub(origin).xy(), h: 50, inFrame: true })
})

// === Placeholder ports ===

const PLACEHOLDER = `main =
    prices = [12.5, 8, 20]
    item = 7
    result = prices.map item->
        rounded = prices.map item-> item.round
        rounded
    plain = prices.map item-> item.round
    result
`
const placeholderSpans = spansIn(PLACEHOLDER, {
  host: `prices.map item->
        rounded = prices.map item-> item.round
        rounded`,
  item: '7',
  roundedExpr: 'prices.map item-> item.round',
  innerRound: ['item.round', 0],
  plainExpr: ['prices.map item-> item.round', 1],
  plainRound: ['item.round', 1],
})

test('a missing argument’s port inside a nested lambda is checked where its call is', () => {
  const { store, nodeId, id } = setupFrameStore(PLACEHOLDER, placeholderSpans, 'host', {
    open: true,
    call: 1,
  })
  const item = store.db.getOpenNodeFrame(nodeId('host'))?.inputs[0]
  assert(item?.name === 'item')
  // The placeholder of `.round`'s `decimal_places`: the name there is the nested lambda's own.
  expect(
    store.canConnect(item.pattern.id, nodeId('roundedExpr'), syntheticPortId(id('innerRound'), 1)),
  ).toBe(false)
  // A placeholder of the outer call is outside the nested lambda.
  expect(
    store.canConnect(item.pattern.id, nodeId('roundedExpr'), syntheticPortId(id('roundedExpr'), 2)),
  ).toBe(true)
})

test('on the main graph, a missing argument’s port inside a lambda is checked where its call is', () => {
  const { store, nodeId, id } = setupFrameStore(PLACEHOLDER, placeholderSpans, 'host', undefined)
  const item = store.db.nodeIdToNode.get(nodeId('item'))?.pattern
  assert(item != null)
  expect(store.canConnect(item.id, nodeId('plainExpr'), syntheticPortId(id('plainRound'), 1))).toBe(
    false,
  )
  expect(store.canConnect(item.id, nodeId('plainExpr'), syntheticPortId(id('plainExpr'), 2))).toBe(
    true,
  )
})

// === A case arm's binding ===

const CASE_ARM = `main rate =
    picked = case rate of
        rate -> rate + 1
    target = 2 + 3
    listed = [7].map x-> x
    target
`

test('a case arm binding a name hides it only in its arm', () => {
  const { store, nodeId, id } = setupFrameStore(
    CASE_ARM,
    spansIn(CASE_ARM, {
      host: '[7].map x-> x',
      caseExpr: 'case rate of\n        rate -> rate + 1',
      targetExpr: '2 + 3',
      armOne: '1',
    }),
    'host',
    undefined,
  )
  const argument = [...store.db.nodeIdToNode.values()].find((node) => node.type === 'input')
  assert(argument != null)
  const source = argument.outerAst.id
  expect(store.db.getOutputPortIdentifier(source)).toBe('rate')
  expect(store.canConnect(source, nodeId('targetExpr'))).toBe(true)
  // In the arm, the name is the arm's own.
  expect(store.canConnect(source, nodeId('caseExpr'), id('armOne'))).toBe(false)
})

// === Connect Around a value a `case` reads ===

const CASE_FRAME = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        step = item.abs
        picked = case step of
            item -> item + 1
        picked
    result
`
const caseFrameSpans = spansIn(CASE_FRAME, {
  host: `prices.map item->
        step = item.abs
        picked = case step of
            item -> item + 1
        picked`,
  stepExpr: 'item.abs',
  pickedExpr: 'case step of\n            item -> item + 1',
})

const CASE_MAIN = `main x =
    step = x.max 0
    picked = case step of
        x -> x + 1
    picked
`
const caseMainSpans = spansIn(CASE_MAIN, {
  host: 'x.max 0',
  stepExpr: 'x.max 0',
  pickedExpr: 'case step of\n        x -> x + 1',
})

test('a case arm’s binding does not reach its scrutinee: the frame’s parameter can be connected there', () => {
  const { store, nodeId } = setupFrameStore(CASE_FRAME, caseFrameSpans, 'host', {
    open: true,
    call: 1,
  })
  const analyzed = analyzeConnectAround(new Set([nodeId('stepExpr')]), store)
  assert(analyzed.ok, 'Connect Around is available')
  expect(analyzed.value.map(({ ident }) => ident)).toEqual(['item'])
})

test('Delete and Connect Around writes the input into a case scrutinee, which has no widget, in a frame', async () => {
  const { store, nodeId, module } = setupFrameStore(
    CASE_FRAME,
    caseFrameSpans,
    'host',
    { open: true, call: 1 },
    undefined,
    true,
  )
  const analyzed = analyzeConnectAround(new Set([nodeId('stepExpr')]), store)
  assert(analyzed.ok)
  const result = await store.connectAroundAndDelete([nodeId('stepExpr')], analyzed.value)
  expect(result.ok).toBe(true)
  const code = module.root.code()
  expect(code).not.toContain('step = item.abs')
  expect(code).toContain('        picked = case item of\n            item -> item + 1\n')
})

test('on the main graph too, Delete and Connect Around writes the input into a case scrutinee', async () => {
  const { store, nodeId, module } = setupFrameStore(
    CASE_MAIN,
    caseMainSpans,
    'host',
    undefined,
    undefined,
    true,
  )
  const analyzed = analyzeConnectAround(new Set([nodeId('stepExpr')]), store)
  assert(analyzed.ok)
  const result = await store.connectAroundAndDelete([nodeId('stepExpr')], analyzed.value)
  expect(result.ok).toBe(true)
  expect(module.root.code()).toBe(`main x =
    picked = case x of
        x -> x + 1
    picked
`)
})

test('Delete and Connect Around changes nothing when a port refuses its new value', async () => {
  const { store, nodeId, module } = setupFrameStore(
    AROUND.replace('item-> item + step', 'other-> other + step'),
    spansIn(AROUND.replace('item-> item + step', 'other-> other + step'), {
      host: `prices.map item->
        step = item.abs
        again = prices.map other-> other + step
        plain = step + 1
        plain`,
      stepExpr: 'item.abs',
    }),
    'host',
    { open: true, call: 1 },
    undefined,
    true,
  )
  const before = module.root.code()
  const analyzed = analyzeConnectAround(new Set([nodeId('stepExpr')]), store)
  assert(analyzed.ok && analyzed.value.length === 2)
  // The second use has a widget, and the widget refuses the update.
  const refusing = analyzed.value[1]!
  store.addPortInstance(
    refusing.port,
    new PortViewInstance(shallowRef(undefined), ref(undefined), nodeId('stepExpr'), () =>
      Err('refused'),
    ),
  )
  const result = await store.connectAroundAndDelete([nodeId('stepExpr')], analyzed.value)
  expect(result.ok).toBe(false)
  expect(module.root.code()).toBe(before)
})

// === The parameter an emptied body returns ===

test.each([
  ['a suspended parameter', 'prices.map (~item)->', 'prices.map (~item)-> item'],
  [
    'a parameter with a type',
    'prices.map (item : Integer)->',
    'prices.map (item : Integer)-> item',
  ],
  [
    'a pattern that is not a plain name, skipped',
    'prices.fold 0 (Just acc)-> item->',
    'prices.fold 0 (Just acc)-> item-> item',
  ],
  [
    'a name a later pattern binds again',
    'prices.fold 0 acc-> (Just acc)->',
    'prices.fold 0 acc-> (Just acc)-> Nothing',
  ],
  ['a suspended wildcard, skipped', 'prices.fold 0 ~_-> item->', 'prices.fold 0 ~_-> item-> item'],
  [
    'a constructor with a non-ASCII capital, skipped',
    'prices.fold 0 État-> item->',
    'prices.fold 0 État-> item-> item',
  ],
  [
    'a suspended constructor with a non-ASCII capital, skipped',
    'prices.fold 0 ~Ñu-> item->',
    'prices.fold 0 ~Ñu-> item-> item',
  ],
  ['a name with a non-ASCII lower-case initial', 'prices.map émile->', 'prices.map émile-> émile'],
])('an emptied body returns a parameter by its name: %s', async (_, lambda, expected) => {
  const code = `main =\n    prices = [12.5, 8, 20]\n    result = ${lambda}\n        7\n    result\n`
  const { store, nodeId, ast } = setupFrameStore(
    code,
    spansIn(code, { host: `${lambda}\n        7`, line: '7' }),
    'host',
    { open: true, call: 1 },
  )
  await store.deleteNodes([nodeId('line')])
  expect(ast.code()).toBe(
    `main =\n    prices = [12.5, 8, 20]\n    result = ${expected}\n    result\n`,
  )
})

// === A height carried across blocks ===

test('a resized line re-indented out of a frame keeps its height when the normal placement places it', async () => {
  const { store, nodeId, mod, metadataOf } = await liveFrame((mod, id) =>
    mod
      .get(id('grossExpr'))
      .mutableNodeMetadata()
      .set('position', { x: 250, y: 120, h: 70, inFrame: true }),
  )
  const gross = nodeId('grossExpr')
  expect(store.db.nodeIdToNode.get(gross)?.height).toBe(70)
  mod.transact(() => {
    const line = mod.get(store.db.idFromExternal(gross)!)
    line.syncToCode('prices.length * 2')
    ;(mod.root() as Ast.MutableBodyBlock).syncToCode(MOVED_OUT)
  })
  await nextTick()
  expect(store.db.nodeIdToNode.get(gross)?.height).toBe(70)
  store.updateNodeRect(gross, new Rect(Vec2.Infinity, new Vec2(160, 70)))
  await nextTick()
  await nextTick()
  const node = store.db.nodeIdToNode.get(gross)!
  expect(node.position.equals(Vec2.Infinity)).toBe(false)
  // Only the place is not carried across blocks: the height stays.
  expect(metadataOf('grossExpr').get('position')).toEqual({
    ...node.position.xy(),
    h: 70,
    home: true,
  })
  expect(node.height).toBe(70)
})

test('a resized line re-indented into a frame keeps its height, also when the frame saves its places', async () => {
  const code = MOVE.replace('    result = prices.map', '    rate = 3\n    result = prices.map')
  const { store, nodeId, mod } = setupFrameStore(
    code,
    spansIn(code, {
      host: `prices.map item->
        gross = item * 2
        gross.round`,
      grossExpr: 'item * 2',
      roundExpr: 'gross.round',
      rateExpr: '3',
    }),
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 })
      mod.get(id('rateExpr')).mutableNodeMetadata().set('position', { x: 900, y: 700, h: 70 })
    },
    true,
  )
  for (const name of ['host', 'grossExpr', 'roundExpr', 'rateExpr'] as const)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  await nextTick()
  const rate = nodeId('rateExpr')
  const metadata = () => mod.get(store.db.idFromExternal(rate)!).nodeMetadata.get('position')
  mod.transact(() => (mod.root() as Ast.MutableBodyBlock).syncToCode(MOVED_IN))
  await nextTick()
  await nextTick()
  expect(store.db.nodeIdToNode.get(rate)?.frameHost).toBe(nodeId('host'))
  expect(store.db.nodeIdToNode.get(rate)?.height).toBe(70)
  // Another line is moved: the frame saves every line's place, this one's with its height.
  const origin = store.openFrames.get(nodeId('host'))!.layout.contentOrigin
  store.setNodePositions([[nodeId('grossExpr'), origin.add(new Vec2(300, 10))]])
  await nextTick()
  expect(metadata()).toMatchObject({ h: 70 })
  expect(metadata()).not.toMatchObject({ x: 900, y: 700 })
  expect(store.db.nodeIdToNode.get(rate)?.height).toBe(70)
})

// === A parameter that is not a bare name ===

test.each([
  ['a suspended parameter', 'prices.map (~item)->'],
  ['a suspended parameter with a type', 'prices.map (~item : Integer)->'],
  ['a parameter with a type', 'prices.map (item : Integer)->'],
])('the chip of %s is the source of its edges into the body', (_, lambda) => {
  const code = `main =\n    prices = [12.5, 8, 20]\n    rate = 1.2\n    result = ${lambda}\n        gross = item * rate\n        gross\n    result\n`
  const { store, nodeId, id } = setupFrameStore(
    code,
    spansIn(code, {
      host: `${lambda}\n        gross = item * rate\n        gross`,
      grossExpr: 'item * rate',
      use: ['item', 1],
      rate: '1.2',
    }),
    'host',
    { open: true, call: 1 },
    // A frame is laid out, and so has chips, once its host has a place.
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 }),
  )
  const input = store.db.getOpenNodeFrame(nodeId('host'))?.inputs[0]
  assert(input != null)
  const source = input.source.id
  expect(store.db.getOutputPortIdentifier(source)).toBe('item')
  expect(store.db.connections.lookup(source)).toContain(id('use'))
  expect(store.frameInputHosts.get(source)).toBe(nodeId('host'))
  expect(store.frameSourceRects.get(source)).toBeDefined()
  // The parameter is defined in the body: it may be used there, not in the method.
  expect(store.canConnect(source, nodeId('grossExpr'))).toBe(true)
  expect(store.canConnect(source, nodeId('rate'))).toBe(false)
})

// === Delete and Connect Around into a local function ===

test.each([
  [
    'a use inside a local function of the body is substituted',
    'helper n = step + n',
    'helper n = item + n',
  ],
  [
    'a use where a local function’s parameter rebinds the name is refused',
    'helper item = step + item',
    undefined,
  ],
])('Delete and Connect Around in a frame: %s', (_, helper, expected) => {
  const code = `main =\n    prices = [12.5, 8, 20]\n    result = prices.map item->\n        step = item.abs\n        ${helper}\n        helper 1\n    result\n`
  const { store, nodeId, mod, ast } = setupFrameStore(
    code,
    spansIn(code, {
      host: `prices.map item->\n        step = item.abs\n        ${helper}\n        helper 1`,
      stepExpr: 'item.abs',
    }),
    'host',
    { open: true, call: 1 },
    // Laid out, the frame has its chips: the input is known as the frame's parameter.
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 }),
  )
  const analyzed = analyzeConnectAround(new Set([nodeId('stepExpr')]), store)
  if (expected == null) {
    expect(analyzed.ok).toBe(false)
    return
  }
  assert(analyzed.ok, `refused: ${analyzed.ok ? '' : String(analyzed.error.payload)}`)
  for (const { port, ident } of analyzed.value) mod.replace(port, Ast.Ident.new(mod, ident))
  expect(ast.code()).toContain(`        ${expected}\n`)
})

test('a port in a local function of an open frame is in the frame: the host’s own value and the method’s other frames stay out', () => {
  const code = `main =\n    prices = [12.5, 8, 20]\n    result = prices.map item->\n        helper n = n + 5\n        helper item\n    other = prices.map x->\n        x + 6\n    result\n`
  const { store, nodeId, id } = setupFrameStore(
    code,
    spansIn(code, {
      host: `prices.map item->\n        helper n = n + 5\n        helper item`,
      in5: ['5', 1],
      otherHost: `prices.map x->\n        x + 6`,
      prices: '[12.5, 8, 20]',
    }),
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 })
      const other = mod.get(id('otherHost')).mutableNodeMetadata()
      other.set('position', { x: 100, y: 400 })
      other.set('frame', { open: true, call: 1 })
    },
  )
  const patternOf = (name: 'host' | 'prices') => {
    const pattern = store.db.nodeIdToNode.get(nodeId(name))?.pattern
    assert(pattern != null)
    return pattern.id
  }
  const item = store.db.getOpenNodeFrame(nodeId('host'))?.inputs[0]?.source.id
  const x = store.db.getOpenNodeFrame(nodeId('otherHost'))?.inputs[0]?.source.id
  assert(item != null && x != null)
  expect(store.canConnect(item, nodeId('host'), id('in5'))).toBe(true)
  expect(store.canConnect(patternOf('prices'), nodeId('host'), id('in5'))).toBe(true)
  expect(store.canConnect(patternOf('host'), nodeId('host'), id('in5'))).toBe(false)
  expect(store.canConnect(x, nodeId('host'), id('in5'))).toBe(false)
  // The host's own port outside its body is in the method, where the parameter is not.
  expect(store.canConnect(item, nodeId('host'))).toBe(false)
})

// === Several lines moved at once ===

const THREE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        first = item * 2
        second = first + 1
        second.round
    result
`
const threeSpans = spansIn(THREE, {
  host: `prices.map item->
        first = item * 2
        second = first + 1
        second.round`,
  firstExpr: 'item * 2',
  secondExpr: 'first + 1',
  thirdExpr: 'second.round',
})
const THREE_LINES = ['firstExpr', 'secondExpr', 'thirdExpr'] as const

/** A live store over {@link THREE}, the frame open and measured, with an undo manager. */
async function liveThree() {
  const ctx = setupFrameStore(
    THREE,
    threeSpans,
    'host',
    { open: true, call: 1 },
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 }),
    true,
  )
  for (const name of ['host', ...THREE_LINES] as const)
    ctx.store.nodeBareSizes.set(ctx.nodeId(name), new Vec2(160, 32))
  await nextTick()
  const { module } = ctx
  assert('doc' in module)
  const undo = new NodesUndoManager(module.doc.getMap('nodes'), {
    captureTimeout: 0,
    trackedOrigins: new Set(localUserActionOrigins),
  })
  const saved = (name: (typeof THREE_LINES)[number]) =>
    ctx.mod.get(ctx.store.db.idFromExternal(ctx.nodeId(name))!).nodeMetadata.get('position')
  const origin = () => ctx.store.openFrames.get(ctx.nodeId('host'))!.layout.contentOrigin
  /** Each line's place in the frame, as drawn. */
  const drawn = () =>
    THREE_LINES.map((name) =>
      ctx.store.db.nodeIdToNode.get(ctx.nodeId(name))!.position.sub(origin()),
    )
  return { ...ctx, undo, saved, origin, drawn }
}

test('two lines of a frame no one edited moved together both keep their places, the third its drawn one; one undo restores the stack', async () => {
  const { store, nodeId, undo, saved, origin, drawn } = await liveThree()
  const stacked = drawn()
  const moves = [
    [nodeId('secondExpr'), origin().add(new Vec2(300, 40))],
    [nodeId('thirdExpr'), origin().add(new Vec2(320, 200))],
  ] as const
  store.setNodePositions(moves)
  await nextTick()
  expect(saved('secondExpr')).toEqual({ x: 300, y: 40, inFrame: true })
  expect(saved('thirdExpr')).toEqual({ x: 320, y: 200, inFrame: true })
  // The line not moved is saved where it was drawn, so that it does not jump.
  expect(saved('firstExpr')).toEqual({ ...stacked[0]!.xy(), inFrame: true })
  expect(drawn()).toEqual([stacked[0], new Vec2(300, 40), new Vec2(320, 200)])
  undo.undo()
  await nextTick()
  for (const name of THREE_LINES) expect(saved(name)).toBeUndefined()
  expect(drawn()).toEqual(stacked)
})

test('a drag that comes to nothing in a frame no one edited leaves it so: no place stays saved, the lines are stacked again', async () => {
  const { store, module, nodeId, saved, origin, drawn } = await liveThree()
  const stacked = drawn()
  const second = nodeId('secondExpr')
  // The drag starts and goes away.
  store.startNodesDrag([second])
  module.batchEdits(() => store.dragNodePositions([[second, origin().add(new Vec2(300, 40))]]))
  await nextTick()
  expect(drawn()[1]).toEqual(new Vec2(300, 40))
  // Cancelled (Escape) or back where it started: the line goes back, and nothing stays written.
  module.batchEdits(() => store.dragNodePositions([[second, origin().add(stacked[1]!)]]))
  store.endNodesDrag([])
  await nextTick()
  for (const name of THREE_LINES) expect(saved(name)).toBeUndefined()
  expect(drawn()).toEqual(stacked)
})

test('a drag that moves a line of a frame no one edited keeps its places; a frame already edited is never taken back', async () => {
  const { store, module, nodeId, saved, origin } = await liveThree()
  const second = nodeId('secondExpr')
  store.startNodesDrag([second])
  module.batchEdits(() => store.dragNodePositions([[second, origin().add(new Vec2(300, 40))]]))
  // The line ended away from its start: it is among the moved lines.
  store.endNodesDrag([[second, origin().add(new Vec2(300, 40))]])
  await nextTick()
  expect(saved('secondExpr')).toEqual({ x: 300, y: 40, inFrame: true })
  // Now that the frame has places, a later drag that comes to nothing takes none of them back.
  store.startNodesDrag([second])
  module.batchEdits(() => store.dragNodePositions([[second, origin().add(new Vec2(310, 50))]]))
  module.batchEdits(() => store.dragNodePositions([[second, origin().add(new Vec2(300, 40))]]))
  store.endNodesDrag([])
  await nextTick()
  expect(saved('secondExpr')).toEqual({ x: 300, y: 40, inFrame: true })
  expect(saved('firstExpr')).toBeDefined()
})

// === Which block a saved position belongs to ===

/** Re-indent `gross` of {@link MOVE} out of the lambda into the method, keeping its id. */
function moveGrossOut(ctx: Awaited<ReturnType<typeof liveFrame>>) {
  const gross = ctx.nodeId('grossExpr')
  ctx.mod.transact(() => {
    const line = ctx.mod.get(ctx.store.db.idFromExternal(gross)!)
    line.syncToCode('prices.length * 2')
    ;(ctx.mod.root() as Ast.MutableBodyBlock).syncToCode(MOVED_OUT)
  })
}

/** A live store over {@link MOVE} with `rate = 3` before the host, at the scene position (900, 700). */
async function liveWithRate(frame: { open: boolean; call: number }) {
  const code = MOVE.replace('    result = prices.map', '    rate = 3\n    result = prices.map')
  const ctx = setupFrameStore(
    code,
    spansIn(code, {
      host: `prices.map item->
        gross = item * 2
        gross.round`,
      grossExpr: 'item * 2',
      roundExpr: 'gross.round',
      rateExpr: '3',
    }),
    'host',
    frame,
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 })
      mod.get(id('rateExpr')).mutableNodeMetadata().set('position', { x: 900, y: 700 })
    },
    true,
  )
  for (const name of ['host', 'grossExpr', 'roundExpr', 'rateExpr'] as const)
    ctx.store.nodeBareSizes.set(ctx.nodeId(name), new Vec2(160, 32))
  await nextTick()
  return ctx
}

const DEDENTED = MOVE.replace('        gross.round', '    gross.round')

/** Dedent the last line of the lambda of {@link MOVE} as an edit of the code, and give it a place in the method. */
async function dedentRound(ctx: Awaited<ReturnType<typeof liveFrame>>) {
  const { store, module, nodeId } = ctx
  assert('doc' in module)
  const undo = new NodesUndoManager(module.doc.getMap('nodes'), {
    captureTimeout: 0,
    trackedOrigins: new Set(localUserActionOrigins),
  })
  module.edit((edit) => void edit.getVersion(edit.root()!).syncToCode(DEDENTED), {
    origin: 'local:userAction:CodeEditor',
  })
  await nextTick()
  const round = nodeId('roundExpr')
  const node = () => store.db.nodeIdToNode.get(round)!
  expect(node().frameHost).toBeUndefined()
  store.updateNodeRect(round, new Rect(Vec2.Infinity, new Vec2(160, 32)))
  await nextTick()
  await nextTick()
  expect(node().position.equals(Vec2.Infinity)).toBe(false)
  return { undo, round, node }
}

test('undoing a dedent brings a line of a frame back to its place there', async () => {
  const PLACE = { x: 250, y: 120, inFrame: true } as const
  const ctx = await liveFrame((mod, id) =>
    mod.get(id('roundExpr')).mutableNodeMetadata().set('position', PLACE),
  )
  const { undo, node } = await dedentRound(ctx)
  const inMethod = node().position
  undo.undo()
  await nextTick()
  await nextTick()
  expect(node().frameHost).toBe(ctx.nodeId('host'))
  expect(node().framePosition).toEqual(new Vec2(250, 120))
  // Saved, too: it is there when the project is opened again.
  expect(ctx.metadataOf('roundExpr').get('position')).toEqual(PLACE)
  // The redo is still there. The line gets a place in the method again, and is brought back again.
  expect(undo.redoStack).toHaveLength(1)
  undo.redo()
  await nextTick()
  expect(node().frameHost).toBeUndefined()
  ctx.store.updateNodeRect(ctx.nodeId('roundExpr'), new Rect(Vec2.Infinity, new Vec2(160, 32)))
  await nextTick()
  await nextTick()
  expect(node().position).toEqual(inMethod)
  undo.undo()
  await nextTick()
  expect(node().framePosition).toEqual(new Vec2(250, 120))
})

test.each([false, true])(
  'a dedented line that was moved since (and back: %s) is stacked by the frame it comes back to',
  async (back) => {
    const ctx = await liveFrame((mod, id) =>
      mod
        .get(id('roundExpr'))
        .mutableNodeMetadata()
        .set('position', { x: 250, y: 120, inFrame: true }),
    )
    const { round, node } = await dedentRound(ctx)
    const start = node().position
    ctx.store.setNodePositions([[round, new Vec2(900, 700)]])
    await nextTick()
    // Moved back, too: where it was put is where it was left last.
    if (back) {
      ctx.store.setNodePositions([[round, start]])
      await nextTick()
    }
    // Typed in again, not undone.
    ctx.module.edit((edit) => void edit.getVersion(edit.root()!).syncToCode(MOVE))
    await nextTick()
    await nextTick()
    expect(node().frameHost).toBe(ctx.nodeId('host'))
    expect(node().framePosition).toBeUndefined()
    expect(ctx.metadataOf('roundExpr').get('position')?.inFrame).toBeUndefined()
  },
)

test('a dedented line that comes into another frame is stacked by it', async () => {
  const code = MOVE.replace(
    '    result\n',
    '    other = prices.map i->\n        i + 1\n    result\n',
  )
  const ctx = setupFrameStore(
    code,
    spansIn(code, {
      host: `prices.map item->
        gross = item * 2
        gross.round`,
      other: `prices.map i->
        i + 1`,
      roundExpr: 'gross.round',
    }),
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('other')).mutableNodeMetadata().set('frame', { open: true })
      mod
        .get(id('roundExpr'))
        .mutableNodeMetadata()
        .set('position', { x: 250, y: 120, inFrame: true })
    },
    true,
  )
  await nextTick()
  const round = ctx.nodeId('roundExpr')
  const node = () => ctx.store.db.nodeIdToNode.get(round)!
  const typeIn = async (text: string) => {
    ctx.module.edit((edit) => void edit.getVersion(edit.root()!).syncToCode(text))
    await nextTick()
  }
  await typeIn(code.replace('        gross.round', '    gross.round'))
  expect(node().frameHost).toBeUndefined()
  ctx.store.updateNodeRect(round, new Rect(Vec2.Infinity, new Vec2(160, 32)))
  await nextTick()
  await nextTick()
  await typeIn(
    code
      .replace('        gross.round\n', '')
      .replace('        i + 1\n', '        gross.round\n        i + 1\n'),
  )
  expect(node().frameHost).toBe(ctx.nodeId('other'))
  expect(node().framePosition).toBeUndefined()
})

test.each([{ open: true }, { open: false }])(
  'a line with a place in its frame re-indented out of it (frame open: $open) waits for the normal placement',
  async ({ open }) => {
    const ctx = await liveFrame()
    const { store, nodeId, origin } = ctx
    const gross = nodeId('grossExpr')
    store.setNodePositions([[gross, origin().add(new Vec2(250, 120))]])
    await nextTick()
    expect(store.db.nodeIdToNode.get(gross)?.framePosition).toEqual(new Vec2(250, 120))
    if (!open) {
      store.setNodeFrame(nodeId('host'), { open: false, call: 1 })
      await nextTick()
      expect(store.db.nodeIdToNode.get(gross)).toBeUndefined()
    }
    moveGrossOut(ctx)
    await nextTick()
    const node = store.db.nodeIdToNode.get(gross)
    assert(node != null)
    expect(node.frameHost).toBeUndefined()
    // Its place in the frame is no scene position.
    expect(node.position).toEqual(Vec2.Infinity)
  },
)

test.each([{ open: true }, { open: false }])(
  'a node of the method re-indented into a lambda (frame open: $open) is stacked in its frame, not placed at its scene position',
  async ({ open }) => {
    const ctx = await liveWithRate({ open, call: 1 })
    const { store, nodeId, mod } = ctx
    const host = nodeId('host')
    const rate = nodeId('rateExpr')
    mod.transact(() => (mod.root() as Ast.MutableBodyBlock).syncToCode(MOVED_IN))
    await nextTick()
    if (!open) {
      expect(store.db.nodeIdToNode.get(rate)).toBeUndefined()
      store.setNodeFrame(host, { open: true, call: 1 })
      await nextTick()
    }
    await nextTick()
    const node = store.db.nodeIdToNode.get(rate)
    assert(node != null)
    expect(node.frameHost).toBe(host)
    expect(node.framePosition).toBeUndefined()
    // Stacked below the line before it, not 900 px to the right.
    const origin = store.openFrames.get(host)!.layout.contentOrigin
    expect(node.position.sub(origin).x).toBeLessThan(100)
    expect(store.openFrames.get(host)!.layout.rect.width).toBeLessThan(400)
  },
)

test('a place in a frame survives saving and opening again, and still means nothing once its line leaves the closed frame', async () => {
  const ctx = await liveFrame()
  const gross = ctx.nodeId('grossExpr')
  ctx.store.setNodePositions([[gross, ctx.origin().add(new Vec2(250, 120))]])
  await nextTick()
  // The host, a node of the method, is at home.
  expect(JSON.stringify(nodeMetadataToFile(ctx.metadataOf('host'))?.position)).toBe(
    '{"vector":[100,-50],"home":true}',
  )
  expect(nodeMetadataToFile(ctx.metadataOf('grossExpr'))?.position).toEqual({
    vector: [250, -120],
    inFrame: true,
  })
  const again = await reopened(ctx)
  const node = () => again.store.db.nodeIdToNode.get(gross)
  expect(node()?.framePosition).toEqual(new Vec2(250, 120))
  again.store.setNodeFrame(again.nodeId('host'), { open: false, call: 1 })
  await nextTick()
  moveGrossOut(again)
  await nextTick()
  expect(node()?.frameHost).toBeUndefined()
  expect(node()?.position).toEqual(Vec2.Infinity)
})

// === Reordering and statements that are not nodes ===

const HELPER_IN_FRAME = `main =
    prices = [12.5, 8, 20]
    n = 100
    result = prices.map item->
        n = item + 1
        helper x = n * x
        factor = 7
        helper 10
    result
`
const helperInFrameSpans = spansIn(HELPER_IN_FRAME, {
  host: `prices.map item->
        n = item + 1
        helper x = n * x
        factor = 7
        helper 10`,
  nExpr: 'item + 1',
  factorExpr: '7',
  callExpr: 'helper 10',
})

test('a body line moved after another takes the local function that uses it along, in order', () => {
  const { store, nodeId, ast, mod } = setupFrameStore(HELPER_IN_FRAME, helperInFrameSpans, 'host', {
    open: true,
    call: 1,
  })
  expect(store.ensureCorrectNodeOrder(mod, nodeId('factorExpr'), nodeId('nExpr'))).not.toBe(
    'circular',
  )
  // `helper` still reads the body's `n`, not the method's.
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    n = 100
    result = prices.map item->
        factor = 7
        n = item + 1
        helper x = n * x
        helper 10
    result
`)
})

const HELPER_IN_METHOD = `main =
    prices = [12.5, 8, 20]
    n = prices.length
    helper x = n * x
    factor = 7
    shown = helper 10
    shown
`
const helperInMethodSpans = spansIn(HELPER_IN_METHOD, {
  host: 'helper 10',
  nExpr: 'prices.length',
  factorExpr: '7',
})

test('on the main graph too, a line moved after another takes the local function that uses it along', () => {
  const { store, nodeId, ast, mod } = setupFrameStore(
    HELPER_IN_METHOD,
    helperInMethodSpans,
    'host',
    undefined,
  )
  expect(store.ensureCorrectNodeOrder(mod, nodeId('factorExpr'), nodeId('nExpr'))).not.toBe(
    'circular',
  )
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    factor = 7
    n = prices.length
    helper x = n * x
    shown = helper 10
    shown
`)
})

const HELPER_CYCLE = `main =
    prices = [12.5, 8, 20]
    n = prices.length
    helper x = n * x
    factor = helper 2
    factor
`
test('a line that a local function using the moved line feeds is a cycle', () => {
  const { store, nodeId, ast, mod } = setupFrameStore(
    HELPER_CYCLE,
    spansIn(HELPER_CYCLE, {
      host: 'helper 2',
      nExpr: 'prices.length',
      factorExpr: 'helper 2',
    }),
    'host',
    undefined,
  )
  const before = ast.code()
  // `factor` reads `helper`, which reads `n`: `n` cannot come after `factor`.
  expect(store.ensureCorrectNodeOrder(mod, nodeId('factorExpr'), nodeId('nExpr'))).toBe('circular')
  expect(ast.code()).toBe(before)
})

test('a port does not light for a dragged value with no name to write (a returned line); a named one does', () => {
  const { store, nodeId, id } = twoFrames()
  // A port of a line of the same body, so that only the name decides.
  const port = id('scaledExpr')
  store.addPortInstance(
    port,
    new PortViewInstance(
      shallowRef(Rect.FromBounds(0, 0, 10, 10)),
      ref(undefined),
      nodeId('scaledExpr'),
      () => Err('unused'),
    ),
  )
  expect(store.isPortEnabled(port)).toBe(true)
  const edge = (source: Ast.AstId) => ({
    source,
    target: undefined,
    anchor: { type: 'mouse' as const },
    createdFrom: 'edge' as const,
    startPosition: Vec2.Zero,
  })
  // `scaled.round` is the body's returned line: it binds no name.
  store.mouseEditedEdge = edge(store.db.nodeIdToNode.get(nodeId('roundExpr'))!.outerAst.id)
  expect(store.isPortEnabled(port)).toBe(false)
  const pricesNode = [...store.db.nodeIdToNode.entries()].find(
    ([, node]) => node.pattern?.code() === 'prices',
  )
  assert(pricesNode != null)
  store.mouseEditedEdge = edge(pricesNode[1].pattern!.id)
  expect(store.isPortEnabled(port)).toBe(true)
})

// === Delete and Connect Around emptying a body ===

const ONE_LINE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        item * 2
    result
`
const oneLineSpans = spansIn(ONE_LINE, {
  host: `prices.map item->
        item * 2`,
  lineExpr: 'item * 2',
})

const TWO_LINES = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        step = item.abs
        picked = step + 1
    result
`
const twoLinesSpans = spansIn(TWO_LINES, {
  host: `prices.map item->
        step = item.abs
        picked = step + 1`,
  stepExpr: 'item.abs',
  pickedExpr: 'step + 1',
})

test('Delete and Connect Around on the only line of a body leaves the function returning its parameter', async () => {
  const { store, nodeId, ast } = setupFrameStore(ONE_LINE, oneLineSpans, 'host', {
    open: true,
    call: 1,
  })
  const selected = new Set([nodeId('lineExpr')])
  const analyzed = analyzeConnectAround(selected, store)
  assert(analyzed.ok)
  expect((await store.connectAroundAndDelete(selected, analyzed.value)).ok).toBe(true)
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    result = prices.map item-> item
    result
`)
})

test('Delete Selected and Connect Around on every line of a body leaves the function returning its parameter', async () => {
  const { store, nodeId, ast } = setupFrameStore(TWO_LINES, twoLinesSpans, 'host', {
    open: true,
    call: 1,
  })
  const selected = new Set([nodeId('stepExpr'), nodeId('pickedExpr')])
  const analyzed = analyzeConnectAround(selected, store)
  assert(analyzed.ok)
  expect((await store.connectAroundAndDelete(selected, analyzed.value)).ok).toBe(true)
  expect(ast.code()).toBe(`main =
    prices = [12.5, 8, 20]
    result = prices.map item-> item
    result
`)
})

// === Undo of a first metadata change ===

/** {@link liveFrame} with the app's undo manager over the module's nodes. */
async function liveFrameWithUndo() {
  const ctx = await liveFrame()
  const { module } = ctx
  assert('doc' in module)
  // As the app's (`module.ts`): a change with no origin is the user's too.
  const undo = new NodesUndoManager(module.doc.getMap('nodes'), {
    captureTimeout: 0,
    trackedOrigins: new Set<unknown>([null, ...localUserActionOrigins]),
  })
  return { ...ctx, undo }
}

test.each(['grossExpr', 'prices'] as const)(
  'undoing the first collapse of a node expands it again (%s)',
  async (name) => {
    const { store, nodeId, undo } = await liveFrameWithUndo()
    const expanded = () => store.db.nodeIdToNode.get(nodeId(name))!.isExpanded
    expect(expanded()).toBe(true)
    store.setNodeDisplayMode(nodeId(name), 'collapsed')
    await nextTick()
    expect(expanded()).toBe(false)
    undo.undo()
    await nextTick()
    expect(expanded()).toBe(true)
    undo.redo()
    await nextTick()
    expect(expanded()).toBe(false)
  },
)

test.each(['grossExpr', 'prices'] as const)(
  'undoing the first colour or visualization of a node takes it away again (%s)',
  async (name) => {
    const { store, nodeId, undo } = await liveFrameWithUndo()
    const node = () => store.db.nodeIdToNode.get(nodeId(name))!
    store.overrideNodeColor(nodeId(name), '#ff0000')
    await nextTick()
    store.setNodeVisualization(nodeId(name), { visible: true })
    await nextTick()
    expect(node().colorOverride).toBe('#ff0000')
    expect(node().vis?.visible).toBe(true)
    undo.undo()
    await nextTick()
    expect(node().vis).toBeUndefined()
    undo.undo()
    await nextTick()
    expect(node().colorOverride).toBeUndefined()
  },
)

// === A reorder that would change what a name or the block means ===

const REBIND_FRAME = `main =
    rate = 10
    result = [1, 2].map item->
        step = item + 1
        helper n = step + rate + n
        rate = 100
        late = 7
        helper 0
    result
`
const rebindFrameSpans = spansIn(REBIND_FRAME, {
  host: `[1, 2].map item->
        step = item + 1
        helper n = step + rate + n
        rate = 100
        late = 7
        helper 0`,
  stepExpr: 'item + 1',
  lateExpr: '7',
})

test('a reorder in a frame that would move a line below a binding of a name it uses is refused', () => {
  const { store, nodeId, ast } = setupFrameStore(REBIND_FRAME, rebindFrameSpans, 'host', {
    open: true,
    call: 1,
  })
  // `step` and `helper`, which uses it, would go after `late`, below `rate = 100`: `helper`'s
  // `rate` would be the body's 100 instead of the method's 10.
  expect(store.ensureCorrectNodeOrder(ast.module, nodeId('lateExpr'), nodeId('stepExpr'))).toBe(
    'rebinds',
  )
  expect(ast.code()).toBe(REBIND_FRAME)
})

const REBIND_METHOD = `main =
    step = 1 + 1
    helper n = step + rate + n
    rate = 100
    late = 7
    helper 0
`
const rebindMethodSpans = spansIn(REBIND_METHOD, {
  host: 'helper 0',
  stepExpr: '1 + 1',
  lateExpr: '7',
})

test('on the main graph too, a reorder that would move a line below a binding of a name it uses is refused', () => {
  const { store, nodeId, ast } = setupFrameStore(
    REBIND_METHOD,
    rebindMethodSpans,
    'host',
    undefined,
  )
  expect(store.ensureCorrectNodeOrder(ast.module, nodeId('lateExpr'), nodeId('stepExpr'))).toBe(
    'rebinds',
  )
  expect(ast.code()).toBe(REBIND_METHOD)
})

const RESULT_FRAME = `main =
    result = [1, 2].map item->
        item * 2
        late = 7
    result
`
const resultFrameSpans = spansIn(RESULT_FRAME, {
  host: `[1, 2].map item->
        item * 2
        late = 7`,
  bareExpr: 'item * 2',
  lateExpr: '7',
})

test('a reorder in a frame that would change the line the function returns is refused', () => {
  const { store, nodeId, ast } = setupFrameStore(RESULT_FRAME, resultFrameSpans, 'host', {
    open: true,
    call: 1,
  })
  // `item * 2` would become the last line: the function would return it instead of `Nothing`.
  expect(store.ensureCorrectNodeOrder(ast.module, nodeId('lateExpr'), nodeId('bareExpr'))).toBe(
    'changesResult',
  )
  expect(ast.code()).toBe(RESULT_FRAME)
})

const RESULT_METHOD = `main =
    prices = [1, 2]
    first = prices.at 0
    prices.length * 2
    late = 7
`
const resultMethodSpans = spansIn(RESULT_METHOD, {
  host: 'prices.at 0',
  bareExpr: 'prices.length * 2',
  lateExpr: '7',
})

test('on the main graph too, a reorder that would change the line the method returns is refused', () => {
  const { store, nodeId, ast } = setupFrameStore(
    RESULT_METHOD,
    resultMethodSpans,
    'host',
    undefined,
  )
  expect(store.ensureCorrectNodeOrder(ast.module, nodeId('lateExpr'), nodeId('bareExpr'))).toBe(
    'changesResult',
  )
  expect(ast.code()).toBe(RESULT_METHOD)
})
