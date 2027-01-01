/**
 * @file Every way the graph editor changes the layout, on the real graph store: each is one edit, and
 * so one undo step that takes back the change and the room that was made for it.
 */
import {
  setupFrameStore,
  withoutMark,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { collapseNodes } from '@/components/GraphEditor/collapseNodes'
import { createSelectionAlignmentHandlers } from '@/components/GraphEditor/selectionAlignment'
import { useGraphTidy } from '@/components/GraphEditor/tidy/useGraphTidy'
import { useNodeCreation } from '@/composables/nodeCreation'
import { createMcpNodes } from '@/mcp/nodeCreation'
import { assert } from '@/util/assert'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, onTestFinished, test } from 'vitest'
import { nextTick, ref } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    a = f 11
    b = f 22
    n = f 33
    m = f 44
    result = f x->
        y = f x 1
        z = f x 2
        z
    result
`
function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}
const spans = {
  a: rangeOf('f 11'),
  b: rangeOf('f 22'),
  n: rangeOf('f 33'),
  m: rangeOf('f 44'),
  host: rangeOf('f x->\n        y = f x 1\n        z = f x 2\n        z'),
  y: rangeOf('f x 1'),
  z: rangeOf('f x 2'),
}
type Name = keyof typeof spans
const PLACES = { a: [0, 0], b: [50, 70], n: [0, 140], m: [600, 0], host: [1500, 0] } as const
const SIZE = new Vec2(160, 32)

async function setup() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      for (const [name, [x, y]] of Object.entries(PLACES))
        mod
          .get(id(name as Name))
          .mutableNodeMetadata()
          .set('position', { x, y })
    },
    true,
  )
  onTestFinished(() => ctx.scope.stop())
  const { store, module, nodeId, mod, id } = ctx
  assert('doc' in module)
  for (const name of Object.keys(spans) as Name[]) store.nodeBareSizes.set(nodeId(name), SIZE)
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  await nextTick()
  const node = (name: Name) => store.db.nodeIdToNode.get(nodeId(name))!
  for (const name of Object.keys(PLACES) as Name[])
    store.nodeRects.set(nodeId(name), new Rect(node(name).position, SIZE))
  const undo = module.undoManager.manager
  /** Every transaction is a step of its own. */
  undo.captureTimeout = 0
  const picture = () =>
    [...store.db.nodeIdToNode.entries()]
      .map(([id, { position }]) => [id, position.x, position.y] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1))
  return {
    ...ctx,
    module,
    undo,
    node,
    picture,
    saved: (name: Name) => withoutMark(mod.tryGet(id(name))?.nodeMetadata.get('position')),
    show: (name: Name, visible = true) => store.setNodeVisualization(nodeId(name), { visible }),
  }
}
type Ctx = Awaited<ReturnType<typeof setup>>

const EDITS: Record<string, (ctx: Ctx) => unknown> = {
  align: ({ store, node }) =>
    createSelectionAlignmentHandlers(store).alignLeftNodes([node('a'), node('b'), node('n')]),
  spacing: ({ store, node }) =>
    createSelectionAlignmentHandlers(store).spaceVerticalNodesWide([node('a'), node('b')]),
  'tidy up': ({ store }) => useGraphTidy(store).tidy(),
  'a visualization': ({ show }) => show('b'),
  'the left handle': ({ store, nodeId }) =>
    store.setNodeVisualization(nodeId('a'), { width: 400 }, -100),
  'a frame closed': ({ store, nodeId }) =>
    store.setNodeFrame(nodeId('host'), { open: false, call: 1 }),
  'a deletion': ({ store, nodeId }) => store.deleteNodes([nodeId('a')]),
  'a collapse': (ctx) => collapse(ctx, 'a', 'm'),
  'a creation': ({ module, store }) =>
    useNodeCreation(
      module as never,
      store,
      ref(undefined) as never,
      undefined,
      () => {},
    ).createNodes([
      { placement: { type: 'fixed', position: new Vec2(20, 900) }, expression: 'f 1' },
    ]),
  'a creation by an agent': ({ module, store }) =>
    createMcpNodes(
      {
        editModule: (f) => module.edit(f as never) as never,
        methodAst: store.currentMethod.ast,
        addDetectedImports: () => {},
        generateName: (prefix, taken) => store.generateLocallyUniqueIdent(prefix, taken),
        editLayout: store.editLayout,
        nodeAreas: [],
        anchorArea: undefined,
        viewport: new Rect(new Vec2(0, 900), new Vec2(500, 500)),
      },
      [
        { binding: undefined, expression: 'f 1' },
        { binding: undefined, expression: 'f 2' },
      ] as never,
      [],
    ),
}

function collapse({ module, store, nodeId }: Ctx, ...names: Name[]) {
  const result = collapseNodes(
    {
      module: module as never,
      graphStore: store,
      placeCollapsedNode: () => new Vec2(300, 900),
      placeOutputNode: () => new Vec2(0, 500),
    },
    names.map(nodeId),
  )
  assert(result.ok)
  return result.value
}

test.each(Object.entries(EDITS))('%s is one undo step, room and all', async (_, edit) => {
  const ctx = await setup()
  const { undo, picture, show } = ctx
  show('a')
  await nextTick()
  const [before, steps] = [picture(), undo.undoStack.length]
  await edit(ctx)
  await nextTick()
  expect(undo.undoStack).toHaveLength(steps + 1)
  expect(picture()).not.toEqual(before)
  undo.undo()
  await nextTick()
  expect(picture()).toEqual(before)
})

test('collapsing one of two pushers lets the pushed node back as far as the other allows', async () => {
  const ctx = await setup()
  const { show, saved, node, store, mod } = ctx
  show('a')
  show('b')
  await nextTick()
  const pushedByBoth = node('n').position.y
  const { callNode } = collapse(ctx, 'a', 'm')
  await nextTick()
  // `b` is back at its own place, and `n` is clear of it.
  expect(saved('b')).toEqual({ x: 50, y: 70 })
  expect(node('b').position).toEqual(new Vec2(50, 70))
  expect(node('n').position.y).toBeLessThan(pushedByBoth)
  expect(node('n').position.y).toBeGreaterThanOrEqual(70 + 32 + 150)
  const call = mod.get(store.db.idFromExternal(callNode)!)
  expect(call.nodeMetadata.get('position')).toEqual({ x: 300, y: 900, home: true })
})

test('the left handle moves a node sideways only', async () => {
  const { store, nodeId, saved, show, node } = await setup()
  show('a')
  store.setNodeVisualization(nodeId('a'), { width: 400 }, -100)
  expect(saved('a')).toEqual({ x: -100, y: 0 })
  // A line of a frame that is drawn lower than its place keeps that place.
  const origin = store.openFrames.get(nodeId('host'))!.layout.contentOrigin
  store.setNodePositions([
    [nodeId('y'), origin.add(new Vec2(30, 20))],
    [nodeId('z'), origin.add(new Vec2(30, 80))],
  ])
  await nextTick()
  show('y')
  await nextTick()
  expect(node('z').position.y).toBeGreaterThan(origin.y + 80)
  store.setNodeVisualization(nodeId('z'), { width: 300 }, origin.x + 60)
  await nextTick()
  expect(saved('z')).toEqual({ x: 60, y: 80, inFrame: true })
})
