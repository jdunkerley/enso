/** @file What the call of a function frame's host says of the frame's function. */
import type { GraphDb, MethodCallInfo } from '$/providers/openedProjects/graph/graphDatabase'
import type { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  SuggestionKind,
  type CallableSuggestionEntry,
  type MethodSuggestionEntry,
} from '$/providers/openedProjects/suggestionDatabase/entry'
import { Ast } from '@/util/ast'
import {
  ArgumentApplication,
  ArgumentAst,
  callArgumentMatching,
  getAccessOprSubject,
  getMethodCallInfoRecursively,
  interpretCall,
  type InterpretedCall,
} from '@/util/callTree'

/** Where {@link parameterFilledBy} reads what a call calls. */
export interface CallSources {
  graphDb: Pick<GraphDb, 'getMethodCallInfo' | 'getExpressionInfo'>
  /**
   * The call's information when it calls a function of the module, read off the module's code as
   * the function widget reads it (`getPotentialModuleFunctionPointer`,
   * `deriveLocalCallInfoFromCode`): known before the call has run, and preferred, as there.
   */
  localCall?: ((call: Ast.Expression) => MethodCallInfo | undefined) | undefined
  /** The methods a call may mean by its name, for a call the engine has said nothing of. */
  suggestions?: Pick<SuggestionDb, 'conflictingNames' | 'get' | 'getEntryByProjectPath'> | undefined
}

/**
 * The name of the parameter that the argument `argument` (a function frame's lambda) fills in the
 * call `host`: the method the node calls, and its parameters in the suggestion database, matched
 * to the arguments as the node's widgets match them (`callArgumentMatching`).
 *
 * The method is the one the engine says the node calls, or a function of the module (as the
 * widgets read a call). A call the engine has said nothing of (it has not run, or it failed: an
 * unknown name, an error or a panic as its receiver) is read by its name, see
 * {@link methodsNamedAs}; the answer is taken when every method the call may mean gives the same.
 *
 * `undefined` when it is not known: no method is known for the call, the methods it may mean do
 * not agree, or the argument is beyond the parameters the method is known to have.
 */
export function parameterFilledBy(
  host: Ast.Expression,
  argument: Ast.AstId,
  sources: CallSources,
): string | undefined {
  const call = Ast.unwrapGroups(host)
  if (!(call instanceof Ast.App)) return undefined
  const { graphDb } = sources
  const interpreted = interpretCall(call)
  const info = sources.localCall?.(call) ?? getMethodCallInfoRecursively(call, graphDb)
  if (info != null) {
    const matching = callArgumentMatching(interpreted, info, graphDb)
    return filledIn(interpreted, argument, info.suggestion, matching)
  }
  const candidates = methodsNamedAs(interpreted, sources)
  if (candidates.length === 0) return undefined
  // A method called on a value: the subject is its `self`, and every declared parameter is open.
  const names = new Set(
    candidates.map((method) =>
      filledIn(interpreted, argument, method, {
        subjectAsSelf: true,
        notAppliedArguments: undefined,
      }),
    ),
  )
  const [name] = names
  return names.size === 1 ? name : undefined
}

/** The parameter of `suggestion` that `argument` fills in the call, matched as the widgets do. */
function filledIn(
  interpreted: InterpretedCall,
  argument: Ast.AstId,
  suggestion: CallableSuggestionEntry,
  matching: { subjectAsSelf: boolean; notAppliedArguments: number[] | undefined },
): string | undefined {
  const application = ArgumentApplication.FromInterpretedWithInfo(interpreted, {
    suggestion,
    ...matching,
  })
  if (!(application instanceof ArgumentApplication)) return undefined
  for (const app of application.iterApplications()) {
    const arg = app.argument
    if (arg instanceof ArgumentAst && Ast.unwrapGroups(arg.ast).id === argument)
      return arg.argInfo?.name
  }
  return undefined
}

/**
 * The methods a call of the form `subject.name …` may mean when the engine has not said: the
 * methods with a `self` that have that name.
 * - When the subject's type is known (its value is computed, the call is not: a line typed during
 *   a long run), the method of that type, or of the nearest type above it that has one.
 * - When it is not (the subject failed: an unknown name, an error, a panic), every such method
 *   of the suggestion database. A subject written as a type or module (`Vector.map`, a qualified
 *   name) is not read this way: its call may be a static one, whose arguments are matched
 *   differently.
 * None for any other form of call.
 */
function methodsNamedAs(
  interpreted: InterpretedCall,
  sources: CallSources,
): MethodSuggestionEntry[] {
  const { suggestions, graphDb } = sources
  if (suggestions == null || interpreted.kind !== 'prefix') return []
  const func = interpreted.func
  const subject = getAccessOprSubject(func)
  if (subject == null || !(func instanceof Ast.PropertyAccess)) return []
  const name = func.rhs.code()
  const methods: MethodSuggestionEntry[] = []
  for (const id of suggestions.conflictingNames.lookup(name)) {
    const entry = suggestions.get(id)
    if (entry?.kind === SuggestionKind.Method && entry.arguments[0]?.name === 'self')
      methods.push(entry)
  }
  const subjectType = graphDb.getExpressionInfo(subject.id)?.typeInfo?.primaryType
  if (subjectType == null) return looksLikeTypeOrModule(subject) ? [] : methods
  // Up the type's parents, as a method is looked up.
  for (let type: typeof subjectType | undefined = subjectType; type != null;) {
    const own = methods.filter((method) => type != null && method.memberOf.equals(type))
    if (own.length > 0) return own
    const entry = suggestions.getEntryByProjectPath(type)
    type = entry?.kind === SuggestionKind.Type ? entry.parentType : undefined
  }
  return []
}

/** Whether `subject` is written as a type or a module is: a capitalized name, or a path to one. */
function looksLikeTypeOrModule(subject: Ast.Expression): boolean {
  const last = subject instanceof Ast.PropertyAccess ? subject.rhs.code() : subject.code()
  return /^[A-Z]/.test(last)
}
