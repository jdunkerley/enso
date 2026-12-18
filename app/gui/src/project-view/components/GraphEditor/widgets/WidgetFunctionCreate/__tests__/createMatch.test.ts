/**
 * @file Where the `+` of an empty function argument is offered (`WidgetFunctionCreate.vue`'s input
 * match and score): only where the function written would be the node's frame.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  makeArgument,
  makeMethod,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import type { WidgetInput } from '$/providers/openedProjects/widgetRegistry'
import {
  functionWouldBeFrame,
  isEmptyFunctionArgument,
} from '@/components/GraphEditor/widgets/WidgetFunctionCreate/createMatch'
import { prefixCallsOf } from '@/providers/functionInfo'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { ArgumentApplication, interpretCall } from '@/util/callTree'
import { expect, test } from 'vitest'
import { SourceRange } from 'ydoc-shared/util/data/text'

const ANY = 'Standard.Base.Any.Any'
const VECTOR = 'Standard.Base.Data.Vector.Vector'
const FUNCTION = 'Standard.Base.Function.Function'
const FILTER_CONDITION = 'Standard.Base.Data.Filter_Condition.Filter_Condition'

const methodTaking = (name: string, functionType: string) =>
  makeMethod(`${VECTOR}.${name}`, {
    args: [makeArgument('self', VECTOR), makeArgument('function', functionType)],
  })
const map = methodTaking('map', `(item : ${ANY}) -> ${ANY}`)
const filter = methodTaking('filter', `${FILTER_CONDITION} | ((item : ${ANY}) -> ${ANY})`)
const each = methodTaking('each', FUNCTION)
/** `Function.>>`: its operand `that` is a function. */
const compose = makeMethod(`${FUNCTION}.>>`, {
  args: [makeArgument('self', FUNCTION), makeArgument('that', `${ANY} -> ${ANY}`)],
})

const HOST = `prices.map x->
        line = prices.map
        line`
const CODE = `main =
    prices = [12.5, 8, 20]
    inc = x-> x + 1
    mapped = prices.map
    nested = foo (prices.map)
    framed = prices.fold function=(a-> b-> a)
    filtered = prices.filter
    looped = prices.each
    composed = inc >>
    given = prices.map inc
    host = ${HOST}
    host
`

function setup() {
  const from = CODE.indexOf(HOST)
  const spans = { host: SourceRange.unsafeFromBounds(from, from + HOST.length) }
  const { store } = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 })
  const db = store.db
  /** The node of the line `<name> = …`: a line of the method, or of the open frame. */
  const node = (name: string) => {
    const found = [...db.nodeIdToNode.entries()].find(([, node]) => node.pattern?.code() === name)
    assert(found != null, `no node ${name}`)
    return { id: found[0] as NodeId, node: found[1] }
  }
  return { db, node }
}

/** The inputs of the arguments of `call`, set or not, as `WidgetFunction` hands them down. */
function argumentInputs(call: Ast.Expression, suggestion: typeof map): WidgetInput[] {
  const application = ArgumentApplication.FromInterpretedWithInfo(interpretCall(call), {
    suggestion,
    subjectAsSelf: true,
  })
  assert(application instanceof ArgumentApplication)
  return [...application.iterApplications()].map((app) => app.argument.toWidgetInput())
}

/** What `WidgetFunctionCreate` answers for the argument `argument` of `call`, a call in `host`. */
function offered(
  { db, node }: ReturnType<typeof setup>,
  host: string,
  suggestion: typeof map,
  call: (root: Ast.Expression) => Ast.Expression = (root) => root,
  argument = 0,
) {
  const { id, node: hostNode } = node(host)
  const callAst = call(hostNode.innerExpr)
  const input = argumentInputs(callAst, suggestion)[argument]
  assert(input != null)
  return {
    input: isEmptyFunctionArgument(input),
    score: functionWouldBeFrame(db, id, prefixCallsOf(callAst)),
  }
}

test('offered on the empty function argument of a node’s outermost call', () => {
  expect(offered(setup(), 'mapped', map)).toEqual({ input: true, score: true })
})

test('not offered on a line of a frame: no nesting yet', () => {
  const ctx = setup()
  expect(ctx.node('line').node.frameHost).toBe(ctx.node('host').id)
  expect(offered(ctx, 'line', map)).toEqual({ input: true, score: false })
})

test('not offered on an argument of a call nested in the node’s call', () => {
  const inner = (root: Ast.Expression) => {
    assert(root instanceof Ast.App)
    const group = root.argument
    assert(group instanceof Ast.Group && group.expression != null)
    return group.expression
  }
  expect(offered(setup(), 'nested', map, inner)).toEqual({ input: true, score: false })
})

test('not offered on a node that has a frame already', () => {
  const ctx = setup()
  expect(ctx.db.getNodeFrame(ctx.node('framed').id)).toBeDefined()
  // Whatever the argument: the node's one frame is taken.
  expect(functionWouldBeFrame(ctx.db, ctx.node('framed').id, new Set())).toBe(false)
  const { id, node } = ctx.node('framed')
  expect(functionWouldBeFrame(ctx.db, id, prefixCallsOf(node.innerExpr))).toBe(false)
})

test('not offered on an argument that is set', () => {
  expect(offered(setup(), 'given', map)).toEqual({ input: false, score: true })
})

test('not offered on a union with a function member, nor on a bare Function', () => {
  expect(offered(setup(), 'filtered', filter).input).toBe(false)
  expect(offered(setup(), 'looped', each).input).toBe(false)
})

test('not offered on the missing operand of an operator: no frame could open', () => {
  const ctx = setup()
  const { node } = ctx.node('composed')
  const application = ArgumentApplication.FromInterpretedWithInfo(interpretCall(node.innerExpr), {
    suggestion: compose,
    subjectAsSelf: true,
  })
  assert(application instanceof ArgumentApplication)
  const inputs = [...application.iterApplications()].map((app) => app.argument.toWidgetInput())
  const missing = inputs.filter((input) => typeof input.value === 'string' || input.value == null)
  // The operand `that` is unset and takes a function.
  expect(missing).toHaveLength(1)
  expect(missing[0]!.expectedType).toBe(`${ANY} -> ${ANY}`)
  expect(isEmptyFunctionArgument(missing[0]!)).toBe(false)
})

test('no node, no offer', () => {
  const ctx = setup()
  expect(functionWouldBeFrame(ctx.db, undefined, new Set())).toBe(false)
  expect(functionWouldBeFrame(ctx.db, 'missing' as NodeId, new Set())).toBe(false)
  expect(functionWouldBeFrame(ctx.db, ctx.node('mapped').id, undefined)).toBe(false)
})
