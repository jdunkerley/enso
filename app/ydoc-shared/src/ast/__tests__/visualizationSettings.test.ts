import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { NodesUndoManager } from '../../nodesUndoManager'
import { assert } from '../../util/assert'
import { defaultLocalOrigin } from '../../yjsModel'
import { MutableModule } from '../mutableModule'
import { parseBlock } from '../parse'
import { Assignment, BodyBlock, visitRecursive, type Ast, type MutableAssignment } from '../tree'
import {
  setVisualizationSettings,
  visualizationSettingKey,
  visualizationSettingsOf,
} from '../visualizationSettings'

const SCATTER = { module: { kind: 'Builtin' as const }, name: 'Scatter Plot' }
const X = visualizationSettingKey(SCATTER, 'xColumn')
const Y_LABEL = visualizationSettingKey(SCATTER, 'yLabel')

function assignments(root: Ast | undefined) {
  assert(root != null)
  const found: MutableAssignment[] = []
  visitRecursive(root, (ast) => {
    if (ast instanceof Assignment) found.push(ast as MutableAssignment)
    return true
  })
  return found
}

const CODE = 'main =\n    table = data.read\n    table\n'

/** A module of `CODE` whose `table` node has a choice of x. */
function withChoice() {
  const ydoc = new Y.Doc()
  const module = new MutableModule(ydoc)
  const edit = module.edit()
  edit.setRoot(parseBlock(CODE, edit))
  module.applyEdit(edit)
  assignments(module.root())[0]!.expression.setWidgetMetadata(X, 'spend')
  return { module, ydoc }
}

const settingsOfTable = (module: MutableModule) =>
  visualizationSettingsOf(assignments(module.root())[0]!.expression)

test('a key names the visualization and where it comes from', () => {
  expect(X).toBe('visualization:Builtin/Scatter Plot:xColumn')
  expect(
    visualizationSettingKey(
      { module: { kind: 'Library', name: 'Standard.Image' }, name: 'Image' },
      'zoom',
    ),
  ).toBe('visualization:Library/Standard.Image/Image:zoom')
})

test('setting the settings leaves the other widget metadata', () => {
  const { module } = withChoice()
  const expression = assignments(module.root())[0]!.expression
  expression.setWidgetMetadata('ArgumentRows', { open: true })
  setVisualizationSettings(expression, { [Y_LABEL]: 'sales' })
  expect(visualizationSettingsOf(expression)).toEqual({ [Y_LABEL]: 'sales' })
  expect(expression.widgetMetadata('ArgumentRows')).toEqual({ open: true })
})

describe('a node keeps its choices when its line is written again', () => {
  test.each([
    ['the call is given an argument', 'data.read encoding'],
    ['the call is put inside another', 'clean (data.read)'],
    ['the call is chained', 'data.read . first_column'],
  ])('%s', (_, expression) => {
    const { module } = withChoice()
    const edit = module.edit()
    edit.root()!.syncToCode(CODE.replace('data.read', expression))
    module.applyEdit(edit)
    expect(assignments(module.root())[0]!.expression.code()).toBe(expression)
    expect(settingsOfTable(module)).toEqual({ [X]: 'spend' })
  })

  test('and the expression that was the line gives them up', () => {
    const { module } = withChoice()
    const edit = module.edit()
    edit.root()!.syncToCode(CODE.replace('data.read', 'clean (data.read)'))
    module.applyEdit(edit)
    const holders: string[] = []
    visitRecursive(module.root()!, (ast) => {
      if (Object.keys(visualizationSettingsOf(ast)).length) holders.push(ast.code())
      return true
    })
    expect(holders).toEqual(['clean (data.read)'])
  })
})

test('a choice of one person and another choice of another are both kept', () => {
  const { module: first, ydoc: firstDoc } = withChoice()
  const secondDoc = new Y.Doc()
  const second = new MutableModule(secondDoc)
  const sync = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdateV2(to, Y.encodeStateAsUpdateV2(from), 'remote')
  sync(firstDoc, secondDoc)
  assignments(first.root())[0]!.expression.setWidgetMetadata(X, 'sales')
  assignments(second.root())[0]!.expression.setWidgetMetadata(Y_LABEL, 'sales')
  sync(firstDoc, secondDoc)
  sync(secondDoc, firstDoc)
  for (const module of [first, second])
    expect(settingsOfTable(module)).toEqual({ [X]: 'sales', [Y_LABEL]: 'sales' })
})

test('a choice is undone by the undo of the node edits', () => {
  const { module, ydoc } = withChoice()
  const nodes = ydoc.getMap('nodes')
  const undo = new NodesUndoManager(nodes, { trackedOrigins: new Set([defaultLocalOrigin]) })
  module.transact(
    () => assignments(module.root())[0]!.expression.setWidgetMetadata(X, 'sales'),
    defaultLocalOrigin,
  )
  undo.undo()
  expect(settingsOfTable(module)).toEqual({ [X]: 'spend' })
  undo.redo()
  expect(settingsOfTable(module)).toEqual({ [X]: 'sales' })
  assert(module.root() instanceof BodyBlock)
})
