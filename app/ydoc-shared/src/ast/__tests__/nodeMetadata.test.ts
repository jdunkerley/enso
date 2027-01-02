import { expect, test } from 'vitest'
import { isLocalUserActionOrigin, tryAsOrigin, type ExternalId } from '../../yjsModel'
import { MutableModule } from '../mutableModule'
import { parseExpression } from '../parse'
import { normalizePosition, positionEquals, type NodePositionMetadata } from '../tree'

function expression() {
  return parseExpression('a + 1', MutableModule.Transient())!
}

test('setNodeMetadata stores and serializes cachedAppearance', () => {
  const expr = expression()
  expr.setNodeMetadata({
    cachedAppearance: { color: '#4a7fb0', icon: 'table' },
  })
  expect(expr.nodeMetadata.get('cachedAppearance')).toEqual({
    color: '#4a7fb0',
    icon: 'table',
  })
  expect(expr.serializeMetadata().cachedAppearance).toEqual({
    color: '#4a7fb0',
    icon: 'table',
  })
})

test('setNodeMetadata with an undefined cachedAppearance removes it', () => {
  const expr = expression()
  expr.setNodeMetadata({ cachedAppearance: { color: '#4a7fb0' } })
  expr.setNodeMetadata({ cachedAppearance: undefined })
  expect(expr.nodeMetadata.get('cachedAppearance')).toBeUndefined()
})

test('derived metadata origin is known but is not a user action', () => {
  expect(tryAsOrigin('local:derivedMetadata')).toBe('local:derivedMetadata')
  expect(isLocalUserActionOrigin('local:derivedMetadata')).toBe(false)
})

test('auto import origin is known but is not a user action', () => {
  expect(tryAsOrigin('local:autoImport')).toBe('local:autoImport')
  expect(isLocalUserActionOrigin('local:autoImport')).toBe(false)
})

const HOME: NodePositionMetadata = {
  x: 1,
  y: 2,
  h: 50,
  w: 300,
  home: true,
  contacts: [
    { id: 'p' as ExternalId, gap: 10 },
    { id: 'q' as ExternalId, gap: null },
  ],
  earlier: { x: 1, y: 70 },
}

test('a position keeps every part, and has no key for one that is absent', () => {
  expect(normalizePosition(HOME)).toEqual(HOME)
  const bare = normalizePosition({
    x: 1,
    y: 2,
    h: undefined,
    w: undefined,
    inFrame: undefined,
    home: undefined,
    contacts: [],
    earlier: undefined,
  })
  expect(Object.keys(bare)).toEqual(['x', 'y'])
})

test('positions that differ in one part only are not equal', () => {
  expect(positionEquals(HOME, normalizePosition(HOME))).toBe(true)
  const [first, second] = HOME.contacts!
  const others: Record<string, Parameters<typeof normalizePosition>[0]> = {
    home: { ...HOME, home: undefined },
    height: { ...HOME, h: 51 },
    width: { ...HOME, w: 301 },
    'no width': { ...HOME, w: undefined },
    'no contacts': { ...HOME, contacts: undefined },
    'a contact less': { ...HOME, contacts: [first!] },
    'the gap of a contact': { ...HOME, contacts: [{ ...first!, gap: null }, second!] },
    'the node of a contact': { ...HOME, contacts: [first!, { ...second!, id: 'r' as ExternalId }] },
    'no earlier home': { ...HOME, earlier: undefined },
    'the earlier home': { ...HOME, earlier: { x: 1, y: 71 } },
  }
  for (const [part, other] of Object.entries(others)) {
    expect(positionEquals(HOME, normalizePosition(other)), part).toBe(false)
    expect(positionEquals(normalizePosition(other), HOME), part).toBe(false)
  }
})
