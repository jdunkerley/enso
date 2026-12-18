/** @file Setters of the tree that write spacing the plain setters cannot. */
import { expect, test } from 'vitest'
import { assert } from '../../util/assert'
import * as Ast from '../index'

function expression(code: string) {
  const parsed = Ast.parseExpression(code)
  assert(parsed != null)
  parsed.module.setRoot(parsed)
  return parsed
}

/** The applications of a call, outermost (the last argument's) first. */
function applications(call: Ast.MutableAst): Ast.MutableApp[] {
  const apps: Ast.MutableApp[] = []
  for (let app: Ast.Ast = call; app instanceof Ast.MutableApp; app = app.function) apps.push(app)
  return apps
}

// === MutableOprApp.setRhsBlock ===

/** A method whose one line is `r = xs.map <lambda>`, and that lambda. */
function lambdaInMethod(lambdaCode: string) {
  const root = Ast.parseModule(`main =\n    r = xs.map ${lambdaCode}\n`)
  let lambda: Ast.MutableOprApp | undefined
  Ast.visitRecursive(root, (ast) => {
    if (ast instanceof Ast.MutableOprApp && ast.operator.ok && ast.operator.value.code() === '->')
      lambda = ast
    return lambda == null
  })
  assert(lambda != null)
  return { root, lambda }
}

/** Move the lambda's body into a new block, and return the block (not yet the lambda's). */
function bodyAsBlock(lambda: Ast.MutableOprApp) {
  const body = lambda.rhs
  assert(body != null)
  const block = Ast.BodyBlock.new([], lambda.module)
  block.push(body.take())
  return block
}

test('setRhsBlock writes the block on the lines below the operator, with nothing after it', () => {
  const { root, lambda } = lambdaInMethod('item-> item * 2')
  lambda.setRhsBlock(bodyAsBlock(lambda))
  expect(root.code()).toBe('main =\n    r = xs.map item->\n        item * 2\n')
  // It reads back as a lambda whose body is a block of that one line.
  const reparsed = lambdaInMethod('item->\n        item * 2').lambda
  assert(reparsed.rhs instanceof Ast.BodyBlock)
  expect([...reparsed.rhs.statements()].map((line) => line.code())).toEqual(['item * 2'])
})

test('setRhs with a block would keep the space that stood before the operand', () => {
  // Why there is a setter for a block: the plain one leaves a trailing space after the operator.
  const { root, lambda } = lambdaInMethod('item-> item * 2')
  lambda.setRhs(bodyAsBlock(lambda))
  expect(root.code()).toBe('main =\n    r = xs.map item-> \n        item * 2\n')
})

test('setRhsBlock keeps the id of the expression moved into the block', () => {
  const { lambda } = lambdaInMethod('item-> item * 2')
  const bodyId = lambda.rhs!.id
  lambda.setRhsBlock(bodyAsBlock(lambda))
  assert(lambda.rhs instanceof Ast.MutableBodyBlock)
  const [line] = [...lambda.rhs.statements()]
  assert(line instanceof Ast.MutableExpressionStatement)
  expect(line.expression.id).toBe(bodyId)
})

// === MutableOprApp.setRhsSpaced ===

/** The lambda argument of `xs.map (<lambda>)`, and the whole call. */
function lambdaInCall(lambdaCode: string) {
  const call = expression(`xs.map (${lambdaCode})`)
  let lambda: Ast.MutableOprApp | undefined
  Ast.visitRecursive(call, (ast) => {
    if (ast instanceof Ast.MutableOprApp && ast.operator.ok && ast.operator.value.code() === '->')
      lambda = ast
    return lambda == null
  })
  assert(lambda != null)
  return { call, lambda }
}

test.each([
  ['written against the operator', 'x->x'],
  ['written one space after it', 'x-> x'],
  ['written two spaces after it', 'x->  x'],
])('setRhsSpaced writes the operand one space after the operator: %s', (_, code) => {
  const { call, lambda } = lambdaInCall(code)
  lambda.setRhsSpaced(Ast.parseExpression('x + 1', call.module)!)
  expect(call.code()).toBe('xs.map (x-> x + 1)')
  // It reads back as the function of `x` whose body is the sum.
  const reparsed = lambdaInCall('x-> x + 1').lambda
  expect(reparsed.lhs?.code()).toBe('x')
  expect(reparsed.rhs?.code()).toBe('x + 1')
})

test('setRhs alone would leave an operator expression against the operator, where it reads as another', () => {
  // Why there is a spaced setter: `x->x + 1` is `(x->x) + 1`.
  const { call, lambda } = lambdaInCall('x->x')
  lambda.setRhs(Ast.parseExpression('x + 1', call.module)!)
  expect(call.code()).toBe('xs.map (x->x + 1)')
  const group = Ast.parseExpression(call.code())
  assert(group instanceof Ast.App && group.argument instanceof Ast.Group)
  const read = group.argument.expression
  assert(read instanceof Ast.OprApp)
  expect(read.operator.ok && read.operator.value.code()).toBe('+')
})

// === MutableApp.setNamedArgument ===

test('setNamedArgument puts a positional argument in a named one’s place, spaced as an argument', () => {
  const call = expression('f a x=1')
  const [last] = applications(call)
  assert(last != null)
  last.setNamedArgument(undefined, Ast.parseExpression('b', call.module)!)
  expect(call.code()).toBe('f a b')
})

test('setArgument alone would write the positional argument against the function', () => {
  const call = expression('f a x=1')
  const [last] = applications(call)
  assert(last != null)
  last.setArgumentName(undefined)
  last.setArgument(Ast.parseExpression('b', call.module)!)
  expect(call.code()).toBe('f ab')
})

test('setNamedArgument puts a named argument in a positional one’s place', () => {
  const call = expression('f a b')
  const [last] = applications(call)
  assert(last != null)
  last.setNamedArgument('x' as Ast.Identifier, Ast.parseExpression('1', call.module)!)
  expect(call.code()).toBe('f a x=1')
  const reparsed = Ast.parseExpression(call.code())
  assert(reparsed instanceof Ast.App)
  expect(reparsed.argumentName?.code()).toBe('x')
  expect(reparsed.argument.code()).toBe('1')
})

test('setNamedArgument exchanges the arguments of two applications', () => {
  const call = expression('f (item-> item) x=1')
  const [last, first] = applications(call)
  assert(last != null && first != null)
  const value = last.argument.take()
  const lambda = first.argument.take()
  first.setNamedArgument('x' as Ast.Identifier, value)
  last.setNamedArgument(undefined, lambda)
  expect(call.code()).toBe('f x=1 (item-> item)')
})

test('setNamedArgument drops the parentheses that grouped the argument it replaces', () => {
  const call = expression('f a (x = g 1)')
  const [last] = applications(call)
  assert(last != null)
  // A value that needs grouping comes in parentheses of its own.
  const value = Ast.Group.new(call.module, last.argument.take())
  last.setNamedArgument('y' as Ast.Identifier, value)
  expect(call.code()).toBe('f a y=(g 1)')
  last.setNamedArgument(undefined, Ast.parseExpression('b', call.module)!)
  expect(call.code()).toBe('f a b')
  // Nor do they come back in a print that keeps what was written.
  expect(Ast.printWithSpans(call).code).toBe('f a b')
})

// === MutableBodyBlock.insert ===

function methodBlock(code: string) {
  const root = Ast.parseModule(code)
  const method = [...root.statements()][0]
  assert(method instanceof Ast.MutableFunctionDef)
  const body = method.body
  assert(body instanceof Ast.MutableBodyBlock)
  return { root, body }
}

const newLine = (module: Ast.MutableModule) =>
  Ast.Assignment.new('y' as Ast.Identifier, Ast.parseExpression('2', module)!, { edit: module })

test.each([
  ['four spaces', '    '],
  ['two spaces', '  '],
  ['six spaces', '      '],
])('insert indents the new line as the lines of the block: %s', (_, indent) => {
  const { root, body } = methodBlock(`main =\n${indent}x = 1\n${indent}x\n`)
  body.insert(1, newLine(root.module))
  expect(root.code()).toBe(`main =\n${indent}x = 1\n${indent}y = 2\n${indent}x\n`)
  const reparsed = methodBlock(root.code())
  expect([...reparsed.body.statements()].map((line) => line.code())).toEqual([
    'x = 1',
    'y = 2',
    'x',
  ])
})

test('insert at the start of a block indents the new line as the line below it', () => {
  const { root, body } = methodBlock('main =\n  x = 1\n  x\n')
  body.insert(0, newLine(root.module))
  expect(root.code()).toBe('main =\n  y = 2\n  x = 1\n  x\n')
})

test('insert into a nested block indented by six indents the new line as its lines', () => {
  const root = Ast.parseModule(
    'main =\n    r = xs.map item->\n          x = 1\n          x\n    r\n',
  )
  let block: Ast.MutableBodyBlock | undefined
  Ast.visitRecursive(root, (ast) => {
    if (ast instanceof Ast.MutableOprApp && ast.rhs instanceof Ast.MutableBodyBlock) block = ast.rhs
    return block == null
  })
  assert(block != null)
  block.insert(1, newLine(root.module))
  expect(root.code()).toBe(
    'main =\n    r = xs.map item->\n          x = 1\n          y = 2\n          x\n    r\n',
  )
})

test('insert into a block with no line prints the new line four spaces in from the block’s parent', () => {
  const { root, lambda } = lambdaInMethod('item-> item')
  lambda.setRhsBlock(Ast.BodyBlock.new([], lambda.module))
  assert(lambda.rhs instanceof Ast.MutableBodyBlock)
  lambda.rhs.insert(0, newLine(root.module))
  expect(root.code()).toBe('main =\n    r = xs.map item->\n        y = 2\n')
})

// === Indentation is compared in the columns the lexer counts (a tab is four) ===

/** A line `f = <lambda with a block body>`, parsed by itself as a pasted node's code is. */
const lambdaLine = (module: Ast.MutableModule, lambda: string) =>
  Ast.Assignment.new('f' as Ast.Identifier, Ast.parseExpression(lambda, module)!, { edit: module })

/** The lines of the block of the lambda bound to `f` in the method of `code`. */
function lambdaBodyOf(code: string): string[] {
  const { body } = methodBlock(code)
  const line = [...body.statements()].find(
    (statement) => statement instanceof Ast.Assignment && statement.pattern.code() === 'f',
  )
  assert(line instanceof Ast.Assignment)
  const lambda = line.expression
  assert(lambda instanceof Ast.OprApp && lambda.rhs instanceof Ast.BodyBlock)
  return [...lambda.rhs.statements()].map((statement) => statement.code())
}

test.each([
  // The body's own indentation has more characters than the method's, and is no deeper in columns:
  // four spaces under a tab (four columns), five under six columns.
  ['a tab', '\t', '    ', '\t    '],
  ['a tab and two spaces', '\t  ', '     ', '\t      '],
  ['two spaces and a tab', '  \t', '     ', '  \t    '],
])(
  'a block nested in a line inserted into a method indented by %s is printed deeper than the line',
  (_, indent, own, nested) => {
    const { root, body } = methodBlock(`main =\n${indent}0\n`)
    body.insert(0, lambdaLine(root.module, `x ->\n${own}x + 1`))
    expect(root.code()).toBe(`main =\n${indent}f = x ->\n${nested}x + 1\n${indent}0\n`)
    expect(lambdaBodyOf(root.code())).toEqual(['x + 1'])
    expect([...methodBlock(root.code()).body.statements()]).toHaveLength(2)
  },
)

test('a block nested in a line inserted into a tab-indented method keeps an indentation that is deeper in columns', () => {
  const { root, body } = methodBlock('main =\n\t0\n')
  body.insert(0, lambdaLine(root.module, 'x ->\n      x + 1'))
  expect(root.code()).toBe('main =\n\tf = x ->\n      x + 1\n\t0\n')
  expect(lambdaBodyOf(root.code())).toEqual(['x + 1'])
})

test.each([
  ['four spaces', '    ', 'x ->\n    x + 1', '        '],
  ['four spaces, a deeper body', '    ', 'x ->\n      x + 1', '      '],
  ['two spaces', '  ', 'x ->\n    x + 1', '    '],
])(
  'a block nested in a line inserted into a method indented by %s is printed as before',
  (_, indent, lambda, nested) => {
    const { root, body } = methodBlock(`main =\n${indent}0\n`)
    body.insert(0, lambdaLine(root.module, lambda))
    expect(root.code()).toBe(`main =\n${indent}f = x ->\n${nested}x + 1\n${indent}0\n`)
    expect(lambdaBodyOf(root.code())).toEqual(['x + 1'])
  },
)

test('a text block in a tab-indented line is printed deeper than the line', () => {
  const { root, body } = methodBlock('main =\n\t0\n')
  const text = Ast.parseExpression("'''\n    abc", root.module)!
  body.insert(0, Ast.Assignment.new('t' as Ast.Identifier, text, { edit: root.module }))
  expect(root.code()).toBe("main =\n\tt = '''\n\t    abc\n\t0\n")
})
