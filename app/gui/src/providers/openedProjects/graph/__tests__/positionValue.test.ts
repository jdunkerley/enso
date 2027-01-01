/** @file What a write of a node's place does to the other parts of its saved position. */
import {
  SAVED_PUSHES,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { SourceRange } from 'ydoc-shared/util/data/text'
import type { ExternalId } from 'ydoc-shared/yjsModel'

const CODE = `main =
    a = f 11
    b = f 22
    b
`

test('a node that is put where it is keeps its contacts and its earlier home; a moved one does not', () => {
  const rangeOf = (text: string) => {
    const from = CODE.indexOf(text)
    return SourceRange.unsafeFromBounds(from, from + text.length)
  }
  const saved = (x: number) => ({
    x,
    y: 100,
    h: 70,
    home: true as const,
    contacts: [{ id: '00000000-0000-0000-0000-000000000009' as ExternalId, gap: 5 }],
    earlier: { x: 0, y: 30 },
  })
  const { store, nodeId, mod, id } = setupFrameStore(
    CODE,
    { a: rangeOf('f 11'), b: rangeOf('f 22') },
    'a',
    undefined,
    (mod, id) => {
      mod.get(id('a')).mutableNodeMetadata().set('position', saved(0))
      mod.get(id('b')).mutableNodeMetadata().set('position', saved(300))
    },
    false,
    SAVED_PUSHES,
  )
  // Align left: the node that the other is aligned with is given its own place.
  store.setNodePositions([
    [nodeId('a'), new Vec2(0, 100)],
    [nodeId('b'), new Vec2(0, 100)],
  ])
  const position = (name: 'a' | 'b') => mod.get(id(name)).nodeMetadata.get('position')
  expect(position('a')).toEqual(saved(0))
  expect(position('b')).toEqual({ x: 0, y: 100, h: 70 })
})
