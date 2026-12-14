import { expect, test } from 'vitest'
import { assert } from '../../util/assert'
import { parseModule } from '../parse'
import { Assignment, BodyBlock, FunctionDef, TextLiteral } from '../tree'

test.each([
  {
    // (Bug #12497)
    before: 'x = """\n    \n',
    after: 'x = """\n    x\n',
  },
  {
    before: 'x = """\n    \n',
    after: 'x = """\n\n',
  },
  {
    before: 'foreign python f x = """\n    \n',
    after: 'foreign python f x = """\n    r\n',
  },
])('syncToCode', ({ before, after }) => {
  const beforeRoot = parseModule(before)
  assert(beforeRoot.code() === before)
  const codeAfter = parseModule(after).code()
  assert(codeAfter === after)
  const edit = beforeRoot.module.edit()
  edit.getVersion(beforeRoot).syncToCode(after)
  const afterRoot = edit.root()
  expect(afterRoot?.code()).toBe(after)
})

test.each(['f = """\n    \n'])('Print text literal in cloned module', (code) => {
  const beforeRoot = parseModule(code)
  assert(beforeRoot.code() === code)

  const edit = beforeRoot.module.edit()
  const afterRoot = edit.getVersion(beforeRoot)
  const lit = (block: BodyBlock) => {
    const stmt = [...block.statements()][0]
    assert(stmt instanceof FunctionDef)
    const expr = stmt.body
    assert(expr instanceof TextLiteral)
    return expr
  }
  const lit1 = lit(beforeRoot)
  const lit2 = lit(afterRoot)
  expect(lit2.code()).toBe(lit1.code())
  expect(afterRoot.code()).toBe(code)
})

// A node hosting a lambda keeps its expression's external id (which keys its node metadata: position,
// colour, frame state) when a code edit re-indents a line across the lambda's border.
const hostExternalId = (root: BodyBlock) => {
  const main = [...root.statements()][0]
  assert(main instanceof FunctionDef)
  const body = main.body
  assert(body instanceof BodyBlock)
  for (const stmt of body.statements()) {
    if (stmt instanceof Assignment && stmt.pattern.code() === 'grown')
      return stmt.expression.externalId
  }
  throw new Error('no host')
}
const lambdaHost = (lastLine: string) =>
  'main =\n    prices = [1, 2]\n    grown = prices.map item->\n        d = item + 1\n' +
  lastLine +
  '\n'
function expectHostKeepsId(before: string, after: string) {
  const beforeRoot = parseModule(lambdaHost(before))
  const idBefore = hostExternalId(beforeRoot)
  const edit = beforeRoot.module.edit()
  edit.getVersion(beforeRoot).syncToCode(lambdaHost(after))
  const afterRoot = edit.root()
  assert(afterRoot instanceof BodyBlock)
  expect(afterRoot.code()).toBe(lambdaHost(after))
  expect(hostExternalId(afterRoot)).toBe(idBefore)
}

test('Host of a lambda keeps its id: a method line indented into the lambda', () =>
  expectHostKeepsId('    e', '        e'))

// Known defect (develop too): dedenting the lambda's last line re-creates the whole host statement.
// Retained-code matching maps the old assignment's span (which ended at `e`) to the smallest new node
// enclosing it, the method's body block: a type mismatch, so no match. The changed subtree has no
// equal hash for movement matching, and there is no candidate, so `syncTree` splices in a new
// Assignment and its expression gets a new external id. Indenting works because the old span is
// enclosed by the (larger) new Assignment: a candidate match.
test.fails('Host of a lambda keeps its id: the last line dedented out of the lambda', () =>
  expectHostKeepsId('        e', '    e'),
)
