/**
 * @file Random sequences of what a user does around two function frames (open, close, move, resize,
 * a body growing, undo, redo, pauses) on the real store, with a live document and the app's undo
 * manager. The seeds are fixed: a failure is repeated by its seed.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { useFrameResize } from '@/components/GraphEditor/frameResize'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import type * as Y from 'yjs'

const mocks = vi.hoisted(() => ({ graph: undefined as unknown, module: undefined as unknown }))
vi.mock('$/components/WithCurrentProject.vue', () => ({
  useGraphStore: () => mocks.graph,
  useCurrentProject: () => ({ module: { value: mocks.module } }),
}))

const CODE = `main =
    prices = [12.5, 8, 20]
    first = prices.map item->
        item * 2
    second = prices.map item->
        item * 3
    below = 43
    right = 44
    plain = 45
    plain
`
function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}
const spans = {
  first: rangeOf('prices.map item->\n        item * 2'),
  firstBody: rangeOf('item * 2'),
  second: rangeOf('prices.map item->\n        item * 3'),
  secondBody: rangeOf('item * 3'),
  below: rangeOf('43'),
  right: rangeOf('44'),
  plain: rangeOf('45'),
} satisfies Record<string, SourceRange>
const HOSTS = ['first', 'second'] as const
const MOVABLE = ['below', 'right', 'plain'] as const
const NODES = [...HOSTS, ...MOVABLE] as const
const PLACES = {
  first: [0, 0],
  second: [0, 260],
  below: [0, 520],
  right: [420, 0],
  plain: [1200, 0],
} as const
type Host = (typeof HOSTS)[number]

/** A small seeded generator (mulberry32). */
function generator(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function setup() {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'first',
    { open: false, call: 1 },
    (mod, id) => {
      for (const name of NODES) {
        const [x, y] = PLACES[name]
        mod.get(id(name)).mutableNodeMetadata().set('position', { x, y })
      }
    },
    true,
  )
  const { store, nodeId, module } = ctx
  assert('manager' in module)
  const undo = module.manager
  mocks.graph = store
  mocks.module = module
  const resize = ctx.scope.run(
    () => new Map(HOSTS.map((host) => [host, useFrameResize(nodeId(host))])),
  )!
  const bodySize = { first: new Vec2(160, 32), second: new Vec2(160, 32) }
  for (const name of NODES) store.nodeBareSizes.set(nodeId(name), new Vec2(160, 32))
  for (const host of HOSTS) store.setFrameInputPlace(nodeId(host), 0, { x: 40, width: 48 })

  /** A push was written off the undo stack: the one thing undo is allowed not to take back. */
  let untracked = false
  module.doc.on('afterTransaction', (transaction: Y.Transaction) => {
    if (undo.trackedOrigins.has(transaction.origin)) return
    if (transaction.origin === undo || transaction.origin == null) return
    for (const keys of transaction.changed.values()) if (keys.has('position')) untracked = true
  })

  const node = (name: keyof typeof spans) => store.db.nodeIdToNode.get(nodeId(name))!
  const isOpen = (host: Host) => store.openFrames.has(nodeId(host))
  const measure = () => {
    for (const host of HOSTS) {
      const body = nodeId(`${host}Body`)
      if (isOpen(host)) store.nodeBareSizes.set(body, bodySize[host])
      else store.nodeBareSizes.delete(body)
    }
  }
  const settle = async (measured = true) => {
    await nextTick()
    if (measured) measure()
    await nextTick()
    await nextTick()
  }
  const pause = async () => {
    vi.advanceTimersByTime(600)
    await settle()
  }
  const overlaps = (host: Host, name: (typeof NODES)[number]) => {
    const layout = store.openFrames.get(nodeId(host))?.layout
    if (!layout || host === name) return false
    const p = node(name).position
    const { rect } = layout
    return p.x < rect.right && rect.left < p.x + 160 && p.y < rect.bottom && rect.top < p.y + 32
  }
  /** What undo brings back. */
  const state = () =>
    Object.fromEntries(
      NODES.map((name) => {
        const { position, frame, frameSize } = node(name)
        return [name, { x: position.x, y: position.y, open: frame?.open ?? false, frameSize }]
      }),
    )
  return {
    ...ctx,
    undo,
    resize,
    bodySize,
    isOpen,
    settle,
    pause,
    overlaps,
    state,
    node,
    limited: () => untracked,
  }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

async function run(seed: number) {
  const random = generator(seed)
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
  const ctx = setup()
  const { store, nodeId, undo, resize, bodySize, isOpen, settle, pause, overlaps, state, node } =
    ctx
  const log: string[] = []
  const at = () => `seed ${seed}: ${log.join(', ')}`
  await settle()
  const initial = state()
  /** Nodes the user dropped on an open frame, where: they may lie there again. */
  const dropped = new Set<string>()
  const dropKey = (name: string, host: string) => {
    const { x, y } = node(name as 'below').position
    return `${name} ${host} ${x} ${y}`
  }
  const covered = () =>
    HOSTS.flatMap((host) =>
      NODES.filter((name) => overlaps(host, name)).map((name) => [host, name] as const),
    )

  async function history(direction: 'undo' | 'redo') {
    const stack = direction === 'undo' ? undo.undoStack : undo.redoStack
    if (stack.length === 0) return false
    const depth = stack.length
    const before = state()
    const coveredBefore = new Set(covered().map((pair) => pair.join()))
    undo[direction]()
    if (!ctx.limited()) {
      expect(stack.length, `one step a time, ${at()}`).toBe(depth - 1)
      expect(state(), `a step does something, ${at()}`).not.toEqual(before)
    }
    // Sometimes the next thing happens before the body is measured.
    await settle(random() < 0.7)
    const settled = async () => {
      await pause()
      // (An undo may leave a frame that grew after the undone step on the node it brings back.)
      if (direction === 'undo' && ctx.limited()) return
      for (const [host, name] of covered())
        if (!coveredBefore.has([host, name].join()) && !dropped.has(dropKey(name, host)))
          expect.fail(`${host} lies on ${name} after ${at()}`)
    }
    return settled
  }

  for (let i = 0; i < 12; i++) {
    const host = pick(HOSTS)
    const action = pick([
      ...['toggle', 'toggle', 'move', 'resize', 'grow', 'pause'],
      ...['undo', 'undo', 'redo', 'redo'],
    ])
    log.push(['toggle', 'resize', 'grow'].includes(action) ? `${action} ${host}` : action)
    if (action === 'undo' || action === 'redo') {
      const check = await history(action)
      if (check && random() < 0.5) await check()
      continue
    }
    undo.stopCapturing()
    if (action === 'toggle') {
      store.setNodeFrame(nodeId(host), { open: !isOpen(host), call: 1 })
      await settle(random() < 0.7)
    } else if (action === 'move') {
      const name = pick(MOVABLE)
      const to = new Vec2(Math.floor(random() * 800), Math.floor(random() * 900))
      log.push(`(${name} to ${to.x} ${to.y})`)
      store.setNodePositions([[nodeId(name), to]])
      await settle()
      for (const over of HOSTS) if (overlaps(over, name)) dropped.add(dropKey(name, over))
    } else if (action === 'resize' && isOpen(host)) {
      const drag = resize.get(host)!
      const { width, height } = store.openFrames.get(nodeId(host))!.layout.rect
      drag.begin()
      for (const part of [0.5, 1]) {
        drag.step({ width: width + 200 * part, height: height + 250 * part })
        await settle()
        // Now and then undo is pressed during the drag.
        if (random() < 0.1) {
          log.push('(undo meanwhile)')
          await history('undo')
        }
      }
      // Now and then it is cancelled.
      if (random() < 0.3) drag.step({ width, height })
      drag.end()
      await settle()
    } else if (action === 'grow') {
      bodySize[host] = new Vec2(pick([160, 520]), pick([32, 200, 400]))
      await settle()
    } else if (action === 'pause') {
      await pause()
    }
    undo.stopCapturing()
  }
  log.push('undo all')
  while (await history('undo'));
  await pause()
  if (!ctx.limited()) expect(state(), at()).toEqual(initial)
  for (const name of NODES) expect(node(name).position.isFinite(), at()).toBe(true)
  ctx.scope.stop()
  return ctx.limited()
}

// The last two seeds once failed. About one in 2500 (2007) meets a known limit: a redo opens a frame
// whose host was moved meanwhile by a push that is in no step.
const SEEDS = [
  ...Array.from({ length: Number(process.env['RUNS'] ?? 200) }, (_, i) => i + 1),
  ...[415, 898],
]
const CHUNK = 50
const chunks = Array.from({ length: Math.ceil(SEEDS.length / CHUNK) }, (_, i) =>
  SEEDS.slice(i * CHUNK, (i + 1) * CHUNK),
)

let limited = 0
test.each(chunks.map((seeds) => [seeds[0], seeds] as const))(
  'undo takes everything back, and no redo leaves a frame on a node (seeds from %i)',
  async (_, seeds) => {
    const failures: string[] = []
    for (const seed of seeds) {
      try {
        if (await run(seed)) limited++
      } catch (error) {
        failures.push(String(error).split('\n')[0]!)
      }
    }
    expect(failures).toEqual([])
  },
  60_000,
)

test('the limit is the exception: most runs check that undo is exact', () => {
  expect(limited).toBeLessThan(SEEDS.length / 2)
})
