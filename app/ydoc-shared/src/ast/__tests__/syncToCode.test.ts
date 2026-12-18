import { expect, test } from 'vitest'
import { assert } from '../../util/assert'
import { parseModule } from '../parse'
import { Assignment, BodyBlock, FunctionDef, Group, TextLiteral } from '../tree'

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

// A node's frame state (open flag, shown call, size) is its root expression's metadata. An edit of
// the text can make another expression the root, one the sync reuses from an earlier state of the
// line and which still carries the frame state it had then. The line's state is the outgoing
// root's, in every field, including those the outgoing root does not have.
function lineExpression(root: BodyBlock | undefined, name: string) {
  assert(root instanceof BodyBlock)
  const main = [...root.statements()][0]
  assert(main instanceof FunctionDef)
  const body = main.body
  assert(body instanceof BodyBlock)
  for (const stmt of body.statements())
    if (stmt instanceof Assignment && stmt.pattern.code() === name) return stmt.expression
  throw new Error(`no line ${name}`)
}
const frameState = (root: BodyBlock | undefined, name: string) => {
  const metadata = lineExpression(root, name).nodeMetadata
  return {
    frame: metadata.get('frame'),
    frameCall: metadata.get('frameCall'),
    frameSize: metadata.get('frameSize'),
  }
}
const hostLine = (expression: string) => `main =\n    result = ${expression}\n`

test('Frame state follows the line when the text sync gives it a new root expression', () => {
  const root = parseModule(hostLine('prices.map item-> item'))
  const edit = root.module.edit()
  const metadata = edit.getVersion(lineExpression(root, 'result')).mutableNodeMetadata()
  metadata.set('frame', { open: true })
  metadata.set('frameCall', 3)
  metadata.set('frameSize', { width: 400, height: 300 })
  const idBefore = lineExpression(edit.root() as BodyBlock, 'result').externalId

  edit.getVersion(root).syncToCode(hostLine('(prices.map item-> item)'))
  const wrapped = edit.root() as BodyBlock
  expect(wrapped.code()).toBe(hostLine('(prices.map item-> item)'))
  expect(lineExpression(wrapped, 'result').externalId).toBe(idBefore)
  // The call, now inside the parentheses, no longer answers to the line's id.
  const inner = lineExpression(wrapped, 'result')
  assert(inner instanceof Group && inner.expression != null)
  expect(inner.expression.code()).toBe('prices.map item-> item')
  expect(inner.expression.externalId).not.toBe(idBefore)
  expect(frameState(wrapped, 'result')).toEqual({
    frame: { open: true },
    frameCall: 3,
    frameSize: { width: 400, height: 300 },
  })
})

test('A reused expression does not bring back the frame state it had as an earlier root', () => {
  const root = parseModule(hostLine('prices.map item-> item'))
  const edit = root.module.edit()
  // The call is the root, with an open frame of a size the user gave it.
  const call = edit.getVersion(lineExpression(root, 'result')).mutableNodeMetadata()
  call.set('frame', { open: true })
  call.set('frameCall', 3)
  call.set('frameSize', { width: 400, height: 300 })
  // The call is put in parentheses in the code editor; the frame is closed and its size reset.
  edit.getVersion(root).syncToCode(hostLine('(prices.map item-> item)'))
  const group = edit
    .getVersion(lineExpression(edit.root() as BodyBlock, 'result'))
    .mutableNodeMetadata()
  group.set('frame', { open: false })
  group.set('frameCall', undefined)
  group.set('frameSize', undefined)
  // The parentheses are removed: the call is the root again.
  edit.getVersion(edit.root()!).syncToCode(hostLine('prices.map item-> item'))
  const unwrapped = edit.root() as BodyBlock
  expect(unwrapped.code()).toBe(hostLine('prices.map item-> item'))
  expect(frameState(unwrapped, 'result')).toEqual({
    frame: { open: false },
    frameCall: undefined,
    frameSize: undefined,
  })
})

test('An argument deleted in the text leaves the frame as it was with the argument', () => {
  const root = parseModule(hostLine('prices.map (x-> x)'))
  const edit = root.module.edit()
  // Closed while the call is the root.
  edit
    .getVersion(lineExpression(root, 'result'))
    .mutableNodeMetadata()
    .set('frame', { open: false })
  // An argument is added (the call becomes the function of a new root), then the frame is opened.
  edit.getVersion(root).syncToCode(hostLine('prices.map (x-> x) on_problems=..Ignore'))
  const withArgument = edit
    .getVersion(lineExpression(edit.root() as BodyBlock, 'result'))
    .mutableNodeMetadata()
  expect(withArgument.get('frame')).toEqual({ open: false })
  withArgument.set('frame', { open: true })
  // The argument is deleted in the code editor.
  edit.getVersion(edit.root()!).syncToCode(hostLine('prices.map (x-> x)'))
  expect(frameState(edit.root() as BodyBlock, 'result').frame).toEqual({ open: true })
})
