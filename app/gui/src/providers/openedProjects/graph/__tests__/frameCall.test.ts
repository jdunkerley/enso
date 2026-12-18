/** @file Which parameter of its host's call a function frame's lambda fills. */
import { parameterFilledBy } from '$/providers/openedProjects/graph/frameCall'
import { functionFrameOf } from '$/providers/openedProjects/graph/functionFrame'
import type { MethodCallInfo } from '$/providers/openedProjects/graph/graphDatabase'
import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import {
  makeArgument,
  makeMethod,
  makeStaticMethod,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { expect, test } from 'vitest'

const method = (fqn: string, ...parameters: string[]) =>
  makeMethod(fqn, { args: ['self', ...parameters].map((name) => makeArgument(name)) })

/** The call `code`, its lambda, and a graph database in which the engine says what `infos` says. */
function callOf(
  code: string,
  options: {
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
  const graphDb: Parameters<typeof parameterFilledBy>[2] = {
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
  }
  return { filled: () => parameterFilledBy(call, frame.lambda.id, graphDb) }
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

test('with nothing reported for the call, nothing is known of the function', () => {
  expect(callOf(CALL).filled()).toBeUndefined()
  // The receiver's type alone says nothing either: only the call's own report is read.
  expect(
    callOf(CALL, { types: { prices: 'Standard.Base.Data.Vector.Vector' } }).filled(),
  ).toBeUndefined()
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
