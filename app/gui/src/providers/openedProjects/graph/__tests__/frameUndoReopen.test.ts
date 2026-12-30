/**
 * @file Undo across a frame closed and opened again: a node dropped on the open frame, the frame
 * closed and reopened (which pushes the node), then every step undone with the app's undo manager.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { FRAME_SHRINK_SETTLE_MS } from '$/providers/openedProjects/graph/frameRelayout'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { describe, expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        gross = item * 2
        gross.round
    plain = 42
    below = 43
    right = 44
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
  below: rangeOf('43'),
  right: rangeOf('44'),
} satisfies Record<string, SourceRange>

const BODY = ['gross', 'round'] as const
const VIS = { identifier: null, visible: true, fullscreen: false, width: null, height: 200 }

/**
 * The body of the frame as measured: an opening is laid out before that, with estimates (160 x 32,
 * no visualization).
 */
const BODIES = {
  'as estimated': { size: new Vec2(160, 32), vis: false },
  'a tall widget': { size: new Vec2(160, 200), vis: false },
  'a wide widget': { size: new Vec2(520, 32), vis: false },
  'a visualization': { size: new Vec2(160, 32), vis: true },
}

function setup({ size, vis }: { size: Vec2; vis: boolean }) {
  let bodySize = size
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: false, call: 1 },
    (mod, id) => {
      const place = (name: keyof typeof spans, x: number, y: number) =>
        mod.get(id(name)).mutableNodeMetadata().set('position', { x, y })
      place('host', 0, 100)
      place('below', 0, 300)
      place('right', 400, 100)
      place('plain', 1500, 100)
      if (vis) mod.get(id('gross')).mutableNodeMetadata().set('visualization', VIS)
    },
    true,
  )
  const { store, nodeId, module } = ctx
  assert('manager' in module)
  const undo = module.manager
  const NODES = ['host', 'below', 'right', 'plain'] as const
  for (const name of NODES) store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  const host = nodeId('host')
  const isOpen = () => store.openFrames.has(host)
  /** Let the frame be laid out, and its body be measured (anew, if it was closed). */
  const settle = async () => {
    await nextTick()
    for (const name of BODY)
      if (isOpen()) store.nodeBareSizes.set(nodeId(name), bodySize)
      else store.nodeBareSizes.delete(nodeId(name))
    await nextTick()
    await nextTick()
  }
  const step = async (action: () => void) => {
    undo.stopCapturing()
    action()
    await settle()
    undo.stopCapturing()
  }
  const toggle = (open: boolean) => step(() => store.setNodeFrame(host, { open, call: 1 }))
  const undoStep = async () => {
    undo.undo()
    await settle()
  }
  const redoStep = async () => {
    undo.redo()
    await settle()
  }
  const position = (name: keyof typeof spans) => store.db.nodeIdToNode.get(nodeId(name))!.position
  /** The body is measured anew, then a frame that shrank is laid out. */
  const measureBody = async (size: Vec2) => {
    bodySize = size
    await settle()
    await new Promise((resolve) => setTimeout(resolve, FRAME_SHRINK_SETTLE_MS + 100))
    await settle()
  }
  /** Everything there is to undo: the frame, and where the nodes are. */
  const state = () => ({
    open: isOpen(),
    below: position('below'),
    right: position('right'),
    plain: position('plain'),
  })
  const move = (name: keyof typeof spans, to: Vec2) =>
    step(() => store.setNodePositions([[nodeId(name), to]]))
  /** Whether the open frame is clear of the node. */
  const clear = (name: 'below' | 'right') => {
    const { rect } = store.openFrames.get(host)!.layout
    return position(name).y >= rect.bottom || position(name).x >= rect.right
  }
  return {
    ...ctx,
    undo,
    measureBody,
    host,
    step,
    toggle,
    undoStep,
    redoStep,
    state,
    move,
    position,
    clear,
    settle,
  }
}

describe.each(Object.entries(BODIES))('a frame whose body is %s', (_, body) => {
  test('opened, undone and redone, pushes the nodes around it as before', async () => {
    const { toggle, undoStep, redoStep, state, clear } = setup(body)
    const closed = state()
    await toggle(true)
    const opened = state()
    expect(clear('below')).toBe(true)
    expect(clear('right')).toBe(true)
    for (let i = 0; i < 2; i++) {
      await undoStep()
      expect(state()).toEqual(closed)
      await redoStep()
      expect(state()).toEqual(opened)
    }
  })

  test('undo and redo go through a drop on it, its closing and its reopening', async () => {
    const { toggle, undoStep, redoStep, state, move, store, host, position } = setup(body)
    const states = [state()]
    await toggle(true)
    states.push(state())
    // Dropped on the frame's empty area: it overlaps the frame.
    const { rect } = store.openFrames.get(host)!.layout
    const dropped = new Vec2(rect.left + 20, rect.top + 80)
    await move('plain', dropped)
    states.push(state())
    expect(position('plain')).toEqual(dropped)
    await toggle(false)
    states.push(state())
    // Reopened, the frame pushes the node out of its way.
    await toggle(true)
    states.push(state())
    expect(position('plain').y).toBeGreaterThan(dropped.y)
    for (const before of states.slice(0, -1).reverse()) {
      await undoStep()
      expect(state()).toEqual(before)
    }
    for (const after of states.slice(1)) {
      await redoStep()
      expect(state()).toEqual(after)
    }
  })

  test('undoing the removal of its host leaves a node dropped on it where it was', async () => {
    const { toggle, undoStep, state, move, store, host, step } = setup(body)
    await toggle(true)
    const opened = state()
    const { rect } = store.openFrames.get(host)!.layout
    await move('plain', new Vec2(rect.left + 20, rect.top + 80))
    const dropped = state()
    await step(() => store.deleteNodes([host]))
    expect(state().open).toBe(false)
    await undoStep()
    expect(state()).toEqual(dropped)
    await undoStep()
    expect(state()).toEqual(opened)
  })
})

test('growth after another step is not in the opening: redone, the frame still pushes', async () => {
  const { toggle, undoStep, redoStep, state, move, store, nodeId, position, clear } = setup(
    BODIES['as estimated'],
  )
  const closed = state()
  await toggle(true)
  await move('plain', new Vec2(1500, 500))
  store.nodeBareSizes.set(nodeId('gross'), new Vec2(160, 400))
  await nextTick()
  expect(clear('below')).toBe(true)
  expect(position('below').y).toBeGreaterThan(400)
  await undoStep()
  await undoStep()
  expect(state()).toEqual(closed)
  await redoStep()
  expect(clear('below')).toBe(true)
})

describe('a frame whose function is half-typed in the code editor', () => {
  /** The frame open with nothing to push, then its parameter deleted (`-> body`): no frame. */
  async function halfTyped() {
    const ctx = setup(BODIES['a tall widget'])
    const { toggle, move, module, host, store, settle, step } = ctx
    await move('below', new Vec2(3000, 300))
    await move('right', new Vec2(3000, 100))
    await toggle(true)
    const type = async (from: string, to: string) => {
      assert('source' in module)
      const code = module.source.text.replace(from, to)
      expect(code).not.toBe(module.source.text)
      await step(() => {
        module.edit((edit) => {
          edit.syncToCode(code)
          return { ok: true }
        })
      })
    }
    await type('prices.map item->', 'prices.map ->')
    expect(store.db.nodeIdToNode.get(host)?.frame?.open).toBe(true)
    expect(store.openFrames.has(host)).toBe(false)
    const retype = () => type('prices.map ->', 'prices.map item->')
    /** Another client opens or closes the frame. */
    const setOpenElsewhere = async (open: boolean) => {
      const id = store.db.idFromExternal(host)
      module.batchEdits(() => {
        const metadata = module.mutableNodeMetadata(id)
        metadata?.set('frame', { open })
        metadata?.set('frameLaidOut', { by: 'another client' })
      }, 'remote')
      await settle()
    }
    return { ...ctx, retype, setOpenElsewhere }
  }

  test('pushes what was put in its place meanwhile, once it is back', async () => {
    const { move, retype, clear, store, host } = await halfTyped()
    await move('below', new Vec2(0, 200))
    await retype()
    expect(store.openFrames.has(host)).toBe(true)
    expect(clear('below')).toBe(true)
  })

  test('is not laid out here when it was closed meanwhile, then opened elsewhere', async () => {
    const { move, retype, setOpenElsewhere, position, store, host } = await halfTyped()
    await move('below', new Vec2(0, 200))
    await setOpenElsewhere(false)
    await retype()
    await setOpenElsewhere(true)
    expect(store.openFrames.has(host)).toBe(true)
    expect(position('below')).toEqual(new Vec2(0, 200))
  })
})

describe('the size the restored positions were made for', () => {
  const TALL = new Vec2(160, 400)

  test.each([true, false])(
    'opened, resized, undone and redone at once, stays clear of the node below (measured: %s)',
    async (measured) => {
      const ctx = setup(BODIES['as estimated'])
      const { toggle, move, store, host, undo, clear, state, step, settle, nodeId } = ctx
      // Clear of the frame as opened, and reached once it is resized.
      await move('below', new Vec2(0, 420))
      await toggle(true)
      const opened = state()
      const { width, height } = store.openFrames.get(host)!.layout.rect
      await step(() => store.setNodeFrameSize(host, { width, height: height + 300 }))
      const resized = state()
      expect(resized.below.y).toBeGreaterThan(opened.below.y)
      undo.undo()
      await settle()
      undo.undo()
      await settle()
      const redo = async () => {
        undo.redo()
        await nextTick()
        if (measured) await settle()
        else for (const name of BODY) store.nodeBareSizes.delete(nodeId(name))
      }
      await redo()
      await redo()
      await settle()
      expect(state()).toEqual(resized)
      expect(clear('below')).toBe(true)
    },
  )

  test('a line dragged right after the redo of the opening changes nothing around the frame', async () => {
    const ctx = setup(BODIES['as estimated'])
    const { toggle, move, store, host, undo, clear, step, settle, nodeId } = ctx
    await move('below', new Vec2(0, 420))
    await toggle(true)
    const { width, height } = store.openFrames.get(host)!.layout.rect
    await step(() => store.setNodeFrameSize(host, { width, height: height + 300 }))
    undo.undo()
    await settle()
    undo.undo()
    await settle()
    undo.redo()
    await settle()
    const line = store.db.nodeIdToNode.get(nodeId('round'))!.position
    await step(() => store.setNodePositions([[nodeId('round'), line.add(new Vec2(0, 200))]]))
    expect(clear('below')).toBe(true)
  })

  test('a reopening undone before its body is measured, then redone, pushes for the measured body', async () => {
    const { toggle, store, host, undo, clear, state, settle, nodeId } = setup({
      size: TALL,
      vis: false,
    })
    await toggle(true)
    const opened = state()
    await toggle(false)
    undo.stopCapturing()
    store.setNodeFrame(host, { open: true, call: 1 })
    await nextTick()
    undo.undo()
    await nextTick()
    for (const name of BODY) store.nodeBareSizes.delete(nodeId(name))
    undo.redo()
    await settle()
    expect(clear('below')).toBe(true)
    expect(state()).toEqual(opened)
  })

  test('a frame that was taller once makes room when it grows after its closing is undone', async () => {
    const { toggle, store, clear, nodeId, undoStep, move, measureBody } = setup(
      BODIES['as estimated'],
    )
    await toggle(true)
    await measureBody(new Vec2(160, 400))
    await measureBody(new Vec2(160, 32))
    await move('below', new Vec2(0, store.openFrames.get(nodeId('host'))!.layout.rect.bottom + 40))
    await toggle(false)
    await undoStep()
    expect(clear('below')).toBe(true)
    // To a size between the two.
    await measureBody(new Vec2(160, 200))
    expect(clear('below')).toBe(true)
  })
})

test('a step that opened a frame ends when another client closes and reopens the frame', async () => {
  const ctx = setup(BODIES['a tall widget'])
  const { store, host, module, undo, nodeId, position, settle } = ctx
  undo.stopCapturing()
  store.setNodeFrame(host, { open: true, call: 1 })
  const opened = position('below')
  // Before the body is measured here, another client closes the frame and opens it.
  for (const open of [false, true])
    module.batchEdits(() => {
      const metadata = module.mutableNodeMetadata(store.db.idFromExternal(host))
      metadata?.set('frame', { open })
      metadata?.set('frameLaidOut', { by: 'another client' })
    }, 'remote')
  // It makes room for the frame it opened: nothing is laid out here for this client's opening.
  await settle()
  expect(position('below')).toEqual(opened)
  const push = { x: 0, y: 796 }
  module.batchEdits(() => {
    const below = module.mutableNodeMetadata(store.db.idFromExternal(nodeId('below')))
    below?.set('position', push)
  }, 'remote')
  await settle()
  undo.undo()
  await settle()
  expect(store.openFrames.has(host)).toBe(true)
  expect(position('below').y).toBe(push.y)
})
