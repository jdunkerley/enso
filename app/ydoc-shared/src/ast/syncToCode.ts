import * as iter from 'enso-common/src/utilities/data/iter'
import * as map from 'lib0/map'
import { assert, assertDefined } from '../util/assert'
import {
  applyTextEdits,
  applyTextEditsToSpans,
  enclosingSpans,
  sourceRangeFromKey,
  sourceRangeKey,
  textChangeToEdits,
  trimEnd,
  type SourceRange,
  type SourceRangeEdit,
  type SourceRangeEditDesc,
  type SourceRangeKey,
  type SpanTree,
} from '../util/data/text'
import type { ExternalId } from '../yjsModel'
import { xxHash128 } from './ffi'
import { newExternalId, type NodeKey, type NodeSpanMap } from './idMap'
import type { Module, MutableModule } from './mutableModule'
import { parseInSameContext } from './parse'
import { printWithSpans } from './print'
import { isTokenId } from './token'
import {
  Assignment,
  Ast,
  BodyBlock,
  ExpressionStatement,
  MutableAssignment,
  MutableExpressionStatement,
  nodeStateOf,
  rewriteRefs,
  syncFields,
  syncNodeMetadata,
  visitRecursive,
  type AstId,
  type MutableAst,
  type NodeMetadataFields,
} from './tree'

/**
 * Recursion helper for {@link syntaxHash}.
 */
function hashSubtreeSyntax(ast: Ast, hashesOut: Map<SyntaxHash, Ast[]>): SyntaxHash {
  let content = ''
  content += ast.typeName + ':'
  for (const child of ast.concreteChildren({ verbatim: false, indent: '' })) {
    content += child.whitespace ?? '?'
    if (isTokenId(child.node)) {
      content += 'Token:' + hashString(ast.module.getToken(child.node).code())
    } else {
      content += hashSubtreeSyntax(ast.module.get(child.node), hashesOut)
    }
  }
  const astHash = hashString(content)
  map.setIfUndefined(hashesOut, astHash, (): Ast[] => []).unshift(ast)
  return astHash
}

declare const brandHash: unique symbol
/** See {@link syntaxHash}. */
type SyntaxHash = string & { [brandHash]: never }

/** Applies the syntax-data hashing function to the input, and brands the result as a `SyntaxHash`. */
function hashString(input: string): SyntaxHash {
  return xxHash128(input) as SyntaxHash
}

/**
 * Calculates `SyntaxHash`es for the given node and all its children.
 *
 *  Each `SyntaxHash` summarizes the syntactic content of an AST. If two ASTs have the same code and were parsed the
 *  same way (i.e. one was not parsed in a context that resulted in a different interpretation), they will have the same
 *  hash. Note that the hash is invariant to metadata, including `externalId` assignments.
 */
function syntaxHash(root: Ast) {
  const hashes = new Map<SyntaxHash, Ast[]>()
  const rootHash = hashSubtreeSyntax(root, hashes)
  return { root: rootHash, hashes }
}

/** Update `ast` to match the given source code, while modifying it as little as possible. */
export function syncToCode(ast: MutableAst, code: string, metadataSource?: Module) {
  const codeBefore = ast.code()
  const textEdits = textChangeToEdits(codeBefore, code)
  applyTextEditsToAst(ast, textEdits, metadataSource ?? ast.module)
}

/** Which trees after a text edit are trees there were before it. */
interface Correspondence {
  /** For each kept tree, by its id, the new tree it is to be made equal to. */
  toSync: Map<AstId, Ast>
  /**
   * The lines of `toSync` that are the nodes they were, whichever expression they have now, by the
   * ids of their statements. See {@link linesBeforeSync}.
   */
  keptLines: Set<AstId>
}

/**
 * The positions in the new code of the characters of `range` in the old code that the edits kept.
 * Whitespace is left out: a space kept between two replaced words says nothing of a line.
 */
function keptCharacters(
  codeBefore: string,
  textEdits: SourceRangeEditDesc[],
  range: SourceRange,
): number[] {
  const positions: number[] = []
  let offset = 0
  let unedited = 0
  const keepUntil = (end: number) => {
    for (let at = Math.max(unedited, range.from); at < Math.min(end, range.to); at++)
      if (codeBefore[at]!.trim()) positions.push(at + offset)
  }
  for (const edit of textEdits) {
    keepUntil(edit.from)
    unedited = edit.to
    offset += edit.lengthChange
  }
  keepUntil(codeBefore.length)
  return positions
}

/** Find nodes in the input `ast` that should be treated as equivalents of nodes in `parsedRoot`. */
function calculateCorrespondence(
  ast: Ast,
  codeBefore: string,
  astSpans: NodeSpanMap,
  parsedRoot: Ast,
  parsedSpans: NodeSpanMap,
  textEdits: SourceRangeEditDesc[],
  codeAfter: string,
): Correspondence {
  const newSpans = new Map<AstId, SourceRange>()
  for (const [key, asts] of parsedSpans) {
    for (const ast of asts) newSpans.set(ast.id, sourceRangeFromKey(key))
  }
  const oldSpans = new Map<AstId, SourceRange>()
  for (const [key, asts] of astSpans) {
    for (const ast of asts) oldSpans.set(ast.id, sourceRangeFromKey(key))
  }

  // Retained-code matching: For each new tree, check for some old tree of the same type such that the new tree is the
  // smallest node to contain all characters of the old tree's code that were not deleted in the edit.
  //
  // If the new node's span exactly matches the retained code, add the match to `toSync`. If the new node's span
  // contains additional code, add the match to `candidates`.
  const toSync = new Map<AstId, Ast>()
  const candidates = new Map<AstId, Ast>()
  const allSpansBefore = Array.from(astSpans.keys(), sourceRangeFromKey)
  const spansBeforeAndAfter = applyTextEditsToSpans(textEdits, allSpansBefore).map(
    ([before, after]) => [before, trimEnd(after, codeAfter)] satisfies [any, any],
  )
  const partAfterToAstBefore = new Map<SourceRangeKey, Ast>()
  for (const [spanBefore, partAfter] of spansBeforeAndAfter) {
    const astBefore = astSpans.get(sourceRangeKey(spanBefore) as NodeKey)![0]!
    partAfterToAstBefore.set(sourceRangeKey(partAfter), astBefore)
  }
  const matchingPartsAfter = spansBeforeAndAfter.map(([_before, after]) => after)
  const parsedSpanTree = new AstWithSpans(parsedRoot, (id) => newSpans.get(id)!)
  const astsMatchingPartsAfter = enclosingSpans(parsedSpanTree, matchingPartsAfter)
  // A line without a name shares its span with its expression, and `partAfterToAstBefore` holds the
  // line, while the smallest new node with that span is the expression: the types never match.
  // Where the edit left the line as it was, both are matched here. It must be before movement
  // matching, which can only guess between equal lines, and would take one that was edited for one
  // that was not. Edited lines are left to the rules below.
  for (const [astAfter, partsAfter] of astsMatchingPartsAfter) {
    const span = newSpans.get(astAfter.id)!
    if (!partsAfter.some((part) => part.rangeEquals(span))) continue
    const lineBefore = partAfterToAstBefore.get(sourceRangeKey(span))
    if (!(lineBefore instanceof ExpressionStatement)) continue
    const { from, to } = oldSpans.get(lineBefore.id)!
    if (codeBefore.slice(from, to) !== codeAfter.slice(span.from, span.to)) continue
    if (lineBefore.expression.typeName !== astAfter.typeName) continue
    toSync.set(lineBefore.expression.id, astAfter)
    const lineAfter = astAfter.parent()
    if (lineAfter instanceof ExpressionStatement) toSync.set(lineBefore.id, lineAfter)
  }
  for (const [astAfter, partsAfter] of astsMatchingPartsAfter) {
    for (const partAfter of partsAfter) {
      const astBefore = partAfterToAstBefore.get(sourceRangeKey(partAfter))!
      if (astBefore.typeName === astAfter.typeName) {
        ;(newSpans.get(astAfter.id)!.length === partAfter.length ? toSync : candidates).set(
          astBefore.id,
          astAfter,
        )
        break
      }
    }
  }

  // Index the matched nodes.
  const oldIdsMatched = new Set<AstId>()
  const newIdsMatched = new Set<AstId>()
  for (const [oldId, newAst] of toSync) {
    oldIdsMatched.add(oldId)
    newIdsMatched.add(newAst.id)
  }

  // Movement matching: For each new tree that hasn't been matched, match it with any identical unmatched old tree.
  const newHashes = syntaxHash(parsedRoot).hashes
  const oldHashes = syntaxHash(ast).hashes
  for (const [hash, newAsts] of newHashes) {
    const unmatchedNewAsts = newAsts.filter((ast) => !newIdsMatched.has(ast.id))
    const unmatchedOldAsts = oldHashes.get(hash)?.filter((ast) => !oldIdsMatched.has(ast.id)) ?? []
    for (const [unmatchedNew, unmatchedOld] of iter.zip(unmatchedNewAsts, unmatchedOldAsts)) {
      if (unmatchedNew.typeName === unmatchedOld.typeName) {
        toSync.set(unmatchedOld.id, unmatchedNew)
        // Update the matched-IDs indices.
        oldIdsMatched.add(unmatchedOld.id)
        newIdsMatched.add(unmatchedNew.id)
      }
    }
  }

  // Apply any non-optimal span matches from `candidates`, if the nodes involved were not matched during
  // movement-matching.
  for (const [beforeId, after] of candidates) {
    if (oldIdsMatched.has(beforeId) || newIdsMatched.has(after.id)) continue
    if (after.typeName === ast.module.get(beforeId).typeName) {
      toSync.set(beforeId, after)
    }
  }

  // Line matching: an assignment that no rule above matched is the line it was when it binds the
  // pattern that line bound. A selection holding a line's `=` replaced by other text (the call put
  // in parentheses, the whole statement typed again) keeps neither all of the old assignment's
  // code nor an equal assignment, and the line would be a new one: a new node, with the node state
  // left on an expression that is no longer the line's.
  //
  // A name alone says little, so it makes a line the old one only when nothing else could be meant:
  // - the two lines are in the same block, by the correspondence above (see `blockBefore`): a line
  //   of another method, or of a function's body, that binds the name is another line;
  // - they are the only unmatched lines of that block that bind the name, before and after;
  // - the old line's expression is not matched to a tree outside the new line: an expression that
  //   went to another line (`x = call` typed again as `total = call` and `x = 0`) takes its
  //   identity and state with it, as it does by the rules above.
  const newToOld = new Map<AstId, AstId>()
  for (const [oldId, newAst] of toSync) newToOld.set(newAst.id, oldId)
  /** The key of an unmatched line: the block it is in (as the old tree's block) and its pattern. */
  const lineKey = (oldBlock: AstId, line: Assignment) => `${oldBlock}:${line.pattern.code()}`
  const unmatchedOldLines = new Map<string, Assignment[]>()
  visitRecursive(ast, (oldAst) => {
    if (!(oldAst instanceof Assignment) || toSync.has(oldAst.id) || oldAst.id === ast.id)
      return true
    const block = oldAst.parentId
    if (block != null)
      map
        .setIfUndefined(unmatchedOldLines, lineKey(block, oldAst), (): Assignment[] => [])
        .push(oldAst)
    return true
  })
  /**
   * The block of the old tree that the block `block` of the new tree is. A block is its owner's
   * (a method's body, a function's): where the owner is matched and has one block, it is that one,
   * whatever the block itself is matched to. Lines moved across the border of a block (the last
   * line of a function's body dedented into the method) can leave the bigger block matched to the
   * smaller one's old tree, as the nearest tree of its type that holds the kept code.
   */
  const blockBefore = (block: Ast): AstId | undefined => {
    // The root of the new tree takes the place of the root of the old one.
    if (block.id === parsedRoot.id) return ast.id
    const owner = block.parent()
    const ownerBefore =
      owner == null ? undefined
      : owner.id === parsedRoot.id ? ast.id
      : newToOld.get(owner.id)
    if (ownerBefore != null) {
      const blocks = [...ast.module.get(ownerBefore).children()].filter(
        (child) => child instanceof BodyBlock,
      )
      if (blocks.length === 1) return blocks[0]!.id
    }
    return newToOld.get(block.id)
  }
  const unmatchedNewLines = new Map<string, Assignment[]>()
  visitRecursive(parsedRoot, (newAst) => {
    if (!(newAst instanceof Assignment) || newToOld.has(newAst.id) || newAst.id === parsedRoot.id)
      return true
    const block = newAst.parent()
    const oldBlock = block && blockBefore(block)
    if (oldBlock != null)
      map
        .setIfUndefined(unmatchedNewLines, lineKey(oldBlock, newAst), (): Assignment[] => [])
        .push(newAst)
    return true
  })
  const isWithin = (inner: Ast, outer: Ast) => {
    for (let at: Ast | undefined = inner; at != null; at = at.parent())
      if (at.id === outer.id) return true
    return false
  }
  for (const [key, newLines] of unmatchedNewLines) {
    const oldLines = unmatchedOldLines.get(key)
    if (newLines.length !== 1 || oldLines?.length !== 1) continue
    const newLine = newLines[0]!
    const oldLine = oldLines[0]!
    const expressionNow = toSync.get(oldLine.expression.id)
    if (expressionNow != null && !isWithin(expressionNow, newLine)) continue
    toSync.set(oldLine.id, newLine)
  }

  // Line matching without a name: a line that binds nothing has only its place and its code to be
  // known by. An unmatched one is the old line whose code it was edited from:
  // - both are lines without a name, in the same block (see `blockBefore`);
  // - the new line has the start of the kept code of the old one: where a line was split, the first
  //   part is the line;
  // - it has code of no other unmatched line of the block: two lines merged into one, or what a
  //   diff keeps of a deleted line and of the edited one next to it, could be either;
  // - neither line's identity is elsewhere (see `keepsIdentity`).
  interface EditedLine {
    line: Ast
    kept: number[]
  }
  const editedLines = new Map<AstId, EditedLine[]>()
  /** The unmatched lines of a block of the old tree that the edit kept some of, and what it kept. */
  const editedLinesOf = (oldBlock: AstId) =>
    map.setIfUndefined(editedLines, oldBlock, (): EditedLine[] => {
      const block = ast.module.get(oldBlock)
      if (!(block instanceof BodyBlock)) return []
      return [...block.statements()]
        .filter((line) => !toSync.has(line.id))
        .map((line) => ({
          line,
          kept: keptCharacters(codeBefore, textEdits, oldSpans.get(line.id)!),
        }))
        .filter(({ kept }) => kept.length > 0)
    })
  /**
   * Whether the new line may take the identity of the old one. It may not where the old line's
   * expression went to another line, or the new line's expression came from one: the identity goes
   * with the expression, except from an assignment that is kept, which keeps it itself.
   */
  const keepsIdentity = (oldLine: ExpressionStatement, newLine: ExpressionStatement) => {
    const expressionNow = toSync.get(oldLine.expression.id)
    if (expressionNow != null && !isWithin(expressionNow, newLine)) return false
    const expressionBefore = newToOld.get(newLine.expression.id)
    if (expressionBefore == null || expressionBefore === oldLine.expression.id) return true
    const source = ast.module.get(expressionBefore).parent()
    if (!(source instanceof Assignment || source instanceof ExpressionStatement)) return true
    if (source.expression.id !== expressionBefore) return true
    return source instanceof Assignment && toSync.has(source.id)
  }
  // A line is visited before the lines in it, whose block is found by what the line is matched to.
  visitRecursive(parsedRoot, (newLine) => {
    if (!(newLine instanceof ExpressionStatement) || newToOld.has(newLine.id)) return true
    if (newLine.id === parsedRoot.id) return true
    const block = newLine.parent()
    const oldBlock = block && blockBefore(block)
    if (oldBlock == null) return true
    const { from, to } = newSpans.get(newLine.id)!
    const isInLine = (position: number) => from <= position && position < to
    const sources = editedLinesOf(oldBlock).filter(({ kept }) => kept.some(isInLine))
    if (sources.length !== 1) return true
    const { line: oldLine, kept } = sources[0]!
    if (!(oldLine instanceof ExpressionStatement) || !isInLine(kept[0]!)) return true
    if (!keepsIdentity(oldLine, newLine)) return true
    toSync.set(oldLine.id, newLine)
    newToOld.set(newLine.id, oldLine.id)
    const { expression: oldExpression } = oldLine
    const { expression: newExpression } = newLine
    if (
      oldExpression.typeName === newExpression.typeName &&
      !toSync.has(oldExpression.id) &&
      !newToOld.has(newExpression.id)
    ) {
      toSync.set(oldExpression.id, newExpression)
      newToOld.set(newExpression.id, oldExpression.id)
    }
    return true
  })

  const keptLines = new Set<AstId>()
  for (const [idBefore, astAfter] of toSync.entries()) {
    const astBefore = ast.module.get(idBefore)
    assert(astBefore.typeName === astAfter.typeName)
    if (astBefore instanceof Assignment) keptLines.add(idBefore)
    // Movement matching pairs equal statements and equal expressions separately, so with several
    // equal lines a statement may be matched to one and its expression to another.
    if (
      astBefore instanceof ExpressionStatement &&
      astAfter instanceof ExpressionStatement &&
      keepsIdentity(astBefore, astAfter)
    )
      keptLines.add(idBefore)
  }
  return { toSync, keptLines }
}

/** Update `ast` according to changes to its corresponding source code. */
export function applyTextEditsToAst(
  ast: MutableAst,
  textEdits: SourceRangeEdit[],
  metadataSource: Module,
) {
  const printed = printWithSpans(ast)
  const code = applyTextEdits(printed.code, textEdits)
  const parsed = parseInSameContext(code, ast)
  const correspondence = calculateCorrespondence(
    ast,
    printed.code,
    printed.info.nodes,
    parsed.root,
    parsed.spans.nodes,
    textEdits,
    code,
  )
  ast.module.transact(() => syncTree(ast, parsed.root, correspondence, ast.module, metadataSource))
}

/** Replace `target` with `newContent`, reusing nodes according to the correspondence. */
function syncTree(
  target: MutableAst,
  newContent: Ast,
  { toSync, keptLines }: Correspondence,
  edit: MutableModule,
  metadataSource: Module,
) {
  const newIdToEquivalent = new Map<AstId, AstId>()
  for (const [beforeId, after] of toSync) newIdToEquivalent.set(after.id, beforeId)
  const childSplicerFor = (parentId: AstId) => (id: AstId) => {
    const original = newIdToEquivalent.get(id)
    if (original) {
      const replacement = edit.get(original)
      if (replacement.parentId !== parentId) replacement.fields.set('parent', parentId)
      return original
    } else {
      const child = edit.splice(newContent.module.get(id)!)
      if (child.parentId !== parentId) child.fields.set('parent', parentId)
    }
  }
  const linesBefore = linesBeforeSync(keptLines, edit, metadataSource)
  const parentId = target.fields.get('parent')
  assertDefined(parentId)
  const parent = edit.get(parentId)
  const targetSyncEquivalent = toSync.get(target.id)
  const syncRoot = targetSyncEquivalent?.id === newContent.id ? targetSyncEquivalent : undefined
  let newRoot: MutableAst
  if (syncRoot) {
    newRoot = target
  } else {
    const spliced = edit.splice(newContent)
    parent.replaceChild(target.id, spliced)
    newRoot = spliced
    newRoot.fields.set('metadata', target.fields.get('metadata').clone())
    target.fields.get('metadata').set('externalId', newExternalId())
  }
  const transfers: {
    line: MutableAssignment | MutableExpressionStatement
    before: LineBefore
  }[] = []
  visitRecursive(newRoot, (ast) => {
    const syncFieldsFrom = toSync.get(ast.id)
    const editAst = edit.getVersion(ast)
    if (syncFieldsFrom) {
      syncFields(editAst, syncFieldsFrom, childSplicerFor(ast.id))
      const before = linesBefore.get(ast.id)
      if (
        before &&
        (editAst instanceof MutableAssignment || editAst instanceof MutableExpressionStatement)
      )
        transfers.push({ line: editAst, before })
    } else {
      rewriteRefs(editAst, childSplicerFor(ast.id))
    }
    return true
  })
  // Each line keeps its identity and its node state, whichever expression it now has. Every line
  // is given its own first: the expression one line had may be the one another line has now.
  for (const { line, before } of transfers) {
    const expression = line.expression
    if (expression.externalId !== before.identity) expression.setExternalId(before.identity)
    syncNodeMetadata(expression.mutableNodeMetadata(), before.state)
  }
  // The expression a line had may still be in the tree, now inside the new one (a call put in
  // parentheses, or given an argument). It is no longer the line's expression: with the line's id
  // it would be found in its place by that id, and node state written for the line (a frame
  // closed, a node moved) could land on it instead.
  const lineExpressions = new Set(transfers.map(({ line }) => line.expression.id))
  for (const { before } of transfers) {
    const outgoing = edit.tryGet(before.expression)
    if (outgoing && !lineExpressions.has(outgoing.id) && outgoing.externalId === before.identity)
      outgoing.setExternalId(newExternalId())
  }
}

/** What a line was before a text edit: its expression, with that expression's identity and node state. */
interface LineBefore {
  expression: AstId
  identity: ExternalId
  state: NodeMetadataFields
}

/**
 * What every line that the sync keeps (see {@link Correspondence}) is now, read from
 * `metadataSource` before anything is changed: syncing one line may change the expression another
 * line still has (given the first line's identity and state, or a new id as an outgoing
 * expression), and that line would then read what the first one wrote.
 */
function linesBeforeSync(
  keptLines: Set<AstId>,
  edit: MutableModule,
  metadataSource: Module,
): Map<AstId, LineBefore> {
  const lines = new Map<AstId, LineBefore>()
  for (const lineId of keptLines) {
    const line = edit.tryGet(lineId)
    if (!(line instanceof Assignment || line instanceof ExpressionStatement)) continue
    const expression = metadataSource.tryGet(line.fields.get('expression').node)
    if (expression == null) continue
    lines.set(lineId, {
      expression: expression.id,
      identity: expression.externalId,
      state: nodeStateOf(expression.nodeMetadata),
    })
  }
  return lines
}

/** Provides a `SpanTree` view of an `Ast`, given span information. */
class AstWithSpans implements SpanTree<Ast> {
  private readonly ast: Ast
  private readonly getSpan: (astId: AstId) => SourceRange

  constructor(ast: Ast, getSpan: (astId: AstId) => SourceRange) {
    this.ast = ast
    this.getSpan = getSpan
  }

  id(): Ast {
    return this.ast
  }

  span(): SourceRange {
    return this.getSpan(this.ast.id)
  }

  *children(): IterableIterator<SpanTree<Ast>> {
    for (const child of this.ast.children()) {
      if (child instanceof Ast) yield new AstWithSpans(child, this.getSpan)
    }
  }
}
