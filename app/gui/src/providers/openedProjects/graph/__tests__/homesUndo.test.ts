/**
 * @file Undo and redo around open frames with saved positions as homes: the cases of #1003, and random
 * sessions. Every step brings back exactly what was saved, and the picture follows from it.
 */
import {
  HOMES_NODES,
  ROW,
  setupHomes,
  type HomesHost,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { seededRandom } from '@/components/GraphEditor/__tests__/randomColumns'
import { Vec2 } from '@/util/data/vec2'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const PLACES = {
  a: { x: 0, y: 100 },
  b: { x: 0, y: 300 },
  n: { x: 400, y: 100 },
  m: { x: 1500, y: 100 },
}
const BODIES = {
  'as estimated': { size: ROW, vis: false },
  'a tall widget': { size: new Vec2(160, 200), vis: false },
  'a wide widget': { size: new Vec2(520, 32), vis: false },
  'a visualization': { size: ROW, vis: true },
}

async function setup({ size, vis }: { size: Vec2; vis: boolean }) {
  const ctx = setupHomes(PLACES)
  onTestFinished(() => ctx.scope.stop())
  ctx.bodySize.a = size
  await ctx.settle()
  if (vis)
    await ctx.step(() => {
      ctx.store.setNodeVisualization(ctx.nodeId('aBody'), { visible: true, height: 200 })
    })
  ctx.undo.clear()
  /** The empty part of the open frame. */
  const onFrame = () => {
    const { rect } = ctx.store.openFrames.get(ctx.nodeId('a'))!.layout
    return new Vec2(rect.left + 20, rect.top + 80)
  }
  const state = () => ({ saved: ctx.saved(), picture: ctx.picture() })
  return { ...ctx, onFrame, state }
}

describe.each(Object.entries(BODIES))('a frame whose body is %s', (_, body) => {
  test('a drop on it, its closing and its reopening, undone and redone twice', async () => {
    const { toggle, move, undoStep, redoStep, state, onFrame, drawn, covers } = await setup(body)
    const states = [state()]
    await toggle('a', true)
    expect(covers('a', 'b') || covers('a', 'n')).toBe(false)
    states.push(state())
    const dropped = onFrame()
    await move({ m: dropped })
    states.push(state())
    expect(drawn('m')).toEqual(dropped)
    await toggle('a', false)
    states.push(state())
    // Reopened, the frame pushes the node out of its way.
    await toggle('a', true)
    states.push(state())
    expect(drawn('m').y).toBeGreaterThan(dropped.y)
    for (let i = 0; i < 2; i++) {
      for (const before of states.slice(0, -1).reverse()) {
        await undoStep()
        expect(state()).toEqual(before)
      }
      for (const after of states.slice(1)) {
        await redoStep()
        expect(state()).toEqual(after)
      }
    }
  })

  test('the removal of its host undone, with a node dropped on it', async () => {
    const { toggle, move, undoStep, state, onFrame, step, store, nodeId } = await setup(body)
    await toggle('a', true)
    const opened = state()
    await move({ m: onFrame() })
    const dropped = state()
    await step(() => store.deleteNodes([nodeId('a')]))
    await undoStep()
    expect(state()).toEqual(dropped)
    await undoStep()
    expect(state()).toEqual(opened)
  })

  test('undone and redone before the body is measured', async () => {
    const { toggle, undo, settle, state, covers, nodeId, store } = await setup(body)
    await toggle('a', true)
    const opened = state()
    await toggle('a', false)
    await toggle('a', true, false)
    for (const redo of [false, true]) {
      if (redo) undo.redo()
      else undo.undo()
      store.nodeBareSizes.delete(nodeId('aBody'))
      await settle(false)
    }
    await settle()
    await vi.advanceTimersByTimeAsync(501)
    expect(covers('a', 'b')).toBe(false)
    expect(state()).toEqual(opened)
  })
})

test('growth after another step: undone and redone, the frame pushes for its size now', async () => {
  const ctx = await setup(BODIES['as estimated'])
  await ctx.toggle('a', true)
  await ctx.move({ m: new Vec2(1500, 500) })
  ctx.bodySize.a = new Vec2(160, 400)
  await ctx.settle()
  const grown = ctx.picture()
  expect(ctx.covers('a', 'b')).toBe(false)
  await ctx.undoStep()
  await ctx.undoStep()
  expect(ctx.drawn('b')).toEqual(new Vec2(0, 300))
  await ctx.redoStep()
  await ctx.redoStep()
  expect(ctx.picture()).toEqual(grown)
})

test('another client closes and reopens the frame: undo takes back the own step only', async () => {
  const ctx = await setup(BODIES['a tall widget'])
  await ctx.toggle('a', true)
  const opened = ctx.picture()
  await ctx.move({ m: new Vec2(1500, 500) })
  for (const open of [false, true])
    await ctx.remotely('a', (metadata) => metadata.set('frame', { open }))
  await ctx.undoStep()
  expect(ctx.isOpen('a')).toBe(true)
  expect(ctx.picture()).toEqual(opened)
})

/** `RUNS=2000` for the long run. */
const RUNS = Number(process.env['RUNS'] ?? 100)

test(
  'random sessions around two frames: each undo and redo goes exactly one step',
  async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const { random, int } = seededRandom(seed)
      const pick = <T>(items: readonly T[]) => items[int(0, items.length)]!
      const ctx = setupHomes({
        a: { x: 0, y: 0 },
        c: { x: 0, y: 260 },
        b: { x: 0, y: 520 },
        n: { x: 420, y: 0 },
      })
      const { undo, saved, picture, expectedPicture, store, nodeId, isOpen, settle } = ctx
      const log: string[] = []
      const at = () => `seed ${seed}: ${log.join(', ')}`
      await settle()
      /** What was saved before each step on the undo stack, and after the last. */
      let states = [saved()]
      let now = 0
      const check = async () => {
        await settle()
        await vi.advanceTimersByTimeAsync(501)
        if (ctx.metadata('n')!.get('position')!.home)
          expect(picture(), at()).toEqual(expectedPicture())
      }
      const history = async (direction: 'undo' | 'redo') => {
        const to = direction === 'undo' ? now - 1 : now + 1
        if (!states[to]) return false
        undo[direction]()
        now = to
        expect(undo.undoStack.length, `one step a time, ${at()}`).toBe(now)
        // Sometimes the next thing happens before the body is measured.
        await settle(random() < 0.7)
        expect(saved(), at()).toEqual(states[now])
        if (random() < 0.5) await check()
        return true
      }
      for (let i = 0; i < 14; i++) {
        const host = pick<HomesHost>(['a', 'c'])
        const action = pick([
          ...[
            'toggle',
            'toggle',
            'move',
            'move',
            'show',
            'rows',
            'resize',
            'line',
            'grow',
            'pause',
          ],
          ...['undo', 'undo', 'undo', 'redo', 'redo'],
        ])
        log.push(`${action} ${host}`)
        if (action === 'undo' || action === 'redo') {
          await history(action)
          continue
        }
        if (action === 'toggle') await ctx.toggle(host, !isOpen(host), random() < 0.7)
        else if (action === 'move') {
          const name = pick(HOMES_NODES)
          const { x, y } = ctx.drawn(name)
          const far = random() < 0.5 ? 40 : 600
          await ctx.move({
            [name]: new Vec2(Math.round(x) + int(-far, far), Math.round(y) + int(-far, far)),
          })
        } else if (action === 'show') await ctx.show('b', ctx.node('b')!.vis?.visible !== true)
        else if (action === 'rows') await ctx.rows(!store.isInRows(nodeId('b')), random() < 0.7)
        else if (action === 'resize' && isOpen(host)) {
          const { width, height } = store.openFrames.get(nodeId(host))!.layout.rect
          const size = { width: width + int(-100, 200), height: height + int(-100, 200) }
          await ctx.step(() => {
            store.setFrameDraftSize(nodeId(host), size)
            store.setNodeFrameSize(nodeId(host), size)
          })
        } else if (action === 'line' && isOpen(host)) {
          const line = nodeId(`${host}Body`)
          const to = ctx.drawn(`${host}Body`).add(new Vec2(int(0, 100), int(-50, 200)))
          await ctx.step(() => store.setNodePositions([[line, to]]))
        } else if (action === 'grow') {
          ctx.bodySize[host] = new Vec2(pick([160, 520]), pick([32, 200, 400]))
          ctx.rowsSize.b = new Vec2(pick([200, 520]), pick([88, 240]))
          await settle()
        } else if (action === 'pause') await check()
        if (
          undo.undoStack.length > now ||
          JSON.stringify(saved()) !== JSON.stringify(states[now])
        ) {
          now++
          states = [...states.slice(0, now), saved()]
        }
        expect(undo.undoStack.length, `a step when something is saved, ${at()}`).toBe(now)
      }
      log.push('undo all')
      while (await history('undo'));
      await check()
      while (await history('redo'));
      await check()
      expect(ctx.strayWrites, at()).toEqual([])
      ctx.scope.stop()
    }
  },
  20_000 + 100 * RUNS,
)

test(
  'random sessions in methods saved by an older version: they open as saved, and undo leads back there',
  async () => {
    let converted = 0
    for (let seed = 1; seed <= RUNS; seed++) {
      const { random, int } = seededRandom(seed)
      const pick = <T>(items: readonly T[]) => items[int(0, items.length)]!
      const log: string[] = []
      const at = () => `seed ${seed}: ${log.join(', ')}`
      const place = () => ({ x: int(0, 4) * 120, y: int(0, 8) * 70 })
      const today = setupHomes(
        { a: place(), b: place(), n: place(), m: place(), c: { x: 3000, y: 0 } },
        { savesHomes: false },
      )
      await today.settle()
      for (let i = int(1, 4); i > 0; i--) {
        if (random() < 0.4) await today.toggle('a', !today.isOpen('a'))
        else if (random() < 0.5) await today.show('n', today.node('n')!.vis?.visible !== true)
        else await today.rows(!today.store.isInRows(today.nodeId('b')))
        await vi.advanceTimersByTimeAsync(700)
      }
      const ctx = setupHomes({}, { from: today.module.doc })
      const { store, nodeId, undo, saved, picture, settle } = ctx
      await settle()
      ctx.endRun()
      await vi.advanceTimersByTimeAsync(5001)
      expect(picture(), at()).toEqual(today.picture())
      const states = [saved()]
      let isGrown = false
      for (let i = 0; i < 5; i++) {
        const action = pick(['move', 'toggle', 'show', 'rows', 'height', 'type', 'grow'])
        log.push(action)
        if (action === 'move') await ctx.move({ [pick(HOMES_NODES)]: Vec2.FromXY(place()) })
        else if (action === 'toggle') await ctx.toggle('a', !ctx.isOpen('a'))
        else if (action === 'show') await ctx.show('n', ctx.node('n')!.vis?.visible !== true)
        else if (action === 'rows') await ctx.rows(!store.isInRows(nodeId('b')))
        else if (action === 'height')
          await ctx.step(() => store.setNodeHeight(nodeId(pick(HOMES_NODES)), int(40, 90)))
        else if (action === 'type')
          await ctx.step(() =>
            ctx.module.edit((edit) => {
              edit.syncToCode(ctx.module.source.text.replace(/take \d+/, `take ${int(10, 99)}`))
              return Ok()
            }),
          )
        else {
          const before = picture()
          ctx.rowsSize.b = new Vec2(200, ctx.rowsSize.b.y + 60)
          await settle()
          if (!store.isInRows(nodeId('b'))) expect(picture(), at()).toEqual(before)
          isGrown = true
        }
        if (undo.undoStack.length === states.length) states.push(saved())
        expect(undo.undoStack.length, at()).toBe(states.length - 1)
      }
      const last = picture()
      if (ctx.metadata('n')!.get('position')!.home) converted++
      for (const before of states.slice(0, -1).reverse()) {
        await ctx.undoStep()
        expect(saved(), at()).toEqual(before)
      }
      await vi.advanceTimersByTimeAsync(700)
      if (!isGrown) expect(picture(), at()).toEqual(today.picture())
      for (const after of states.slice(1)) {
        await ctx.redoStep()
        expect(saved(), at()).toEqual(after)
      }
      await vi.advanceTimersByTimeAsync(700)
      expect(picture(), at()).toEqual(last)
      expect(ctx.strayWrites, at()).toEqual([])
      ctx.scope.stop()
      today.scope.stop()
    }
    expect(converted).toBeGreaterThan(RUNS / 2)
  },
  20_000 + 200 * RUNS,
)
