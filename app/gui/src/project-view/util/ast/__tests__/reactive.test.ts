import { assert, assertDefined } from '@/util/assert'
import { Ast } from '@/util/ast'
import { reactiveModule } from '@/util/ast/reactive'
import * as iter from 'enso-common/src/utilities/data/iter'
import { expect, test, vi } from 'vitest'
import { computed, effectScope, nextTick, watch, watchEffect } from 'vue'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { textChangeToEdits } from 'ydoc-shared/util/data/text'
import * as Y from 'yjs'

function getAppAtModuleRoot(module: Ast.MutableModule) {
  const root = module.root()
  assert(root instanceof Ast.MutableBodyBlock)
  const expressionStatement = iter.first(root.statements())
  assert(expressionStatement instanceof Ast.MutableExpressionStatement)
  const app2 = expressionStatement.expression
  assert(app2 instanceof Ast.MutableApp)
  return app2
}

test('Module reactivity: applyEdit', async () => {
  const beforeEdit = Ast.parseModule('func arg1 arg2')

  const module = reactiveModule(new Y.Doc(), () => {})
  module.applyEdit(beforeEdit.module)
  expect(module.root()?.code()).toBe(beforeEdit.code())

  const app2 = getAppAtModuleRoot(module)
  let app2Code: string | undefined = undefined
  watchEffect(() => (app2Code = app2.argument.code()))
  expect(app2Code).toBe('arg2')

  const edit = beforeEdit.module.edit()
  const editApp2 = getAppAtModuleRoot(edit)
  const newArg = Ast.Ident.tryParse('newArg', edit)
  assertDefined(newArg)
  expect(newArg).toBeDefined()
  editApp2.setArgument(newArg)
  const codeAfterEdit = 'func arg1 newArg'
  expect(edit.root()?.code()).toBe(codeAfterEdit)

  module.applyEdit(edit)
  expect(app2Code).toBe('arg2')
  await nextTick()
  expect(app2Code).toBe('newArg')
})

test('Module reactivity: Direct Edit', async () => {
  const beforeEdit = Ast.parseModule('func arg1 arg2')

  const module = reactiveModule(new Y.Doc(), () => {})
  module.applyEdit(beforeEdit.module)
  expect(module.root()?.code()).toBe(beforeEdit.code())

  const app2 = getAppAtModuleRoot(module)
  let app2Code: string | undefined = undefined
  watchEffect(() => (app2Code = app2.argument.code()))
  expect(app2Code).toBe('arg2')

  app2.setArgument(Ast.Ident.tryParse('newArg', module)!)
  const codeAfterEdit = 'func arg1 newArg'
  expect(module.root()?.code()).toBe(codeAfterEdit)

  expect(app2Code).toBe('arg2')
  await nextTick()
  expect(app2Code).toBe('newArg')
})

test('Module reactivity: Tracking access to ancestors', async () => {
  const beforeEdit = Ast.parseModule('main = 23\nother = f')

  const module = reactiveModule(new Y.Doc(), () => {})
  module.applyEdit(beforeEdit.module)
  expect(module.root()!.code()).toBe(beforeEdit.code())

  const block = module.root()
  assert(block instanceof Ast.MutableBodyBlock)

  const [func, otherFunc] = block.statements()
  assert(func instanceof Ast.MutableFunctionDef)
  assert(otherFunc instanceof Ast.MutableFunctionDef)
  expect(func.name.code()).toBe('main')
  expect(otherFunc.name.code()).toBe('other')
  const expression = iter.first(func.bodyExpressions())
  assert(!!expression?.isExpression())
  expect(expression.code()).toBe('23')
  const otherExpression = iter.first(otherFunc.bodyExpressions())
  assert(!!otherExpression?.isExpression())
  expect(otherExpression.code()).toBe('f')

  let parentAccesses = 0
  watchEffect(() => {
    expect(expression.parent()).toBeDefined()
    parentAccesses += 1
  })
  expect(parentAccesses).toBe(1)

  const edit = beforeEdit.module.edit()
  const replacementValue = Ast.parseExpression('replacement', edit)
  assertDefined(replacementValue)
  const taken = edit.getVersion(expression).replaceValue(replacementValue)
  edit.getVersion(otherExpression).updateValue((oe) => Ast.App.positional(oe, taken, edit))
  module.applyEdit(edit)

  expect(module.root()?.code()).toBe('main = replacement\nother = f 23')
  expect(parentAccesses).toBe(1)
  await nextTick()
  expect(parentAccesses).toBe(2)
})

/**
 * Why the AST must not be watched synchronously (see `reactiveModule`): Vue runs a `flush: 'sync'`
 * watcher inside Yjs's integration of an update, as the fields of the module's nodes change. A
 * throw from a computed it reads is not caught by Vue there: it leaves Yjs's integration, which
 * stops, and the rest of the update never reaches the module. The module is left with nodes that
 * point at children that are not there. This is how a synchronous watcher of a node's message (it
 * read a body node's frame and expression ids, in the middle of the update) corrupted the module
 * when a line of an open function frame was replaced in the code editor (real-engine run 4, R1).
 */
test('Module reactivity: a reader that throws inside an update stops the update half-way', () => {
  const code = [
    'main =',
    '    prices = [12.5, 8, 20]',
    '    rate = 1.2',
    '    result = prices.map item->',
    '        gross = item * rate',
    '        gross.round',
    '    result',
    '',
  ].join('\n')
  const before = Ast.parseModule(code)
  const doc = new Y.Doc()
  const module = reactiveModule(doc, () => {})
  module.applyEdit(before.module)
  const edit = module.edit()
  const after = code.replace('gross = item * rate', 'gross = item * 3')
  edit.applyTextEdits(textChangeToEdits(before.code(), after), module)
  expect(edit.root()?.code()).toBe(after)

  // A reader of the AST that fails when it reads in the middle of an update, as the readers of a
  // half-updated tree do (`id in module`, `reading 'whitespace'`).
  let integrating = false
  doc.on('beforeTransaction', (transaction: Y.Transaction) => {
    if (!transaction.local) integrating = true
  })
  doc.on('beforeObserverCalls', () => (integrating = false))
  const block = module.root()!
  const read = computed(() => {
    const printed = block.code()
    if (integrating) throw new Error('read in the middle of an update')
    return printed
  })
  const scope = effectScope()
  scope.run(() => watch([read], () => {}, { flush: 'sync' }))
  expect(() => module.applyEdit(edit)).toThrow('read in the middle of an update')
  scope.stop()
  // Only part of the edit reached the module: Yjs integrated the edit's changes up to the throw,
  // and the rest is lost (not even pending, so no later update brings it).
  const editDoc = (edit as unknown as { nodes: Y.Map<unknown> }).nodes.doc!
  const clock = (of: Y.Doc) =>
    Y.decodeStateVector(Y.encodeStateVector(of)).get(editDoc.clientID) ?? 0
  expect(clock(doc)).toBeLessThan(clock(editDoc))
  // With nothing reading in the middle of it, the same update leaves the module as edited.
  const healthy = reactiveModule(new Y.Doc(), () => {})
  healthy.applyEdit(before.module)
  const healthyRoot = healthy.root()!
  const scope2 = effectScope()
  const read2 = computed(() => healthyRoot.code())
  scope2.run(() => watch([read2], () => {}))
  healthy.applyEdit(edit)
  scope2.stop()
  expect(healthy.root()?.code()).toBe(after)
})

test('Module reactivity: widget metadata removed, also by an undo', async () => {
  const doc = new Y.Doc()
  const module = reactiveModule(doc, () => {})
  module.applyEdit(Ast.parseModule('func arg1 arg2').module)
  const app = getAppAtModuleRoot(module)
  let seen: unknown
  watchEffect(() => (seen = app.widgetMetadata('Widget')))
  const undo = new NodesUndoManager(doc.getMap('nodes'))

  app.setWidgetMetadata('Widget', { open: true })
  await nextTick()
  expect(seen).toEqual({ open: true })
  undo.undo()
  await nextTick()
  expect(seen).toBeUndefined()
  undo.redo()
  await nextTick()
  expect(seen).toEqual({ open: true })
  app.mutableWidgetsMetadata().delete('Widget')
  await nextTick()
  expect(seen).toBeUndefined()
  // Written again after it was removed.
  app.setWidgetMetadata('Widget', { open: false })
  await nextTick()
  expect(seen).toEqual({ open: false })
})

const method = (lines: string) => `main =\n    ${lines}\n`

function lineExpression(module: Ast.MutableModule, name: string): Ast.MutableExpression {
  const root = module.root()
  assert(root instanceof Ast.MutableBodyBlock)
  const [main] = [...root.statements()]
  assert(main instanceof Ast.MutableFunctionDef && main.body instanceof Ast.MutableBodyBlock)
  for (const line of main.body.statements())
    if (line instanceof Ast.MutableAssignment && line.pattern.code() === name)
      return line.expression
  throw new Error(`no line ${name}`)
}

/**
 * Merge two edits that move one expression, each to another line, so that the tree needs a copy of
 * it. The GUI and the server make the copy at once, under one id, and get each other's.
 */
function repairedByBoth() {
  const base = new Y.Doc()
  new Ast.MutableModule(base).syncToCode(method('x = foo 1\n    y = bar\n    z = baz'))
  const fork = () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(base))
    return doc
  }
  const moves = ['y', 'z'].map((to) => {
    const doc = fork()
    const other = new Ast.MutableModule(doc)
    lineExpression(other, to).replace(lineExpression(other, 'x').take())
    return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(base))
  })
  const gui = fork()
  const module = reactiveModule(gui, () => {})
  Y.applyUpdate(gui, Y.mergeUpdates(moves))
  const server = fork()
  new Ast.MutableModule(server).applyUpdate(Y.mergeUpdates(moves), 'remote')

  const ownCopies = ['y', 'z'].map((name) => lineExpression(module, name).fields)
  Y.applyUpdate(gui, Y.encodeStateAsUpdate(server))
  const isReplaced = ['y', 'z'].some(
    (name, i) => lineExpression(module, name).fields !== ownCopies[i],
  )
  return { module, isReplaced }
}

test('A copy that the server put in place of the one the GUI made is reactive', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // Yjs keeps the copy of the higher client id, and the ids are random.
  let repaired = repairedByBoth()
  for (let attempt = 0; attempt < 50 && !repaired.isReplaced; attempt++) repaired = repairedByBoth()
  const { module, isReplaced } = repaired
  expect(isReplaced).toBe(true)
  expect(module.root()!.code()).toBe(method('x = _\n    y = foo 1\n    z = foo 1'))
  for (const name of ['y', 'z']) {
    const code = computed(() => lineExpression(module, name).code())
    const color = computed(() => lineExpression(module, name).nodeMetadata.get('colorOverride'))
    expect([code.value, color.value]).toEqual(['foo 1', undefined])
    // Changes of the copy itself, not of the line that holds it.
    const edit = module.edit()
    const call = lineExpression(edit, name)
    assert(call instanceof Ast.MutableApp)
    call.argument.replace(Ast.parseExpression('2', edit)!)
    call.setNodeMetadata({ colorOverride: 'red' })
    module.applyEdit(edit)
    expect([code.value, color.value]).toEqual(['foo 2', 'red'])
  }
  vi.restoreAllMocks()
})
