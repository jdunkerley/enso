import { assert, assertDefined } from '@/util/assert'
import { Ast } from '@/util/ast'
import { findModuleMethod } from '@/util/ast/abstract'
import { analyzeBindings, nameResolvesTo } from '@/util/ast/bindings'
import { expect, test } from 'vitest'
import { MutableModule } from 'ydoc-shared/ast'
import { SourceDocument } from 'ydoc-shared/ast/sourceDocument'
import * as Y from 'yjs'

test('Bad foreign function', () => {
  const syncModule = new MutableModule(new Y.Doc())
  const sourceDoc = SourceDocument.Empty()
  syncModule.observe((update) => sourceDoc.applyUpdate(syncModule, update))
  const code = 'foreign python wat = @@@\n    return 1\n\nmain =\n    node1 = 23'
  const edit1 = syncModule.edit()
  const root = Ast.parseBlock(code, edit1)
  edit1.setRoot(root)
  syncModule.applyEdit(edit1)
  assert(sourceDoc.text === code)
  const syncModuleRoot = syncModule.root()
  assert(syncModuleRoot instanceof Ast.BodyBlock)
  const mainMethod = findModuleMethod(syncModuleRoot, 'main')
  assertDefined(mainMethod)
  // In #12497, an assertion fails here.
  const bindings = analyzeBindings(mainMethod.statement, sourceDoc)
  expect(bindings.size).toBe(2)
})

function mainOf(code: string) {
  const syncModule = new MutableModule(new Y.Doc())
  const sourceDoc = SourceDocument.Empty()
  syncModule.observe((update) => sourceDoc.applyUpdate(syncModule, update))
  const edit = syncModule.edit()
  edit.setRoot(Ast.parseBlock(code, edit))
  syncModule.applyEdit(edit)
  const root = syncModule.root()
  assert(root instanceof Ast.BodyBlock)
  const mainMethod = findModuleMethod(root, 'main')
  assertDefined(mainMethod)
  const bindings = analyzeBindings(mainMethod.statement, sourceDoc)
  /** The `index`th AST (in source order) that is the identifier `name`. */
  const identifiers = (name: string) => {
    const found: Ast.Ast[] = []
    Ast.visitRecursive(mainMethod.statement, (ast) => {
      if (ast instanceof Ast.Ident && ast.code() === name) found.push(ast)
      return true
    })
    return found
  }
  const bindingsOf = (name: string) =>
    identifiers(name).filter((ast) => bindings.get(ast.id)?.identifier === name)
  return { identifiers, bindingsOf }
}

test("A backslash lambda's parameter hides a value of its name", () => {
  const { identifiers, bindingsOf } = mainOf('main =\n    x = 1\n    f = \\x -> x.foo y')
  const [outer] = bindingsOf('x')
  const [usageInLambda] = identifiers('y')
  expect(bindingsOf('x')).toHaveLength(2)
  expect(nameResolvesTo(usageInLambda!, outer!, bindingsOf('x'))).toBe(false)
})

test("A function's parameter is not visible in the default of an earlier one", () => {
  const { identifiers, bindingsOf } = mainOf(
    'main =\n    step = 1\n    helper (n = step) (step = 0) = n.foo other\n    helper',
  )
  const [outer] = bindingsOf('step')
  const inDefault = identifiers('step')[1]!
  const [inBody] = identifiers('other')
  expect(nameResolvesTo(inDefault, outer!, bindingsOf('step'))).toBe(true)
  expect(nameResolvesTo(inBody!, outer!, bindingsOf('step'))).toBe(false)
})

/**
 * Whether an outer `step`, written at the `at`th `step` of the code (the binding it is first) and in
 * the body (at `other`), still means the outer one.
 */
function outerStepMeant(line: string, at: number) {
  const { identifiers, bindingsOf } = mainOf(`main =\n    step = 1\n    ${line}`)
  const [outer] = bindingsOf('step')
  const [inBody] = identifiers('other')
  const meant = (place: Ast.Ast) => nameResolvesTo(place, outer!, bindingsOf('step'))
  return { inDefault: meant(identifiers('step')[at]!), inBody: meant(inBody!) }
}

test.each([
  ['a function’s own default', 'helper (step = step) = step.foo other\n    helper', 2],
  ['a backslash lambda’s own default', 'f = \\(step = step) -> step.foo other', 2],
  ['an earlier default of a backslash lambda', 'f = \\(n = step) (step = 0) -> n.foo other', 1],
  ['the own default of a typed parameter', 'f = \\(step:Integer = step) -> step.foo other', 2],
])('%s does not see the parameter, and the body does', (_, line, at) => {
  expect(outerStepMeant(line, at)).toEqual({ inDefault: true, inBody: false })
})

test.each([
  ['an operator lambda', 'f = step -> step.foo other'],
  ['a `case` arm', 'f = case 1 of\n        step -> step.foo other'],
  ['a function’s bare parameter', 'helper step = step.foo other\n    helper'],
  ['a backslash lambda’s bare parameter', 'f = \\step -> step.foo other'],
])('the parameter of %s hides the outer value in its body', (_, line) => {
  expect(outerStepMeant(line, 0).inBody).toBe(false)
})
