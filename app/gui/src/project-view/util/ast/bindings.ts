import { Ast, RawAst } from '@/util/ast'
import { AliasAnalyzer } from '@/util/ast/aliasAnalysis'
import { parsedTreeRange, visitRecursive } from '@/util/ast/raw'
import { MappedKeyMap, MappedSet } from '@/util/containers'
import type { AstId } from 'ydoc-shared/ast'
import type { SourceDocument } from 'ydoc-shared/ast/sourceDocument'
import { assert, assertDefined } from 'ydoc-shared/util/assert'
import { sourceRangeKey, type SourceRange, type SourceRangeKey } from 'ydoc-shared/util/data/text'

/** A variable name, and information about its usages. */
export interface BindingInfo {
  identifier: string
  usages: Set<Ast.AstId>
}

/**
 * Whether the binding (a pattern's identifier, a parameter, a function's name) is in the scope of
 * `func`'s own body: what a line of that body can name. A parameter of `func` and the name of a
 * function defined in its body are; what is bound inside a lambda or inside a function defined in
 * the body (its parameters, its lines) is not, nor is what a line's expression binds inside itself
 * (the pattern of a `case` arm, a line of a block written as the line's value).
 */
export function isBoundInScopeOf(binding: Ast.Ast, func: Ast.FunctionDef): boolean {
  let child = binding
  for (let parent = child.parent(); parent != null; child = parent, parent = parent.parent()) {
    if (parent.id === func.id) return true
    // Bound inside the value of a line: only the line's own pattern is bound for the lines around.
    if (parent instanceof Ast.Assignment && parent.expression.id === child.id) return false
    if (parent instanceof Ast.ExpressionStatement) return false
    // The name of a function is bound around it; its parameters and lines inside it.
    if (parent instanceof Ast.FunctionDef && parent.name.id !== child.id) return false
    if (parent instanceof Ast.OprApp) {
      const operator = parent.operator
      if (operator.ok && operator.value.code() === '->') return false
    }
  }
  return false
}

/** Find variables bound in the function, and their usages. */
export function analyzeBindings(
  func: Ast.FunctionDef,
  moduleSource: Pick<SourceDocument, 'text' | 'getSpan'>,
): Map<Ast.AstId, BindingInfo> {
  const toRaw = new Map<SourceRangeKey, RawAst.Tree.Function>()
  visitRecursive(Ast.rawParseModule(moduleSource.text), (node) => {
    if (RawAst.Tree.isInstance(node) && node.type === RawAst.Tree.Type.Function) {
      toRaw.set(sourceRangeKey(parsedTreeRange(node)), node)
      return false
    }
    return true
  })
  const methodSpan = moduleSource.getSpan(func.id)
  assert(methodSpan != null)
  const rawFunc = toRaw.get(sourceRangeKey(methodSpan))
  const getSpan = (id: Ast.AstId) => moduleSource.getSpan(id)
  const moduleCode = moduleSource.text

  // TODO[ao]: Rename 'alias' to 'binding' in AliasAnalyzer and it's more accurate term.
  const analyzer = new AliasAnalyzer(moduleCode, rawFunc)
  analyzer.process()

  const bindingRangeToTree = rangeMappings(func, analyzer, getSpan)

  const bindings = new Map<Ast.AstId, BindingInfo>()
  for (const [bindingRange, usagesRanges] of analyzer.aliases) {
    const aliasAst = bindingRangeToTree.get(bindingRange)
    if (aliasAst == null) {
      console.warn(`Binding not found`, bindingRange)
      continue
    }
    const usages = new Set<Ast.AstId>()
    for (const usageRange of usagesRanges) {
      const usageAst = bindingRangeToTree.get(usageRange)
      assert(usageAst != null)
      if (usageAst != null) usages.add(usageAst.id)
    }
    bindings.set(aliasAst.id, {
      identifier: aliasAst.code(),
      usages,
    })
  }
  return bindings
}

/**
 * Create mappings between bindings' ranges and AST
 *
 * The AliasAnalyzer is general and returns ranges, but we're interested in AST nodes. This
 * method creates mappings in both ways. For given range, only the shallowest AST node will be
 * assigned (RawAst.Tree.Identifier, not RawAst.Token.Identifier).
 */
function rangeMappings(
  ast: Ast.Ast,
  analyzer: AliasAnalyzer,
  getSpan: (id: AstId) => SourceRange | undefined,
): MappedKeyMap<SourceRange, Ast.Ast> {
  const bindingRangeToTree = new MappedKeyMap<SourceRange, Ast.Ast>(sourceRangeKey)
  const bindingRanges = new MappedSet(sourceRangeKey)
  for (const [binding, usages] of analyzer.aliases) {
    bindingRanges.add(binding)
    for (const usage of usages) bindingRanges.add(usage)
  }
  Ast.visitRecursive(ast, (ast) => {
    const span = getSpan(ast.id)
    assertDefined(span)
    // An `ExpressionStatement` may have the same source range as its expression. Descend into the expression that
    // contains the reference.
    if (ast instanceof Ast.ExpressionStatement) return true
    if (bindingRanges.has(span)) {
      if (bindingRangeToTree.has(span)) console.warn('Multiple ASTs found for binding range')
      bindingRangeToTree.set(span, ast)
      return false
    }
    return true
  })
  return bindingRangeToTree
}

const LAMBDA_OPERATOR = '->'

/**
 * Where a binding's name is visible: the whole of `ast`, or only the children of `ast` in `arm`: for
 * a binding in a `case` arm, the arm's pattern and expression (the AST gives an arm no node of its
 * own); for a parameter of a function or backslash lambda, everything after it but its own default.
 */
export interface BindingScope {
  ast: Ast.Ast
  arm?: ReadonlySet<Ast.AstId> | undefined
}

/**
 * Where a binding's name is visible (see {@link BindingScope}): the block of the assignment it is
 * (in) the pattern of, the lambda it is (in) the parameter of, the function it is an argument of
 * (for a function or a backslash lambda, after the parameter: not in its own default nor in those
 * before it), the block a function it names is defined in, or the `case` arm whose pattern it is in. A binding
 * the pattern of a block's line is visible in the whole block, before its line too. Undefined for a
 * binding in none of these.
 */
export function bindingScope(binding: Ast.Ast): BindingScope | undefined {
  let child = binding
  for (let parent = binding.parent(); parent; child = parent, parent = parent.parent()) {
    if (parent instanceof Ast.Assignment && parent.pattern.id === child.id) {
      const block = parent.parent()
      return block && { ast: block }
    }
    if (parent instanceof Ast.OprApp && parent.lhs?.id === child.id) {
      const opr = parent.operator
      if (opr.ok && opr.value.code() === LAMBDA_OPERATOR) return { ast: parent }
    }
    if (parent instanceof Ast.Generic) {
      const arm =
        isBackslashLambda(parent) ?
          childrenFrom(parent, child, lambdaDefaultOf(parent, child))
        : caseArmOf(parent, child)
      return { ast: parent, arm }
    }
    // A function's name is a binding of the block it is defined in; its arguments, of the function.
    if (parent instanceof Ast.FunctionDef) {
      if (parent.name.id !== child.id) {
        const definition = parent.argumentDefinitions.find(
          ({ pattern }) => pattern.node.id === child.id,
        )
        const ownDefault = definition?.defaultValue?.expression.node.id
        return { ast: parent, arm: childrenFrom(parent, child, ownDefault) }
      }
      const block = parent.parent()
      return block && { ast: block }
    }
  }
  return undefined
}

/** The child nodes of `parent` from `child` on, without `except`. */
function childrenFrom(parent: Ast.Ast, child: Ast.Ast, except?: Ast.AstId): Set<Ast.AstId> {
  const nodes = [...parent.children()].flatMap((part) => (Ast.isToken(part) ? [] : [part.id]))
  return new Set(nodes.slice(nodes.indexOf(child.id)).filter((id) => id !== except))
}

/** A `\x -> …` lambda, which has no AST class of its own. */
function isBackslashLambda(ast: Ast.Ast): boolean {
  const first = ast.children().next().value
  return first != null && Ast.isToken(first) && first.code() === '\\'
}

/**
 * The default of the parameter `pattern` of a backslash lambda, read off its tokens:
 * `pattern [: type] [= default]`.
 */
function lambdaDefaultOf(lambda: Ast.Ast, pattern: Ast.Ast): Ast.AstId | undefined {
  const parts = [...lambda.children()]
  const tokenAt = (index: number) => {
    const part = parts[index]
    return part != null && Ast.isToken(part) ? part.code() : undefined
  }
  let index = parts.findIndex((part) => !Ast.isToken(part) && part.id === pattern.id) + 1
  if (tokenAt(index) === ':') index += 2
  const value = parts[index + 1]
  return tokenAt(index) === '=' && value != null && !Ast.isToken(value) ? value.id : undefined
}

/**
 * The children of a `case` expression that make up the arm `child` is in: those between the
 * newlines around it, as the alias analysis scopes an arm (its pattern to its expression).
 * Undefined when no newline precedes `child`: it is in the head of the construct (the scrutinee of a
 * `case`, or a construct that is no `case`), and the whole construct is given, wider than any arm,
 * so a name is refused rather than rebound.
 */
function caseArmOf(construct: Ast.Ast, child: Ast.Ast): Set<Ast.AstId> | undefined {
  let arm: Set<Ast.AstId> | undefined
  let found = false
  for (const part of construct.children()) {
    if (Ast.isToken(part)) {
      if (part.typeName !== 'Newline') continue
      if (found) break
      arm = new Set()
    } else {
      arm?.add(part.id)
      if (part.id === child.id) found = true
    }
  }
  return found ? arm : undefined
}

/**
 * Whether the name of the binding `source`, written at `at`, means that binding: none of the
 * `sameName` bindings (others of its name) is visible at `at` in a scope (see {@link bindingScope})
 * inside the source's or the source's own. When the source's scope does not hold `at` at all, the
 * name is not resolved here and `true` is returned.
 */
export function nameResolvesTo(at: Ast.Ast, source: Ast.Ast, sameName: Iterable<Ast.Ast>): boolean {
  const enclosing: Ast.AstId[] = []
  for (let ast: Ast.Ast | undefined = at; ast; ast = ast.parent()) enclosing.push(ast.id)
  const depth = (binding: Ast.Ast) => {
    const scope = bindingScope(binding)
    const index = scope ? enclosing.indexOf(scope.ast.id) : -1
    // A `case` arm is reached only through one of its children.
    if (index < 0 || scope?.arm == null) return index
    return index > 0 && scope.arm.has(enclosing[index - 1]!) ? index : -1
  }
  const sourceDepth = depth(source)
  if (sourceDepth < 0) return true
  for (const other of sameName) {
    if (other.id === source.id) continue
    const otherDepth = depth(other)
    if (otherDepth >= 0 && otherDepth <= sourceDepth) return false
  }
  return true
}
