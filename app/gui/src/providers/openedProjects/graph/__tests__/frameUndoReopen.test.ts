/**
 * @file Undo across a frame closed and opened again: a node dropped on the open frame, the frame
 * closed and reopened (which pushes the node), then every step undone with the app's undo manager.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    plain = 42
    plain
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  host: rangeOf(`prices.map item->
        gross = item * 2
        gross.round`),
  gross: rangeOf('item * 2'),
  round: rangeOf('gross.round'),
  plain: rangeOf('42'),
} satisfies Record<string, SourceRange>

// FIXME: an existing defect (develop fails the same way). Undoing the reopening releases the frame,
// and `useFrameRelayout` marks its host as "away" (`toLayOut`, meant for a host whose line is being
// edited); undoing the close then opens the frame again, and that mark lays it out as growth, off
// the undo stack (`local:derivedMetadata`), pushing `plain` and overwriting the position the drop
// wrote. The drop's undo step then changes nothing, and `Y.UndoManager.undo` skips it and undoes
// the opening instead. Marking only a host whose node is gone (not one whose frame was closed)
// makes this pass. Until then it is expected to fail (`test.fails`): fixed, it reports.
test.fails(
  'undo after a frame is closed and reopened brings a node dropped on it back to where it was before the drop',
  async () => {
    const ctx = setupFrameStore(
      CODE,
      spans,
      'host',
      { open: false, call: 1 },
      (mod, id) => {
        mod.get(id('host')).mutableNodeMetadata().set('position', { x: 0, y: 100 })
        mod.get(id('plain')).mutableNodeMetadata().set('position', { x: 400, y: 100 })
      },
      true,
    )
    const { store, nodeId, module } = ctx
    assert('doc' in module)
    for (const name of ['host', 'gross', 'round', 'plain'] as const)
      store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
    store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
    await nextTick()
    // The app's undo manager: the module's `nodes` map, the user's actions (`ModuleStore`).
    const undo = new NodesUndoManager(module.doc.getMap('nodes'))
    for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
    const step = async (action: () => void) => {
      action()
      await nextTick()
      undo.stopCapturing()
    }
    const host = nodeId('host')
    const plain = () => store.db.nodeIdToNode.get(nodeId('plain'))!.position
    const isOpen = () => store.openFrames.has(host)

    await step(() => store.setNodeFrame(host, { open: true, call: 1 }))
    expect(isOpen()).toBe(true)
    const before = plain()
    // Dropped on the frame's empty area: it overlaps the frame.
    const frame = store.openFrames.get(host)!.layout.rect
    const dropped = new Vec2(frame.left + 20, frame.top + 80)
    await step(() => store.setNodePositions([[nodeId('plain'), dropped]]))
    expect(plain()).toEqual(dropped)
    await step(() => store.setNodeFrame(host, { open: false, call: 1 }))
    // Reopened, the frame pushes the node out of its way.
    await step(() => store.setNodeFrame(host, { open: true, call: 1 }))
    expect(plain().y).toBeGreaterThan(dropped.y)

    const undoStep = async () => {
      undo.undo()
      await nextTick()
    }
    await undoStep()
    expect(isOpen()).toBe(false)
    expect(plain()).toEqual(dropped)
    await undoStep()
    expect(isOpen()).toBe(true)
    expect(plain()).toEqual(dropped)
    await undoStep()
    expect(isOpen()).toBe(true)
    expect(plain()).toEqual(before)
    await undoStep()
    expect(isOpen()).toBe(false)
  },
)
