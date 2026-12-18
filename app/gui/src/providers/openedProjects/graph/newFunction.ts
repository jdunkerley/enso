/**
 * @file The function written into an empty function argument (the `+` of
 * `WidgetFunctionCreate.vue`): a lambda that returns its first parameter, so that values pass
 * through it until nodes are added to its frame.
 */
import { Ast } from '@/util/ast'

/** The names of parameters that the declared type does not name, in order. */
const UNNAMED = ['x', 'y', 'z']

/** A parameter of a function type with its name: `(item : Any)`, parentheses already removed. */
const LABELLED = /^~?([a-z][A-Za-z0-9_]*)\s*:/

/** `type` without the parentheses that wrap it whole (`((item : Any) -> Any)`), and trimmed. */
function withoutOuterParentheses(type: string): string {
  let text = type.trim()
  for (;;) {
    if (!text.startsWith('(') || !text.endsWith(')')) return text
    // The first parenthesis must be the one the last closes: `(a) -> (b)` is not wrapped.
    let depth = 0
    for (let i = 0; i < text.length - 1; i++) {
      if (text[i] === '(') depth++
      else if (text[i] === ')') depth--
      if (depth === 0) return text
    }
    text = text.slice(1, -1).trim()
  }
}

/** The parts of `type` between its arrows outside every bracket. */
function splitOnTopLevelArrows(type: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < type.length; i++) {
    const c = type[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && c === '-' && type[i + 1] === '>') {
      parts.push(type.slice(start, i))
      start = i + 2
      i++
    }
  }
  parts.push(type.slice(start))
  return parts
}

/**
 * The parameters of a declared function type, as the engine reports it (a suggestion's `reprType`):
 * one entry per parameter, its name when the type names it (`(accumulator : Any) -> (item : Any) ->
 * Any`) and `undefined` when it does not (`Any -> Any`). `undefined` when the type is not a function
 * type: one with no arrow outside every bracket (a union with a function member,
 * `Filter_Condition | (Any -> Boolean)`, is none: the argument takes other values too).
 */
export function functionTypeParameters(
  type: string | undefined,
): (string | undefined)[] | undefined {
  if (type == null) return undefined
  const parts = splitOnTopLevelArrows(withoutOuterParentheses(type))
  // The last part is what the function returns.
  if (parts.length < 2) return undefined
  return parts.slice(0, -1).map((part) => LABELLED.exec(withoutOuterParentheses(part))?.[1])
}

/**
 * The names of a new function's parameters: the declared ones, and `x`, `y`, `z` for those the type
 * does not name. A name that is taken (`isUsed`: a value in scope where the function is written has
 * it, or an earlier parameter) gets the first free number after it (`item1`), so the new function
 * shadows nothing and its parameters can be told apart.
 */
export function newParameterNames(
  parameters: readonly (string | undefined)[],
  isUsed: (name: string) => boolean,
): string[] {
  const names: string[] = []
  const taken = (name: string) => names.includes(name) || isUsed(name)
  for (const [index, declared] of parameters.entries()) {
    const name = declared ?? UNNAMED[index] ?? `x${index + 1}`
    if (!taken(name)) names.push(name)
    else for (let i = 1; ; i++) if (!taken(name + i) && names.push(name + i)) break
  }
  return names
}

/**
 * The code of a function of these parameters that returns the first: `item-> item`,
 * `accumulator-> item-> accumulator`. It is what a frame's body is left as when its last line is
 * deleted (`afterDeletingNodes` in `graph.ts`), so a new function and an emptied one are the same.
 */
export function passThroughLambda(names: readonly string[]): string {
  return [...names.map((name) => `${name}->`), names[0]].join(' ')
}

/**
 * The function to write into an empty argument of the declared type `type`; `undefined` when the
 * type is not a function type.
 */
export function newFunctionCode(
  type: string | undefined,
  isUsed: (name: string) => boolean,
): string | undefined {
  const parameters = functionTypeParameters(type)
  return parameters && passThroughLambda(newParameterNames(parameters, isUsed))
}

/**
 * Called once the new function `lambda` has been written as an argument of its call: when another
 * argument follows it (`prices.map on_problems=..Ignore` takes its function before `on_problems`),
 * it is put in parentheses, `prices.map (item-> item) on_problems=..Ignore`. Unparenthesised, a
 * lambda takes everything after its arrow, so it can only end the call, and the tree repair would
 * otherwise wrap the call so far (`(prices.map (item-> item)) on_problems=..Ignore`), which is the
 * same call but no longer reads as the node's own function argument.
 */
export function parenthesiseBeforeLaterArguments(
  edit: Ast.MutableModule,
  lambda: Ast.MutableExpression,
) {
  const application = edit.getVersion(lambda).mutableParent()
  if (!(application instanceof Ast.MutableApp) || application.argument.id !== lambda.id) return
  const outer = application.mutableParent()
  if (outer instanceof Ast.MutableApp && outer.function.id === application.id)
    edit.getVersion(lambda).update((taken) => Ast.Group.new(edit, taken))
}
