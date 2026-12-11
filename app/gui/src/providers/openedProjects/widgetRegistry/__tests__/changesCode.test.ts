import { changesCode } from '$/providers/openedProjects/widgetRegistry'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'

const origin = '00000000-0000-0000-0000-000000000001' as Ast.AstId

test('a value update or an edit changes the code', () => {
  expect(changesCode({ directInteraction: true, portUpdate: { origin, value: '42' } })).toBe(true)
  expect(changesCode({ directInteraction: true, portUpdate: { origin, value: undefined } })).toBe(
    true,
  )
  expect(changesCode({ directInteraction: true, edit: Ast.MutableModule.Transient() })).toBe(true)
})

test('a metadata update does not change the code', () => {
  expect(
    changesCode({
      directInteraction: true,
      portUpdate: { origin, metadataKey: 'k', metadata: 1 },
    }),
  ).toBe(false)
  expect(changesCode({ directInteraction: false })).toBe(false)
})
