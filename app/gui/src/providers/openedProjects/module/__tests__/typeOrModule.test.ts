/** @file A name is a type or the module that defines it, never both (#1179): what the imports do then. */
import {
  analyzeImports,
  detectImportConflicts,
  filterOutRedundantImports,
  nameThroughModule,
  requiredImports,
  requiredImportToAst,
  staticEntryCode,
  type RequiredImport,
} from '$/providers/openedProjects/module/imports'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import { entryIsStatic } from '$/providers/openedProjects/suggestionDatabase/entry'
import {
  makeConstructor,
  makeMethod,
  makeModule,
  makeModuleMethod,
  makeStaticMethod,
  makeType,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import { Ast } from '@/util/ast'
import type { Identifier, QualifiedName } from '@/util/qualifiedName'
import { unwrap } from 'enso-common/src/utilities/data/result'
import { expect, test } from 'vitest'
import { assert } from 'ydoc-shared/util/assert'

const names = mockProjectNameStore('local', 'Project')
const path = (name: string) => unwrap(names.parseProjectPath(name as QualifiedName))
const inBase = { reexport: 'Standard.Base.Main' }
const inImage = { reexport: 'Standard.Image.Main' }
const db = SuggestionDb.createMock([
  makeModule('Standard.Base.Main'),
  makeModule('Standard.Base.Data'),
  makeModuleMethod('Standard.Base.Data.read'),
  makeModule('Standard.Base.Data.Pair'),
  makeType('Standard.Base.Data.Pair.Pair', inBase),
  makeStaticMethod('Standard.Base.Data.Pair.Pair.new'),
  makeModuleMethod('Standard.Base.Data.Pair.pair', inBase),
  makeModule('Standard.Image.Main'),
  makeModule('Standard.Image.Matrix'),
  makeType('Standard.Image.Matrix.Matrix', inImage),
  makeConstructor('Standard.Image.Matrix.Matrix.Value'),
  makeStaticMethod('Standard.Image.Matrix.Matrix.pair'),
  makeModuleMethod('Standard.Image.Matrix.helper'),
  makeModule('Standard.Table.Main'),
  makeModule('Standard.Table.Expression'),
  makeModuleMethod('Standard.Table.Expression.expr'),
  makeType('Standard.Table.Table.Table', { reexport: 'Standard.Table.Main' }),
  makeModule('Standard.Geo.Table_Extensions'),
  makeMethod('Standard.Table.Table.Table.geo_distance', {
    module: 'Standard.Geo.Table_Extensions',
  }),
  makeModule('Standard.Other.Main'),
  makeType('Standard.Other.Thing.Matrix', { reexport: 'Standard.Other.Main' }),
])

function entryOf(name: string) {
  const entry = db.getEntryByProjectPath(path(name))
  assert(entry != null)
  return entry
}
const print = (imports: RequiredImport[]) =>
  imports.map((i) => requiredImportToAst(i, names).code())

/** What picking the entry does in a module with these imports. */
function pick(name: string, ...imports: string[]) {
  const existing = [
    ...analyzeImports(Ast.parseBlock([...imports, '', 'main = 1'].join('\n')), names),
  ]
  const entry = entryOf(name)
  const required = requiredImports(db, entry)
  const conflicts = required.flatMap((r) => detectImportConflicts(db, existing, r) ?? [])
  return {
    code: entryIsStatic(entry) ? staticEntryCode(db, entry) : entry.name,
    added: conflicts.length ? [] : print(filterOutRedundantImports(existing, required)),
    conflicts,
  }
}
const BASE = 'from Standard.Base import all'

test.each([
  ['there', [BASE], []],
  ['not there', [], ['from Standard.Base import pair']],
  ['the type only', ['from Standard.Base import Pair'], ['from Standard.Base import pair']],
])('a function beside the type of its module is called by its name: %s', (_, imports, added) => {
  expect(pick('Standard.Base.Data.Pair.pair', ...imports)).toEqual({
    code: 'pair',
    added,
    conflicts: [],
  })
})

test('a function of another module is called through the module', () => {
  expect(pick('Standard.Base.Data.read')).toMatchObject({
    code: 'Data.read',
    added: ['import Standard.Base.Data'],
  })
})

test('a module that its library does not export is imported, though everything of the library is', () => {
  const LIB = 'from Standard.Table import all'
  expect(pick('Standard.Table.Expression.expr', BASE, LIB)).toEqual({
    code: 'Expression.expr',
    added: ['import Standard.Table.Expression'],
    conflicts: [],
  })
  expect(pick('Standard.Table.Expression.expr', 'import Standard.Table.Expression').added).toEqual(
    [],
  )
})

test('extension methods come with everything of their library', () => {
  const name = 'Standard.Table.Table.Table.geo_distance'
  expect(pick(name, 'from Standard.Geo import all').added).toEqual([])
  expect(pick(name, BASE).added).toEqual(['import Standard.Geo.Table_Extensions'])
})

test.each([['Standard.Image.Matrix.Matrix'], ['Standard.Image.Matrix.Matrix.Value']])(
  '%s, while its module is imported: no second import of the name',
  (name) => {
    const { added, conflicts } = pick(name, 'import Standard.Image.Matrix')
    expect(added).toEqual([])
    expect(conflicts).toMatchObject([{ pattern: 'Matrix', module: path('Standard.Image.Matrix') }])
  },
)

test.each([
  ['everything of the library', 'from Standard.Image import all', []],
  ['the type', 'from Standard.Image import Matrix', []],
  [
    'the module by another name',
    'import Standard.Image.Matrix as M',
    ['from Standard.Image import Matrix'],
  ],
])('no conflict of a type with its module: %s', (_, line, added) => {
  expect(pick('Standard.Image.Matrix.Matrix.Value', line)).toEqual({
    code: 'Matrix.Value',
    added,
    conflicts: [],
  })
})

test('a name of something else is a conflict without a module', () => {
  const { conflicts } = pick('Standard.Image.Matrix.Matrix', 'from Standard.Other import all')
  expect(conflicts).toEqual([
    { detected: true, pattern: 'Matrix', fullyQualified: path('Standard.Image.Matrix') },
  ])
})

test('a static method with the name of a function is no conflict', () => {
  const { added } = pick('Standard.Base.Data.Pair.pair', 'from Standard.Image import all')
  expect(added).toEqual(['from Standard.Base import pair'])
})

test.each([
  ['Matrix.Value 1', 'Matrix.Matrix.Value 1'],
  ['Matrix', 'Matrix.Matrix'],
  ['f Matrix (Matrix.pair x.Matrix)', 'f Matrix.Matrix (Matrix.Matrix.pair x.Matrix)'],
  ['x:Matrix', 'x:Matrix.Matrix'],
  ['Matrix.Matrix.Value 1', 'Matrix.Matrix.Value 1'],
  ['Matrix.helper', 'Matrix.helper'],
  ['Standard.Image.Matrix.Matrix.Value 1', 'Standard.Image.Matrix.Matrix.Value 1'],
  ['..Matrix', '..Matrix'],
])('a type named through its module: %s', (code, expected) => {
  const block = Ast.parseBlock(code)
  nameThroughModule(db, block, 'Matrix' as Identifier, path('Standard.Image.Matrix'))
  expect(block.code()).toBe(expected)
})
