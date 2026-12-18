/**
 * @file `return` of an open function frame: what may be dropped on it, the rewrite of the last line
 * when a value is, the edge into it, and deleting the value a function returns by name.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { frameOfReturnPort, frameReturnPort } from '$/providers/openedProjects/graph/frames'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

function spansIn<T extends Record<string, string>>(code: string, texts: T) {
  const spans = {} as Record<keyof T, SourceRange>
  for (const [name, text] of Object.entries(texts)) {
    const from = code.indexOf(text)
    assert(from >= 0, `${text} in the code`)
    spans[name as keyof T] = SourceRange.unsafeFromBounds(from, from + text.length)
  }
  return spans
}

const method = (host: string) => `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = ${host}
    result
`

/** A live store over a method whose `result` line is `host`, its frame open and laid out. */
async function frameOf<T extends Record<string, string>>(host: string, texts: T = {} as T) {
  const code = method(host)
  const spans = spansIn(code, { host, rate: '1.2', ...texts })
  const ctx = setupFrameStore(
    code,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 }),
    true,
  )
  const hostId = ctx.nodeId('host')
  for (const id of ctx.store.db.nodeIds()) ctx.store.nodeBareSizes.set(id, new Vec2(160, 32))
  await nextTick()
  const frame = () => ctx.store.db.getOpenNodeFrame(hostId)!
  /** What edges from the value of the line `name` start at. */
  const portOf = (name: keyof T | 'rate') => {
    const port = ctx.store.db.getNodeFirstOutputPort(ctx.nodeId(name as never))
    assert(port != null)
    return port
  }
  const parameter = (index = 0) => frame().inputs[index]!.source.id
  /** Drop the value named `name` on `return`, in one edit; whether the code changed. */
  const drop = (name: string) => {
    let changed: boolean | undefined
    const result = ctx.module.edit((edit) => {
      const set = ctx.store.setFrameResult(hostId, name, edit)
      if (set.ok) changed = set.value
      return set
    })
    return { result, changed }
  }
  const code_ = () => ctx.mod.root()!.code()
  const canReturn = (source: ReturnType<typeof parameter>) =>
    ctx.store.canConnect(source, hostId, frameReturnPort(hostId))
  return { ...ctx, hostId, frame, portOf, parameter, drop, code: code_, canReturn }
}

const BLOCK = `prices.map item->
        scaled = item * rate
        rounded = scaled.round
        rounded + 1`

test('the port of `return` names its host', () => {
  const host = '00000000-0000-0000-0000-000000000007' as NodeId
  expect(frameOfReturnPort(frameReturnPort(host))).toBe(host)
  expect(frameOfReturnPort(undefined)).toBeUndefined()
})

// === The edge into `return` ===

test('the edge into `return` starts at the returned line’s node', async () => {
  const { store, frame, hostId, nodeId } = await frameOf(BLOCK, { last: 'rounded + 1' })
  expect(store.frameOutputEdges).toEqual([
    {
      hostId,
      source: frame().output!.expression.id,
      sourceNodeId: nodeId('last'),
      port: frameReturnPort(hostId),
    },
  ])
  const layout = store.openFrames.get(hostId)!.layout
  expect(store.frameReturnTargets.get(frameReturnPort(hostId))).toEqual(
    layout.returnChip.pos.add(new Vec2(layout.returnChip.width / 2, 0)),
  )
})

test('a function that returns a line by name: the edge starts at that line, the name is no node', async () => {
  const { store, portOf, hostId, frame } = await frameOf(
    `prices.map item->
        scaled = item * rate
        rounded = scaled.round
        scaled`,
    { scaled: 'item * rate', rounded: 'scaled.round' },
  )
  expect(frame().body).toHaveLength(2)
  expect(store.frameOutputEdges).toEqual([
    { hostId, source: portOf('scaled'), sourceNodeId: undefined, port: frameReturnPort(hostId) },
  ])
  // The lines of the frame are its two nodes; the bare name is none.
  const lines = [...store.db.nodeIdToNode.values()].filter((node) => node.frameHost === hostId)
  expect(lines.map((node) => node.innerExpr.code())).toEqual(['item * rate', 'scaled.round'])
})

test('a function that returns its parameter: the edge starts at the parameter’s chip', async () => {
  const { store, parameter, hostId } = await frameOf('prices.map item-> item')
  expect(store.frameOutputEdges).toEqual([
    { hostId, source: parameter(), sourceNodeId: undefined, port: frameReturnPort(hostId) },
  ])
  expect([...store.db.nodeIdToNode.values()].some((node) => node.frameHost === hostId)).toBe(false)
})

test('a function that returns nothing has no edge into `return`', async () => {
  const { store } = await frameOf(`prices.map item->
        scaled = item * rate`)
  expect(store.frameOutputEdges).toEqual([])
})

// === What `return` accepts ===

test('`return` accepts the frame’s own named values, and nothing from outside it', async () => {
  const { canReturn, portOf, parameter } = await frameOf(BLOCK, {
    scaled: 'item * rate',
    rounded: 'scaled.round',
    last: 'rounded + 1',
  })
  expect(canReturn(portOf('scaled'))).toBe(true)
  expect(canReturn(portOf('rounded'))).toBe(true)
  expect(canReturn(parameter())).toBe(true)
  // A value of the method is not the function's own.
  expect(canReturn(portOf('rate'))).toBe(false)
  // The returned line has no name to write.
  expect(canReturn(portOf('last'))).toBe(false)
})

test('`return` of one frame does not accept a value of another frame', async () => {
  const code = `main =
    prices = [12.5, 8, 20]
    a = prices.map item->
        x = item * 2
        x + 1
    b = prices.map other->
        y = other * 3
        y + 1
    b
`
  const hostA = `prices.map item->
        x = item * 2
        x + 1`
  const hostB = `prices.map other->
        y = other * 3
        y + 1`
  const ctx = setupFrameStore(
    code,
    spansIn(code, { hostA, hostB, x: 'item * 2', y: 'other * 3' }),
    'hostA',
    { open: true, call: 1 },
    (mod, id) => mod.get(id('hostB')).mutableNodeMetadata().set('frame', { open: true }),
    true,
  )
  await nextTick()
  const port = (name: 'x' | 'y') => ctx.store.db.getNodeFirstOutputPort(ctx.nodeId(name))!
  const a = ctx.nodeId('hostA')
  const b = ctx.nodeId('hostB')
  expect(ctx.store.canConnect(port('x'), a, frameReturnPort(a))).toBe(true)
  expect(ctx.store.canConnect(port('y'), a, frameReturnPort(a))).toBe(false)
  expect(ctx.store.canConnect(port('x'), b, frameReturnPort(b))).toBe(false)
})

test('`return` does not accept a value whose name a later line takes', async () => {
  const { canReturn, portOf, parameter } = await frameOf(
    `prices.map item->
        a = item * 2
        a = item * 3
        item = a + 1
        a + item`,
    { first: 'item * 2', second: 'item * 3' },
  )
  // Written as the last line, `a` would mean the second `a`, and `item` the line, not the parameter.
  expect(canReturn(portOf('first'))).toBe(false)
  expect(canReturn(portOf('second'))).toBe(true)
  expect(canReturn(parameter())).toBe(false)
})

// === The rewrite ===

test('dropping a line’s value on `return`: the old returned line gains a name and stays', async () => {
  const { drop, code, frame, portOf, store, hostId } = await frameOf(BLOCK, {
    scaled: 'item * rate',
    last: 'rounded + 1',
  })
  expect(drop('scaled')).toMatchObject({ result: { ok: true }, changed: true })
  expect(code()).toBe(
    method(`prices.map item->
        scaled = item * rate
        rounded = scaled.round
        sum1 = rounded + 1
        scaled`),
  )
  await nextTick()
  // Three nodes: the line that was returned is still one, now unused; `scaled` feeds `return`.
  expect(frame().body.map((line) => line.binding)).toEqual(['scaled', 'rounded', 'sum1'])
  expect(store.frameOutputEdges).toEqual([
    { hostId, source: portOf('scaled'), sourceNodeId: undefined, port: frameReturnPort(hostId) },
  ])
})

test('dropping a parameter on `return` of a block returns the parameter', async () => {
  const { drop, code } = await frameOf(BLOCK)
  expect(drop('item').changed).toBe(true)
  expect(code()).toBe(
    method(`prices.map item->
        scaled = item * rate
        rounded = scaled.round
        sum1 = rounded + 1
        item`),
  )
})

test('dropping another value on `return` of a function that returns by name replaces the name', async () => {
  const { drop, code } = await frameOf(`prices.map item->
        scaled = item * rate
        rounded = scaled.round
        scaled`)
  expect(drop('rounded').changed).toBe(true)
  expect(code()).toBe(
    method(`prices.map item->
        scaled = item * rate
        rounded = scaled.round
        rounded`),
  )
})

test('dropping a value on `return` of a function that returns nothing adds the name', async () => {
  const { drop, code, frame } = await frameOf(`prices.map item->
        scaled = item * rate
        rounded = scaled.round`)
  expect(frame().result).toEqual({ kind: 'none' })
  expect(drop('scaled').changed).toBe(true)
  expect(code()).toBe(
    method(`prices.map item->
        scaled = item * rate
        rounded = scaled.round
        scaled`),
  )
})

test('dropping the value that is already returned changes nothing', async () => {
  const host = `prices.map item->
        scaled = item * rate
        scaled`
  const { drop, code } = await frameOf(host)
  expect(drop('scaled')).toMatchObject({ result: { ok: true }, changed: false })
  expect(code()).toBe(method(host))
})

test('dropping the parameter on `return` of a one-line lambda makes it a block that returns it', async () => {
  const { drop, code } = await frameOf('prices.map item-> item * rate')
  expect(drop('item').changed).toBe(true)
  expect(code()).toBe(
    method(`prices.map item->
        prod1 = item * rate
        item`),
  )
})

test('a one-line function returning a parameter takes another parameter in place', async () => {
  const { drop, code } = await frameOf('prices.fold 0 acc-> item-> acc')
  expect(drop('item').changed).toBe(true)
  expect(code()).toBe(method('prices.fold 0 acc-> item-> item'))
})

// === Deleting what is returned ===

test('deleting the line a function returns by name removes the name too: nothing is returned', async () => {
  const { store, nodeId, code, frame } = await frameOf(
    `prices.map item->
        scaled = item * rate
        rounded = scaled.round
        scaled`,
    { scaled: 'item * rate' },
  )
  expect((await store.deleteNodes([nodeId('scaled')])).ok).toBe(true)
  expect(code()).toBe(
    method(`prices.map item->
        rounded = _.round`),
  )
  await nextTick()
  expect(frame().result).toEqual({ kind: 'none' })
  expect(store.frameOutputEdges).toEqual([])
})

test('deleting the only line of a function that returns it by name leaves the pass-through function', async () => {
  const { store, nodeId, code } = await frameOf(
    `prices.map item->
        scaled = item * rate
        scaled`,
    { scaled: 'item * rate' },
  )
  expect((await store.deleteNodes([nodeId('scaled')])).ok).toBe(true)
  expect(code()).toBe(method('prices.map item-> item'))
})

test('deleting the returned node leaves a function that returns nothing', async () => {
  const { store, nodeId, code, frame } = await frameOf(BLOCK, { last: 'rounded + 1' })
  expect((await store.deleteNodes([nodeId('last')])).ok).toBe(true)
  expect(code()).toBe(
    method(`prices.map item->
        scaled = item * rate
        rounded = scaled.round`),
  )
  await nextTick()
  expect(frame().result).toEqual({ kind: 'none' })
})

// === Review round 1: a name a local function takes ===

const SHADOWED = `prices.map item->
        item n = n + 1
        item 0`

test('`return` does not accept a parameter whose name a local function of the body takes', async () => {
  // A local function's definition is a line drawn as no node; the bare name `item` written as the
  // last line would be that function, not the parameter the edge is dragged from.
  const { canReturn, parameter, code } = await frameOf(SHADOWED)
  expect(canReturn(parameter())).toBe(false)
  expect(code()).toBe(method(SHADOWED))
})

test('`return` does not accept a line’s value whose name a later local function takes', async () => {
  const { canReturn, portOf } = await frameOf(
    `prices.map item->
        scaled = item * rate
        scaled n = n + 1
        item`,
    { scaled: 'item * rate' },
  )
  expect(canReturn(portOf('scaled'))).toBe(false)
})

test('a last line naming a local function is a node, not an edge from the parameter of that name', async () => {
  const { store, frame, hostId } = await frameOf(
    `prices.map item->
        item n = n + 1
        item`,
  )
  // What is drawn agrees with what may be dropped: the name is the function, so no value of the
  // frame is returned by name.
  expect(frame().result).toMatchObject({ kind: 'node' })
  expect(store.frameOutputEdges.map((edge) => edge.source)).not.toContain(
    frame().inputs[0]!.source.id,
  )
  expect(store.frameOutputEdges).toHaveLength(1)
  expect(store.frameOutputEdges[0]).toMatchObject({ hostId })
})

test('a parameter is still returned by name when a local function has another name', async () => {
  const { canReturn, parameter, frame } = await frameOf(
    `prices.map item->
        twice n = n * 2
        item`,
  )
  expect(frame().result).toMatchObject({ kind: 'name', name: 'item' })
  expect(canReturn(parameter())).toBe(true)
})
