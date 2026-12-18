import { expect, test } from 'vitest'
import { assert } from '../../util/assert'
import { SourceRange, SourceRangeEdit } from '../../util/data/text'
import { parseModule } from '../parse'
import { type Ast, Assignment, BodyBlock, FunctionDef, Group, TextLiteral } from '../tree'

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

// Dedenting the lambda's last line: retained-code matching maps the old assignment's span (which
// ended at `e`) to the smallest new node enclosing it, the method's body block: a type mismatch, so
// no match. The changed subtree has no equal hash for movement matching, and there is no candidate.
// The line is matched by the pattern it binds (line matching), which was a known defect before.
test('Host of a lambda keeps its id: the last line dedented out of the lambda', () =>
  expectHostKeepsId('        e', '    e'))

// A node's frame state (open flag, shown call, size) is its root expression's metadata. An edit of
// the text can make another expression the root, one the sync reuses from an earlier state of the
// line and which still carries the frame state it had then. The line's state is the outgoing
// root's, in every field, including those the outgoing root does not have.
function lineExpression(root: Ast | undefined, name: string) {
  assert(root instanceof BodyBlock)
  const main = [...root.statements()][0]
  assert(main instanceof FunctionDef)
  const body = main.body
  assert(body instanceof BodyBlock)
  for (const stmt of body.statements())
    if (stmt instanceof Assignment && stmt.pattern.code() === name) return stmt.expression
  throw new Error(`no line ${name}`)
}
const frameState = (root: Ast | undefined, name: string) => {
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
  const idBefore = lineExpression(edit.root(), 'result').externalId

  edit.getVersion(root).syncToCode(hostLine('(prices.map item-> item)'))
  const wrapped = edit.root()!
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
  const group = edit.getVersion(lineExpression(edit.root(), 'result')).mutableNodeMetadata()
  group.set('frame', { open: false })
  group.set('frameCall', undefined)
  group.set('frameSize', undefined)
  // The parentheses are removed: the call is the root again.
  edit.getVersion(edit.root()!).syncToCode(hostLine('prices.map item-> item'))
  const unwrapped = edit.root()!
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
  const withArgument = edit.getVersion(lineExpression(edit.root(), 'result')).mutableNodeMetadata()
  expect(withArgument.get('frame')).toEqual({ open: false })
  withArgument.set('frame', { open: true })
  // The argument is deleted in the code editor.
  edit.getVersion(edit.root()!).syncToCode(hostLine('prices.map (x-> x)'))
  expect(frameState(edit.root(), 'result').frame).toEqual({ open: true })
})

// One edit of the text may exchange the expressions of two lines. Each line keeps its identity and
// its node state: what a line had is read before any line is changed.
const twoLines = (first: string, second: string) => `main =\n    ${first}\n    ${second}\n`
const CALL = 'xs.map (item-> item)'
function swapRightHandSides(code: string) {
  const zero = code.indexOf('= 0') + 2
  const call = code.indexOf(CALL)
  const edits = [
    SourceRangeEdit.replace(SourceRange.unsafeFromBounds(zero, zero + 1), CALL),
    SourceRangeEdit.replace(SourceRange.unsafeFromBounds(call, call + CALL.length), '0'),
  ]
  return edits.sort((a, b) => a.from - b.from)
}

test.each([
  { name: 'the line with the frame second', before: twoLines('a = 0', `b = ${CALL}`) },
  { name: 'the line with the frame first', before: twoLines(`b = ${CALL}`, 'a = 0') },
])(
  'Two lines whose expressions are exchanged in one edit keep their own state, $name',
  ({ before }) => {
    const root = parseModule(before)
    const edit = root.module.edit()
    const a = edit.getVersion(lineExpression(root, 'a'))
    const b = edit.getVersion(lineExpression(root, 'b'))
    const idA = a.externalId
    const idB = b.externalId
    a.mutableNodeMetadata().set('position', { x: 10, y: 20 })
    b.mutableNodeMetadata().set('position', { x: 30, y: 40 })
    b.mutableNodeMetadata().set('frame', { open: true })
    b.mutableNodeMetadata().set('frameCall', 2)
    b.mutableNodeMetadata().set('frameSize', { width: 400, height: 300 })

    edit.getVersion(root).applyTextEdits(swapRightHandSides(before))
    const after = edit.root()!
    expect(after.code()).toBe(before.replace('= 0', '= @').replace(CALL, '0').replace('@', CALL))
    const newA = lineExpression(after, 'a')
    const newB = lineExpression(after, 'b')
    expect(newA.code()).toBe(CALL)
    expect(newB.code()).toBe('0')
    expect(newA.externalId).toBe(idA)
    expect(newB.externalId).toBe(idB)
    expect(newA.nodeMetadata.get('position')).toEqual({ x: 10, y: 20 })
    expect(newB.nodeMetadata.get('position')).toEqual({ x: 30, y: 40 })
    expect(frameState(after, 'a')).toEqual({
      frame: undefined,
      frameCall: undefined,
      frameSize: undefined,
    })
    expect(frameState(after, 'b')).toEqual({
      frame: { open: true },
      frameCall: 2,
      frameSize: { width: 400, height: 300 },
    })
  },
)

// A selection that holds the `=` of a line replaced by other text: the old assignment's own code
// is not all kept, and the new one is no bigger version of it, so neither matching rule pairs them.
// The line is the same line all the same: it binds the same name.
function replaceSelection(root: Ast, from: string, to: string) {
  const code = root.code()
  const start = code.indexOf(from)
  assert(start >= 0)
  return [SourceRangeEdit.replace(SourceRange.unsafeFromBounds(start, start + from.length), to)]
}

test('A line whose expression is replaced with its `=` in one selection keeps its identity and state', () => {
  const call = 'prices.map item-> item'
  const root = parseModule(hostLine(call))
  const edit = root.module.edit()
  const metadata = edit.getVersion(lineExpression(root, 'result')).mutableNodeMetadata()
  metadata.set('position', { x: 10, y: 20 })
  metadata.set('frame', { open: true })
  const idBefore = lineExpression(edit.root(), 'result').externalId

  // As the code editor commits: on a fork, with the module before the edit as the metadata source.
  const wrap = edit.edit()
  wrap
    .getVersion(wrap.root()!)
    .applyTextEdits(replaceSelection(wrap.root()!, `= ${call}`, `= (${call})`), edit)
  const wrapped = wrap.root()!
  expect(wrapped.code()).toBe(hostLine(`(${call})`))
  expect(lineExpression(wrapped, 'result').externalId).toBe(idBefore)
  expect(lineExpression(wrapped, 'result').nodeMetadata.get('position')).toEqual({ x: 10, y: 20 })
  expect(frameState(wrapped, 'result').frame).toEqual({ open: true })
  // Closed while in parentheses; then the parentheses go, in one selection again.
  wrap
    .getVersion(lineExpression(wrap.root(), 'result'))
    .mutableNodeMetadata()
    .set('frame', { open: false })
  const next = wrap.edit()
  next
    .getVersion(next.root()!)
    .applyTextEdits(replaceSelection(next.root()!, `= (${call})`, `= ${call}`), wrap)
  const unwrapped = next.root()!
  expect(unwrapped.code()).toBe(hostLine(call))
  expect(lineExpression(unwrapped, 'result').externalId).toBe(idBefore)
  expect(frameState(unwrapped, 'result').frame).toEqual({ open: false })
})

test('A whole statement replaced in one selection keeps the identity and state of the line it names', () => {
  const before =
    'main =\n    indexed = prices.map_with_index index-> item->\n        index * item\n    indexed\n'
  const root = parseModule(before)
  const edit = root.module.edit()
  const metadata = edit.getVersion(lineExpression(root, 'indexed')).mutableNodeMetadata()
  metadata.set('position', { x: 10, y: 20 })
  metadata.set('frame', { open: true })
  const idBefore = lineExpression(edit.root(), 'indexed').externalId
  const statement = 'indexed = prices.map_with_index index-> item->\n        index * item'
  const replacement = 'indexed = prices.map_with_index index-> item->\n        index + item'
  const retype = edit.edit()
  retype
    .getVersion(retype.root()!)
    .applyTextEdits(replaceSelection(retype.root()!, statement, replacement), edit)
  const after = retype.root()!
  expect(after.code()).toBe(before.replace(statement, replacement))
  expect(lineExpression(after, 'indexed').externalId).toBe(idBefore)
  expect(frameState(after, 'indexed').frame).toEqual({ open: true })
})

test('Every field of a node’s state follows the line to its new root expression', () => {
  const root = parseModule('main =\n    a = foo\n')
  const edit = root.module.edit()
  const metadata = edit.getVersion(lineExpression(root, 'a')).mutableNodeMetadata()
  const displaced = { home: { x: 1, y: 2 }, at: { x: 1, y: 50 }, by: [] }
  metadata.set('position', { x: 1, y: 50 })
  metadata.set('colorOverride', '#123456')
  metadata.set('displayMode', 'collapsed')
  metadata.set('cachedAppearance', { color: '#123456', icon: 'data' })
  metadata.set('displaced', displaced)
  edit.getVersion(root).syncToCode('main =\n    a = foo 1\n')
  const after = lineExpression(edit.root(), 'a')
  expect(after.code()).toBe('foo 1')
  expect(after.nodeMetadata.get('colorOverride')).toBe('#123456')
  expect(after.nodeMetadata.get('displayMode')).toBe('collapsed')
  expect(after.nodeMetadata.get('cachedAppearance')).toEqual({ color: '#123456', icon: 'data' })
  expect(after.nodeMetadata.get('displaced')).toEqual(displaced)
  // And a field the line no longer has does not come back with a reused expression.
  edit
    .getVersion(lineExpression(edit.root(), 'a'))
    .mutableNodeMetadata()
    .set('colorOverride', undefined)
  edit.getVersion(edit.root()!).syncToCode('main =\n    a = foo\n')
  const back = lineExpression(edit.root(), 'a')
  expect(back.code()).toBe('foo')
  expect(back.nodeMetadata.get('colorOverride')).toBeUndefined()
  expect(back.nodeMetadata.get('displayMode')).toBe('collapsed')
})
