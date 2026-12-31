/**
 * @file Every sequence of up to four things a user does around an open frame, in four layouts, on the
 * real store with the app's undo manager; then all of it undone, and redone. The unit suite has those of
 * up to two. `EXHAUSTIVE=1` runs all 11,424, two layouts a time (`-t "a column|two columns"`, then
 * `-t "beside a node|two hosts"`): the test harness keeps 0.7 MB for each store, whatever the store.
 */
import {
  HOMES_NODES,
  setupHomes,
  type HomesCtx,
  type Positions,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const LAYOUTS: Record<string, { positions: Positions; twoHosts?: boolean }> = {
  'a column': { positions: { a: { x: 0, y: 0 }, b: { x: 0, y: 70 }, n: { x: 0, y: 140 } } },
  'two columns': { positions: { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, n: { x: 200, y: 50 } } },
  'beside a node': { positions: { a: { x: 0, y: 0 }, n: { x: 200, y: 0 }, b: { x: 0, y: 300 } } },
  'two hosts': {
    positions: { a: { x: 0, y: 0 }, c: { x: 0, y: 100 }, b: { x: 0, y: 500 }, n: { x: 0, y: 600 } },
    twoHosts: true,
  },
}

interface Action {
  needsOpen?: boolean
  toggles?: boolean
  /** The next action comes before the body is measured. */
  unmeasured?: boolean
  run(ctx: HomesCtx, measured: boolean): Promise<void>
}
const toggle = (ctx: HomesCtx, measured: boolean) => ctx.toggle('a', !ctx.isOpen('a'), measured)
const ACTIONS: Record<string, Action> = {
  toggle: { toggles: true, run: toggle },
  'toggle, unmeasured': { toggles: true, unmeasured: true, run: toggle },
  show: { run: (ctx) => ctx.show('b', ctx.node('b')!.vis?.visible !== true) },
  nudge: { run: (ctx) => ctx.move({ n: ctx.drawn('n').add(new Vec2(12, 20)) }) },
  drop: {
    needsOpen: true,
    run: (ctx) => {
      const { rect } = ctx.store.openFrames.get(ctx.nodeId('a'))!.layout
      return ctx.move({ n: new Vec2(rect.left + 20, rect.top + 80) })
    },
  },
  'move host': { run: (ctx) => ctx.move({ a: ctx.drawn('a').add(new Vec2(0, 40)) }) },
  resize: {
    needsOpen: true,
    run: ({ store, nodeId, step }) =>
      step(() => {
        const { width, height } = store.openFrames.get(nodeId('a'))!.layout.rect
        store.setFrameDraftSize(nodeId('a'), { width: width + 80, height: height + 60 })
        store.setNodeFrameSize(nodeId('a'), { width: width + 150, height: height + 100 })
      }),
  },
  grow: {
    needsOpen: true,
    run: async (ctx) => {
      ctx.bodySize.a = ctx.bodySize.a.add(new Vec2(0, 150))
      await ctx.settle()
    },
  },
  'cancelled drag': {
    run: async ({ store, nodeId, drawn, settle }) => {
      const id = nodeId('n')
      const to = drawn('n').add(new Vec2(300, 200))
      store.startNodesDrag([id])
      store.dragNodePositions([[id, to]])
      await settle()
      store.endNodesDrag([])
      await settle()
    },
  },
}

/** The sequences of `length` actions: some need the frame open. */
function* sequences(length: number, open = false): Generator<string[]> {
  if (length === 0) return yield []
  for (const [name, { needsOpen, toggles }] of Object.entries(ACTIONS)) {
    if (needsOpen && !open) continue
    for (const rest of sequences(length - 1, toggles ? !open : open)) yield [name, ...rest]
  }
}

const waitOut = async (ctx: HomesCtx) => {
  await vi.advanceTimersByTimeAsync(501)
  await ctx.settle()
  await vi.advanceTimersByTimeAsync(1000)
}

async function run(layout: string, names: string[]) {
  const { positions, twoHosts } = LAYOUTS[layout]!
  const ctx = setupHomes(positions)
  const { undo, picture, saved, expectedPicture, covers } = ctx
  await ctx.settle()
  if (twoHosts) await ctx.toggle('c', true)
  undo.clear()
  const covered = () =>
    (['a', 'c'] as const).flatMap((host) =>
      HOMES_NODES.filter((name) => covers(host, name)).map((name) => `${host} ${name}`),
    )
  const record = () => ({
    saved: saved(),
    picture: picture(),
    covered: covered(),
    grown: ctx.bodySize.a.y,
    measured: true,
  })
  const states = [record()]
  const done: string[] = []
  const at = () => done.join(', ')
  /** What always holds of the picture once all is measured. */
  const check = () => {
    // (Before the first edit the positions are places, not homes.)
    if (ctx.metadata('n')!.get('position')!.home)
      expect(picture(), `follows from the homes: ${at()}`).toEqual(expectedPicture())
  }
  for (const [i, name] of names.entries()) {
    done.push(name)
    const { run, unmeasured } = ACTIONS[name]!
    const depth = undo.undoStack.length
    const before = saved()
    const isMeasured = !unmeasured || i === names.length - 1
    await run(ctx, isMeasured)
    const changed = JSON.stringify(saved()) !== JSON.stringify(before)
    expect(undo.undoStack.length, `a step when something is saved: ${at()}`).toBe(
      depth + (changed ? 1 : 0),
    )
    if (changed) states.push({ ...record(), measured: isMeasured })
    // The state of a step is the one it settles in: a body that is measured later changes it.
    else states[states.length - 1] = { ...states.at(-1)!, ...record(), measured: isMeasured }
  }
  await waitOut(ctx)
  check()
  states[states.length - 1] = record()
  const compare = (i: number) => {
    const state = states[i]!
    expect(saved(), `homes: ${at()}`).toEqual(state.saved)
    check()
    if (state.grown === ctx.bodySize.a.y && state.measured)
      expect(picture(), `picture: ${at()}`).toEqual(state.picture)
    for (const pair of covered())
      expect(state.covered, `a frame on a node: ${at()}`).toContain(pair)
  }
  for (let i = states.length - 2; i >= 0; i--) {
    done.push('undo')
    undo.undo()
    expect(undo.undoStack.length, `one step a time: ${at()}`).toBe(i)
    await ctx.settle()
    compare(i)
  }
  await waitOut(ctx)
  compare(0)
  for (let i = 1; i < states.length; i++) {
    done.push('redo')
    undo.redo()
    expect(undo.redoStack.length, `one step a time: ${at()}`).toBe(states.length - 1 - i)
    await ctx.settle()
    compare(i)
  }
  await waitOut(ctx)
  compare(states.length - 1)
  expect(ctx.strayWrites, 'positions outside a step').toEqual([])
  ctx.scope.stop()
}

const LONGEST = process.env['EXHAUSTIVE'] ? 4 : 2
const ALL = [1, 2, 3, 4].slice(0, LONGEST).flatMap((length) => [...sequences(length)])

test.each(Object.keys(LAYOUTS))(
  `every sequence of up to ${LONGEST} actions can be undone and redone: %s`,
  async (layout) => {
    const failures: string[] = []
    for (const names of ALL) {
      try {
        await run(layout, names)
      } catch (error) {
        failures.push(`${names.join(', ')}: ${String(error).split('\n').slice(0, 12).join('\n')}`)
      }
    }
    if (process.env['EXHAUSTIVE'])
      console.log(`${layout}: ${ALL.length} sequences, ${failures.length} failed`)
    expect(failures.length, failures.slice(0, 5).join('\n\n')).toBe(0)
  },
  LONGEST > 2 ? 3_600_000 : 60_000,
)

test('the sequences are all there are', () => {
  expect(ALL).toHaveLength(LONGEST > 2 ? 2856 : 48)
})
