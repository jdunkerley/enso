import { expect, test } from 'vitest'
import * as Ast from 'ydoc-shared/ast'
import { ModuleDoc } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { applyDocumentUpdates, applyWidgetMetadataFromFile } from '../edits'
import { tryParseMetadataOrFallback } from '../fileFormat'

// The server knows nothing of these keys, as the server of an IDE that cannot make them does not.
test('widget metadata of keys the server does not know survives a load and a save', () => {
  const widgets = {
    'visualization:Builtin/Scatter Plot:xColumn': 'spend',
    'visualization:Library/Standard.Image/Image:zoom': { level: 2 },
  }
  const doc = new ModuleDoc(new Y.Doc())
  const module = new Ast.MutableModule(doc.ydoc)
  const edit = module.edit()
  edit.setRoot(Ast.parseBlock('main =\n    table = data.read\n    table\n', edit))
  module.applyEdit(edit)
  let node: Ast.Ast | undefined
  Ast.visitRecursive(module.root()!, (ast) => {
    if (ast.code() === 'data.read') node = ast
    return true
  })
  const file = tryParseMetadataOrFallback(
    JSON.stringify({ ide: { node: {}, widget: { [node!.externalId]: widgets } } }),
  ).ide

  const load = module.edit()
  applyWidgetMetadataFromFile(
    load.getVersion(module.root()!),
    () => load.getVersion(node!),
    file.widget,
  )
  module.applyEdit(load)
  const { newMetadata } = applyDocumentUpdates(
    doc,
    { code: module.root()!.code(), idMapJson: null, metadataJson: null },
    undefined,
    true,
  )
  expect(newMetadata?.widget?.[node!.externalId]).toEqual(widgets)

  // Opened again: the saved file read into a document of its own.
  const reopened = new Ast.MutableModule(new Y.Doc())
  const read = reopened.edit()
  read.setRoot(Ast.parseBlock(module.root()!.code(), read))
  let readNode: Ast.Ast | undefined
  Ast.visitRecursive(read.root()!, (ast) => {
    if (ast.code() === 'data.read') readNode = ast
    return true
  })
  // The file's id map gives the node the id it was saved under.
  read.tryGet(readNode!.id)!.setExternalId(node!.externalId)
  const saved = tryParseMetadataOrFallback(JSON.stringify({ ide: newMetadata })).ide
  applyWidgetMetadataFromFile(read.root()!, () => readNode, saved.widget)
  reopened.applyEdit(read)
  expect(Ast.visualizationSettingsOf(reopened.tryGet(readNode!.id)!)).toEqual(widgets)
})
