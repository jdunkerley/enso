/**
 * @file A saved position that an undo removes: two clients wrote it at the same moment, one undoes,
 * and `Y.UndoManager` deletes its own value without restoring the one before it.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import { expect, onTestFinished, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

const CODE = `main =
    a = f 11
    b = f 22
    c = f 33
    c
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = { a: rangeOf('f 11'), b: rangeOf('f 22'), c: rangeOf('f 33') }
type Name = keyof typeof spans
const NAMES = Object.keys(spans) as Name[]
const START: Record<Name, { x: number; y: number; h?: number }> = {
  a: { x: 0, y: 0, h: 70 },
  b: { x: 0, y: 100 },
  c: { x: 0, y: 200 },
}

/** The graph store of this client, and the document of another that takes updates when told. */
function twoClients() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'a',
    undefined,
    (mod, id) => {
      for (const name of NAMES) mod.get(id(name)).mutableNodeMetadata().set('position', START[name])
    },
    true,
  )
  onTestFinished(() => ctx.scope.stop())
  const { store, module, id, nodeId, mod } = ctx
  assert('doc' in module)
  const here = module.doc
  for (const name of NAMES) store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  const there = new Y.Doc()
  Y.applyUpdate(there, Y.encodeStateAsUpdate(here))
  // Of two values written at the same moment, the one of the higher client id stays.
  here.clientID = 1000
  there.clientID = 1
  const undo = new Y.UndoManager([here.getMap('nodes')], { captureTimeout: 0 })
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  const otherModule = new Ast.MutableModule(there)
  return {
    store,
    nodeId,
    undo,
    here,
    saved: (name: Name) => mod.tryGet(id(name))?.nodeMetadata.get('position'),
    node: (name: Name) => store.db.nodeIdToNode.get(nodeId(name)),
    moveHere: (name: Name, x: number, y: number) =>
      store.setNodePositions([[nodeId(name), new Vec2(x, y)]]),
    moveThere: (name: Name, x: number, y: number) =>
      otherModule.get(id(name)).mutableNodeMetadata().set('position', { x, y }),
    deleteHere: (name: Name) => store.deleteNodes([nodeId(name)]),
    receive: () =>
      Y.applyUpdate(here, Y.encodeStateAsUpdate(there, Y.encodeStateVector(here)), 'remote'),
    send: () => Y.applyUpdate(there, Y.encodeStateAsUpdate(here, Y.encodeStateVector(there))),
  }
}

/** `a` is moved by both clients at once, this one's value stays, and this one undoes. */
async function losePosition() {
  const clients = twoClients()
  await nextTick()
  clients.moveHere('a', 300, 0)
  clients.moveThere('a', 600, 0)
  clients.receive()
  await nextTick()
  clients.undo.undo()
  await nextTick()
  // The premise of this file: neither move, nor the place before them.
  expect(clients.saved('a')).toBeUndefined()
  return clients
}

test('a node that loses its saved position stays where it was, with its height', async () => {
  const { node } = await losePosition()
  expect(node('a')!.position).toEqual(new Vec2(300, 0))
  expect(node('a')!.height).toBe(70)
})

test('the next layout edit saves the lost place, and its undo does not move the node', async () => {
  const { node, saved, moveHere, undo } = await losePosition()
  moveHere('c', 0, 400)
  await nextTick()
  expect(saved('a')).toEqual({ x: 300, y: 0, h: 70 })
  undo.undo()
  await nextTick()
  expect(saved('c')).toEqual(START.c)
  expect(node('a')!.position).toEqual(new Vec2(300, 0))
})

test.each<[string, (clients: Awaited<ReturnType<typeof losePosition>>) => unknown]>([
  [
    'a visualization',
    ({ store, nodeId }) =>
      store.setNodesVisualization([[nodeId('c'), { visible: true, width: 300, height: 200 }]]),
  ],
  ['a removal', ({ deleteHere }) => deleteHere('b')],
])('%s saves the lost place too', async (_, edit) => {
  const clients = await losePosition()
  await edit(clients)
  await nextTick()
  expect(clients.saved('a')).toEqual({ x: 300, y: 0, h: 70 })
})

test('a move of the node itself keeps its height', async () => {
  const { saved, moveHere } = await losePosition()
  moveHere('a', 50, 50)
  expect(saved('a')).toEqual({ x: 50, y: 50, h: 70 })
})

test('a node that is new to the graph again is where it was, not placed as a new one', async () => {
  const { node, deleteHere, undo, saved } = await losePosition()
  await deleteHere('a')
  await nextTick()
  expect(node('a')).toBeUndefined()
  undo.undo()
  await nextTick()
  expect(saved('a')).toBeUndefined()
  expect(node('a')!.position).toEqual(new Vec2(300, 0))
  expect(node('a')!.height).toBe(70)
})

test('a redo brings back the move or nothing, never the next edit as well', async () => {
  const clients = twoClients()
  const { moveHere, moveThere, receive, undo, node } = clients
  await nextTick()
  moveHere('a', 300, 0)
  moveThere('a', 600, 0)
  receive()
  await nextTick()
  moveHere('c', 0, 400)
  await nextTick()
  undo.undo()
  undo.undo()
  await nextTick()
  expect(node('c')!.position).toEqual(new Vec2(0, 200))
  undo.redo()
  await nextTick()
  expect(node('a')!.position).toEqual(new Vec2(300, 0))
  expect(node('c')!.position).toEqual(new Vec2(0, 200))
})

test('an undo that removes the creation of a node removes the node', async () => {
  const { node, deleteHere, undo } = twoClients()
  await nextTick()
  await deleteHere('b')
  await nextTick()
  undo.undo()
  await nextTick()
  expect(node('b')!.position).toEqual(new Vec2(0, 100))
  // The redo of the deletion is to the node what the undo of its creation is.
  undo.redo()
  await nextTick()
  expect(node('b')).toBeUndefined()
})

function seededRandom(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** `RUNS=1500` for the long run. */
const RUNS = Number(process.env.RUNS ?? 40)

test('random edits of two clients: a node always has a place, and an undo writes nothing', async () => {
  let lost = 0
  for (let seed = 1; seed <= RUNS; seed++) {
    const random = seededRandom(seed)
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
    const place = () => Math.floor(random() * 50) * 10
    const clients = twoClients()
    const { here, undo, node, saved } = clients
    if (random() < 0.5) here.clientID = 0
    let written: unknown[] = []
    here.on('afterTransaction', (tr: Y.Transaction) => {
      if (tr.changed.size > 0) written.push(tr.origin)
    })
    await nextTick()
    for (let step = 0; step < 20; step++) {
      const action = random()
      const name = pick(NAMES)
      if (action < 0.25) clients.moveHere(name, place(), place())
      else if (action < 0.5) clients.moveThere(name, place(), place())
      else if (action < 0.6) clients.receive()
      else if (action < 0.7) clients.send()
      else {
        written = []
        if (action < 0.88) undo.undo()
        else undo.redo()
        await nextTick()
        await nextTick()
        expect(written.filter((origin) => origin !== undo)).toEqual([])
      }
      await nextTick()
      for (const name of NAMES) {
        const position = node(name)!.position
        expect(position.equals(Vec2.Infinity), `seed ${seed}, step ${step}`).toBe(false)
        const at = saved(name)
        if (at) expect(position).toEqual(new Vec2(at.x, at.y))
        else lost++
      }
    }
  }
  // The runs do meet the case.
  expect(lost).toBeGreaterThan(0)
}, 120_000)
