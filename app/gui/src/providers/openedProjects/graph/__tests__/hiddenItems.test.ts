import { drawnPort, hiddenItemsPort } from '$/providers/openedProjects/graph/hiddenItems'
import type { PortId } from '@/providers/portInfo'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'

/** `code`, and the id of the (last) expression in it that is written as asked. */
function parse(code: string) {
  const root = Ast.parseExpression(code, Ast.MutableModule.Transient())!
  const find = (text: string) => {
    let found: Ast.AstId | undefined
    Ast.visitRecursive(root, (ast) => {
      if (ast.code() === text) found = ast.id
    })
    assert(found != null)
    return found
  }
  return { module: root.module, find }
}

test('an edge into an item that is not drawn ends at the count; into one that is, at its port', () => {
  const { module, find } = parse('f [a, b, g (h c)] d')
  const list = find('[a, b, g (h c)]')
  const views = new Set<PortId>([find('a'), find('b'), find('d'), hiddenItemsPort(list)])
  const drawn = (text: string) => drawnPort(find(text), module, (port) => views.has(port))
  expect(drawn('a')).toBe(find('a'))
  expect(drawn('d')).toBe(find('d'))
  expect(drawn('c')).toBe(hiddenItemsPort(list))
  expect(drawn('g (h c)')).toBe(hiddenItemsPort(list))
})

test('of nested lists, the count of the one that hides it', () => {
  const { module, find } = parse('[a, [b, c]]')
  const [outer, inner] = [find('[a, [b, c]]'), find('[b, c]')]
  const drawn = (...views: PortId[]) => drawnPort(find('c'), module, (port) => views.includes(port))
  // The inner list is drawn, and cut.
  expect(drawn(inner, hiddenItemsPort(inner))).toBe(hiddenItemsPort(inner))
  // The inner list is not drawn at all.
  expect(drawn(hiddenItemsPort(outer))).toBe(hiddenItemsPort(outer))
})

test('a port that is not drawn, though its item is, stays itself', () => {
  const { module, find } = parse('[a, g c]')
  const views = new Set<PortId>([find('g c'), hiddenItemsPort(find('[a, g c]'))])
  expect(drawnPort(find('c'), module, (port) => views.has(port))).toBe(find('c'))
  expect(drawnPort('other' as PortId, module, () => false)).toBe('other')
})
