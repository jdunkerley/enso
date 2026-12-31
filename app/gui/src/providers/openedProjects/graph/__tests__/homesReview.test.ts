/**
 * @file Cases around methods saved by an older version, rows and undo that a review of the layout with
 * homes found (#1147): what is pushed stays so, and nothing that is saved gets lost.
 */
import {
  HOMES_NODES,
  ROW,
  setupHomes,
  type HomesCtx,
  type HomesNode,
} from '$/providers/openedProjects/graph/__tests__/homesHarness'
import { ARRIVAL_MS } from '$/providers/openedProjects/graph/rowsRelayout'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import type { Identifier } from '@/util/qualifiedName'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { LOWEST_EDIT_CLIENT_ID } from 'ydoc-shared/clientIds'
import * as Y from 'yjs'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const home = (x: number, y: number) => ({ x, y, home: true as const })
const position = (ctx: HomesCtx, name: HomesNode) => ctx.metadata(name)?.get('position')
const y = (ctx: HomesCtx, name: HomesNode) => ctx.drawn(name).y
const wait = (ms = 700) => vi.advanceTimersByTimeAsync(ms)
const isConverted = (ctx: HomesCtx) => HOMES_NODES.every((name) => position(ctx, name)?.home)

async function setup(...args: Parameters<typeof setupHomes>) {
  const ctx = setupHomes(...args)
  onTestFinished(() => ctx.scope.stop())
  await ctx.settle()
  return ctx
}
function write(ctx: HomesCtx, from: string, to: string) {
  ctx.module.edit((edit) => {
    const text = ctx.module.source.text
    assert(text.includes(from))
    edit.syncToCode(text.replace(from, to))
    return Ok()
  })
}

/** Saved by the old way with `b` in rows, 120 px high, and `n` pushed under it, to 152. */
async function oldMethod() {
  const before = await setup({ b: { x: 0, y: 0 }, n: { x: 0, y: 70 } }, { savesHomes: false })
  await before.rows(true)
  await wait()
  expect(position(before, 'n')).toMatchObject({ y: 152 })
  return before
}
/** Opened by a client, all measured, run and arrived. */
async function opened(from: HomesCtx) {
  const ctx = setupHomes({}, { from: from.module.doc })
  onTestFinished(() => ctx.scope.stop())
  await ctx.settle()
  ctx.endRun()
  await wait(ARRIVAL_MS + 1)
  expect(y(ctx, 'n')).toBe(152)
  return ctx
}
/** `b` grows by what is not an edit of the code: `n` is pushed to 280. */
async function grow(ctx: HomesCtx) {
  ctx.rowsSize.b = new Vec2(200, 248)
  await ctx.settle()
  expect(y(ctx, 'n')).toBe(280)
}

describe('an old method in which something has grown', () => {
  test('the height of another node moves nothing, and is a first edit like any other', async () => {
    const ctx = await opened(await oldMethod())
    await grow(ctx)
    const steps = ctx.undo.undoStack.length
    await ctx.step(() => ctx.store.setNodeHeight(ctx.nodeId('m'), 90))
    expect(y(ctx, 'n')).toBe(280)
    expect(position(ctx, 'm')).toMatchObject({ h: 90, home: true })
    expect(isConverted(ctx)).toBe(true)
    expect(ctx.undo.undoStack).toHaveLength(steps + 1)
    await ctx.move({ m: new Vec2(3000, 40) })
    expect(y(ctx, 'n')).toBe(280)
    await ctx.undoStep()
    await ctx.undoStep()
    expect(isConverted(ctx)).toBe(false)
    expect(y(ctx, 'n')).toBe(280)
  })

  test('what the user types makes room that is there when the project is opened again', async () => {
    const ctx = await opened(await oldMethod())
    await ctx.step(() => write(ctx, 'take 5', 'take 55'))
    expect(isConverted(ctx)).toBe(true)
    expect(ctx.undo.undoStack).toHaveLength(1)
    await grow(ctx)
    const again = setupHomes({}, { from: ctx.module.doc })
    onTestFinished(() => again.scope.stop())
    again.rowsSize.b = new Vec2(200, 248)
    await again.settle()
    expect(y(again, 'n')).toBe(280)
    await ctx.undoStep()
    expect(isConverted(ctx)).toBe(false)
    expect(ctx.module.source.text).toContain('take 5\n')
  })

  test('an argument that replaces the node it is written into: its new root has its home', async () => {
    const ctx = await opened(await oldMethod())
    const { id } = ctx.node('b')!.rootExpr
    await ctx.step(() =>
      ctx.module.edit((edit) => {
        edit
          .getVersion(ctx.node('b')!.rootExpr)
          .updateValue((call) => Ast.App.positional(call, Ast.parseExpression('7')!, edit))
        return Ok()
      }),
    )
    expect(ctx.node('b')!.rootExpr.id).not.toBe(id)
    expect(ctx.node('b')!.rootExpr.nodeMetadata.get('position')).toMatchObject({ home: true })
    expect(isConverted(ctx)).toBe(true)
    expect(y(ctx, 'n')).toBe(152)
  })

  test('a height that an older version writes, which knows no homes', async () => {
    const ctx = await opened(await oldMethod())
    await grow(ctx)
    await ctx.remotely('m', (metadata) =>
      metadata.set('position', { ...metadata.get('position')!, h: 90 }),
    )
    expect(position(ctx, 'm')).toMatchObject({ h: 90 })
    expect(y(ctx, 'n')).toBe(280)
  })

  test('code that the IDE writes by itself saves no places', async () => {
    const ctx = await opened(await oldMethod())
    ctx.module.edit(
      (edit) => {
        edit.syncToCode(ctx.module.source.text.replace('take 5', 'take 55'))
        return Ok()
      },
      { origin: 'local:derivedMetadata' },
    )
    await ctx.settle()
    expect(ctx.module.source.text).toContain('take 55')
    expect(isConverted(ctx)).toBe(false)
  })

  test('an edit of the code that also puts a node somewhere: it is there', async () => {
    const ctx = await opened(await oldMethod())
    await ctx.step(() =>
      ctx.module.edit((edit) => {
        ctx.store.editLayout({ moved: new Map([[ctx.nodeId('n'), new Vec2(900, 40)]]), edit })
        edit
          .getVersion(ctx.node('m')!.rootExpr)
          .updateValue((call) => Ast.App.positional(call, Ast.parseExpression('7')!, edit))
        return Ok()
      }),
    )
    expect(position(ctx, 'n')).toEqual(home(900, 40))
    expect(isConverted(ctx)).toBe(true)
  })

  test('typing where nothing is open, or an edit that changes no code, saves no places', async () => {
    const ctx = await setup({ b: { x: 0, y: 0 }, n: { x: 0, y: 70 } })
    await ctx.step(() => write(ctx, 'take 5', 'take 55'))
    expect(position(ctx, 'b')).toEqual({ x: 0, y: 0 })
    const old = await opened(await oldMethod())
    await old.step(() => old.module.edit(() => Ok()))
    expect(isConverted(old)).toBe(false)
    expect(old.undo.undoStack).toHaveLength(0)
  })

  test('another method is opened and left again: what was pushed is where it was', async () => {
    const ctx = await opened(await oldMethod())
    ctx.module.doc.transact(
      () => write(ctx, '    m\n', '    m\n\nother =\n    q = 1\n    q\n'),
      'remote',
    )
    await ctx.settle()
    await grow(ctx)
    const main = ctx.executionContext.getStackTop
    const top = main()
    const methodPointer = { ...top.methodPointer, name: 'other' as Identifier }
    ctx.executionContext.getStackTop = () => ({ ...top, methodPointer })
    for (const name of HOMES_NODES) ctx.store.nodeBareSizes.delete(ctx.nodeId(name))
    await wait()
    expect(ctx.node('b')).toBeUndefined()
    ctx.executionContext.getStackTop = main
    await ctx.settle(false)
    // Before it is measured, and after, with rows that fill in again.
    expect(y(ctx, 'n')).toBe(280)
    for (const name of HOMES_NODES) ctx.store.nodeBareSizes.set(ctx.nodeId(name), ROW)
    await ctx.settle()
    await wait()
    expect(y(ctx, 'n')).toBe(280)
  })

  test('a node that is no call for a moment, and one again', async () => {
    const ctx = await opened(await oldMethod())
    await grow(ctx)
    const b = ctx.nodeId('b')
    ctx.store.nodeShowsArguments.delete(b)
    await ctx.settle()
    await wait()
    ctx.store.nodeShowsArguments.add(b)
    await ctx.settle()
    await wait()
    expect(y(ctx, 'n')).toBe(280)
  })
})

describe('two clients whose first edits meet', () => {
  async function twoClients() {
    const from = await oldMethod()
    const [one, two] = [await opened(from), await opened(from)]
    one.module.doc.clientID = LOWEST_EDIT_CLIENT_ID + 1
    two.module.doc.clientID = LOWEST_EDIT_CLIENT_ID + 2
    const sync = async () => {
      const [a, b] = [one.module.doc, two.module.doc]
      Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote')
      Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote')
      await one.settle()
      await two.settle()
    }
    return { from, one, two, sync }
  }

  test.each(['one', 'two'] as const)('an undo of %s leaves every node its place', async (who) => {
    const clients = await twoClients()
    const { from, one, two, sync } = clients
    await one.move({ m: new Vec2(3000, 40) })
    await two.move({ a: new Vec2(2000, 40) })
    await sync()
    await clients[who].undoStep()
    await sync()
    for (const name of HOMES_NODES) expect(position(one, name), name).toBeDefined()
    expect(one.saved()).toEqual(two.saved())
    expect(y(one, 'n')).toBe(152)
    if (who === 'one') return
    // The one whose values stayed: they are as before its edit.
    expect(position(two, 'n')).toEqual(position(from, 'n'))
    expect(two.metadata('n')!.get('displaced')).toEqual(from.metadata('n')!.get('displaced'))
    await two.redoStep()
    expect(two.drawn('a')).toEqual(new Vec2(2000, 40))
  })
})

describe('rows inside something that stays open', () => {
  test('a nested call put on one line: what would come back onto another stays, in the same step', async () => {
    const ctx = await setup({ b: home(0, 0), n: home(0, 70) })
    await ctx.step(() => write(ctx, 'take 5', 'take (prices.at 5)'))
    await ctx.rows(true)
    let nested: Ast.AstId | undefined
    Ast.visitRecursive(ctx.node('b')!.innerExpr, (ast) => {
      if (ast.code() === 'prices.at 5') nested ??= ast.id
      return true
    })
    assert(nested != null)
    const set = async (open: boolean, height: number) => {
      ctx.store.setCallRows(ctx.nodeId('b'), nested!, open)
      ctx.rowsSize.b = new Vec2(200, height)
      await ctx.settle()
      await wait()
    }
    ctx.undo.stopCapturing()
    await set(true, 176)
    expect(y(ctx, 'n')).toBe(208)
    await ctx.move({ m: new Vec2(30, 160) })
    const before = ctx.saved()
    const steps = ctx.undo.undoStack.length
    await set(false, 120)
    expect(y(ctx, 'm')).toBe(160)
    expect(Math.abs(y(ctx, 'n') - 160)).toBeGreaterThanOrEqual(32)
    expect(position(ctx, 'n')!.earlier).toEqual({ x: 0, y: 70 })
    expect(ctx.undo.undoStack).toHaveLength(steps + 1)
    expect(ctx.strayWrites).toEqual([])
    ctx.rowsSize.b = new Vec2(200, 176)
    await ctx.undoStep()
    expect(ctx.saved()).toEqual(before)
    expect(y(ctx, 'n')).toBe(208)
  })

  test('the rows of a line in a frame, closed', async () => {
    const ctx = await setup({ a: home(0, 0), n: home(0, 100) })
    const line = ctx.nodeId('aBody')
    ctx.store.nodeShowsArguments.add(line)
    await ctx.toggle('a', true)
    const low = y(ctx, 'n')
    const set = async (open: boolean, height: number) => {
      await ctx.step(() => {
        ctx.store.setArgumentRows([line], open)
        ctx.bodySize.a = new Vec2(160, height)
        ctx.store.nodeMeasuredInRows.set(line, open)
      })
      await wait()
    }
    await set(true, 232)
    expect(y(ctx, 'n')).toBe(low + 200)
    await ctx.move({ m: new Vec2(30, low + 8) })
    await set(false, 32)
    expect(Math.abs(y(ctx, 'n') - y(ctx, 'm'))).toBeGreaterThanOrEqual(32)
    expect(y(ctx, 'm')).toBe(low + 8)
  })

  test('an undo right after it, before anything is measured, is of that step only', async () => {
    const ctx = await setup({ b: home(0, 0), n: home(0, 70) })
    await ctx.rows(true)
    // Where `n` comes back to when the rows are smaller, for another reason than the user's.
    await ctx.move({ m: new Vec2(30, 118) })
    const before = ctx.saved()
    const { id } = ctx.node('b')!.innerExpr
    ctx.undo.stopCapturing()
    ctx.store.setCallRows(ctx.nodeId('b'), id, true)
    ctx.undo.undo()
    ctx.rowsSize.b = new Vec2(200, 88)
    await ctx.settle()
    await wait()
    expect(ctx.saved()).toEqual(before)
    expect(ctx.undo.undoStack).toHaveLength(2)
  })
})

test('rows that fill in again when the project is opened do not make its picture smaller', async () => {
  const before = await setup({ b: home(0, 0), n: home(0, 70) })
  await before.rows(true)
  before.store.setNodeCachedAppearances(new Map(), before.store.sizesToCache!)
  const ctx = setupHomes({}, { from: before.module.doc })
  onTestFinished(() => ctx.scope.stop())
  for (const height of [64, 92, 120]) {
    ctx.rowsSize.b = new Vec2(200, height)
    await ctx.settle()
    await wait(30_000)
    expect(y(ctx, 'n')).toBe(152)
  }
  // Smaller than it was for good: once it has run, and had its time.
  ctx.rowsSize.b = new Vec2(200, 88)
  const again = setupHomes({}, { from: before.module.doc })
  onTestFinished(() => again.scope.stop())
  again.rowsSize.b = new Vec2(200, 88)
  await again.settle()
  again.endRun()
  await wait(ARRIVAL_MS - 100)
  expect(y(again, 'n')).toBe(152)
  await wait(200)
  expect(y(again, 'n')).toBe(120)
})

test('rows saved with nothing under them, opened with a visualization there', async () => {
  const before = await setup({ b: home(0, 0), n: home(0, 70) })
  await before.rows(true)
  before.store.setNodeCachedAppearances(new Map(), before.store.sizesToCache!)
  await before.remotely('b', (metadata) =>
    metadata.set('visualization', {
      ...{ identifier: null, visible: true, width: 200, height: 200, project: null },
    } as never),
  )
  const ctx = setupHomes({}, { from: before.module.doc })
  onTestFinished(() => ctx.scope.stop())
  for (const name of HOMES_NODES) ctx.store.nodeBareSizes.delete(ctx.nodeId(name))
  await ctx.settle(false)
  expect(y(ctx, 'n')).toBe(352)
})

test('the undo of its first placing: a node has no home, and pushes nothing; the redo gives it back', async () => {
  const ctx = await setup({ b: null, n: home(0, 70) })
  await ctx.move({ b: new Vec2(0, 0) })
  await ctx.undoStep()
  expect(position(ctx, 'b')).toBeUndefined()
  expect(ctx.node('b')!.home).toBeUndefined()
  await ctx.remotely('b', (metadata) =>
    metadata.set('visualization', {
      ...{ identifier: null, visible: true, width: 200, height: 200, project: null },
    } as never),
  )
  expect(y(ctx, 'n')).toBe(70)
  await ctx.redoStep()
  expect(position(ctx, 'b')).toEqual(home(0, 0))
  expect(y(ctx, 'n')).toBe(264)
})

describe('the time in which nodes arrive', () => {
  test('starts with the end of a run that failed without a value', async () => {
    const ctx = await setup({ b: home(0, 0) })
    expect(ctx.store.canSaveSizes).toBe(false)
    ctx.endRun(false, 'executionFailed')
    expect(ctx.store.canSaveSizes).toBe(true)
  })

  test('not with a run that ends before the engine has the method that is shown', async () => {
    const ctx = await setup({ b: home(0, 0) })
    // Its nodes have values from the last visit.
    ctx.endRun()
    const top = ctx.executionContext.getStackTop()
    ctx.executionContext.getStackTop = () => ({ ...top })
    ctx.executionContext.isStackSynced = () => false
    await ctx.settle()
    ctx.endRun()
    expect(ctx.store.canSaveSizes).toBe(false)
    ctx.executionContext.isStackSynced = () => true
    ctx.endRun(false)
    expect(ctx.store.canSaveSizes).toBe(true)
  })
})

test('a visualization set to what it is writes nothing', async () => {
  const ctx = await setup({ b: home(0, 0), n: home(0, 70) })
  await ctx.show('b', true)
  const saved = ctx.saved()
  await ctx.show('b', true)
  expect(ctx.undo.undoStack).toHaveLength(1)
  expect(ctx.saved()).toEqual(saved)
  await ctx.step(() => ctx.store.setNodeVisualization(ctx.nodeId('n'), { visible: false }))
  expect(ctx.undo.undoStack).toHaveLength(1)
  await ctx.show('b', true, 240)
  expect(ctx.undo.undoStack).toHaveLength(2)
})
