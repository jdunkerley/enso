/**
 * @file The graph store's write entry points take the body nodes of an open function frame, as
 * they take any node (they were refused while the frame was read-only).
 */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { FRAME_METADATA_SETTLE_MS } from '$/providers/openedProjects/graph/staleFrameMetadata'
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { assert } from '@/util/assert'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { stdPath } from '@/util/projectPath'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        gross.round
    result
`

function rangeOf(text: string, occurrence = 0): SourceRange {
  let from = -1
  for (let i = 0; i <= occurrence; i++) from = CODE.indexOf(text, from + 1)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  host: rangeOf(`prices.map item->
        gross = item * rate
        gross.round`),
  grossExpr: rangeOf('item * rate'),
  roundExpr: rangeOf('gross.round'),
  rate: rangeOf('1.2'),
  lambda: rangeOf(`item->
        gross = item * rate
        gross.round`),
} satisfies Record<string, SourceRange>

function setup() {
  return setupFrameStore(CODE, spans, 'host', { open: true, call: 1 })
}

test('the store sees the body nodes', () => {
  const { store, nodeId } = setup()
  expect(store.db.nodeIdToNode.get(nodeId('grossExpr'))?.frameHost).toBe(nodeId('host'))
})

/** The saved `position` metadata of a node. */
function savedPosition(ctx: ReturnType<typeof setup>, name: 'grossExpr' | 'rate') {
  const id = ctx.store.db.idFromExternal(ctx.nodeId(name))
  assert(id != null)
  return ctx.mod.get(id).nodeMetadata.get('position')
}

/** The store of {@link setup} with the host placed and measured: its frame is laid out. */
function setupLaidOut() {
  const ctx = setup()
  ctx.store.nodeBareSizes.set(ctx.nodeId('host'), new Vec2(160, 32))
  ctx.store.db.nodeIdToNode.get(ctx.nodeId('host'))!.position = new Vec2(0, 100)
  return ctx
}

test('setNodePositions saves a body node’s place relative to its frame, and any node’s position', () => {
  const ctx = setupLaidOut()
  const origin = ctx.store.openFrames.get(ctx.nodeId('host'))!.layout.contentOrigin
  ctx.store.setNodePositions([
    [ctx.nodeId('grossExpr'), origin.add(new Vec2(50, 60))],
    [ctx.nodeId('rate'), new Vec2(10, 20)],
  ])
  expect(savedPosition(ctx, 'grossExpr')).toMatchObject({ x: 50, y: 60 })
  expect(savedPosition(ctx, 'rate')).toMatchObject({ x: 10, y: 20 })
})

test('a body node has no place to save while its frame cannot be laid out', () => {
  const ctx = setup()
  // The host is not placed yet: there is no frame for a place to be relative to.
  ctx.store.setNodePositions([[ctx.nodeId('grossExpr'), new Vec2(500, 600)]])
  expect(savedPosition(ctx, 'grossExpr')).toBeUndefined()
})

test('deleteNodes removes a line of the lambda', async () => {
  const { store, nodeId, ast } = setup()
  await store.deleteNodes([nodeId('roundExpr')])
  expect(ast.code()).toContain(`result = prices.map item->
        gross = item * rate
    result`)
})

test('setNodeContent rewrites a line of the lambda', () => {
  const { store, nodeId, ast } = setup()
  const result = store.setNodeContent(nodeId('grossExpr'), 'item * 100')
  expect(result.ok).toBe(true)
  expect(ast.code()).toContain('gross = item * 100')
})

test('the body nodes of a frame whose body did not run show no value', async () => {
  const { store, nodeId, registry, executionContext, eid } = setupFrameStore(CODE, spans, 'host', {
    open: true,
    call: 1,
  })
  const info = () => ({
    typeInfo: TypeInfo.fromParsedTypes([stdPath('Standard.Base.Data.Numbers.Integer')], []),
    methodCall: undefined,
    payload: { type: 'Value' as const },
    profilingInfo: [],
    evaluationId: 1,
  })
  const ids = ['host', 'grossExpr', 'roundExpr'] as const
  registry.db.set(nodeId('host'), info())
  // A hidden value reads as pending; the type and method stay (see `frameBodyValues.test.ts`).
  const read = (name: (typeof ids)[number]) =>
    store.db.getExpressionInfo(nodeId(name))?.payload.type === 'Value'
  // The lambda ran: its lines show the values of the sampled call.
  const lambda = eid('lambda')
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(
      callSampleEntry(lambda, 1, 2, { status: 'sampled' }),
      new Map([
        [eid('grossExpr'), info()],
        [eid('roundExpr'), info()],
      ]),
    ),
  )
  await nextTick()
  expect(ids.map(read)).toEqual([true, true, true])
  // It did not run (the input is empty): the lines show nothing, the host still has its value.
  executionContext.frameSamples.set(
    lambda,
    answeredFrameSample(callSampleEntry(lambda, 1, 0, { status: 'notReached' })),
  )
  await nextTick()
  expect(ids.map(read)).toEqual([true, false, false])
})

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test('the frame metadata of a node that no longer holds a lambda is cleared', async () => {
  const code = `main =
    prices = [12.5, 8, 20]
    result = prices.map 5
    result
`
  const from = code.indexOf('prices.map')
  const { store, module, mod, nodeId } = setupFrameStore(
    code,
    { host: SourceRange.unsafeFromBounds(from, from + 'prices.map 5'.length) },
    'host',
    { open: true, call: 3 },
  )
  await nextTick()
  const id = store.db.idFromExternal(nodeId('host'))
  assert(id != null)
  // Not at once: the lambda may be typed back.
  expect(mod.get(id).nodeMetadata.get('frame')).toEqual({ open: true, call: 3 })
  await vi.advanceTimersByTimeAsync(FRAME_METADATA_SETTLE_MS + 100)
  expect(mod.get(id).nodeMetadata.get('frame')).toBeUndefined()
  // Derived: not a step to undo.
  expect(module.batchEdits).toHaveBeenCalledWith(expect.any(Function), 'local:derivedMetadata')
})

test('auto-layout does not save a position for a body node', async () => {
  const ctx = setup()
  const size = new Vec2(100, 30)
  // Not placed yet: a node reports an infinite position until it has one.
  ctx.store.updateNodeRect(ctx.nodeId('grossExpr'), new Rect(Vec2.Infinity, size))
  ctx.store.updateNodeRect(ctx.nodeId('rate'), new Rect(Vec2.Infinity, size))
  await nextTick()
  await nextTick()
  expect(savedPosition(ctx, 'rate')).toBeDefined()
  expect(savedPosition(ctx, 'grossExpr')).toBeUndefined()
})

test('height, colour and display mode are set on a body node', () => {
  const ctx = setup()
  const id = ctx.store.db.idFromExternal(ctx.nodeId('grossExpr'))
  assert(id != null)
  const metadata = () => ctx.mod.get(id).nodeMetadata
  // A saved place in the frame: the height is saved with it.
  ctx.mod.get(id).mutableNodeMetadata().set('position', { x: 10, y: 20 })
  ctx.store.setNodeHeight(ctx.nodeId('grossExpr'), 300)
  ctx.store.overrideNodeColor(ctx.nodeId('grossExpr'), '#ff0000')
  ctx.store.setNodeDisplayMode(ctx.nodeId('grossExpr'), 'expanded')
  expect(metadata().get('position')).toEqual({ x: 10, y: 20, h: 300 })
  ctx.store.setNodeWidth(ctx.nodeId('grossExpr'), 500)
  expect(metadata().get('position')).toEqual({ x: 10, y: 20, h: 300, w: 500 })
  expect(metadata().get('colorOverride')).toBe('#ff0000')
  expect(metadata().get('displayMode')).toBe('expanded')
  // An ordinary node takes them too.
  ctx.store.overrideNodeColor(ctx.nodeId('host'), '#ff0000')
  const hostId = ctx.store.db.idFromExternal(ctx.nodeId('host'))
  assert(hostId != null)
  expect(ctx.mod.get(hostId).nodeMetadata.get('colorOverride')).toBe('#ff0000')
})

test('reordering for an edge from a body node out of its frame does nothing; from outside, the host is in order', () => {
  const { store, nodeId, ast, mod } = setup()
  const before = ast.code()
  // A body value is not in scope outside: no line moves. `rate` is before the host already.
  expect(store.ensureCorrectNodeOrder(mod, nodeId('grossExpr'), nodeId('rate'))).toBe(false)
  expect(store.ensureCorrectNodeOrder(mod, nodeId('rate'), nodeId('grossExpr'))).toBe(false)
  expect(ast.code()).toBe(before)
  expect(store.isFrameBodyNode(nodeId('grossExpr'))).toBe(true)
  expect(store.isFrameBodyNode(nodeId('rate'))).toBe(false)
  expect(store.isFrameBodyNode(undefined)).toBe(false)
})

test('a node the body uses is a dependency of the host: connecting the host back to it is a cycle', () => {
  const { store, nodeId, mod } = setup()
  // `rate` is captured by a line of the open frame's body, but it is the host that depends on it.
  expect([...store.db.nodeDependents.lookup(nodeId('rate'))]).toEqual([nodeId('host')])
  expect(store.ensureCorrectNodeOrder(mod, nodeId('host'), nodeId('rate'))).toBe('circular')
})

test('deleting a node the body uses blanks that use only, whether the frame is open or closed', async () => {
  for (const open of [true, false]) {
    const ctx = setupFrameStore(CODE, spans, 'host', { open, call: 1 })
    const result = await ctx.store.deleteNodes([ctx.nodeId('rate')])
    expect(result.ok).toBe(true)
    expect(ctx.ast.code()).not.toContain('rate = 1.2')
    // The use of the deleted name is blanked; the lambda's own parameter stays.
    expect(ctx.ast.code()).toContain('gross = item * _')
  }
})

test('the open flag is a step of the undo stack, the call is not, and they are saved apart', () => {
  const ctx = setupFrameStore(CODE, spans, 'host', undefined)
  const { store, nodeId, mod, module } = ctx
  const id = store.db.idFromExternal(nodeId('host'))
  assert(id != null)
  const origins = () => module.batchEdits.mock.calls.map((call) => (call as unknown[])[1])
  const batches = origins().length
  store.setNodeFrame(nodeId('host'), { open: true, call: 1 })
  expect(mod.get(id).nodeMetadata.get('frame')).toEqual({ open: true })
  expect(mod.get(id).nodeMetadata.get('frameCall')).toBeUndefined()
  // Opening is a batch of its own, on the undo stack (the default origin), not no batch at all.
  expect(origins()).toHaveLength(batches + 1)
  expect(origins().at(-1)).toBeUndefined()
  store.db.updateMetadata(id, mod.get(id).nodeMetadata)
  store.setNodeFrame(nodeId('host'), { open: true, call: 3 })
  expect(mod.get(id).nodeMetadata.get('frame')).toEqual({ open: true })
  expect(mod.get(id).nodeMetadata.get('frameCall')).toBe(3)
  expect(origins().at(-1)).toBe('local:derivedMetadata')
  store.db.updateMetadata(id, mod.get(id).nodeMetadata)
  expect(store.db.nodeIdToNode.get(nodeId('host'))?.frame).toEqual({ open: true, call: 3 })
  // Closing keeps the call, for the redo.
  store.setNodeFrame(nodeId('host'), { open: false, call: 3 })
  expect(mod.get(id).nodeMetadata.get('frame')).toEqual({ open: false })
  expect(mod.get(id).nodeMetadata.get('frameCall')).toBe(3)
})

test('a live update that removes the saved call goes to the legacy call or 1, as a reload does', () => {
  const read = (frame: { open: boolean; call?: number }, saved: number | undefined) => {
    const ctx = setupFrameStore(CODE, spans, 'host', frame as never)
    const id = ctx.store.db.idFromExternal(ctx.nodeId('host'))
    assert(id != null)
    ctx.mod.get(id).mutableNodeMetadata().set('frameCall', saved)
    ctx.store.db.updateMetadata(id, ctx.mod.get(id).nodeMetadata)
    const before = ctx.store.db.nodeIdToNode.get(ctx.nodeId('host'))!.frame?.call
    // The call is removed, the open flag is not touched.
    ctx.mod.get(id).mutableNodeMetadata().set('frameCall', undefined)
    ctx.store.db.updateMetadata(id, new Map([['frameCall', undefined]]) as never)
    return [before, ctx.store.db.nodeIdToNode.get(ctx.nodeId('host'))!.frame?.call]
  }
  expect(read({ open: true }, 5)).toEqual([5, 1])
  expect(read({ open: true, call: 2 }, 5)).toEqual([5, 2])
})

test('a body line that uses the line before it depends on it: the message de-duplication reads that', () => {
  const { store, nodeId } = setup()
  // `gross.round` takes `gross`: body to body. (The host is the dependent only of what the body
  // takes from outside the frame, `rate`.)
  expect([...store.db.nodeDependents.lookup(nodeId('grossExpr'))]).toEqual([nodeId('roundExpr')])
  expect([...store.db.nodeDependents.reverseLookup(nodeId('roundExpr'))]).toEqual([
    nodeId('grossExpr'),
  ])
})

test('the write entry point of every widget edit goes to the port, for a body node as for any', async () => {
  const { store, nodeId, ast, db } = (() => {
    const ctx = setup()
    return { ...ctx, db: ctx.store.db }
  })()
  const before = ast.code()
  const portOfBody = db.idFromExternal(nodeId('grossExpr'))
  assert(portOfBody != null)
  // No widget is drawn here: the port is not registered, and nothing refuses it for being in a frame.
  const result = await store.updatePortValue(portOfBody, undefined)
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.error.message()).toContain('Port not registered')
  expect(ast.code()).toBe(before)
})

test('a new cached appearance keeps the saved sizes', () => {
  const { store, nodeId, mod } = setup()
  const metadata = mod.get(store.db.idFromExternal(nodeId('rate'))!).mutableNodeMetadata()
  const bareSize = { width: 160, height: 32 }
  metadata.set('cachedAppearance', { color: '#4a7fb0', icon: 'table', bareSize })
  store.setNodeCachedAppearances(new Map([[nodeId('rate'), { icon: 'x' }]]))
  expect(metadata.get('cachedAppearance')).toEqual({ icon: 'x', bareSize })
})

test('a body node gets a cached appearance and can be the edited node', () => {
  const ctx = setup()
  const appearance = { icon: 'x' } as never
  ctx.store.setNodeCachedAppearances(
    new Map([
      [ctx.nodeId('grossExpr'), appearance],
      [ctx.nodeId('rate'), appearance],
    ]),
  )
  const metadataOf = (name: 'grossExpr' | 'rate') =>
    ctx.mod.get(ctx.store.db.idFromExternal(ctx.nodeId(name))!).nodeMetadata.get('cachedAppearance')
  expect(metadataOf('grossExpr')).toBeDefined()
  expect(metadataOf('rate')).toBeDefined()
  ctx.store.setEditedNode(ctx.nodeId('grossExpr'), 0)
  expect(ctx.store.editedNodeInfo?.id).toBe(ctx.nodeId('grossExpr'))
  ctx.store.setEditedNode(ctx.nodeId('rate'), 0)
  expect(ctx.store.editedNodeInfo?.id).toBe(ctx.nodeId('rate'))
})
