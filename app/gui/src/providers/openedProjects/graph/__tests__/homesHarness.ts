/** @file A graph whose saved positions are homes, with two hosts of frames, for tests. */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { OldMethod } from '$/providers/openedProjects/graph/__tests__/oldMethods'
import { nodeBox } from '$/providers/openedProjects/graph/nodeBox'
import { derivePushes } from '@/components/GraphEditor/nodePushes'
import { assert } from '@/util/assert'
import type { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import { nextTick } from 'vue'
import type { NodePositionMetadata } from 'ydoc-shared/ast'
import { SourceRange } from 'ydoc-shared/util/data/text'
import type * as Y from 'yjs'

const CODE = `main =
    prices = [12.5, 8, 20]
    a = prices.map item->
        item * 2
    c = prices.map item->
        item * 3
    b = prices.take 5
    n = prices.take 6
    m = prices.take 7
    m
`
function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}
const spans = {
  a: rangeOf('prices.map item->\n        item * 2'),
  aBody: rangeOf('item * 2'),
  c: rangeOf('prices.map item->\n        item * 3'),
  cBody: rangeOf('item * 3'),
  b: rangeOf('prices.take 5'),
  n: rangeOf('prices.take 6'),
  m: rangeOf('prices.take 7'),
}
/** `a` and `c` are hosts, with one line each in their functions. The others are plain nodes. */
export type HomesNode = Exclude<keyof typeof spans, 'aBody' | 'cBody'>
export const HOMES_NODES = ['a', 'b', 'c', 'n', 'm'] as const satisfies HomesNode[]
export type HomesHost = 'a' | 'c'
export const ROW = new Vec2(160, 32)

/** `null`: a node that is not placed yet. */
export type Positions = Partial<Record<HomesNode, NodePositionMetadata | null>>

function writeOld(old: OldMethod, nodeOf: (name: HomesNode) => Ast.MutableAst) {
  const idOf = (name: string) => nodeOf(name as HomesNode).externalId
  for (const name of HOMES_NODES) {
    const { displaced, ...fields } = old[name]
    const metadata = nodeOf(name).mutableNodeMetadata()
    for (const [key, value] of Object.entries(fields)) metadata.set(key as never, value as never)
    if (!displaced) continue
    const { home, at, by, under } = displaced
    metadata.set('displaced', {
      ...{ home, at, by: by.map((pusher) => ({ ...pusher, id: idOf(pusher.id) })) },
      ...(under ? { under: under.map(idOf) } : {}),
    })
  }
}
/** Where the nodes of a method were drawn when it was saved, as `picture()` has it. */
export const savedPictureOf = (old: OldMethod) =>
  Object.fromEntries(HOMES_NODES.map((name) => [name, Vec2.FromXY(old[name].position)]))

/** The nodes not in `positions` are far away. With `old`, the method is as an older version saved it. */
export function setupHomes(
  positions: Positions,
  {
    old,
    from,
    losesPositions,
    hasRun,
  }: { old?: OldMethod; from?: Y.Doc; losesPositions?: boolean; hasRun?: boolean } = {},
) {
  const placeOf = (name: HomesNode, index: number) =>
    name in positions ? positions[name] : { x: 5000 + 1000 * index, y: 0 }
  const ctx = setupFrameStore(
    CODE,
    spans,
    'a',
    undefined,
    (mod, id) => {
      for (const [i, name] of HOMES_NODES.entries())
        mod
          .get(id(name))
          .mutableNodeMetadata()
          .set('position', placeOf(name, i) ?? undefined)
      if (old) writeOld(old, (name) => mod.get(id(name)))
    },
    true,
    from,
    losesPositions,
    hasRun,
  )
  const { store, nodeId, module, mod } = ctx
  assert('doc' in module)
  const undo = module.undoManager.manager
  // As the app's (`module.ts`): a change with no origin is the user's too.
  undo.trackedOrigins.add(null)
  const bodySize = { a: ROW, c: ROW }
  /** What `b` measures while its arguments are in rows. */
  const rowsSize = { b: new Vec2(200, 120) }
  for (const name of ['b', 'n'] as const) store.nodeShowsArguments.add(nodeId(name))
  for (const name of HOMES_NODES) store.nodeBareSizes.set(nodeId(name), ROW)
  for (const host of ['a', 'c'] as const)
    store.setFrameInputPlace(nodeId(host), 0, { x: 40, width: 48 })

  /** Positions written outside the steps of the undo stack. */
  const strayWrites: unknown[] = []
  module.doc.on('afterTransaction', ({ origin, changed }: Y.Transaction) => {
    if (undo.trackedOrigins.has(origin) || origin === undo || origin === 'remote') return
    for (const keys of changed.values()) if (keys.has('position')) strayWrites.push(origin)
  })

  const node = (name: keyof typeof spans) => store.db.nodeIdToNode.get(nodeId(name))
  const ast = (name: keyof typeof spans) => mod.tryGet(store.db.idFromExternal(nodeId(name)))
  const metadata = (name: keyof typeof spans) => ast(name)?.nodeMetadata
  const isOpen = (host: HomesHost) => store.openFrames.has(nodeId(host))
  /** What `GraphNode` does: the lines of an open frame are drawn, and measured. */
  const measure = () => {
    for (const host of ['a', 'c'] as const) {
      const body = nodeId(`${host}Body`)
      if (isOpen(host)) store.nodeBareSizes.set(body, bodySize[host])
      else store.nodeBareSizes.delete(body)
    }
    // (It is only there to be measured while it is in the graph.)
    const [b, inRows] = [nodeId('b'), store.drawsInRows(nodeId('b'))]
    if (store.db.isNodeId(b) && (inRows || store.nodeMeasuredInRows.get(b))) {
      store.nodeMeasuredInRows.set(b, inRows)
      store.nodeBareSizes.set(b, inRows ? rowsSize.b : ROW)
    }
  }
  const settle = async (measured = true) => {
    await nextTick()
    if (measured) measure()
    await nextTick()
    await nextTick()
  }
  /** One step of the undo stack. */
  const step = async (action: () => unknown, measured = true) => {
    undo.stopCapturing()
    await action()
    await settle(measured)
    undo.stopCapturing()
  }
  const drawn = (name: keyof typeof spans) => node(name)!.position
  const picture = () => Object.fromEntries(HOMES_NODES.map((name) => [name, node(name)?.position]))
  /** All that is saved of the layout. */
  const saved = () =>
    Object.fromEntries(
      HOMES_NODES.map((name) => {
        const data = metadata(name)
        const [position, displaced, frame] = [
          data?.get('position'),
          data?.get('displaced'),
          data?.get('frame'),
        ]
        const [frameSize, vis] = [data?.get('frameSize'), data?.get('visualization')]
        return [
          name,
          JSON.stringify({
            ...{ position, displaced, open: frame?.open ?? false, frameSize, vis },
            rows: data?.get('argumentRows') === true,
          }),
        ]
      }),
    )
  /** The picture that follows from the homes and the sizes, worked out from the metadata. */
  const expectedPicture = () => {
    const nodes = HOMES_NODES.map((name) => {
      const { vis, frame } = node(name)!
      const position = metadata(name)!.get('position')!
      const extent = frame?.open ? store.frameExtent(nodeId(name)) : undefined
      const rows = store.drawsInRows(nodeId(name)) && name === 'b' ? rowsSize.b : undefined
      const height = rows ? 0 : (position.h ?? 0)
      const tall = height > ROW.y ? new Vec2(ROW.x, height) : undefined
      // (A host with an open frame has its height in the extent of the frame.)
      const box = nodeBox(Vec2.Zero, rows ?? (extent ? ROW : (tall ?? ROW)), vis, extent)
      return {
        id: nodeId(name) as string,
        home: { x: position.x, y: position.y },
        contacts: position.contacts,
        bare: ROW,
        size: { x: box.right, y: box.bottom },
        open: vis?.visible === true || extent != null || rows != null || tall != null,
      }
    })
    const { places } = derivePushes(nodes)
    return Object.fromEntries(
      HOMES_NODES.map((name) => [name, Vec2.FromXY(places.get(nodeId(name))!)]),
    )
  }
  /** Whether the open frame of `host` lies on the node. */
  const covers = (host: HomesHost, name: HomesNode) => {
    const layout = store.openFrames.get(nodeId(host))?.layout
    const at = node(name)?.position
    if (!layout || !at || host === name) return false
    const { rect } = layout
    return (
      at.x < rect.right - 1 &&
      rect.left < at.x + ROW.x - 1 &&
      at.y < rect.bottom - 1 &&
      rect.top < at.y + ROW.y - 1
    )
  }
  return {
    ...ctx,
    module,
    undo,
    bodySize,
    rowsSize,
    strayWrites,
    node,
    metadata,
    isOpen,
    settle,
    step,
    drawn,
    picture,
    saved,
    expectedPicture,
    covers,
    measure,
    toggle: (host: HomesHost, open: boolean, measured = true) =>
      step(() => store.setNodeFrame(nodeId(host), { open, call: 1 }), measured),
    show: (name: HomesNode, visible: boolean, height = 200) =>
      step(() => store.setNodeVisualization(nodeId(name), { visible, height })),
    rows: (open: boolean, measured = true) =>
      step(() => store.setArgumentRows([nodeId('b')], open), measured),
    move: (moves: Partial<Record<HomesNode, Vec2>>) =>
      step(() =>
        store.setNodePositions(
          Object.entries(moves).map(([name, to]) => [nodeId(name as HomesNode), to] as const),
        ),
      ),
    undoStep: async (measured = true) => {
      undo.undo()
      await settle(measured)
    },
    redoStep: async (measured = true) => {
      undo.redo()
      await settle(measured)
    },
    /** Another client writes. */
    remotely: async (name: HomesNode, write: (metadata: Ast.MutableNodeMetadata) => void) => {
      module.doc.transact(() => write(ast(name)!.mutableNodeMetadata()), 'remote')
      await settle()
    },
  }
}
export type HomesCtx = ReturnType<typeof setupHomes>
