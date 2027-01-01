/** @file Import lines that come with pasted code: which can be added, and which are. */
import { addWrittenImports, canAddImport } from '$/providers/openedProjects/module/writtenImports'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  makeModule,
  makeModuleMethod,
  makeType,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'

const projectNames = mockProjectNameStore('local', 'Project')
const inBase = { reexport: 'Standard.Base.Main' }
const db = SuggestionDb.createMock([
  makeModule('Standard.Base.Main'),
  makeModule('Standard.Base.Data.Maybe'),
  makeType('Standard.Base.Data.Maybe.Maybe', inBase),
  makeType('Standard.Base.Data.Locale.Locale', inBase),
  makeType('Standard.Base.Data.Time.Time_Zone.Time_Zone', inBase),
  makeModule('Standard.Base.Errors.Common'),
  makeType('Standard.Base.Network.HTTP.Request.Request'),
  makeType('Standard.Base.Runtime.Ref.Ref', {
    documentation: '---\nprivate: true\n---\nA mutable reference.',
  }),
  makeModule('Standard.Examples.Main'),
  makeType('Standard.Examples.Main.Example_Error_Type', { reexport: 'Standard.Examples.Main' }),
  makeModuleMethod('Standard.Examples.Main.scratch_file'),
  makeModule('Standard.Image.Main'),
  makeType('Standard.Image.Matrix.Matrix', { reexport: 'Standard.Image.Main' }),
  makeType('Standard.Image.Image.Image', { reexport: 'Standard.Image.Main' }),
  makeType('Standard.Other.Matrix.Matrix', { reexport: 'Standard.Other.Main' }),
  makeModule('local.Project.Main', { projectNames }),
  makeType('local.Project.Main.Locale', { projectNames }),
])

function add(module: string, ...lines: string[]) {
  const root = Ast.parseModule(module)
  const leftOut = addWrittenImports(root, lines, db, projectNames)
  return { code: root.code(), leftOut: [...leftOut] }
}
const MAIN = '\nmain =\n    42\n'
const BASE = 'from Standard.Base import all\n'

test.each([
  'import Standard.Examples',
  'import Standard.Base.Errors.Common as Errors',
  'import Standard.Base.Network.HTTP.Request.Request',
  'from Standard.Image import Image, Matrix',
  'from Standard.Image import all',
  'from Standard.Examples import Example_Error_Type',
])('added after the imports that are there: %s', (line) => {
  expect(canAddImport(db, projectNames, line)).toBe(true)
  expect(add(BASE + MAIN, line)).toEqual({ code: `${BASE}${line}\n${MAIN}`, leftOut: [] })
  // In a module with none, and a second time.
  const { code } = add(MAIN, line)
  expect(code).toContain(line)
  expect(add(code, line)).toEqual({ code, leftOut: [] })
})

test.each([
  ['the same', BASE, 'from Standard.Base import all'],
  ['where it is defined', BASE, 'import Standard.Base.Data.Locale.Locale'],
  ['from its module', BASE, 'from Standard.Base.Data.Time.Time_Zone import Time_Zone'],
  ['by its name', BASE, 'from Standard.Base import Time_Zone'],
  ['the module of a type of that name', BASE, 'import Standard.Base.Data.Maybe'],
  [
    'another way to the same type',
    'from Standard.Image import Matrix\n',
    'import Standard.Image.Matrix.Matrix',
  ],
  [
    'everything, hiding nothing',
    'from Standard.Image import all\n',
    'from Standard.Image import all',
  ],
])('there already: %s', (_, imports, line) => {
  expect(add(imports + MAIN, line)).toEqual({ code: imports + MAIN, leftOut: [] })
})

test('of several names, those that are missing', () => {
  const imports = 'from Standard.Image import Matrix\n'
  expect(add(imports + MAIN, 'from Standard.Image import Image, Matrix').code).toBe(
    `${imports}from Standard.Image import Image\n${MAIN}`,
  )
})

test('something that an `import all` hides is missing', () => {
  const imports = 'from Standard.Base import all hiding Locale\n'
  const line = 'import Standard.Base.Data.Locale.Locale'
  expect(add(imports + MAIN, line).code).toBe(`${imports}${line}\n${MAIN}`)
})

test('an alias is another name: it is not there by the import of the same thing', () => {
  const imports = 'import Standard.Base.Errors.Common\n'
  const line = 'import Standard.Base.Errors.Common as Errors'
  expect(add(imports + MAIN, line).code).toContain(line)
})

test.each([
  [
    'a type of the project',
    `type Examples\n    Value${MAIN}`,
    'import Standard.Examples',
    'Examples',
  ],
  [
    'another import',
    `from Standard.Other import Matrix\n${MAIN}`,
    'from Standard.Image import Image, Matrix',
    'Matrix',
  ],
  [
    'an `import all`',
    `from Standard.Other import all\n${MAIN}`,
    'from Standard.Image import Image, Matrix',
    'Matrix',
  ],
  [
    'an alias',
    `import Standard.Image as Examples\n${MAIN}`,
    'import Standard.Examples',
    'Examples',
  ],
])('a name that is taken by %s is left out', (_, module, line, name) => {
  const { code, leftOut } = add(module, line)
  expect(leftOut).toEqual([name])
  expect(code).not.toMatch(/Standard\.Examples/)
  // What else the line imports is added.
  if (line.includes('Image,')) expect(code).toContain('from Standard.Image import Image\n')
  else expect(code).toBe(module)
})

test.each([
  ['private', 'import Standard.Base.Runtime.Ref.Ref'],
  ['not known', 'import Standard.Base.Internal.Helpers'],
  ['one of several not known', 'from Standard.Image import Image, Nonsense'],
  ['of a library that is not there', 'from Standard.Missing import all'],
  ['no import', 'x = 1'],
  ['more than an import', 'import Standard.Examples\nx = 1'],
  ['not complete', 'from Standard.Image import'],
])('cannot be added: %s', (_, line) => {
  expect(canAddImport(db, projectNames, line)).toBe(false)
})

test('what is no import adds nothing', () => {
  for (const line of ['x = 1', 'import Standard.Examples\nx = 1', '', 'from Standard.Image import'])
    expect(add(BASE + MAIN, line)).toEqual({ code: BASE + MAIN, leftOut: [] })
})
