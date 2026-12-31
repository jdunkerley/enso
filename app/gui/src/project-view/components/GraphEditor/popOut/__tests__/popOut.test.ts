import type { GraphStore } from '$/providers/openedProjects/graph'
import type { CreationTarget } from '$/providers/openedProjects/graph/frameInsertion'
import type {
  MethodCallInfo,
  NodeBlock,
  NodeId,
} from '$/providers/openedProjects/graph/graphDatabase'
import type { ModuleStore } from '$/providers/openedProjects/module'
import type { ProjectNameStore } from '$/providers/openedProjects/projectNames'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  SuggestionKind,
  type SuggestionEntry,
} from '$/providers/openedProjects/suggestionDatabase/entry'
import {
  makeArgument,
  makeConstructor,
  makeType,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import { WidgetInput } from '$/providers/openedProjects/widgetRegistry'
import {
  insertNodeStatements,
  type NodeCreation,
  type NodeCreationOptions,
} from '@/composables/nodeCreation'
import { Ast } from '@/util/ast'
import { ArgumentInfoKey } from '@/util/callTree'
import { Vec2 } from '@/util/data/vec2'
import { parseAbsoluteProjectPathRaw, ProjectPath } from '@/util/projectPath'
import type { QualifiedName } from '@/util/qualifiedName'
import { Err, Ok, unwrap } from 'enso-common/src/utilities/data/result'
import { describe, expect, test } from 'vitest'
import { canPopOut, popOutCode, usePopOut } from '../popOut'

const DATE_PERIOD = 'Standard.Base.Data.Time.Date_Period.Date_Period'
const has = (t: string, n: string) => t === DATE_PERIOD && n === 'Month'
const noInfo = { getMethodCallInfo: (): MethodCallInfo | undefined => undefined }

function argInput(value: Ast.Ast | string | undefined): WidgetInput {
  return {
    value,
    [ArgumentInfoKey]: { info: { name: 'end' }, appKind: 0, argId: undefined },
  } as WidgetInput
}

describe('canPopOut', () => {
  test.each([
    ['Date.new 2020 1 15', true],
    ['..Month', true],
    ['42', true],
    ['date1', false],
    ['_', false],
  ])('canPopOut(%s) is %s', (code, expected) => {
    expect(canPopOut(argInput(Ast.parseExpression(code)!))).toBe(expected)
  })

  test('false for a non-argument', () => {
    expect(canPopOut(WidgetInput.FromAst(Ast.parseExpression('Date.today')!))).toBe(false)
  })

  test('false for a placeholder', () => {
    expect(canPopOut(argInput('end'))).toBe(false)
    expect(canPopOut(argInput(undefined))).toBe(false)
  })
})

const DELIMITED_FORMAT = 'Standard.Table.Delimited.Delimited_Format.Delimited_Format'
const QUOTE_STYLE = 'Standard.Table.Delimited.Quote_Style.Quote_Style'
const delimited = makeConstructor(`${DELIMITED_FORMAT}.Delimited`, {
  args: [
    makeArgument('delimiter', 'Standard.Base.Data.Text.Text'),
    { ...makeArgument('quote_style', QUOTE_STYLE), hasDefault: true },
  ],
})
const withQuotes = makeConstructor(`${QUOTE_STYLE}.With_Quotes`)
const ROWS_TO_READ = 'Standard.Table.Rows_To_Read.Rows_To_Read'
const first = makeConstructor(`${ROWS_TO_READ}.First`, {
  args: [{ ...makeArgument('rows', 'Standard.Base.Data.Numbers.Integer'), hasDefault: true }],
})

/** A graph database that knows `entry` as the call at each AST id of `calls`. */
function callDb(calls: [Ast.AstId, SuggestionEntry][]) {
  const known = new Map(calls)
  return {
    getMethodCallInfo: (id: Ast.AstId): MethodCallInfo | undefined => {
      const entry = known.get(id)
      if (entry?.kind !== SuggestionKind.Constructor) return undefined
      return {
        methodCall: {
          methodPointer: {
            module: entry.definedIn,
            definedOnType: entry.memberOf,
            name: entry.name,
          },
          // As the engine reports a constructor's bare name: none of its arguments applied.
          notAppliedArguments: entry.arguments.map((_, i) => i),
        },
        methodCallSource: id,
        suggestion: entry,
      }
    },
  }
}

/** The auto-scoped names in `e`, in order. */
function autoscoped(e: Ast.Ast): Ast.AutoscopedIdentifier[] {
  const found: Ast.AutoscopedIdentifier[] = []
  Ast.visitRecursive(e, (ast) => {
    if (ast instanceof Ast.AutoscopedIdentifier) found.push(ast)
    return true
  })
  return found
}

const names = mockProjectNameStore()
const printType = (type: ProjectPath) => names.serializeProjectPathForBackend(type)

describe('popOutCode', () => {
  test('qualifies the root', () => {
    const e = Ast.parseExpression('..Month')!
    expect(popOutCode(e, DATE_PERIOD, noInfo, has, printType)).toEqual(
      Ok({ code: 'Date_Period.Month', types: [DATE_PERIOD] }),
    )
  })
  test('an unresolved name is an error', () => {
    const e = Ast.parseExpression('..Month')!
    expect(popOutCode(e, undefined, noInfo, has, printType)).toEqual(Err('..Month'))
  })
  test.each(['Any', 'Standard.Base.Any.Any'])('an untyped root (%s) is not qualified', (t) => {
    const e = Ast.parseExpression('..Month')!
    expect(popOutCode(e, t, noInfo, has, printType)).toEqual(Err('..Month'))
  })
  test('plain code is unchanged', () => {
    const e = Ast.parseExpression('Date.new 2020 1 15')!
    expect(popOutCode(e, undefined, noInfo, has, printType)).toEqual(
      Ok({ code: 'Date.new 2020 1 15', types: [] }),
    )
  })

  test.each(['Any', 'Standard.Base.Any.Any', undefined])(
    'an argument typed %s holding ..Delimited takes the resolved constructor',
    (t) => {
      const e = Ast.parseExpression('..Delimited')!
      expect(popOutCode(e, t, callDb([[e.id, delimited]]), has, printType)).toEqual(
        Ok({ code: 'Delimited_Format.Delimited', types: [DELIMITED_FORMAT] }),
      )
    },
  )
  test('..Delimited with arguments, the info at the application', () => {
    const e = Ast.parseExpression("..Delimited ','")!
    expect(popOutCode(e, 'Any', callDb([[e.id, delimited]]), has, printType)).toEqual(
      Ok({ code: "Delimited_Format.Delimited ','", types: [DELIMITED_FORMAT] }),
    )
  })
  test('..Delimited with arguments, the info at the bare constructor', () => {
    const e = Ast.parseExpression("..Delimited ','")!
    const [head] = autoscoped(e)
    expect(popOutCode(e, 'Any', callDb([[head!.id, delimited]]), has, printType)).toEqual(
      Ok({ code: "Delimited_Format.Delimited ','", types: [DELIMITED_FORMAT] }),
    )
  })
  test('a nested auto-scoped value is typed by the resolved constructor’s argument', () => {
    const e = Ast.parseExpression("..Delimited ',' quote_style=..With_Quotes")!
    const [head] = autoscoped(e)
    expect(
      popOutCode(
        e,
        'Any',
        callDb([
          [e.id, delimited],
          [head!.id, delimited],
        ]),
        has,
        printType,
      ),
    ).toEqual(
      Ok({
        code: "Delimited_Format.Delimited ',' quote_style=Quote_Style.With_Quotes",
        types: [DELIMITED_FORMAT, QUOTE_STYLE],
      }),
    )
  })
  test('a nested auto-scoped value resolved by its own info', () => {
    const e = Ast.parseExpression("..Delimited ',' quote_style=..With_Quotes")!
    const [, inner] = autoscoped(e)
    expect(
      popOutCode(
        e,
        'Any',
        callDb([
          [e.id, delimited],
          [inner!.id, withQuotes],
        ]),
        has,
        printType,
      ),
    ).toEqual(
      Ok({
        code: "Delimited_Format.Delimited ',' quote_style=Quote_Style.With_Quotes",
        types: [DELIMITED_FORMAT, QUOTE_STYLE],
      }),
    )
  })
  test('the resolution wins over a declared union', () => {
    const e = Ast.parseExpression('..Delimited')!
    const union = `Standard.Base.Data.Text.Text | ${DELIMITED_FORMAT}`
    expect(popOutCode(e, union, callDb([[e.id, delimited]]), () => false, printType)).toEqual(
      Ok({ code: 'Delimited_Format.Delimited', types: [DELIMITED_FORMAT] }),
    )
  })
  test('without a resolution, the declared type is used', () => {
    const e = Ast.parseExpression('..Delimited')!
    expect(popOutCode(e, DELIMITED_FORMAT, noInfo, has, printType)).toEqual(
      Ok({ code: 'Delimited_Format.Delimited', types: [DELIMITED_FORMAT] }),
    )
  })
  const TEXT = 'Standard.Base.Data.Text.Text'
  const hasDelimited = (t: string, n: string) => t === DELIMITED_FORMAT && n === 'Delimited'
  test.each([
    `(${TEXT} | ${DELIMITED_FORMAT})`,
    `${TEXT} | (Standard.Base.Data.Numbers.Integer | ${DELIMITED_FORMAT})`,
    `Standard.Base.Data.Vector.Vector (${TEXT} | Standard.Base.Any.Any) | ${DELIMITED_FORMAT}`,
    `((item : ${TEXT}) -> (${TEXT} | ${TEXT})) | ${DELIMITED_FORMAT}`,
  ])('a member of the union %s is found', (union) => {
    const e = Ast.parseExpression('..Delimited')!
    expect(popOutCode(e, union, noInfo, hasDelimited, printType)).toEqual(
      Ok({ code: 'Delimited_Format.Delimited', types: [DELIMITED_FORMAT] }),
    )
  })
  test('a union inside brackets of an applied type is not the type expected', () => {
    const e = Ast.parseExpression('..Delimited')!
    const vector = `Standard.Base.Data.Vector.Vector (${TEXT} | ${DELIMITED_FORMAT})`
    expect(popOutCode(e, vector, noInfo, hasDelimited, printType)).toEqual(Err('..Delimited'))
  })
  const OTHER = 'Standard.Base.Data.Numbers.Integer'
  const bothHaveDelimited = (t: string, n: string) =>
    (t === DELIMITED_FORMAT || t === OTHER) && n === 'Delimited'
  test.each([
    `(${TEXT} -> Standard.Base.Any.Any | ${OTHER}) | ${DELIMITED_FORMAT}`,
    `(${TEXT} -> ${OTHER} | ${TEXT}) | ${DELIMITED_FORMAT}`,
    `${DELIMITED_FORMAT} | (${TEXT} -> ${TEXT} | ${OTHER})`,
  ])('a `|` inside a function type of %s makes no member', (union) => {
    const e = Ast.parseExpression('..Delimited')!
    expect(popOutCode(e, union, noInfo, bothHaveDelimited, printType)).toEqual(
      Ok({ code: 'Delimited_Format.Delimited', types: [DELIMITED_FORMAT] }),
    )
  })
  test('a function type is not the type expected', () => {
    const e = Ast.parseExpression('..Delimited')!
    const fn = `${TEXT} -> Standard.Base.Boolean.Boolean | ${DELIMITED_FORMAT}`
    expect(popOutCode(e, fn, noInfo, bothHaveDelimited, printType)).toEqual(Err('..Delimited'))
  })
  const VECTOR = 'Standard.Base.Data.Vector.Vector'
  test.each([
    `${VECTOR} ${TEXT}`,
    `${VECTOR} ${DELIMITED_FORMAT}`,
    `${VECTOR} ${TEXT} | Standard.Base.Nothing.Nothing`,
  ])('the type argument of %s is not the type expected', (type) => {
    const e = Ast.parseExpression('..Delimited')!
    expect(popOutCode(e, type, noInfo, hasDelimited, printType)).toEqual(Err('..Delimited'))
  })
  test.each([
    `${DELIMITED_FORMAT} ${TEXT}`,
    `${DELIMITED_FORMAT} (${TEXT} | ${VECTOR} ${TEXT})`,
    `${VECTOR} ${TEXT} | ${DELIMITED_FORMAT} ${TEXT}`,
  ])('the type applied in %s is the type expected', (type) => {
    const e = Ast.parseExpression('..Delimited')!
    expect(popOutCode(e, type, noInfo, hasDelimited, printType)).toEqual(
      Ok({ code: 'Delimited_Format.Delimited', types: [DELIMITED_FORMAT] }),
    )
  })
  test.each([
    `${DELIMITED_FORMAT} & ${TEXT}`,
    `${TEXT} & ${DELIMITED_FORMAT}`,
    `(${DELIMITED_FORMAT} & ${TEXT}) | ${VECTOR}`,
    `${VECTOR} ${TEXT} & (${TEXT} & ${DELIMITED_FORMAT})`,
    `(${TEXT} -> ${TEXT}) & ${DELIMITED_FORMAT} ${TEXT}`,
  ])('the type of the intersection %s with the constructor is used', (type) => {
    const e = Ast.parseExpression('..Delimited')!
    expect(popOutCode(e, type, noInfo, hasDelimited, printType)).toEqual(
      Ok({ code: 'Delimited_Format.Delimited', types: [DELIMITED_FORMAT] }),
    )
  })
  test.each([`${TEXT} & ${VECTOR}`, `(${TEXT} -> ${TEXT} & ${DELIMITED_FORMAT}) | ${VECTOR}`])(
    'no type of %s is confirmed to have the constructor',
    (type) => {
      const e = Ast.parseExpression('..Delimited')!
      expect(popOutCode(e, type, noInfo, hasDelimited, printType)).toEqual(Err('..Delimited'))
    },
  )
  test('neither a resolution nor a specific type: Err', () => {
    const e = Ast.parseExpression("..Delimited ','")!
    expect(popOutCode(e, 'Any', noInfo, has, printType)).toEqual(Err('..Delimited'))
  })
})

describe('usePopOut', () => {
  function setup(
    code: string,
    projectNames: Pick<
      ProjectNameStore,
      'parseProjectPathRaw' | 'serializeProjectPathForBackend'
    > = names,
    suggestionDb: unknown = { getEntryByProjectPath: () => undefined },
    insertReal = false,
    graphDb: (target: Ast.Expression) => ReturnType<typeof callDb> = () => noInfo,
    /** The block at the point the argument is dropped at. */
    blockAt: () => NodeBlock = () => ({ kind: 'method' }),
  ) {
    const block = Ast.parseBlock(code)
    const module = block.module
    const created: NodeCreationOptions[] = []
    let ident = 'end1'
    const createNodes = ((
      options: Iterable<NodeCreationOptions>,
      hook?: (edit: Ast.MutableModule, ids: readonly Ast.Identifier[]) => void,
    ) => {
      created.push(...options)
      // Like the real `createNodes`: the new assignment goes at the end of the body.
      if (insertReal) {
        const statements = [...options].map((o) =>
          Ast.parseBlockStatement(`${ident} = ${o.expression}`, module)!,
        )
        insertNodeStatements(block as Ast.MutableBodyBlock, statements)
      }
      hook?.(module, ident === '' ? [] : [ident as Ast.Identifier])
      return new Set()
    }) as NodeCreation['createNodes']
    const { popOut } = usePopOut({
      module: { ast: module } as Pick<ModuleStore, 'ast'>,
      graph: () =>
        ({ db: graphDb(target), blockAt }) as unknown as Pick<GraphStore, 'db' | 'blockAt'>,
      suggestionDb: suggestionDb as SuggestionDb,
      projectNames,
      createNodes,
    })
    let group: Ast.Group | undefined
    Ast.visitRecursive(block, (ast) => {
      if (ast instanceof Ast.Group) group = ast
      return true
    })
    const target = group!.expression!
    return {
      block,
      created,
      popOut: (type?: string, port: 'inner' | 'group' = 'inner') =>
        popOut(port === 'group' ? group!.id : target.id, 'end', type, Vec2.Zero),
      noIdent: () => (ident = ''),
      /** Pop the argument out of a node whose line is written in `creationTarget`. */
      popOutOf: (creationTarget: CreationTarget) =>
        popOut(target.id, 'end', undefined, Vec2.Zero, creationTarget),
    }
  }

  const HOST = '00000000-0000-0000-0000-000000000001' as NodeId
  const inFrame: CreationTarget = { block: { kind: 'frame', host: HOST } }

  test('an argument of a frame line dropped inside its frame becomes a line of the frame', () => {
    const s = setup(
      'x = Date.up_to (Date.new 2020 1 15)',
      undefined,
      undefined,
      false,
      undefined,
      () => ({
        kind: 'frame',
        host: HOST,
      }),
    )
    s.popOutOf(inFrame)
    expect(s.created).toHaveLength(1)
    expect(s.block.code().trim()).toBe('x = Date.up_to end1')
  })

  test.each([
    ['the main canvas', { kind: 'method' } as NodeBlock],
    [
      'another frame',
      { kind: 'frame', host: '00000000-0000-0000-0000-000000000002' as NodeId } satisfies NodeBlock,
    ],
  ])(
    'an argument of a frame line dropped on %s is not popped out: nothing changes',
    (_, droppedIn) => {
      // As an edge from a frame's value dropped there: the node would be a line of the frame,
      // drawn in the frame, not where it was dropped.
      const code = 'x = Date.up_to (Date.new 2020 1 15)'
      const s = setup(code, undefined, undefined, false, undefined, () => droppedIn)
      s.popOutOf(inFrame)
      expect(s.created).toEqual([])
      expect(s.block.code().trim()).toBe(code)
    },
  )

  test('an argument of a node of the method is popped out wherever it is dropped', () => {
    const s = setup(
      'x = Date.up_to (Date.new 2020 1 15)',
      undefined,
      undefined,
      false,
      undefined,
      () => ({
        kind: 'frame',
        host: HOST,
      }),
    )
    s.popOutOf({ block: { kind: 'method' } })
    expect(s.created).toHaveLength(1)
  })

  test('replaces the argument with a reference to the new node', () => {
    const s = setup('x = Date.up_to (Date.new 2020 1 15)')
    s.popOut()
    expect(s.created).toHaveLength(1)
    expect(s.created[0]).toMatchObject({ expression: 'Date.new 2020 1 15', namePrefix: 'end' })
    expect(s.created[0]!.binding).toBeUndefined()
    expect(s.block.code().trim()).toBe('x = Date.up_to end1')
  })

  test('the new node is defined before the statement that uses it', () => {
    const s = setup('y = 1\nx = Date.up_to (Date.new 2020 1 15)\nz = 2', undefined, undefined, true)
    s.popOut()
    expect(s.block.code().trim().split('\n')).toEqual([
      'y = 1',
      'end1 = Date.new 2020 1 15',
      'x = Date.up_to end1',
      'z = 2',
    ])
  })

  test('the group as the port gives the same result', () => {
    const s = setup('x = Date.up_to (Date.new 2020 1 15)')
    s.popOut(undefined, 'group')
    expect(s.created[0]).toMatchObject({ expression: 'Date.new 2020 1 15' })
    expect(s.block.code().trim()).toBe('x = Date.up_to end1')
  })

  test('a value that refers to a binding of the same name is not renamed', () => {
    const s = setup('x = Date.up_to (end.add_days 1)')
    s.popOut()
    expect(s.created[0]).toMatchObject({ expression: 'end.add_days 1', namePrefix: 'end' })
    expect(s.created[0]!.binding).toBeUndefined()
  })

  test('shows a toast and creates nothing when a name is unresolved', () => {
    const s = setup('x = Date.up_to (..Month)')
    s.popOut()
    expect(s.created).toHaveLength(0)
  })

  test('a node that could not be made leaves the argument alone', () => {
    const s = setup('x = Date.up_to (Date.new 2020 1 15)')
    s.noIdent()
    s.popOut()
    expect(s.block.code().trim()).toBe('x = Date.up_to (Date.new 2020 1 15)')
  })

  test.each([
    ['a library type', undefined, parseAbsoluteProjectPathRaw],
    [
      'a current-project type',
      'local.Proj.Kind',
      (p: string) =>
        // The current project is `local.Proj`: its paths drop the project name.
        parseAbsoluteProjectPathRaw(p).ok && p.startsWith('local.Proj.') ?
          Ok(ProjectPath.create(undefined, p.slice('local.Proj.'.length) as QualifiedName))
        : parseAbsoluteProjectPathRaw(p),
    ],
  ])('hasConstructor finds a constructor of %s', (_name, typeQn, parse) => {
    const type = typeQn ?? DATE_PERIOD
    const keys = new Set<string>()
    const db = {
      getEntryByProjectPath: (path: ProjectPath) =>
        keys.has(path.key()) ? { kind: SuggestionKind.Constructor } : undefined,
    }
    const parsing = {
      parseProjectPathRaw: parse as ProjectNameStore['parseProjectPathRaw'],
      serializeProjectPathForBackend: printType,
    }
    const path = unwrap(parsing.parseProjectPathRaw(`${type}.Month`))
    keys.add(path.key())
    const s = setup('x = Date.up_to (..Month)', parsing, db)
    // A union forces the constructor lookup; only `type` has `Month`.
    s.popOut(`Standard.Base.Other.Other | ${type}`)
    expect(s.created[0]).toMatchObject({ expression: `${type.split('.').pop()}.Month` })
  })

  test('an Any-typed ..Delimited becomes a node of its resolved type, with its import', () => {
    const db = new SuggestionDb()
    db.set(1, makeType(DELIMITED_FORMAT, { reexport: 'Standard.Table' }))
    db.set(2, delimited)
    const s = setup('x = Data.read (..Delimited)', names, db, false, (target) =>
      callDb([[target.id, delimited]]),
    )
    s.popOut('Standard.Base.Any.Any')
    expect(s.created).toHaveLength(1)
    expect(s.created[0]).toMatchObject({ expression: 'Delimited_Format.Delimited' })
    expect(s.created[0]!.requiredImports).toEqual([
      {
        kind: 'Unqualified',
        from: ProjectPath.create('Standard.Table' as QualifiedName, undefined),
        import: 'Delimited_Format',
      },
    ])
    expect(s.block.code().trim()).toBe('x = Data.read end1')
  })

  test('a ..First nested in ..Delimited becomes a node of Rows_To_Read, with its import', () => {
    // `Rows_To_Read` is not exported from `Standard.Table`'s Main: it is imported from its module.
    const db = new SuggestionDb()
    db.set(1, makeType(ROWS_TO_READ))
    db.set(2, first)
    const s = setup(
      "x = Data.read 'f.csv' (..Delimited ',' row_limit=(..First 10))",
      names,
      db,
      false,
      (target) => callDb([[target.id, first]]),
    )
    s.popOut(ROWS_TO_READ)
    expect(s.created).toHaveLength(1)
    expect(s.created[0]).toMatchObject({ expression: 'Rows_To_Read.First 10' })
    expect(s.created[0]!.requiredImports).toEqual([
      {
        kind: 'Unqualified',
        from: ProjectPath.create(
          'Standard.Table' as QualifiedName,
          'Rows_To_Read' as QualifiedName,
        ),
        import: 'Rows_To_Read',
      },
    ])
    expect(s.block.code().trim()).toBe("x = Data.read 'f.csv' (..Delimited ',' row_limit=end1)")
  })

  test('an Any-typed ..Delimited that nothing resolves makes no node', () => {
    const s = setup('x = Data.read (..Delimited)')
    s.popOut('Standard.Base.Any.Any')
    expect(s.created).toHaveLength(0)
    expect(s.block.code().trim()).toBe('x = Data.read (..Delimited)')
  })
})
