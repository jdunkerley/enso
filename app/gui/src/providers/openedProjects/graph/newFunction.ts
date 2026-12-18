/**
 * @file The function written into an empty function argument (the `+` of
 * `WidgetFunctionCreate.vue`): a lambda that returns its first parameter, so that values pass
 * through it until nodes are added to its frame.
 */
import { functionTypeParameters } from '@/util/typeText'

/** The names of parameters that the declared type does not name, in order. */
const UNNAMED = ['x', 'y', 'z']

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
