/* eslint-disable camelcase -- tool argument names are snake_case on the wire */
/**
 * @file The graph store with saved positions as homes (`savesHomes`): what is drawn, what is saved and
 * when, old methods, and two clients. The tests of today's layout that read a pushed place from the
 * metadata have their twins here.
 */
import {
  HOMES_NODES,
  ROW,
  setupHomes,
  type HomesCtx,
  type HomesNode,
  type Positions,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { ARRIVAL_MS } from '$/providers/openedProjects/graph/rowsRelayout'
import { collapseNodes } from '@/components/GraphEditor/collapseNodes'
import { nodesToClipboardData } from '@/components/GraphEditor/graphClipboard'
import { createSelectionAlignmentHandlers } from '@/components/GraphEditor/selectionAlignment'
import { useNodeCreation } from '@/composables/nodeCreation'
import { arrangeNodes, moveNodes } from '@/mcp/layoutTools'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { LOWEST_EDIT_CLIENT_ID } from 'ydoc-shared/clientIds'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const home = (x: number, y: number) => ({ x, y, home: true as const })
/** `a` (the host) with `b` and `n` below it, all at home. */
const COLUMN = { a: home(0, 0), b: home(0, 100), n: home(0, 170) }

async function setup(...args: Parameters<typeof setupHomes>) {
  const ctx = setupHomes(...args)
  onTestFinished(() => ctx.scope.stop())
  await ctx.settle()
  return ctx
}
const y = (ctx: HomesCtx, name: HomesNode) => ctx.drawn(name).y
const position = (ctx: HomesCtx, name: HomesNode) => ctx.metadata(name)!.get('position')
const bottomOf = (ctx: HomesCtx, host: 'a' | 'c') =>
  ctx.store.openFrames.get(ctx.nodeId(host))!.layout.bottom
const pause = async (ctx: HomesCtx) => {
  await vi.advanceTimersByTimeAsync(501)
  await ctx.settle()
}

describe('what is open pushes, and only homes are saved', () => {
  test('a visualization shown and hidden', async () => {
    const ctx = await setup(COLUMN)
    await ctx.show('a', true)
    expect(y(ctx, 'b')).toBe(32 + 200 + 32)
    expect(position(ctx, 'b')).toEqual(home(0, 100))
    expect(ctx.metadata('b')!.get('displaced')).toBeUndefined()
    await ctx.show('a', false)
    expect(y(ctx, 'b')).toBe(100)
  })

  test('the picture is there when an edit returns', async () => {
    const { store, nodeId, drawn } = await setup(COLUMN)
    store.setNodeVisualization(nodeId('a'), { visible: true, height: 200 })
    expect(drawn('b').y).toBe(264)
    store.setNodeFrame(nodeId('a'), { open: true, call: 1 })
    expect(drawn('b').y).toBeGreaterThan(264)
  })

  test('a line that grows, and shrinks after a while, writes nothing', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const [opened, saved, steps] = [y(ctx, 'b'), ctx.saved(), ctx.undo.undoStack.length]
    expect(opened).toBeGreaterThanOrEqual(bottomOf(ctx, 'a'))
    ctx.bodySize.a = new Vec2(160, 232)
    await ctx.settle()
    expect(y(ctx, 'b')).toBe(opened + 200)
    ctx.bodySize.a = ROW
    await ctx.settle()
    expect(y(ctx, 'b')).toBe(opened + 200)
    await pause(ctx)
    expect(y(ctx, 'b')).toBe(opened)
    expect(ctx.saved()).toEqual(saved)
    expect(ctx.strayWrites).toEqual([])
    expect(ctx.undo.undoStack).toHaveLength(steps)
  })

  test("a line's visualization, shown and hidden, is laid out at once", async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const opened = y(ctx, 'b')
    const show = (visible: boolean) =>
      ctx.step(() => ctx.store.setNodeVisualization(ctx.nodeId('aBody'), { visible, height: 300 }))
    await show(true)
    expect(y(ctx, 'b')).toBe(opened + 300)
    await show(false)
    expect(y(ctx, 'b')).toBe(opened)
  })

  test('the visualization of a host is under its frame', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    await ctx.show('a', true)
    const { layout } = ctx.store.openFrames.get(ctx.nodeId('a'))!
    expect(layout.hostVisualization?.height).toBe(200)
    expect(y(ctx, 'b')).toBeGreaterThanOrEqual(layout.bottom)
    await ctx.show('a', false)
    expect(y(ctx, 'b')).toBeLessThan(layout.bottom)
  })

  test.each(['a', 'aBody'] as const)('a message under %s, which goes again', async (name) => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const opened = y(ctx, 'b')
    ctx.store.nodeHasMessage.set(ctx.nodeId(name), true)
    ctx.store.nodeMessageWidths.set(ctx.nodeId(name), 700)
    await ctx.settle()
    expect(y(ctx, 'b')).toBeGreaterThan(opened)
    expect(y(ctx, 'b')).toBeGreaterThanOrEqual(bottomOf(ctx, 'a'))
    ctx.store.nodeHasMessage.set(ctx.nodeId(name), false)
    ctx.store.nodeMessageWidths.delete(ctx.nodeId(name))
    await ctx.settle()
    await pause(ctx)
    expect(y(ctx, 'b')).toBe(opened)
  })

  test('a host that is deleted, here or by another client, lets go; undone, it pushes', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const [opened, saved] = [ctx.picture(), ctx.saved()]
    await ctx.step(() => ctx.store.deleteNodes([ctx.nodeId('a')]))
    expect(y(ctx, 'b')).toBe(100)
    // At once, before the node that is back is measured.
    ctx.undo.undo()
    ctx.store.nodeBareSizes.delete(ctx.nodeId('a'))
    await ctx.settle(false)
    expect(ctx.picture()).toEqual(opened)
    ctx.store.nodeBareSizes.set(ctx.nodeId('a'), ROW)
    await ctx.settle()
    expect(ctx.picture()).toEqual(opened)
    expect(ctx.saved()).toEqual(saved)
    ctx.module.doc.transact(() => {
      const line = ctx.mod.get(ctx.node('a')!.outerAst.id)
      Ast.deleteFromParentBlock(line as Ast.MutableStatement)
    }, 'remote')
    await ctx.settle()
    expect(ctx.node('a')).toBeUndefined()
    expect(y(ctx, 'b')).toBe(100)
  })

  test('a function half-typed in the code editor pushes nothing, and pushes again when it is back', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const [opened, saved] = [ctx.picture(), ctx.saved()]
    const type = (from: string, to: string) =>
      ctx.step(() =>
        ctx.module.edit((edit) => {
          edit.syncToCode(ctx.module.source.text.replace(from, to))
          return Ok()
        }),
      )
    await type('a = prices.map item->', 'a = prices.map ->')
    expect(ctx.isOpen('a')).toBe(false)
    expect(y(ctx, 'b')).toBe(100)
    await type('a = prices.map ->', 'a = prices.map item->')
    expect(ctx.isOpen('a')).toBe(true)
    expect(ctx.picture()).toEqual(opened)
    expect(ctx.saved()).toEqual(saved)
  })

  test('a frame opened on a host with no place pushes once the host is placed', async () => {
    const ctx = await setup({ ...COLUMN, a: null })
    expect(ctx.drawn('a').isFinite()).toBe(false)
    await ctx.toggle('a', true)
    expect(y(ctx, 'b')).toBe(100)
    await ctx.move({ a: new Vec2(0, 0) })
    // Put there by hand, it leaves the nodes under it alone; opened, it does not.
    expect(y(ctx, 'b')).toBe(100)
    await ctx.toggle('a', false)
    await ctx.toggle('a', true)
    expect(y(ctx, 'b')).toBeGreaterThanOrEqual(bottomOf(ctx, 'a'))
  })
})

describe('edits by hand', () => {
  test('a pushed node dropped beside its pusher stays there, and is pushed again by a reopening', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const place = new Vec2(20, bottomOf(ctx, 'a') + 8)
    await ctx.move({ b: place })
    expect(ctx.drawn('b')).toEqual(place)
    expect(position(ctx, 'b')).toEqual({
      ...home(place.x, place.y),
      contacts: [{ id: ctx.nodeId('a'), gap: 8 }],
    })
    // The node below stays where it is seen, for as long as it would land on `b`.
    expect(position(ctx, 'n')!.earlier).toEqual({ x: 0, y: 170 })
    await ctx.toggle('a', false)
    expect(ctx.drawn('b')).toEqual(place)
    expect(position(ctx, 'b')).toEqual(home(place.x, place.y))
  })

  test('a pusher moved past a node lets it go home (#1000)', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    await ctx.move({ a: new Vec2(0, 900) })
    expect(ctx.picture()).toMatchObject({ a: { y: 900 }, b: { y: 100 }, n: { y: 170 } })
  })

  test('Align gives the nodes the places they are aligned at, and moves no other', async () => {
    const ctx = await setup({ ...COLUMN, b: home(30, 100), m: home(0, 240) })
    await ctx.toggle('a', true)
    const before = ctx.picture()
    const nodes = [ctx.node('a')!, ctx.node('b')!]
    await ctx.step(() => createSelectionAlignmentHandlers(ctx.store).alignLeftNodes(nodes))
    expect(ctx.drawn('b')).toEqual(new Vec2(0, before.b!.y))
    expect(ctx.picture()).toMatchObject({ a: before.a, n: before.n, m: before.m })
  })

  test('a frame made smaller by its edge lets go at once', async () => {
    const ctx = await setup(COLUMN)
    const { store, nodeId } = ctx
    await ctx.toggle('a', true)
    const opened = y(ctx, 'b')
    const { width, height } = store.openFrames.get(nodeId('a'))!.layout.rect
    const resize = (by: number) =>
      ctx.step(() => store.setNodeFrameSize(nodeId('a'), { width, height: height + by }))
    await resize(300)
    expect(y(ctx, 'b')).toBe(opened + 300)
    await resize(100)
    expect(y(ctx, 'b')).toBe(opened + 100)
  })

  test.each(['its edge', 'its line'])(
    'a frame made smaller by %s: a node that would come back onto another stays',
    async (how) => {
      const ctx = await setup({ ...COLUMN, n: home(900, 0) })
      const { store, nodeId, drawn, step } = ctx
      await ctx.toggle('a', true)
      const { width, height } = store.openFrames.get(nodeId('a'))!.layout.rect
      const line = drawn('aBody')
      const change = (by: number) =>
        step(async () => {
          if (how === 'its line')
            return store.setNodePositions([[nodeId('aBody'), line.add(new Vec2(0, by))]])
          // The handle is held for a while: the graph follows the draft.
          store.setFrameDraftSize(nodeId('a'), { width, height: height + by })
          await pause(ctx)
          store.setNodeFrameSize(nodeId('a'), { width, height: height + by })
        })
      await change(300)
      const pushed = y(ctx, 'b')
      // Put where `b` is going to come back to, clear of it now.
      await ctx.move({ n: new Vec2(20, pushed - 150) })
      await change(150)
      expect(y(ctx, 'n')).toBe(pushed - 150)
      expect(Math.abs(y(ctx, 'b') - y(ctx, 'n'))).toBeGreaterThanOrEqual(32)
      expect(position(ctx, 'b')!.earlier).toEqual({ x: 0, y: 100 })
    },
  )

  /** Two lines in the function of `a`, neither with a saved place: `x`, and `aBody` under it. */
  async function twoLines(positions: Parameters<typeof setupHomes>[0]) {
    const ctx = await setup(positions)
    ctx.module.edit((edit) => {
      const text = ctx.module.source.text
      edit.syncToCode(text.replace('item * 2', 'x = item * 4\n        item * 2'))
      return Ok()
    })
    await ctx.settle()
    await ctx.toggle('a', true)
    const isX = ([, { pattern }]: [unknown, { pattern: Ast.Ast | undefined }]) =>
      pattern?.code() === 'x'
    const [x] = [...ctx.store.db.nodeIdToNode.entries()].find(isX)!
    ctx.store.nodeBareSizes.set(x, ROW)
    await ctx.settle()
    const placeOf = () => ctx.store.db.nodeIdToNode.get(x)!.position
    expect(placeOf().y).toBeLessThan(ctx.drawn('aBody').y)
    return { ...ctx, x, placeOf }
  }

  test.each(['moved up beside the other for the first time', 'deleted'])(
    'a line %s makes its frame lower: a node that would come back onto another stays',
    async (how) => {
      const ctx = await twoLines({ ...COLUMN, n: home(900, 0) })
      const { store, nodeId, step } = ctx
      const pushed = y(ctx, 'b')
      const change = () =>
        step(() =>
          how === 'deleted' ?
            store.deleteNodes([ctx.x])
          : store.setNodePositions([[nodeId('aBody'), ctx.placeOf().add(new Vec2(200, 0))]]),
        )
      await change()
      const back = y(ctx, 'b')
      expect(back).toBeLessThan(pushed)
      await ctx.undoStep()
      ctx.store.nodeBareSizes.set(ctx.x, ROW)
      await ctx.settle()
      expect(y(ctx, 'b')).toBe(pushed)
      // Put where `b` is going to come back to.
      await ctx.move({ n: new Vec2(20, back) })
      await change()
      await pause(ctx)
      expect(y(ctx, 'n')).toBe(back)
      expect(Math.abs(y(ctx, 'b') - back)).toBeGreaterThanOrEqual(32)
    },
  )

  test('a frame follows its handle, and a cancelled resize leaves nothing', async () => {
    const ctx = await setup(COLUMN)
    const { store, nodeId } = ctx
    await ctx.toggle('a', true)
    const [opened, saved] = [ctx.picture(), ctx.saved()]
    const { width, height } = store.openFrames.get(nodeId('a'))!.layout.rect
    store.setFrameDraftSize(nodeId('a'), { width, height: height + 300 })
    await ctx.settle()
    expect(y(ctx, 'b')).toBe(opened.b!.y + 300)
    store.setFrameDraftSize(nodeId('a'), undefined)
    await ctx.settle()
    expect(ctx.picture()).toEqual(opened)
    expect(ctx.saved()).toEqual(saved)
  })

  test('an input node is not pushed', async () => {
    const ctx = await setup(COLUMN)
    ctx.module.edit((edit) => {
      edit.syncToCode(ctx.module.source.text.replace('main =', 'main q ='))
      return Ok()
    })
    await ctx.settle()
    const [input] = [...ctx.store.db.nodeIdToNode.entries()].find(
      ([, node]) => node.type === 'input',
    )!
    ctx.store.nodeBareSizes.set(input, ROW)
    await ctx.step(() => ctx.store.setNodePositions([[input, new Vec2(0, 50)]]))
    await ctx.toggle('a', true)
    expect(y(ctx, 'b')).toBeGreaterThan(100)
    expect(ctx.store.db.nodeIdToNode.get(input)!.position).toEqual(new Vec2(0, 50))
  })

  test('a drag sees that something else moved the node by its home, not by its pushes', async () => {
    const ctx = await setup(COLUMN)
    const b = ctx.nodeId('b')
    await ctx.toggle('a', true)
    expect(ctx.store.savedPlaceOf(b)).toEqual(new Vec2(0, 100))
    ctx.bodySize.a = new Vec2(160, 232)
    await ctx.settle()
    expect(ctx.store.savedPlaceOf(b)).toEqual(new Vec2(0, 100))
    await ctx.remotely('b', (metadata) => metadata.set('position', home(0, 110)))
    expect(ctx.store.savedPlaceOf(b)).toEqual(new Vec2(0, 110))
  })

  test('nodes placed automatically together get homes where they are drawn', async () => {
    const ctx = await setup(COLUMN)
    const { store, module } = ctx
    await ctx.toggle('a', true)
    const picture = ctx.picture()
    module.edit((edit) => {
      edit.syncToCode(module.source.text.replace('    m\n', '    q = 1\n    r = 2\n    m\n'))
      return Ok()
    })
    await ctx.settle()
    for (const [id, { position }] of store.db.nodeIdToNode.entries())
      if (position.isFinite()) store.nodeRects.set(id, new Rect(position, ROW))
    const typed = ['q', 'r'].map((name) => store.db.getIdentDefiningNode(name)!)
    for (const id of typed) {
      store.nodeBareSizes.set(id, ROW)
      store.updateNodeRect(id, new Rect(Vec2.Infinity, ROW))
    }
    await ctx.settle()
    const places = typed.map((id) => store.db.nodeIdToNode.get(id)!)
    for (const { position, home } of places)
      expect(home).toMatchObject({ ...position.xy(), home: true })
    expect(places[0]!.position).not.toEqual(places[1]!.position)
    expect(ctx.picture()).toEqual(picture)
  })

  test('a line of a frame is saved relative to its frame, and what it makes larger pushes', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const opened = y(ctx, 'b')
    const id = ctx.nodeId('aBody')
    await ctx.step(() =>
      ctx.store.setNodePositions([[id, ctx.drawn('aBody').add(new Vec2(0, 250))]]),
    )
    expect(ctx.metadata('aBody')!.get('position')).toMatchObject({ inFrame: true })
    expect(y(ctx, 'b')).toBe(opened + 250)
    await ctx.undoStep()
    expect(y(ctx, 'b')).toBe(opened)
  })

  test('a node created with its visualization open makes room; one placed automatically moves none', async () => {
    const ctx = await setup(COLUMN)
    const { store, module } = ctx
    const creation = useNodeCreation(
      module as never,
      store,
      ref(undefined) as never,
      undefined,
      () => {},
    )
    await ctx.step(() =>
      creation.createNodes([
        {
          placement: { type: 'fixed', position: new Vec2(20, 40) },
          expression: 'prices.take 9',
          metadata: {
            visualization: { identifier: null, visible: true, width: null, height: 200 },
          },
        },
      ]),
    )
    const created = [...store.db.nodeIdToNode.keys()].at(-1)!
    store.nodeBareSizes.set(created, ROW)
    await ctx.settle()
    expect(store.db.nodeIdToNode.get(created)!.position).toEqual(new Vec2(20, 40))
    expect(y(ctx, 'b')).toBeGreaterThanOrEqual(40 + 32 + 200)
    expect(position(ctx, 'b')).toEqual(home(0, 100))
    // A line typed in the code editor.
    const picture = ctx.picture()
    module.edit((edit) => {
      edit.syncToCode(module.source.text.replace('    m\n', '    q = 1\n    m\n'))
      return Ok()
    })
    await ctx.settle()
    const typed = store.db.getIdentDefiningNode('q')!
    store.nodeBareSizes.set(typed, ROW)
    for (const [id, { position }] of store.db.nodeIdToNode.entries())
      if (position.isFinite()) store.nodeRects.set(id, new Rect(position, ROW))
    store.updateNodeRect(typed, new Rect(Vec2.Infinity, ROW))
    await ctx.settle()
    const placed = store.db.nodeIdToNode.get(typed)!
    expect(placed.position.isFinite()).toBe(true)
    expect(placed.home).toMatchObject({ ...placed.position.xy(), home: true })
    expect(ctx.picture()).toEqual(picture)
  })

  test('pushed nodes collapsed into a function are at home there as they were drawn', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const [b, n] = [ctx.drawn('b'), ctx.drawn('n')]
    let done: unknown
    await ctx.step(() => {
      done = collapseNodes(
        {
          module: ctx.module as never,
          graphStore: ctx.store,
          placeCollapsedNode: () => new Vec2(700, 500),
          placeOutputNode: () => new Vec2(b.x + 0.4, b.y + 0.4),
        },
        [ctx.nodeId('n')],
      ).ok
    })
    expect(done).toBe(true)
    expect(position(ctx, 'n')).toEqual(home(n.x, n.y))
    const places: unknown[] = []
    Ast.visitRecursive(ctx.mod.root()!, (ast) => {
      places.push(ast.nodeMetadata.get('position'))
      return true
    })
    expect(places).toContainEqual(home(b.x, b.y))
    // The output of the function is in another method: nothing here makes room for it.
    expect(position(ctx, 'b')).toEqual(home(0, 100))
    await ctx.undoStep()
    expect(position(ctx, 'n')).toEqual(home(0, 170))
    expect([ctx.drawn('b'), ctx.drawn('n')]).toEqual([b, n])
  })

  test('a copy of a pushed node has the place where it is drawn', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const data = Object.values(nodesToClipboardData([ctx.node('b')!])).join()
    expect(data).toContain(`"position":{"x":0,"y":${y(ctx, 'b')}}`)
    expect(data).not.toContain('"home"')
  })

  test('the tools of an agent answer the drawn places, and count what moved', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const { store, nodeId } = ctx
    const moduleChanged = (f: () => void) => {
      const depth = ctx.saved()
      f()
      return JSON.stringify(ctx.saved()) !== JSON.stringify(depth)
    }
    const deps = {
      db: store.db,
      currentMethod: store.currentMethod,
      session: {
        run: async (_: unknown, edit: () => unknown) =>
          Ok({ value: ((await edit()) as { value: unknown }).value, settled: true }),
      },
      caller: { kind: 'chat' },
      deadline: Infinity,
      setNodePositions: store.setNodePositions,
      moduleChanged,
      tidy: () => {},
      alignment: createSelectionAlignmentHandlers(store),
    } as unknown as Parameters<typeof arrangeNodes>[0]
    // Past `b` and `n`, which go home: three nodes are drawn elsewhere.
    const pushed = y(ctx, 'b')
    const moved = await moveNodes(deps, { moves: [{ node_id: nodeId('a'), x: 0, y: 900 }] })
    expect(JSON.stringify(moved)).toContain('900')
    expect(y(ctx, 'b')).toBe(100)
    ctx.undo.undo()
    await ctx.settle()
    expect(y(ctx, 'b')).toBe(pushed)
    const answer = await arrangeNodes(deps, {
      action: 'align_left',
      node_ids: [nodeId('a'), nodeId('b')],
    })
    expect(JSON.stringify(answer)).toMatch(/arranged\W+0/)
  })
})

describe('a method saved with the places where nodes were drawn', () => {
  const TALL = new Vec2(160, 240)
  /** As today's layout saves it: the frame of `a` open, `b` and `n` pushed, `c` put beside it. */
  async function savedByToday() {
    const today = await setup(
      { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, n: { x: 0, y: 170 } },
      { savesHomes: false },
    )
    today.bodySize.a = TALL
    await today.toggle('a', true)
    expect(today.metadata('b')!.get('displaced')).toBeDefined()
    // Beside the frame, nearer than what is open keeps.
    const { right } = today.store.openFrames.get(today.nodeId('a'))!.layout.rect
    await today.move({ c: new Vec2(Math.ceil(right) + 8, 20) })
    return today
  }
  function openedFrom(today: HomesCtx) {
    const ctx = setupHomes({}, { from: today.module.doc })
    onTestFinished(() => ctx.scope.stop())
    ctx.bodySize.a = TALL
    return ctx
  }

  test('a copy of a node has the place where it is drawn', async () => {
    const ctx = openedFrom(await savedByToday())
    await ctx.settle()
    // It has run, and its nodes have their sizes: what grows now pushes.
    ctx.endRun()
    await vi.advanceTimersByTimeAsync(ARRIVAL_MS + 1)
    ctx.bodySize.a = TALL.add(new Vec2(0, 100))
    await ctx.settle()
    const drawn = y(ctx, 'b')
    expect(drawn).toBeGreaterThan(position(ctx, 'b')!.y)
    const data = Object.values(nodesToClipboardData([ctx.node('b')!])).join()
    expect(data).toContain(`"position":{"x":0,"y":${drawn}}`)
  })

  test('looks as it was saved, and nothing is written before an edit', async () => {
    const today = await savedByToday()
    const ctx = openedFrom(today)
    expect(ctx.picture()).toEqual(today.picture())
    await ctx.settle()
    await pause(ctx)
    expect(ctx.picture()).toEqual(today.picture())
    expect(ctx.saved()).toEqual(today.saved())
  })

  test.each([true, false])(
    'the first edit gives every node its home in one step (all measured: %s)',
    async (measured) => {
      const today = await savedByToday()
      const ctx = openedFrom(today)
      await ctx.settle(measured)
      const [before, saved] = [ctx.picture(), ctx.saved()]
      expect(before).toEqual(today.picture())
      await ctx.move({ m: new Vec2(3000, 40) })
      if (measured) expect({ ...ctx.picture(), m: undefined }).toEqual({ ...before, m: undefined })
      for (const name of HOMES_NODES) {
        expect(position(ctx, name)!.home, name).toBe(true)
        expect(ctx.metadata(name)!.get('displaced')).toBeUndefined()
      }
      const after = ctx.saved()
      expect(ctx.undo.undoStack).toHaveLength(1)
      for (let i = 0; i < 2; i++) {
        await ctx.undoStep()
        expect(ctx.saved()).toEqual(saved)
        expect(ctx.picture()).toEqual(before)
        await ctx.redoStep()
        expect(ctx.saved()).toEqual(after)
      }
      await ctx.toggle('a', false)
      expect(ctx.picture()).toMatchObject({ b: { y: 100 }, n: { y: 170 } })
    },
  )

  test('the first edit can be a frame created with `+`', async () => {
    const ctx = openedFrom(await savedByToday())
    await ctx.settle()
    const before = ctx.picture()
    await ctx.step(() => ctx.store.createNodeFrame(ctx.nodeId('m'), () => Ok(undefined)))
    for (const name of HOMES_NODES) expect(position(ctx, name)!.home, name).toBe(true)
    expect(ctx.picture()).toEqual(before)
    expect(ctx.undo.undoStack).toHaveLength(1)
  })

  test('the first edit can be a function written into a pushed node, whose root it replaces', async () => {
    const ctx = openedFrom(await savedByToday())
    await ctx.settle()
    const before = ctx.picture()
    const { id } = ctx.node('b')!.rootExpr
    await ctx.step(() =>
      ctx.store.createNodeFrame(ctx.nodeId('b'), (edit) => {
        const call = edit.getVersion(ctx.node('b')!.rootExpr)
        call.updateValue((call) =>
          Ast.App.positional(call, Ast.parseExpression('item-> item')!, edit),
        )
        return Ok(undefined)
      }),
    )
    const { rootExpr } = ctx.node('b')!
    expect(rootExpr.id).not.toBe(id)
    expect(ctx.node('b')!.home).toEqual(rootExpr.nodeMetadata.get('position'))
    expect(ctx.node('b')!.home).toMatchObject({ x: 0, y: 100, home: true })
    expect(ctx.drawn('b')).toEqual(before.b)
    await ctx.toggle('a', false)
    expect(y(ctx, 'b')).toBe(100)
  })

  test('the first edit can open something on a node that is not measured', async () => {
    const ctx = openedFrom(await savedByToday())
    await ctx.settle()
    ctx.store.nodeBareSizes.delete(ctx.nodeId('m'))
    await ctx.settle()
    await ctx.show('m', true)
    for (const name of HOMES_NODES) expect(position(ctx, name)!.home, name).toBe(true)
    expect(ctx.undo.undoStack).toHaveLength(1)
  })

  test('the first edit keeps a saved height', async () => {
    const ctx = await setup({ a: { x: 0, y: 0 }, b: { x: 0, y: 100, h: 64 } })
    await ctx.move({ m: new Vec2(3000, 40) })
    expect(position(ctx, 'b')).toEqual({ ...home(0, 100), h: 64 })
    await ctx.move({ b: new Vec2(20, 100) })
    expect(position(ctx, 'b')).toEqual({ ...home(20, 100), h: 64 })
  })

  test('the layout is ready once the lines of the open frame are measured', async () => {
    const ctx = openedFrom(await savedByToday())
    await ctx.settle(false)
    expect(ctx.store.isLayoutReady).toBe(false)
    await ctx.settle()
    expect(ctx.store.isLayoutReady).toBe(true)
  })

  test('converted by another client, or an old version restored', async () => {
    const today = await savedByToday()
    const ctx = openedFrom(today)
    await ctx.settle()
    const old = { b: { ...position(ctx, 'b')! }, displaced: ctx.metadata('b')!.get('displaced') }
    const pushed = y(ctx, 'b')
    for (const name of HOMES_NODES) {
      const { x, y } = name === 'b' ? { x: 0, y: 90 } : position(ctx, name)!
      await ctx.remotely(name, (metadata) => {
        metadata.set('position', home(x, y))
        metadata.set('displaced', undefined)
      })
    }
    expect(position(ctx, 'b')).toEqual(home(0, 90))
    expect(y(ctx, 'b')).toBeGreaterThanOrEqual(bottomOf(ctx, 'a'))
    await ctx.remotely('b', (metadata) => {
      metadata.set('position', old.b)
      metadata.set('displaced', old.displaced as never)
    })
    // Half converted: `b` is where it was saved, the others at home.
    expect(y(ctx, 'b')).toBe(pushed)
    await ctx.move({ m: new Vec2(3000, 40) })
    expect(y(ctx, 'b')).toBe(pushed)
    expect(position(ctx, 'b')).toMatchObject({ home: true })
  })
})

describe('a frame that was created and saved before it was measured (#1011)', () => {
  test('pushes when the project is opened again', async () => {
    const ctx = await setup(COLUMN)
    // `b = prices.take 5` becomes a call with a function.
    const result = await ctx.store.createNodeFrame(ctx.nodeId('b'), (edit) => {
      const call = edit.getVersion(ctx.node('b')!.innerExpr)
      call.syncToCode('prices.map item-> item')
      return Ok(undefined)
    })
    expect(result.ok).toBe(true)
    const again = setupHomes({}, { from: ctx.module.doc })
    onTestFinished(() => again.scope.stop())
    await again.settle()
    const frame = again.store.openFrames.get(again.nodeId('b'))
    assert(frame != null)
    expect(y(again, 'n')).toBeGreaterThanOrEqual(frame.layout.bottom)
    expect(position(again, 'n')).toEqual(home(0, 170))
  })
})

describe('two clients', () => {
  /**
   * With `losesPositions` their undo takes a position away that both wrote, as in an older version, which
   * may still edit with this one. Now it puts the earlier one back.
   */
  async function twoClients(positions: Positions = COLUMN, losesPositions = false) {
    const one = await setup(positions, { losesPositions })
    const two = setupHomes({}, { from: one.module.doc, losesPositions })
    onTestFinished(() => two.scope.stop())
    await two.settle()
    // The second one wins what both write. Ids that edits keep (`clientIds.ts`).
    one.module.doc.clientID = LOWEST_EDIT_CLIENT_ID + 1
    two.module.doc.clientID = LOWEST_EDIT_CLIENT_ID + 2
    const sync = async () => {
      const [a, b] = [one.module.doc, two.module.doc]
      Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote')
      Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote')
      await one.settle()
      await two.settle()
      expect(two.saved()).toEqual(one.saved())
    }
    const expectSame = () => {
      expect(two.picture()).toEqual(one.picture())
      expect(one.picture()).toEqual(one.expectedPicture())
      expect([...one.strayWrites, ...two.strayWrites]).toEqual([])
    }
    return { one, two, sync, expectSame }
  }

  test.each<[string, (ctx: HomesCtx) => Promise<unknown>]>([
    ['the same node moved', (ctx) => ctx.move({ b: new Vec2(300, 300) })],
    ['the frame closed', (ctx) => ctx.toggle('a', false)],
    ['the node deleted', (ctx) => ctx.step(() => ctx.store.deleteNodes([ctx.nodeId('m')]))],
    ['a visualization shown', (ctx) => ctx.show('b', true)],
  ])('a move, and at the same moment %s, give both the same picture', async (_, edit) => {
    const { one, two, sync, expectSame } = await twoClients()
    await one.toggle('a', true)
    await sync()
    await one.move({ b: new Vec2(20, 200) })
    await edit(two)
    await sync()
    if (one.node('m')) expectSame()
    else expect(two.picture()).toEqual(one.picture())
    // One of them undoes: its own edit only.
    const depth = two.undo.undoStack.length
    await two.undoStep()
    expect(two.undo.undoStack.length).toBe(depth - 1)
    await sync()
    expect(position(one, 'b')).toBeDefined()
    if (one.node('m')) expectSame()
  })

  test('an undo of a position that both wrote brings back the one before', async () => {
    const { one, two, sync, expectSame } = await twoClients()
    await one.move({ b: new Vec2(20, 200) })
    await two.move({ b: new Vec2(300, 300) })
    await sync()
    await two.undoStep()
    await sync()
    expect(position(one, 'b')).toEqual(home(0, 100))
    expectSame()
    await two.redoStep()
    await sync()
    expect(position(one, 'b')).toEqual(home(300, 300))
    expectSame()
  })

  test('a position that an undo removes leaves the node where it is; moved again, it is saved', async () => {
    const { one, two, sync } = await twoClients(COLUMN, true)
    await one.move({ b: new Vec2(20, 200) })
    await two.move({ b: new Vec2(300, 300) })
    await sync()
    await two.undoStep()
    await sync()
    expect(position(one, 'b')).toBeUndefined()
    for (const ctx of [one, two]) expect(ctx.drawn('b')).toEqual(new Vec2(300, 300))
    // An edit of another node here does not write the place that is only drawn.
    await one.move({ m: new Vec2(3000, 40) })
    await one.show('m', true)
    expect(position(one, 'b')).toBeUndefined()
    await one.move({ b: new Vec2(310, 300) })
    expect(position(one, 'b')).toEqual(home(310, 300))
  })

  test('an edit that changes a contact of a node whose position is gone does not write it', async () => {
    const { one, two, sync } = await twoClients({ ...COLUMN, n: home(900, 0) }, true)
    await one.toggle('a', true)
    await sync()
    const place = new Vec2(20, bottomOf(one, 'a') + 8)
    await one.move({ b: new Vec2(600, 40) })
    await two.move({ b: place })
    await sync()
    await two.undoStep()
    await sync()
    expect(position(one, 'b')).toBeUndefined()
    expect(one.drawn('b')).toEqual(place)
    // Closed, the frame is no contact of `b` any more.
    await one.toggle('a', false)
    expect(position(one, 'b')).toBeUndefined()
    expect(one.drawn('b')).toEqual(place)
    await two.redoStep()
    await sync()
    for (const ctx of [one, two]) expect(position(ctx, 'b')).toMatchObject(home(20, place.y))
  })

  test('the edit that saved a lost place undone: the node goes back to it', async () => {
    const { one, two, sync } = await twoClients(COLUMN, true)
    await one.move({ b: new Vec2(20, 200) })
    await two.move({ b: new Vec2(300, 300) })
    await sync()
    await two.undoStep()
    await sync()
    await two.move({ b: new Vec2(600, 600) })
    expect(two.drawn('b')).toEqual(new Vec2(600, 600))
    await two.undoStep()
    expect(two.drawn('b')).toEqual(new Vec2(300, 300))
    // What is worked out again starts from there too.
    await two.show('m', true)
    expect(two.drawn('b')).toEqual(new Vec2(300, 300))
  })

  test('a node is not drawn at its home first when another client writes', async () => {
    const ctx = await setup(COLUMN)
    await ctx.toggle('a', true)
    const pushed = y(ctx, 'b')
    const drawn = () => y(ctx, 'b')
    ctx.module.doc.transact(() => {
      const ast = ctx.mod.get(ctx.store.db.idFromExternal(ctx.nodeId('b'))!)
      ast.mutableNodeMetadata().set('position', home(0, 110))
    }, 'remote')
    expect(drawn()).toBe(pushed)
    await ctx.settle()
    expect(drawn()).toBe(pushed)
  })

  test('a contact written against a move: the whole position of one of them stays', async () => {
    const { one, two, sync, expectSame } = await twoClients()
    await one.toggle('a', true)
    await sync()
    const place = new Vec2(20, bottomOf(one, 'a') + 8)
    await one.move({ b: place })
    await two.move({ b: new Vec2(600, 40) })
    await sync()
    expectSame()
    const saved = position(one, 'b')!
    if (saved.x === 600) expect(saved).toEqual(home(600, 40))
    else expect(saved.contacts).toHaveLength(1)
  })

  test('sizes that differ by a pixel: neither client writes', async () => {
    const { one, two, sync } = await twoClients()
    two.bodySize.a = new Vec2(160, 33)
    await one.toggle('a', true)
    await sync()
    const saved = one.saved()
    for (let i = 0; i < 3; i++) {
      await pause(one)
      await pause(two)
      await sync()
    }
    expect(one.saved()).toEqual(saved)
    expect([...one.strayWrites, ...two.strayWrites]).toEqual([])
    expect(y(two, 'b') - y(one, 'b')).toBe(1)
  })
})

test('a contact of a node that is not there, or with itself, goes with the next edit', async () => {
  const other = '00000000-0000-0000-0000-0000000000ff' as ExternalId
  const ctx = await setup({
    ...COLUMN,
    b: { ...home(0, 100), contacts: [{ id: other, gap: null }] },
  })
  await ctx.move({ m: new Vec2(3000, 40) })
  expect(position(ctx, 'b')).toEqual(home(0, 100))
  expect(asNodeId(other)).toBe(other)
  await nextTick()
})

test('with the option off nothing new is saved, and pushes are saved as ever', async () => {
  const ctx = await setup(
    { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, n: { x: 0, y: 170 } },
    { savesHomes: false },
  )
  await ctx.toggle('a', true)
  await ctx.show('b', true)
  await ctx.move({ n: new Vec2(20, bottomOf(ctx, 'a') + 8), a: new Vec2(0, 20) })
  await ctx.toggle('a', false)
  const line = 'q = 1\n    m\n'
  ctx.module.edit((edit) => {
    edit.syncToCode(ctx.module.source.text.replace('m\n', line))
    return Ok()
  })
  await ctx.settle()
  const typed = ctx.store.db.getIdentDefiningNode('q')!
  ctx.store.updateNodeRect(typed, new Rect(Vec2.Infinity, ROW))
  await ctx.settle()
  const saved = [...ctx.store.db.nodeIdToNode.values()].map((node) =>
    JSON.stringify(node.rootExpr.serializeMetadata()),
  )
  expect(saved.join()).toContain('"position"')
  expect(saved.join()).not.toMatch(/"home":true|"contacts"|"earlier"/)
  expect(ctx.store.isLayoutReady).toBe(true)
})
