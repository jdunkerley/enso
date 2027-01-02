/**
 * @file What a dropdown's new choice takes over from the arguments written for the one it replaces
 * (#1187): those of the same parameter name, so the author of a type decides what carries over; and
 * the main value, which constructors of one type may call differently (`mainRename`).
 * The names come from the definitions of both choices; a positional argument has the name of the
 * old choice's parameter. A value that cannot fit its new parameter is dropped, and one whose type
 * is not known is kept. Nothing is written that the user did not write.
 */
import type { ProjectNameStore } from '$/providers/openedProjects/projectNames'
import type { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import { isRequiredArgument } from '$/providers/openedProjects/suggestionDatabase/argument'
import {
  entryDisplayPath,
  entryHasOwner,
  entryIsStatic,
  SuggestionKind,
  type CallableSuggestionEntry,
  type ConstructorSuggestionEntry,
  type MethodSuggestionEntry,
  type SuggestionEntryArgument,
} from '$/providers/openedProjects/suggestionDatabase/entry'
import { unionMembers } from '$/providers/openedProjects/widgetRegistry/unionKinds'
import { Ast } from '@/util/ast'
import {
  autoscopedConstructorName,
  constructorsNamed,
  constructorsOfExpectedType,
  interpretCall,
} from '@/util/callTree'
import { parseAbsoluteProjectPathRaw, type ProjectPath } from '@/util/projectPath'
import type { Identifier, QualifiedName } from '@/util/qualifiedName'
import { hasTopLevelArrow, splitTopLevel } from '@/util/typeText'

/** What the rule reads of the open project. */
export interface ChoiceContext {
  suggestionDb: SuggestionDb
  projectNames: Pick<ProjectNameStore, 'parseProjectPath'>
  /** The method the engine says `call` applies, if it has run. */
  methodCallSuggestion: (call: Ast.Expression) => CallableSuggestionEntry | undefined
  /** The types the engine reports for a value; none if it reports none. */
  valueTypes: (value: Ast.Expression) => readonly ProjectPath[]
  /** The type the dropdown's argument expects, which tells constructors of one name apart. */
  expectedType: string | undefined
}

/** What a dropdown's choice calls: a constructor or a method, which both belong to a type. */
type Definition = ConstructorSuggestionEntry | MethodSuggestionEntry

/** A written argument and the parameter it fills. */
interface Written {
  parameter: SuggestionEntryArgument
  value: Ast.Expression
  named: boolean
}

/** `code` as a call by name: its head and the arguments applied to it, not an operator. */
function readCall(code: Ast.Expression) {
  const call = interpretCall(Ast.unwrapGroups(code))
  return call.kind === 'prefix' ? call : undefined
}

function writtenArguments(
  args: NonNullable<ReturnType<typeof readCall>>['args'],
  definition: CallableSuggestionEntry,
): Written[] {
  const unfilled = definition.arguments.filter((parameter) => parameter.name !== 'self')
  const written: Written[] = []
  for (const { argument, argName } of args) {
    const index = argName == null ? 0 : unfilled.findIndex((p) => p.name === argName)
    const [parameter] = index >= 0 ? unfilled.splice(index, 1) : []
    if (parameter) written.push({ parameter, value: argument, named: argName != null })
  }
  return written
}

/** The functions and constructors `head` may name. */
function definitionsNamed(head: Ast.Expression, db: SuggestionDb): Definition[] {
  const autoscoped = autoscopedConstructorName(head)
  if (autoscoped != null) return constructorsNamed(autoscoped, db)
  if (!(head instanceof Ast.PropertyAccess)) return []
  const code = head.code()
  const definitions: Definition[] = []
  for (const id of db.conflictingNames.lookup(head.rhs.code() as Identifier)) {
    const entry = db.get(id)
    if (entry == null || !entryIsStatic(entry)) continue
    const path = entryDisplayPath(entry)
    if (code === path || code.endsWith(`.${path}`)) definitions.push(entry)
  }
  return definitions
}

/**
 * The one definition meant: of several with one name, the one of the other choice's type (a
 * dropdown's choices are of one type), or else of the expected type.
 */
function pickDefinition(
  definitions: Definition[],
  other: Definition | undefined,
  expectedType: string | undefined,
): Definition | undefined {
  const only = <T>(list: T[]) => (list.length === 1 ? list[0] : undefined)
  return (
    only(definitions) ??
    (other && only(definitions.filter((d) => d.memberOf.equals(other.memberOf)))) ??
    only(constructorsOfExpectedType(definitions, expectedType))
  )
}

const builtin = (name: string): ProjectPath => {
  const path = parseAbsoluteProjectPathRaw(name)
  if (!path.ok) throw new Error(`Not a qualified name: ${name}`)
  return path.value
}
const NUMBERS = 'Standard.Base.Data.Numbers'
const ANY = builtin('Standard.Base.Any.Any')
const ERROR = builtin('Standard.Base.Error.Error')
const NUMBER = builtin(`${NUMBERS}.Number`)
const INTEGER = builtin(`${NUMBERS}.Integer`)
const FLOAT = builtin(`${NUMBERS}.Float`)
const TEXT = builtin('Standard.Base.Data.Text.Text')
const VECTOR = builtin('Standard.Base.Data.Vector.Vector')
const BOOLEAN = builtin('Standard.Base.Data.Boolean.Boolean')
const NOTHING = builtin('Standard.Base.Nothing.Nothing')

/** The type a value written as a literal has, which needs no engine. */
function literalType(value: Ast.Expression): ProjectPath | undefined {
  const expr = Ast.unwrapGroups(value)
  if (expr instanceof Ast.TextLiteral) return TEXT
  if (expr instanceof Ast.Vector) return VECTOR
  const unsigned = expr instanceof Ast.NegationApp ? expr.argument : expr
  if (unsigned instanceof Ast.NumericLiteral) return unsigned.code().includes('.') ? FLOAT : INTEGER
  const code = expr.code()
  if (code === 'Nothing') return NOTHING
  if (/^(Boolean\.)?(True|False)$/.test(code)) return BOOLEAN
  return undefined
}

/** Whether a value of one of `types` may be given to a parameter declared as `declared`. */
function fits(types: readonly ProjectPath[], declared: string, context: ChoiceContext): boolean {
  if (types.length === 0 || types.some((type) => type.equals(ANY) || type.equals(ERROR)))
    return true
  const db = context.suggestionDb
  return unionMembers(declared).some((member) => {
    // Function and intersection types are not judged.
    if (hasTopLevelArrow(member) || splitTopLevel(member, '&').length > 1) return true
    // `Vector Text` is judged as a `Vector`.
    const name = member.split(/\s/)[0] as QualifiedName
    const parsed = context.projectNames.parseProjectPath(name)
    // A type variable, or a type the database does not know, says nothing.
    if (!parsed.ok || db.getEntryByProjectPath(parsed.value) == null) return true
    const wanted = parsed.value
    if (wanted.equals(ANY)) return true
    return types.some((type) => {
      const entry = db.getEntryByProjectPath(type)
      const supertypes = [type, ...(entry ? db.ancestors(entry) : [])]
      if (type.equals(INTEGER) || type.equals(FLOAT)) supertypes.push(NUMBER)
      const conversions = db.conversionSources.lookup(wanted.key())
      return supertypes.some((t) => t.equals(wanted) || (conversions?.has(t.key()) ?? false))
    })
  })
}

/**
 * The argument a constructor is about: the one it requires, or, when it requires none, the only one
 * it has.
 */
function mainParameter(definition: Definition): SuggestionEntryArgument | undefined {
  if (definition.kind !== SuggestionKind.Constructor) return
  const parameters = definition.arguments
  const required = parameters.filter((p) => !p.hasDefault || isRequiredArgument(p))
  if (required.length === 1) return required[0]
  return required.length === 0 && parameters.length === 1 ? parameters[0] : undefined
}

/**
 * The names of the main parameters of two choices, when the value of the one is the value of the
 * other under another name (`..Equal to=x`, `..Less than=x`): constructors of one type, whose main
 * parameters are declared with the same type, neither having a parameter of the other's name.
 */
function mainRename(from: Definition, to: Definition): { from: string; to: string } | undefined {
  const [old, next] = [mainParameter(from), mainParameter(to)]
  if (!old || !next || old.reprType !== next.reprType || !from.memberOf.equals(to.memberOf)) return
  const has = ({ arguments: parameters }: Definition, name: string) =>
    parameters.some((p) => p.name === name)
  // (This also rules out two of one name, which are kept by it.)
  if (has(from, next.name) || has(to, old.name)) return
  return { from: old.name, to: next.name }
}

/**
 * The code a choice writes in place of `current`, with the arguments it takes over: they are moved
 * within `edit`, so that they stay the same expressions. `undefined` if there is nothing to take
 * over (the choice is written as it is), `'unchanged'` if the choice is the current one and nothing
 * would change.
 */
export function choiceKeepingArguments(
  edit: Ast.MutableModule,
  current: Ast.Expression,
  choiceCode: string,
  context: ChoiceContext,
): Ast.Owned<Ast.MutableExpression> | 'unchanged' | undefined {
  const old = readCall(current)
  const written = old?.args.length ? old.args : undefined
  const choiceAst = Ast.parseExpression(choiceCode)
  const choice = choiceAst && readCall(choiceAst)
  if (old == null || written == null || choice == null) return

  const db = context.suggestionDb
  const oldNamed = definitionsNamed(old.func, db)
  const newNamed = definitionsNamed(choice.func, db)
  // The engine's word on the old choice, if it is about this head.
  const reported = context.methodCallSuggestion(Ast.unwrapGroups(current))
  const known =
    reported &&
    entryHasOwner(reported) &&
    oldNamed.find((d) => d.name === reported.name && d.memberOf.equals(reported.memberOf))
  let oldDefinition = known || pickDefinition(oldNamed, undefined, context.expectedType)
  const newDefinition = pickDefinition(newNamed, oldDefinition, context.expectedType)
  oldDefinition ??= pickDefinition(oldNamed, newDefinition, context.expectedType)
  if (oldDefinition == null || newDefinition == null) return

  const values = writtenArguments(written, oldDefinition)
  // What the choice writes itself (`(..Delimited ',')`) is what the user chose.
  const own = writtenArguments(choice.args, newDefinition)
  const renamed = mainRename(oldDefinition, newDefinition)
  const kept = new Map<string, Written>()
  for (const parameter of newDefinition.arguments) {
    if (own.some((o) => o.parameter.name === parameter.name)) continue
    const oldName = renamed?.to === parameter.name ? renamed.from : parameter.name
    const argument = values.find((v) => v.parameter.name === oldName)
    if (argument == null) continue
    const type = literalType(argument.value)
    const types = type ? [type] : context.valueTypes(argument.value)
    if (fits(types, parameter.reprType, context)) kept.set(parameter.name, argument)
  }

  const sameChoice = old.func.code() === choice.func.code() && choice.args.length === 0
  if (sameChoice && kept.size === written.length) return 'unchanged'
  if (kept.size === 0) return

  const parsed = Ast.parseExpression(choiceCode, edit)
  if (parsed == null) return
  let call: Ast.Owned<Ast.MutableExpression> =
    parsed instanceof Ast.MutableGroup && parsed.expression ? parsed.expression.take() : parsed
  // By position only while every parameter before it is given by position.
  let positional = choice.args.every((arg) => arg.argName == null)
  let remaining = kept.size
  for (const parameter of newDefinition.arguments) {
    if (parameter.name === 'self' || own.some((o) => o.parameter.name === parameter.name)) continue
    const argument = kept.get(parameter.name)
    if (argument == null) {
      positional = false
      continue
    }
    remaining -= 1
    const named = argument.named || !positional
    if (named) positional = false
    let value: Ast.Owned<Ast.MutableExpression> = edit.getVersion(argument.value).take()
    // A function written without parentheses takes everything after it.
    if (remaining > 0 && value instanceof Ast.MutableOprApp && value.operator.ok) {
      if (value.operator.value.code() === '->') value = Ast.Group.new(edit, value)
    }
    const name = named ? (parameter.name as Identifier) : undefined
    call = Ast.App.new(edit, call, name, value)
  }
  return call
}
