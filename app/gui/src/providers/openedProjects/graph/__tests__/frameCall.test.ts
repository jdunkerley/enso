/** @file Which parameter of its host's call a function frame's lambda fills. */
import { parameterFilledBy, type CallSources } from '$/providers/openedProjects/graph/frameCall'
import { functionFrameOf } from '$/providers/openedProjects/graph/functionFrame'
import type { MethodCallInfo } from '$/providers/openedProjects/graph/graphDatabase'
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  makeArgument,
  makeMethod,
  makeStaticMethod,
  makeType,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { expect, test } from 'vitest'

const method = (fqn: string, ...parameters: string[]) =>
  makeMethod(fqn, { args: ['self', ...parameters].map((name) => makeArgument(name)) })

function suggestionsOf(...entries: ReturnType<typeof makeMethod | typeof makeType>[]) {
  const db = new SuggestionDb()
  entries.forEach((entry, index) => db.set(index + 1, entry))
  return db
}

/** The call `code`, its lambda, and sources in which the engine says what `infos` says. */
function callOf(
  code: string,
  options: {
    suggestions?: SuggestionDb
    /** What the engine says of an expression of the call, by its code. */
    infos?: Record<string, Omit<MethodCallInfo, 'methodCallSource'>>
    /** The types of expressions of the call, by their code. */
    types?: Record<string, string>
  } = {},
) {
  const call = Ast.parseExpression(code)
  assert(call != null)
  const frame = functionFrameOf(call)
  assert(frame != null)
  const byCode = (text: string) => {
    let found: Ast.Ast | undefined
    Ast.visitRecursive(call, (ast) => {
      if (found == null && ast.code() === text) found = ast
      return found == null
    })
    assert(found != null, `${text} in ${code}`)
    return found.id
  }
  const infos = new Map(
    Object.entries(options.infos ?? {}).map(([text, info]) => [byCode(text), info] as const),
  )
  const types = new Map(
    Object.entries(options.types ?? {}).map(([text, type]) => [byCode(text), type] as const),
  )
  const sources: CallSources = {
    graphDb: {
      getMethodCallInfo: (id) => {
        const info = infos.get(id)
        return info && { ...info, methodCallSource: id }
      },
      getExpressionInfo: (id) => {
        const type = id != null ? types.get(id as Ast.AstId) : undefined
        return type == null ? undefined : (
            ({ typeInfo: TypeInfo.fromParsedTypes([stdPath(type as never)], []) } as never)
          )
      },
    },
    suggestions: options.suggestions,
  }
  return { filled: () => parameterFilledBy(call, frame.lambda.id, sources) }
}

const VECTOR_MAP = method('Standard.Base.Data.Vector.Vector.map', 'function', 'on_problems')
const mapPointer = {
  module: stdPath('Standard.Base.Data.Vector'),
  definedOnType: stdPath('Standard.Base.Data.Vector.Vector'),
  name: 'map' as Identifier,
}
const CALL = 'prices.map (item-> item * 2) on_problems=..Ignore'

test('the engine’s information for the call says which parameter the function fills', () => {
  const { filled } = callOf(CALL, {
    infos: {
      [CALL]: {
        methodCall: { methodPointer: mapPointer, notAppliedArguments: [] },
        suggestion: VECTOR_MAP,
      },
    },
  })
  expect(filled()).toBe('function')
})

test('with nothing known of the call, nothing is known of the function', () => {
  expect(callOf(CALL).filled()).toBeUndefined()
  expect(callOf(CALL, { suggestions: suggestionsOf() }).filled()).toBeUndefined()
})

// --- R5. A call that has not run, or failed ---

test('a call the engine said nothing of is read by its name when one method has it', () => {
  const { filled } = callOf('nope.map (item-> item * 2) on_problems=..Ignore', {
    suggestions: suggestionsOf(VECTOR_MAP),
  })
  expect(filled()).toBe('function')
})

test('a receiver that is an error or a panic is read the same way', () => {
  for (const receiver of ["(Error.throw 'boom')", "(Panic.throw 'stop')"]) {
    const { filled } = callOf(`${receiver}.map (item-> item * 2) on_problems=..Ignore`, {
      suggestions: suggestionsOf(VECTOR_MAP),
    })
    expect(filled()).toBe('function')
  }
})

test('several methods of the name give the answer when they agree, and none when they do not', () => {
  const column = method('Standard.Table.Column.Column.map', 'function', 'skip_nothing')
  expect(callOf(CALL, { suggestions: suggestionsOf(VECTOR_MAP, column) }).filled()).toBe('function')
  const other = method('Standard.Base.Other.Other.map', 'on_problems', 'function')
  expect(callOf(CALL, { suggestions: suggestionsOf(VECTOR_MAP, other) }).filled()).toBeUndefined()
})

test('a receiver whose type is known is read by the method of its type, or of a type above it', () => {
  const other = method('Standard.Base.Other.Other.map', 'on_problems', 'function')
  const suggestions = suggestionsOf(
    VECTOR_MAP,
    other,
    makeType('Standard.Base.Any.Any'),
    makeType('Standard.Base.Data.Vector.Vector'),
    makeType('Standard.Base.Other.Other'),
  )
  expect(
    callOf(CALL, { suggestions, types: { prices: 'Standard.Base.Data.Vector.Vector' } }).filled(),
  ).toBe('function')
  expect(
    callOf(CALL, { suggestions, types: { prices: 'Standard.Base.Other.Other' } }).filled(),
  ).toBe('on_problems')
  // A type that has no such method: nothing is known.
  expect(
    callOf(CALL, { suggestions, types: { prices: 'Standard.Base.Any.Any' } }).filled(),
  ).toBeUndefined()
})

test('a receiver written as a type is not read by name: its call may be a static one', () => {
  const { filled } = callOf('Vector.map (item-> item * 2) on_problems=..Ignore', {
    suggestions: suggestionsOf(VECTOR_MAP),
  })
  expect(filled()).toBeUndefined()
})

test('a static method and a function with no `self` are no candidates by name', () => {
  const make = makeStaticMethod('Standard.Base.Other.Other.map', {
    args: ['function', 'on_problems'].map((name) => makeArgument(name)),
  })
  expect(callOf(CALL, { suggestions: suggestionsOf(make) }).filled()).toBeUndefined()
})

// --- The reviewer's note: the widgets and the frame read a call the same way ---

test('a static call whose bare function has nothing left open is matched by the declared parameters, as the widgets match it', () => {
  const apply = makeStaticMethod('Standard.Base.Other.Other.apply', {
    args: ['function', 'on_problems'].map((name) => makeArgument(name)),
  })
  const pointer = {
    module: stdPath('Standard.Base.Other'),
    definedOnType: stdPath('Standard.Base.Other.Other'),
    name: 'apply' as Identifier,
  }
  const code = 'Other.apply (item-> item * 2) on_problems=..Ignore'
  const info = {
    methodCall: { methodPointer: pointer, notAppliedArguments: [] },
    suggestion: apply,
  }
  const { filled } = callOf(code, {
    // The engine reports the bare function too, with nothing left open: every argument is given.
    infos: { [code]: info, 'Other.apply': info },
    types: { Other: 'Standard.Base.Other.Other.type' },
  })
  expect(filled()).toBe('function')
})
