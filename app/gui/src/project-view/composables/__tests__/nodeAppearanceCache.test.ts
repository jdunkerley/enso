import type { NodeId } from '$/providers/openedProjects/graph'
import {
  SIZES_SETTLE_MS,
  appearanceToCache,
  appearanceToWrite,
  sizesToWrite,
  useNodeAppearanceCache,
  type AppearanceInput,
} from '@/composables/nodeAppearanceCache'
import { DEFAULT_ICON } from '@/util/getIconName'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { effectScope, shallowReactive } from 'vue'
import type { CachedAppearance } from 'ydoc-shared/ast'

const computedNode: AppearanceInput = {
  type: 'component',
  pending: false,
  suggestionPending: false,
  hasColorOverride: false,
  colorSource: 'type',
  resolvedColor: 'oklch(0.464 0.14 123)',
  icon: 'table',
  stored: undefined,
}

test('a computed node is cached', () => {
  expect(appearanceToCache(computedNode)).toEqual({
    color: 'oklch(0.464 0.14 123)',
    icon: 'table',
  })
})

test('a group colour is cached as its resolved value, trimmed', () => {
  expect(
    appearanceToCache({
      ...computedNode,
      colorSource: 'group',
      resolvedColor: ' #4a7fb0',
    }),
  ).toEqual({ color: '#4a7fb0', icon: 'table' })
})

test('the default icon is stored as absent', () => {
  expect(appearanceToCache({ ...computedNode, icon: DEFAULT_ICON })).toEqual({
    color: 'oklch(0.464 0.14 123)',
  })
})

test.each(['input', 'output'] as const)('%s nodes are never cached', (type) => {
  expect(appearanceToCache({ ...computedNode, type })).toBeUndefined()
})

test('pending nodes are not cached', () => {
  expect(appearanceToCache({ ...computedNode, pending: true })).toBeUndefined()
})

test('a node whose suggestion entry has not arrived yet is not cached', () => {
  // Until then, its colour and icon come from its type alone, and would be rewritten moments later.
  expect(appearanceToCache({ ...computedNode, suggestionPending: true })).toBeUndefined()
  expect(
    appearanceToCache({ ...computedNode, hasColorOverride: true, suggestionPending: true }),
  ).toBeUndefined()
})

test.each(['cached', 'none', 'fixed'] as const)(
  'a colour from source %s is not cached',
  (colorSource) => {
    expect(appearanceToCache({ ...computedNode, colorSource })).toBeUndefined()
  },
)

test('an unresolved group colour is not cached', () => {
  expect(
    appearanceToCache({
      ...computedNode,
      colorSource: 'group',
      resolvedColor: undefined,
    }),
  ).toBeUndefined()
  expect(
    appearanceToCache({
      ...computedNode,
      colorSource: 'group',
      resolvedColor: '',
    }),
  ).toBeUndefined()
})

test('with a colour override, only the icon is updated and a stored colour is kept', () => {
  expect(
    appearanceToCache({
      ...computedNode,
      hasColorOverride: true,
      colorSource: 'override',
      resolvedColor: '#ff0000',
      stored: { color: '#111111', icon: 'data_input' },
    }),
  ).toEqual({ color: '#111111', icon: 'table' })
  expect(
    appearanceToCache({
      ...computedNode,
      hasColorOverride: true,
      colorSource: 'override',
      resolvedColor: '#ff0000',
    }),
  ).toEqual({ icon: 'table' })
})

test('with a colour override and the default icon, nothing is written', () => {
  const appearance = appearanceToCache({
    ...computedNode,
    hasColorOverride: true,
    colorSource: 'override',
    icon: DEFAULT_ICON,
  })
  expect(appearance).toEqual({})
  expect(appearanceToWrite(appearance!, undefined, undefined)).toBeUndefined()
})

test('a group colour the sanitizer rejects is not cached', () => {
  expect(
    appearanceToCache({
      ...computedNode,
      colorSource: 'group',
      resolvedColor: 'hsl(200 50% 40%)',
      icon: 'table',
    }),
  ).toBeUndefined()
})

test('a type colour the sanitizer rejects is not cached', () => {
  expect(
    appearanceToCache({
      ...computedNode,
      colorSource: 'type',
      resolvedColor: 'hsl(200 50% 40%)',
      icon: 'table',
    }),
  ).toBeUndefined()
})

const mine = { color: 'oklch(0.464 0.14 123)', icon: 'table' } as const
const theirs = { color: '#4a7fb0', icon: 'data_input' } as const

test('a first computation that matches the stored appearance is not written', () => {
  expect(appearanceToWrite(mine, undefined, { ...mine })).toBeUndefined()
})

test('a first computation that differs from the stored appearance is written', () => {
  expect(appearanceToWrite(mine, undefined, undefined)).toEqual(mine)
  expect(appearanceToWrite(mine, undefined, theirs)).toEqual(mine)
  expect(appearanceToWrite(mine, undefined, { color: mine.color })).toEqual(mine)
})

test('an unchanged local appearance is never rewritten, even after a remote overwrite', () => {
  expect(appearanceToWrite(mine, { ...mine }, { ...mine })).toBeUndefined()
  expect(appearanceToWrite(mine, { ...mine }, theirs)).toBeUndefined()
  expect(appearanceToWrite(mine, { ...mine }, undefined)).toBeUndefined()
})

test('a changed local appearance is written, whatever is stored', () => {
  expect(appearanceToWrite(mine, theirs, theirs)).toEqual(mine)
  expect(appearanceToWrite(mine, { color: mine.color }, { color: mine.color })).toEqual(mine)
})

test('a changed local appearance that is already stored is not written again', () => {
  expect(appearanceToWrite(mine, theirs, { ...mine })).toBeUndefined()
})

test('the computed appearance does not depend on what is stored, bar an overridden colour', () => {
  expect(appearanceToCache({ ...computedNode, stored: { ...mine } })).toEqual(mine)
  expect(appearanceToCache({ ...computedNode, stored: theirs })).toEqual(mine)
})

test('a size is written when it is the first or a changed one, and removed only when it was computed', () => {
  const [mine, theirs] = [
    { bareSize: { width: 100, height: 32 } },
    { bareSize: { width: 105, height: 32 } },
  ]
  expect(sizesToWrite(mine, undefined, undefined)).toBe(true)
  expect(sizesToWrite(mine, undefined, theirs)).toBe(true)
  expect(sizesToWrite(mine, theirs, mine)).toBe(false)
  expect(sizesToWrite(mine, mine, theirs)).toBe(false)
  expect(sizesToWrite({ ...mine, openSize: { width: 200, height: 300 } }, mine, mine)).toBe(true)
  expect(sizesToWrite({}, mine, mine)).toBe(true)
  // The project was opened with it: another client may have the node pushed.
  expect(sizesToWrite({}, undefined, mine)).toBe(false)
  expect(sizesToWrite({}, undefined, mine, true)).toBe(true)
})

describe('when sizes are written', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const size = (width: number) => ({ bareSize: { width, height: 32 } })
  const id = 'a' as NodeId

  function setup(first?: number) {
    const nodes = new Map([[id, { cachedAppearance: undefined as CachedAppearance | undefined }]])
    const graph = shallowReactive({
      db: { nodeIdToNode: nodes },
      sizesToCache: first == null ? undefined : new Map([[id, size(first)]]),
      canSaveSizes: true,
      setNodeCachedAppearances: vi.fn((_, sizes: Map<NodeId, CachedAppearance>) => {
        for (const [id, cachedAppearance] of sizes) nodes.set(id, { cachedAppearance })
      }),
    })
    const scope = effectScope()
    onTestFinished(() => scope.stop())
    scope.run(() =>
      useNodeAppearanceCache(
        graph as never,
        () => undefined,
        () => false,
      ),
    )
    const compute = async (width: number | undefined, ms: number) => {
      graph.sizesToCache =
        width == null ? undefined : new Map(nodes.has(id) ? [[id, size(width)]] : [])
      await vi.advanceTimersByTimeAsync(ms)
    }
    const written = () =>
      graph.setNodeCachedAppearances.mock.calls.map(([, sizes]) => sizes.get(id))
    return { nodes, compute, written }
  }

  test('sizes that are there from the start', async () => {
    const { written } = setup(100)
    await vi.advanceTimersByTimeAsync(SIZES_SETTLE_MS)
    expect(written()).toEqual([size(100)])
  })

  test('not when they are unknown again before the time is over', async () => {
    const { compute, written } = setup(100)
    await vi.advanceTimersByTimeAsync(SIZES_SETTLE_MS / 2)
    await compute(undefined, 5 * SIZES_SETTLE_MS)
    expect(written()).toEqual([])
    await compute(100, SIZES_SETTLE_MS)
    expect(written()).toEqual([size(100)])
  })

  test('the same sizes worked out again do not put it off', async () => {
    const { compute, written } = setup(100)
    for (let i = 0; i < 4; i++) await compute(100, SIZES_SETTLE_MS / 4)
    expect(written()).toEqual([size(100)])
  })

  test('a node that was away counts as new', async () => {
    const { nodes, compute, written } = setup(100)
    await vi.advanceTimersByTimeAsync(SIZES_SETTLE_MS)
    nodes.delete(id)
    await compute(100, SIZES_SETTLE_MS)
    // Back, with what another client saved of it.
    nodes.set(id, { cachedAppearance: size(120) })
    await compute(undefined, SIZES_SETTLE_MS)
    await compute(100, SIZES_SETTLE_MS)
    expect(written()).toEqual([size(100), size(100)])
  })
})
