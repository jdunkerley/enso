/**
 * @file A host's frame state across edits made in the code editor, through the function the code
 * editor calls (`CodeEditor/sync.ts`: `applyTextEdits` on a fork of the module, with the module
 * as it was before the edit as the metadata source, then the tree repair of `ModuleStore.edit`).
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Vec2 } from '@/util/data/vec2'
import { Ok } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange, SourceRangeEdit, textChangeToEdits } from 'ydoc-shared/util/data/text'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function setup(expression: string, frame?: { open: boolean; call: number }) {
  const code = `main =\n    prices = [12.5, 8, 20]\n    result = ${expression}\n    result\n`
  const from = code.indexOf(expression)
  const spans = { host: SourceRange.unsafeFromBounds(from, from + expression.length) }
  const ctx = setupFrameStore(
    code,
    spans,
    'host',
    frame,
    (mod, id) => mod.get(id('host')).mutableNodeMetadata().set('position', { x: 0, y: 100 }),
    true,
  )
  const host = () => {
    const nodes = [...ctx.store.db.nodeIdToNode.entries()].filter(
      ([, node]) => node.pattern?.code() === 'result',
    )
    expect(nodes).toHaveLength(1)
    return { id: nodes[0]![0], node: nodes[0]![1] }
  }
  ctx.store.nodeBareSizes.set(host().id, new Vec2(160, 32))
  /** The module's code becomes `text`, as the code editor commits its pending changes. */
  const commit = async (text: string, replace?: { from: string; to: string }) => {
    ctx.module.edit(
      (edit: Ast.MutableModule) => {
        const now = edit.root()!.code()
        // One replacement of a selection (`replace`), or the smallest edits that give `text`.
        const edits =
          replace ?
            [
              SourceRangeEdit.replace(
                SourceRange.unsafeFromBounds(
                  now.indexOf(replace.from),
                  now.indexOf(replace.from) + replace.from.length,
                ),
                replace.to,
              ),
            ]
          : textChangeToEdits(now, text)
        edit.applyTextEdits(edits, ctx.module.ast)
        expect(edit.root()!.code()).toBe(text)
        const root = edit.root()
        assert(root instanceof Ast.BodyBlock)
        Ast.repair(root, edit)
        return Ok()
      },
      { origin: 'local:userAction:CodeEditor' },
    )
    await nextTick()
    // Long enough for a node that holds no function to lose its frame (`staleFrameMetadata.ts`).
    await vi.advanceTimersByTimeAsync(3000)
    await nextTick()
  }
  /** The line's expression becomes `text` in one commit. */
  const typeExpression = async (text: string) => {
    await commit(
      ctx.module.ast
        .root()!
        .code()
        .replace(/result = .*\n/, `result = ${text}\n`),
    )
    expect(host().node.rootExpr.code()).toBe(text)
  }
  /** A selection `from` is replaced by `to` in one edit. */
  const replaceSelection = async (from: string, to: string) => {
    const now = ctx.module.ast.root()!.code()
    assert(now.includes(from))
    await commit(now.replace(from, to), { from, to })
  }
  return { ...ctx, host, commit, typeExpression, replaceSelection }
}

const CALL = 'prices.map item-> item'

test.each([
  { name: 'in one commit', steps: [[`(${CALL})`], [CALL]] },
  {
    name: 'one parenthesis at a time',
    steps: [
      [`(${CALL}`, `(${CALL})`],
      [`(${CALL}`, CALL],
    ],
  },
  {
    name: 'the closing one first',
    steps: [
      [`${CALL})`, `(${CALL})`],
      [`${CALL})`, CALL],
    ],
  },
  {
    name: 'as a closed pair',
    steps: [
      [`()${CALL}`, `(${CALL})`],
      [`(${CALL}`, CALL],
    ],
  },
])('an open frame stays open across a wrap and an unwrap, $name', async ({ steps }) => {
  const { store, host, typeExpression } = setup(CALL, { open: true, call: 1 })
  await nextTick()
  for (const text of steps[0]!) await typeExpression(text)
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  expect(store.openFrames.has(host().id)).toBe(true)
  for (const text of steps[1]!) await typeExpression(text)
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  expect(store.openFrames.has(host().id)).toBe(true)
})

test.each([
  { name: 'in one commit', steps: [[`(${CALL})`], [CALL]] },
  {
    name: 'one parenthesis at a time',
    steps: [
      [`(${CALL}`, `(${CALL})`],
      [`(${CALL}`, CALL],
    ],
  },
  {
    name: 'the closing one first',
    steps: [
      [`${CALL})`, `(${CALL})`],
      [`${CALL})`, CALL],
    ],
  },
  {
    name: 'as a closed pair',
    steps: [
      [`()${CALL}`, `(${CALL})`],
      [`(${CALL}`, CALL],
    ],
  },
])(
  'a frame closed while its call is in parentheses stays closed when they go, $name',
  async ({ steps }) => {
    const { store, host, typeExpression } = setup(CALL, { open: true, call: 1 })
    await nextTick()
    for (const text of steps[0]!) await typeExpression(text)
    store.setNodeFrame(host().id, { open: true, call: 1 })
    await nextTick()
    store.setNodeFrame(host().id, { open: false, call: 1 })
    await nextTick()
    expect(host().node.frame).toEqual({ open: false, call: 1 })
    for (const text of steps[1]!) await typeExpression(text)
    expect(host().node.frame).toEqual({ open: false, call: 1 })
    expect(store.openFrames.size).toBe(0)
  },
)

test.each([
  { name: 'in one commit', steps: [[`(${CALL})`], [CALL]] },
  {
    name: 'one parenthesis at a time',
    steps: [
      [`(${CALL}`, `(${CALL})`],
      [`(${CALL}`, CALL],
    ],
  },
])(
  'a frame opened while its call is in parentheses stays open when they go, $name',
  async ({ steps }) => {
    const { store, host, typeExpression } = setup(CALL, { open: false, call: 1 })
    await nextTick()
    for (const text of steps[0]!) await typeExpression(text)
    expect(host().node.frame).toEqual({ open: false, call: 1 })
    store.setNodeFrame(host().id, { open: true, call: 1 })
    await nextTick()
    for (const text of steps[1]!) await typeExpression(text)
    expect(host().node.frame).toEqual({ open: true, call: 1 })
    expect(store.openFrames.has(host().id)).toBe(true)
  },
)

test('a selection replaced by the call in parentheses, and back: the frame stays as it was', async () => {
  const { store, host, replaceSelection } = setup(CALL, { open: true, call: 1 })
  await nextTick()
  await replaceSelection(`= ${CALL}`, `= (${CALL})`)
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  expect(store.openFrames.has(host().id)).toBe(true)
  store.setNodeFrame(host().id, { open: false, call: 1 })
  await nextTick()
  await replaceSelection(`= (${CALL})`, `= ${CALL}`)
  expect(host().node.frame).toEqual({ open: false, call: 1 })
  expect(store.openFrames.size).toBe(0)
})

test('a host whose whole statement is replaced in one selection keeps its node and its open frame', async () => {
  // Real-engine run 2, defect 8.
  const lambda = 'prices.map_with_index index-> item-> index * item'
  const { store, host, replaceSelection } = setup(lambda, { open: true, call: 1 })
  await nextTick()
  const id = host().id
  await replaceSelection(
    `result = ${lambda}`,
    `result = prices.map_with_index index-> item-> index + item`,
  )
  expect(host().id).toBe(id)
  expect(host().node.frame).toEqual({ open: true, call: 1 })
  expect(store.openFrames.has(id)).toBe(true)
  // (Something is open, so the edit saves the homes of the nodes: this one is at home.)
  expect(host().node.rootExpr.nodeMetadata.get('position')).toEqual({ x: 0, y: 100, home: true })
})
