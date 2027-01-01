/**
 * @file A saved position that an undo removes: two clients wrote it at the same moment, one undoes,
 * and `Y.UndoManager` deletes its own value without restoring the one before it.
 *
 * These tests undo with `Y.UndoManager` itself, as versions do in which `NodesUndoManager` puts back the
 * parts of a syntax tree only: such a client may edit the project together with this one. It puts back a
 * node's position too since the first edit of an old method writes the positions of all its nodes: two
 * clients making it at once, and one undo, left a method with no places at all. That is tested at the
 * end, and in `homesReview.test.ts`.
 */
import {
  setupFrameStore,
  withoutMark,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, onTestFinished, test } from 'vitest'
import { nextTick } from 'vue'
import { LOWEST_EDIT_CLIENT_ID } from 'ydoc-shared/clientIds'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

const CODE = `main =
    a = f 11
    b = f 22
    c = f 33
    d = f x->
        y = x
        y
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
/** A node with a function, away from the others. */
const HOST = rangeOf(`f x->
        y = x
        y`)
const START: Record<Name, { x: number; y: number; h?: number }> = {
  // (A height of less than a line: it makes no room for itself.)
  a: { x: 0, y: 0, h: 20 },
  b: { x: 0, y: 100 },
  c: { x: 0, y: 200 },
}

/**
 * The graph store of this client, and the document of another that takes updates when told. Of two
 * values written at the same moment, that of `winner` stays. The nodes of `unplaced` have no place.
 */
function twoClients(
  winner: 'here' | 'there' = 'here',
  unplaced: readonly Name[] = [],
  UndoManager: typeof Y.UndoManager | typeof NodesUndoManager = Y.UndoManager,
) {
  const ctx = setupFrameStore(
    CODE,
    { ...spans, d: HOST },
    'a',
    undefined,
    (mod, id) => {
      for (const name of NAMES)
        if (!unplaced.includes(name))
          mod.get(id(name)).mutableNodeMetadata().set('position', START[name])
      mod.get(id('d')).mutableNodeMetadata().set('position', { x: 900, y: 0 })
    },
    true,
  )
  onTestFinished(() => ctx.scope.stop())
  const { store, module, id, nodeId, mod } = ctx
  assert('doc' in module)
  const here = module.doc
  for (const name of [...NAMES, 'd'] as const)
    store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  const there = new Y.Doc()
  Y.applyUpdate(there, Y.encodeStateAsUpdate(here))
  // The value of the higher client id stays. A lower one than these is not kept for an edit.
  here.clientID = LOWEST_EDIT_CLIENT_ID + 2
  there.clientID = LOWEST_EDIT_CLIENT_ID + (winner === 'here' ? 1 : 3)
  const undoOf = (doc: Y.Doc) => {
    const manager = new UndoManager(doc.getMap('nodes'), { captureTimeout: 0 })
    for (const origin of localUserActionOrigins) manager.addTrackedOrigin(origin)
    return manager
  }
  const undo = undoOf(here)
  Object.defineProperty(module.undoManager, 'isUndoingOrRedoing', {
    get: () => undo.undoing || undo.redoing,
  })
  const otherModule = new Ast.MutableModule(there)
  return {
    store,
    nodeId,
    undo,
    undoThere: undoOf(there),
    here,
    module,
    host: nodeId('d'),
    saved: (name: Name) => withoutMark(mod.tryGet(id(name))?.nodeMetadata.get('position')),
    node: (name: Name) => store.db.nodeIdToNode.get(nodeId(name)),
    moveHere: (name: Name, x: number, y: number) =>
      store.setNodePositions([[nodeId(name), new Vec2(x, y)]]),
    moveThere: (name: Name, x: number, y: number) =>
      otherModule.transact(() =>
        otherModule
          .get(id(name))
          .mutableNodeMetadata()
          .set('position', { ...START[name], x, y }),
      ),
    /** The code of the module becomes `code`, as from the code editor. */
    writeHere: (code: string) =>
      module.edit((edit) => (edit.root() as Ast.MutableBodyBlock).syncToCode(code)),
    deleteHere: (name: Name) => store.deleteNodes([nodeId(name)]),
    receive: () =>
      Y.applyUpdate(here, Y.encodeStateAsUpdate(there, Y.encodeStateVector(here)), 'remote'),
    send: () =>
      Y.applyUpdate(there, Y.encodeStateAsUpdate(here, Y.encodeStateVector(there)), 'remote'),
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
  expect(node('a')!.height).toBe(20)
})

test('the next layout edit saves the lost place, and its undo does not move the node', async () => {
  const { node, saved, moveHere, undo } = await losePosition()
  moveHere('c', 0, 400)
  await nextTick()
  expect(saved('a')).toEqual({ x: 300, y: 0, h: 20 })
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
  ['a height', ({ store, nodeId }) => store.setNodeHeight(nodeId('c'), 90)],
  [
    'arguments put in rows',
    ({ store, nodeId }) => {
      store.nodeShowsArguments.add(nodeId('c'))
      store.setArgumentRows([nodeId('c')], true)
    },
  ],
  ['a frame opened', ({ store, host }) => store.setNodeFrame(host, { open: true, call: 1 })],
  [
    'the size of a frame',
    ({ store, host }) => store.setNodeFrameSize(host, { width: 9, height: 9 }),
  ],
  ['a frame created', ({ store, host }) => store.createNodeFrame(host, () => Ok(undefined))],
])('%s saves the lost place too', async (_, edit) => {
  const clients = await losePosition()
  await edit(clients)
  await nextTick()
  expect(clients.saved('a')).toEqual({ x: 300, y: 0, h: 20 })
})

test('a move of the node itself keeps its height', async () => {
  const { saved, moveHere } = await losePosition()
  moveHere('a', 50, 50)
  expect(saved('a')).toEqual({ x: 50, y: 50, h: 20 })
})

test.each(['moved', 'dragged'])(
  'undoing takes the node back to its lost place: %s',
  async (how) => {
    const { store, node, nodeId, moveHere, undo, saved } = await losePosition()
    if (how === 'dragged') {
      undo.captureTimeout = 1e6
      store.startNodesDrag([nodeId('a')])
      for (const x of [200, 100]) {
        store.dragNodePositions([[nodeId('a'), new Vec2(x, 50)]])
        await nextTick()
      }
      store.endNodesDrag([[nodeId('a'), new Vec2(50, 50)]])
      undo.stopCapturing()
    } else moveHere('a', 50, 50)
    await nextTick()
    for (let i = 0; i < 2; i++) {
      undo.undo()
      await nextTick()
      expect(node('a')!.position).toEqual(new Vec2(300, 0))
      expect(node('a')!.height).toBe(20)
      undo.redo()
      await nextTick()
      expect(saved('a')).toEqual({ x: 50, y: 50, h: 20 })
      expect(node('a')!.position).toEqual(new Vec2(50, 50))
    }
  },
)

test('the height of the node itself can be changed', async () => {
  const { store, nodeId, saved } = await losePosition()
  store.setNodeHeight(nodeId('a'), 150)
  expect(saved('a')).toEqual({ x: 300, y: 0, h: 150 })
})

test('the client that did not undo keeps the place, but does not save it: the other can redo', async () => {
  const { node, saved, moveHere, moveThere, undoThere, send, receive } = twoClients('there')
  await nextTick()
  moveHere('a', 300, 0)
  moveThere('a', 600, 0)
  send()
  receive()
  await nextTick()
  expect(node('a')!.position).toEqual(new Vec2(600, 0))
  undoThere.undo()
  receive()
  await nextTick()
  expect(saved('a')).toBeUndefined()
  moveHere('c', 0, 400)
  await nextTick()
  expect(saved('a')).toBeUndefined()
  expect(node('a')!.position).toEqual(new Vec2(600, 0))
  send()
  undoThere.redo()
  receive()
  await nextTick()
  expect(saved('a')).toEqual({ x: 600, y: 0, h: 20 })
  expect(saved('c')).toEqual({ x: 0, y: 400 })
  // Lost again, and moved here: that saves it, with its height.
  undoThere.undo()
  receive()
  await nextTick()
  moveHere('a', 50, 50)
  expect(saved('a')).toEqual({ x: 50, y: 50, h: 20 })
})

test('undoing the first placing of a node saves no place for it', async () => {
  const { node, saved, moveHere, undo } = twoClients('here', ['b'])
  await nextTick()
  expect(node('b')!.position).toEqual(Vec2.Infinity)
  moveHere('b', 500, 500)
  await nextTick()
  undo.undo()
  await nextTick()
  moveHere('c', 0, 400)
  expect(saved('b')).toBeUndefined()
})

test.each([true, false])(
  'a node that moves into a frame forgets its place (open: %s)',
  async (open) => {
    const { store, node, host, saved, writeHere, moveHere, nodeId } = await losePosition()
    store.setNodeFrame(host, { open: false, call: 1 })
    if (open) {
      // Not `setNodeFrame`, which would save the place.
      store.db.nodeIdToNode.get(host)!.frame = { open, call: 1 }
      await nextTick()
    }
    const line = '    a = f 11\n'
    writeHere(CODE.replace(line, '').replace('x->\n', `x->\n    ${line}`))
    await nextTick()
    expect(node('a')?.frameHost).toBe(open ? host : undefined)
    expect(store.db.nodeIdToNode.has(nodeId('a'))).toBe(open)
    moveHere('c', 0, 400)
    expect(saved('a')).toBeUndefined()
    writeHere(CODE)
    await nextTick()
    expect(node('a')!.position).toEqual(Vec2.Infinity)
  },
)

test('a node that is new to the graph again is where it was, not placed as a new one', async () => {
  const { node, deleteHere, undo, saved } = await losePosition()
  await deleteHere('a')
  await nextTick()
  expect(node('a')).toBeUndefined()
  undo.undo()
  await nextTick()
  expect(saved('a')).toBeUndefined()
  expect(node('a')!.position).toEqual(new Vec2(300, 0))
  expect(node('a')!.height).toBe(20)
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

test('with the undo of this version the position before the move is back, and the redo works', async () => {
  const { store, nodeId, node, saved, moveHere, moveThere, receive, send, undo, undoThere } =
    twoClients('here', [], NodesUndoManager)
  await nextTick()
  moveHere('a', 300, 0)
  moveThere('a', 600, 0)
  send()
  receive()
  await nextTick()
  undo.undo()
  await nextTick()
  expect(saved('a')).toEqual(START.a)
  expect(node('a')!.position).toEqual(new Vec2(0, 0))
  expect(store.db.lastPlaces.lost(nodeId('a'))).toBeUndefined()
  undo.redo()
  await nextTick()
  expect(saved('a')).toEqual({ x: 300, y: 0, h: 20 })
  // The one whose value did not stay takes nothing away.
  send()
  undoThere.undo()
  receive()
  await nextTick()
  expect(saved('a')).toEqual({ x: 300, y: 0, h: 20 })
})

test.each([
  ['an older version', Y.UndoManager],
  ['this version', NodesUndoManager],
])(
  'random edits of two clients, with the undo of %s: a node always has a place, and an undo writes nothing',
  async (_, UndoManager) => {
    let lost = 0
    for (let seed = 1; seed <= RUNS; seed++) {
      const random = seededRandom(seed)
      const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
      const place = () => Math.floor(random() * 50) * 10
      const clients = twoClients('here', [], UndoManager)
      const { here, undo, node, saved } = clients
      if (random() < 0.5) here.clientID = LOWEST_EDIT_CLIENT_ID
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
    if (UndoManager === Y.UndoManager) expect(lost).toBeGreaterThan(0)
    else expect(lost).toBe(0)
  },
  120_000,
)
