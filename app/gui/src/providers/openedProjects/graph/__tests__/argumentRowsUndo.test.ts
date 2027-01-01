/**
 * @file A node with its arguments in rows makes room for itself, and undo and redo go through its
 * opening and closing: every step brings back the rows and the positions together. Growth that comes
 * later is off the undo stack, as a function frame's is.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { savedOpen } from '$/providers/openedProjects/graph/argumentRows'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import type { Identifier } from '@/util/qualifiedName'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const CODE = `main =
    prices = [12.5, 8, 20]
    joined = prices.join (prices.take 3) 'left'
    result = prices.map item->
        gross = item.scale 2
        gross.round 1
    below = prices.take 5
    right = prices.take 6
    plain = 42
    plain
`
function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}
const spans = {
  joined: rangeOf("prices.join (prices.take 3) 'left'"),
  nested: rangeOf('prices.take 3'),
  host: rangeOf(`prices.map item->
        gross = item.scale 2
        gross.round 1`),
  gross: rangeOf('item.scale 2'),
  round: rangeOf('gross.round 1'),
  below: rangeOf('prices.take 5'),
  right: rangeOf('prices.take 6'),
  plain: rangeOf('42'),
} satisfies Record<string, SourceRange>
type Name = keyof typeof spans

const LINE = new Vec2(300, 32)
const OPEN = new Vec2(200, 120)
const GROWN = new Vec2(200, 176)

/** `joined` with a node below and one on its right; `result` far away, its frame open. */
async function setup() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      const place = (name: Name, x: number, y: number) =>
        mod.get(id(name)).mutableNodeMetadata().set('position', { x, y })
      place('joined', 0, 100)
      place('below', 0, 160)
      place('right', 400, 100)
      place('plain', 0, 2000)
      place('host', 1500, 100)
    },
    true,
  )
  const { store, nodeId, module, mod, id } = ctx
  assert('doc' in module)
  const undo = module.undoManager.manager
  /** What `joined` measures while it is in rows, its nested call on one line. */
  let openSize = OPEN
  /** Whether the rows are drawn: only a call that shows an argument has any. */
  const drawnInRows = (name: Name) =>
    store.isInRows(nodeId(name)) && store.nodeShowsArguments.get(nodeId(name))
  const nestedOpen = () => savedOpen(mod.get(id('nested'))) === true
  const rowsSize = () => (nestedOpen() ? openSize.add(new Vec2(0, 56)) : openSize)
  const joined = nodeId('joined')
  const measure = (name: Name, size: Vec2) => {
    // What `GraphNode` reports: the size, and how the node was drawn when it was measured.
    store.nodeMeasuredInRows.set(nodeId(name), drawnInRows(name))
    store.nodeBareSizes.set(nodeId(name), size)
  }
  /** Draw and measure what has changed. */
  const settle = async () => {
    await nextTick()
    measure('joined', drawnInRows('joined') ? rowsSize() : LINE)
    measure('gross', store.isInRows(nodeId('gross')) ? new Vec2(160, 88) : new Vec2(160, 32))
    await nextTick()
    await nextTick()
    // Shrinking is laid out after a pause.
    await vi.advanceTimersByTimeAsync(700)
  }
  for (const name of Object.keys(spans) as Name[]) measure(name, new Vec2(160, 32))
  for (const name of ['joined', 'gross', 'round', 'below', 'right'] as const)
    store.nodeShowsArguments.set(nodeId(name), true)
  store.setFrameInputPlace(nodeId('host'), 0, { x: 40, width: 48 })
  await settle()

  const step = async (action: () => void) => {
    undo.stopCapturing()
    action()
    await settle()
  }
  const toggle = (open: boolean, name: Name = 'joined') =>
    step(() => store.setArgumentRows([nodeId(name)], open))
  const grow = async (size: Vec2) => {
    openSize = size
    await settle()
  }
  const undoStep = async () => {
    undo.undo()
    await settle()
  }
  const redoStep = async () => {
    undo.redo()
    await settle()
  }
  const position = (name: Name) => store.db.nodeIdToNode.get(nodeId(name))!.position
  const move = (name: Name, to: Vec2) => step(() => store.setNodePositions([[nodeId(name), to]]))
  /** Everything there is to undo. */
  const state = () => ({
    open: store.isInRows(joined),
    nested: nestedOpen(),
    below: position('below'),
    right: position('right'),
    plain: position('plain'),
  })
  /** Whether `joined` as it is drawn is clear of the nodes around it. */
  const clear = () => {
    const size = store.isInRows(joined) ? rowsSize() : LINE
    const { x, y } = position('joined')
    return (['below', 'right', 'plain'] as const).every((name) => {
      const at = position(name)
      return at.y >= y + size.y || at.x >= x + size.x || at.x + 160 <= x || at.y + 32 <= y
    })
  }
  return {
    ...ctx,
    undo,
    joined,
    step,
    toggle,
    grow,
    undoStep,
    redoStep,
    position,
    move,
    state,
    clear,
  }
}

/** Undo every step made since `states[0]`, then redo them all, comparing after each. */
async function throughTheSteps(
  { undoStep, redoStep, state, undo }: Awaited<ReturnType<typeof setup>>,
  states: unknown[],
) {
  expect(undo.undoStack).toHaveLength(states.length - 1)
  for (const before of states.slice(0, -1).reverse()) {
    await undoStep()
    expect(state()).toEqual(before)
  }
  expect(undo.undoStack).toHaveLength(0)
  for (const after of states.slice(1)) {
    await redoStep()
    expect(state()).toEqual(after)
  }
}

test('opening pushes the node below, closing lets it back, and undo and redo go through both', async () => {
  const ctx = await setup()
  const { toggle, state, clear, position } = ctx
  const states = [state()]
  await toggle(true)
  states.push(state())
  expect(position('below').y).toBeGreaterThan(160)
  expect(position('right')).toEqual(new Vec2(400, 100))
  expect(position('joined')).toEqual(new Vec2(0, 100))
  expect(clear()).toBe(true)
  await toggle(false)
  states.push(state())
  expect(state()).toEqual(states[0])
  await throughTheSteps(ctx, states)
})

test('a node moved into place, the node above opened, closed and opened: four undos bring all back', async () => {
  const ctx = await setup()
  const { toggle, state, move, clear } = ctx
  const states = [state()]
  const step = async (action: Promise<void>) => {
    await action
    states.push(state())
  }
  await step(move('plain', new Vec2(20, 150)))
  await step(toggle(true))
  expect(clear()).toBe(true)
  await step(toggle(false))
  await step(toggle(true))
  await throughTheSteps(ctx, states)
})

test.each([1, 2, 3])(
  'opened, then grown by itself: undone and redone %i times, the nodes around it are clear of it',
  async (times) => {
    const { toggle, grow, undoStep, redoStep, state, clear, undo } = await setup()
    const closed = state()
    await toggle(true)
    await grow(GROWN)
    expect(clear()).toBe(true)
    const grown = state()
    // The growth is no step of its own.
    expect(undo.undoStack).toHaveLength(1)
    for (let i = 0; i < times; i++) {
      await undoStep()
      expect(state()).toEqual(closed)
      await redoStep()
      expect(state()).toEqual(grown)
      expect(clear()).toBe(true)
    }
  },
)

test('growth after another step: redone, the node still makes room', async () => {
  const { toggle, grow, undoStep, redoStep, state, move, clear } = await setup()
  const closed = state()
  await toggle(true)
  await move('plain', new Vec2(3000, 500))
  await grow(GROWN)
  expect(clear()).toBe(true)
  await undoStep()
  await undoStep()
  expect(state()).toEqual(closed)
  await redoStep()
  expect(state().open).toBe(true)
  expect(clear()).toBe(true)
})

test('an undo or redo that finds everything in place writes nothing', async () => {
  const { toggle, undoStep, redoStep, module, mod } = await setup()
  await toggle(true)
  const derived: unknown[] = []
  assert('doc' in module)
  module.doc.on(
    'afterTransaction',
    ({ origin, changed }: { origin: unknown; changed: Map<unknown, unknown> }) => {
      if (origin === 'local:derivedMetadata' && changed.size > 0) derived.push(origin)
    },
  )
  await undoStep()
  await redoStep()
  await undoStep()
  expect(derived).toEqual([])
  expect(mod.root()).toBeDefined()
})

describe('what the user changes inside an open node', () => {
  test('a nested call opened and closed pushes in its own step', async () => {
    const ctx = await setup()
    const { store, joined, id, step, toggle, state, clear } = ctx
    const states = [state()]
    await toggle(true)
    states.push(state())
    const setNested = (open: boolean) => step(() => store.setCallRows(joined, id('nested'), open))
    await setNested(true)
    states.push(state())
    expect(clear()).toBe(true)
    expect(states[2]).not.toEqual(states[1])
    await setNested(false)
    states.push(state())
    expect(state()).toEqual(states[1])
    await throughTheSteps(ctx, states)
  })

  test('an argument added makes room, and lets it go when it is undone', async () => {
    const { module, store, joined, step, toggle, grow, undoStep, state, clear, undo } =
      await setup()
    await toggle(true)
    const opened = state()
    await step(() => {
      void grow(GROWN)
      module.edit((edit: Ast.MutableModule) => {
        edit
          .getVersion(store.db.nodeIdToNode.get(joined)!.rootExpr)
          .updateValue((call) =>
            Ast.App.new(edit, call, 'on' as Identifier, Ast.parseExpression('1', edit)!),
          )
        return { ok: true, value: undefined }
      })
    })
    expect(clear()).toBe(true)
    expect(state()).not.toEqual(opened)
    expect(undo.undoStack).toHaveLength(2)
    void grow(OPEN)
    await undoStep()
    // Smaller by itself, it lets the nodes back after a pause.
    await vi.advanceTimersByTimeAsync(1000)
    expect(state()).toEqual(opened)
    await undoStep()
    expect(state().open).toBe(false)
  })
})

/** A repeatable sequence of numbers from 0 to 1 (mulberry32). */
function randomFrom(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test(
  'whatever is opened, closed and moved, each undo and redo goes exactly one step (100 random runs)',
  { timeout: 60_000 },
  async () => {
    for (let seed = 1; seed <= 100; seed++) {
      const random = randomFrom(seed)
      const ctx = await setup()
      const { store, joined, id, state, step, toggle, move, undoStep, redoStep, undo } = ctx
      const states = [state()]
      let at = 0
      const log: string[] = []
      for (let i = 0; i < 14; i++) {
        const action = Math.floor(random() * 6)
        if (action === 0 && at > 0) {
          log.push('undo')
          await undoStep()
          at--
        } else if (action === 1 && at < states.length - 1) {
          log.push('redo')
          await redoStep()
          at++
        } else {
          if (action <= 3) {
            log.push('toggle')
            await toggle(!store.isInRows(joined))
          } else if (action === 4 && store.isInRows(joined)) {
            log.push('toggle nested')
            await step(() => store.setCallRows(joined, id('nested'), !state().nested))
          } else {
            const name = (['below', 'right', 'plain'] as const)[Math.floor(random() * 3)]!
            const to = new Vec2(Math.floor(random() * 500), Math.floor(random() * 500))
            log.push(`${name} to ${to.x} ${to.y}`)
            await move(name, to)
          }
          states.length = ++at
          states.push(state())
        }
        expect(state(), `seed ${seed}: ${log.join(', ')}`).toEqual(states[at])
        expect(undo.undoStack.length, `seed ${seed}: ${log.join(', ')}`).toBe(at)
      }
      ctx.scope.stop()
    }
  },
)

test('an open node that is no call any more lets its neighbours back; undone, they are pushed again', async () => {
  const { store, joined, module, step, toggle, undoStep, redoStep, state, clear } = await setup()
  const closed = state()
  await toggle(true)
  const opened = state()
  const setCall = (isCall: boolean) =>
    isCall ? store.nodeShowsArguments.add(joined) : store.nodeShowsArguments.delete(joined)
  await step(() => {
    setCall(false)
    module.edit((edit: Ast.MutableModule) => {
      edit
        .getVersion(store.db.nodeIdToNode.get(joined)!.rootExpr)
        .updateValue(() => Ast.parseExpression('42', edit)!)
      return { ok: true, value: undefined }
    })
  })
  // The choice is kept, for when it is a call again.
  expect(state()).toMatchObject({ below: closed.below, right: closed.right, open: true })
  setCall(true)
  await undoStep()
  expect(state()).toEqual(opened)
  expect(clear()).toBe(true)
  setCall(false)
  await redoStep()
  expect(state().below).toEqual(closed.below)
  setCall(true)
  await undoStep()
  expect(state()).toEqual(opened)
})

test('an open node deleted in the code, and back by undo, makes room again', async () => {
  const { store, joined, module, step, toggle, undoStep, state, clear, position } = await setup()
  const closed = state()
  await toggle(true)
  const opened = state()
  const line = store.db.nodeIdToNode.get(joined)!.outerAst.id
  await step(() => {
    module.edit((edit: Ast.MutableModule) => {
      const root = edit.root()
      let body: Ast.MutableBodyBlock | undefined
      Ast.visitRecursive(root!, (ast) => {
        if (body == null && ast instanceof Ast.MutableBodyBlock && ast.id !== root!.id) body = ast
      })
      body!.updateLines((lines) => lines.filter((l) => l.statement?.node.id !== line))
      return { ok: true, value: undefined }
    })
  })
  expect(position('below')).toEqual(closed.below)
  await undoStep()
  store.nodeShowsArguments.add(joined)
  await vi.advanceTimersByTimeAsync(1000)
  await step(() => {})
  expect(state()).toEqual(opened)
  expect(clear()).toBe(true)
})

test('a node opened by another client moves nothing here', async () => {
  const { store, joined, module, mod, state, step } = await setup()
  const before = state()
  await step(() => {
    module.batchEdits(() => {
      mod.get(store.db.idFromExternal(joined)!).mutableNodeMetadata().set('argumentRows', true)
    }, 'remote')
  })
  expect(state()).toEqual({ ...before, open: true })
})

test('a visualization shown on an open node makes room below the rows', async () => {
  const { store, joined, step, toggle, position, undoStep, state } = await setup()
  await toggle(true)
  const opened = state()
  await step(() => store.setNodeVisualization(joined, { visible: true, width: 200, height: 100 }))
  // 100 (the node) + 120 (its rows) + 100 (the visualization).
  expect(position('below').y).toBeGreaterThanOrEqual(320)
  await undoStep()
  expect(state()).toEqual(opened)
})

describe('in a function frame', () => {
  test('a line opened grows its frame, which makes room; undone, all is back', async () => {
    const { store, nodeId, toggle, undoStep, redoStep, move, position, undo } = await setup()
    const host = nodeId('host')
    const frameBottom = () => store.openFrames.get(host)!.layout.rect.bottom
    const all = () => ({
      gross: store.isInRows(nodeId('gross')),
      round: position('round'),
      bottom: frameBottom(),
      plain: position('plain'),
    })
    await move('plain', new Vec2(1500, frameBottom() + 10))
    const closed = all()
    const steps = undo.undoStack.length
    await toggle(true, 'gross')
    const opened = all()
    expect(opened.bottom).toBe(closed.bottom + 56)
    expect(opened.round.y).toBe(closed.round.y + 56)
    expect(opened.plain.y).toBeGreaterThanOrEqual(opened.bottom)
    expect(undo.undoStack).toHaveLength(steps + 1)
    for (let i = 0; i < 2; i++) {
      await undoStep()
      expect(all()).toEqual(closed)
      await redoStep()
      expect(all()).toEqual(opened)
    }
  })

  test('a frame opened on a node in rows, and closed again, makes room for what is drawn', async () => {
    const { store, nodeId, step, toggle, measure } = await (async () => {
      const ctx = await setup()
      const { store, nodeId } = ctx
      const measure = async (size: Vec2) => {
        store.nodeMeasuredInRows.set(nodeId('host'), store.isInRows(nodeId('host')))
        store.nodeBareSizes.set(nodeId('host'), size)
        await nextTick()
        await nextTick()
      }
      return { ...ctx, measure }
    })()
    const host: NodeId = nodeId('host')
    store.nodeShowsArguments.set(host, true)
    await step(() => store.setNodeFrame(host, { open: false, call: 1 }))
    await toggle(true, 'host')
    await measure(new Vec2(200, 60))
    const extent = () => store.openFrames.get(host)!.layout.rect.height
    await step(() => store.setNodeFrame(host, { open: true, call: 1 }))
    expect(store.isInRows(host)).toBe(false)
    // The frame hangs from one line, before the node is drawn so as after.
    const height = extent()
    await measure(new Vec2(300, 32))
    expect(extent()).toBe(height)
    await step(() => store.setNodeFrame(host, { open: false, call: 1 }))
    expect(store.isInRows(host)).toBe(true)
  })
})
