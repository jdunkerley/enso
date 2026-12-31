import * as iter from 'enso-common/src/utilities/data/iter'
import * as map from 'lib0/map'
import { assert, assertDefined } from '../util/assert'
import {
  applyTextEdits,
  applyTextEditsToSpans,
  enclosingSpans,
  SourceRange,
  sourceRangeFromKey,
  sourceRangeKey,
  textChangeToEdits,
  trimEnd,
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
  App,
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

/** A line that is a node: a value with a name, or without one. */
type Line = Assignment | ExpressionStatement

/** Which trees after a text edit are trees there were before it. */
interface Correspondence {
  /** For each kept tree, by its id, the new tree it is to be made equal to. */
  toSync: Map<AstId, Ast>
  /**
   * The old lines that are nodes still, whichever expression they have now, by the ids their
   * statements have after the sync: the old id of one in `toSync`, the new id of another. See
   * {@link linesBeforeSync}.
   */
  keptLines: Map<AstId, Line>
  /** The expressions of all old lines. */
  oldLineExpressions: Set<AstId>
}

/** The range without the line breaks, and the spaces between them, that the text in it ends in. */
function withoutEndingBreaks(range: SourceRange, text: string): SourceRange {
  const { from, to } = range
  const trailing = /(\r?\n *)+$/.exec(text.slice(from, to))
  return trailing ? SourceRange.unsafeFromBounds(from, from + trailing.index) : range
}

/** The source range of each tree. */
function spansById(spans: NodeSpanMap): Map<AstId, SourceRange> {
  const byId = new Map<AstId, SourceRange>()
  for (const [key, asts] of spans) {
    for (const ast of asts) byId.set(ast.id, sourceRangeFromKey(key))
  }
  return byId
}

/**
 * The part of the code that belongs to a statement and to no other line: not its documentation, nor
 * the body of a function in it, which holds lines of its own. `blocks` holds at least the ranges of
 * the blocks in the statement.
 */
function ownCode(
  statement: Ast,
  spans: Map<AstId, SourceRange>,
  blocks: SourceRange[],
): SourceRange[] {
  const first =
    statement instanceof Assignment ? statement.pattern
    : statement instanceof ExpressionStatement ? statement.expression
    : statement
  const all = SourceRange.unsafeFromBounds(spans.get(first.id)!.from, spans.get(statement.id)!.to)
  let ranges = [all]
  for (const block of blocks) {
    if (!all.contains(block)) continue
    ranges = ranges.flatMap((range) =>
      // A block in another one that was taken out already is in no range.
      block.from < range.to && range.from < block.to ? range.exclude(block) : [range],
    )
  }
  return ranges
}

/** What a call calls, by the name its code starts with: `foo` of `foo 1 2`, and of `foo 1` in it. */
function calleeOf(call: App): Ast {
  const callee = call.function
  return callee instanceof App ? calleeOf(callee) : callee
}

/** The blocks in a tree that are in no other block of it. */
function blocksIn(tree: Ast): BodyBlock[] {
  const blocks: BodyBlock[] = []
  for (const child of tree.children())
    if (child instanceof BodyBlock) blocks.push(child)
    else if (child instanceof Ast) blocks.push(...blocksIn(child))
  return blocks
}

/** The statement of a block that a tree is in, or is. */
function statementOf(tree: Ast | undefined): Ast | undefined {
  let at = tree
  while (at != null && !(at.parent() instanceof BodyBlock)) at = at.parent()
  return at
}

function isLine(tree: Ast): tree is Line {
  return tree instanceof Assignment || tree instanceof ExpressionStatement
}

/** The word that a line's expression starts with, if it starts with one. */
function firstWord(line: Line): string | undefined {
  return /^\(*([\w.]+)/.exec(line.expression.code())?.[1]
}

/**
 * The positions in the new code of the characters of `ranges` in the old code that the edits kept.
 * Whitespace is left out: a space kept between two replaced words says nothing of a line.
 */
function keptCharacters(
  codeBefore: string,
  textEdits: SourceRangeEditDesc[],
  ranges: SourceRange[],
): number[] {
  const kept: number[] = []
  let offset = 0
  let unedited = 0
  const keepUntil = (end: number) => {
    for (const range of ranges)
      for (let at = Math.max(unedited, range.from); at < Math.min(end, range.to); at++)
        if (codeBefore[at]!.trim()) kept.push(at + offset)
  }
  for (const edit of textEdits) {
    keepUntil(edit.from)
    unedited = edit.to
    offset += edit.lengthChange
  }
  keepUntil(codeBefore.length)
  return kept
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
  const newSpans = spansById(parsedSpans)

  // Retained-code matching: For each new tree, check for some old tree of the same type such that the new tree is the
  // smallest node to contain all characters of the old tree's code that were not deleted in the edit.
  //
  // If the new node's span exactly matches the retained code, add the match to `toSync`. If the new node's span
  // contains additional code, add the match to `candidates`.
  const toSync = new Map<AstId, Ast>()
  const candidates = new Map<AstId, Ast>()
  const allSpansBefore = Array.from(astSpans.keys(), sourceRangeFromKey)
  const spansBeforeAndAfter = applyTextEditsToSpans(textEdits, allSpansBefore).map(
    ([before, after]) => {
      // Where the last line of a tree was deleted, the line break before it can be left. It belongs
      // to the line that follows now: with it, the kept code would be that of a bigger tree.
      const endsInBreak = codeBefore[before.to - 1] === '\n'
      const kept = endsInBreak ? after : withoutEndingBreaks(after, codeAfter)
      return [before, trimEnd(kept, codeAfter)] satisfies [any, any]
    },
  )
  /** The old trees by what the edit kept of them, the outermost first; a line is before its value. */
  const partAfterToAstsBefore = new Map<SourceRangeKey, Ast[]>()
  const unnamedLineSpans = new Map<Ast, SourceRange>()
  for (const [spanBefore, partAfter] of spansBeforeAndAfter) {
    const astBefore = astSpans.get(sourceRangeKey(spanBefore) as NodeKey)![0]!
    map
      .setIfUndefined(partAfterToAstsBefore, sourceRangeKey(partAfter), (): Ast[] => [])
      .unshift(astBefore)
    if (astBefore instanceof ExpressionStatement) unnamedLineSpans.set(astBefore, spanBefore)
  }
  const matchingPartsAfter = spansBeforeAndAfter.map(([_before, after]) => after)
  const parsedSpanTree = new AstWithSpans(parsedRoot, (id) => newSpans.get(id)!)
  const astsMatchingPartsAfter = enclosingSpans(parsedSpanTree, matchingPartsAfter)
  // A line without a name shares its span with its expression, and `partAfterToAstsBefore` holds the
  // line, while the smallest new node with that span is the expression: the types never match.
  // Where the edit left the line as it was, both are matched here. It must be before movement
  // matching, which can only guess between equal lines, and would take one that was edited for one
  // that was not. Edited lines are left to the rules below.
  for (const [astAfter, partsAfter] of astsMatchingPartsAfter) {
    const span = newSpans.get(astAfter.id)!
    if (!partsAfter.some((part) => part.rangeEquals(span))) continue
    const lineBefore = partAfterToAstsBefore.get(sourceRangeKey(span))?.[0]
    if (!(lineBefore instanceof ExpressionStatement)) continue
    const { from, to } = unnamedLineSpans.get(lineBefore)!
    if (codeBefore.slice(from, to) !== codeAfter.slice(span.from, span.to)) continue
    if (lineBefore.expression.typeName !== astAfter.typeName) continue
    const lineAfter = astAfter.parent()
    if (lineAfter == null || !isLine(lineAfter)) continue
    if (lineAfter.expression.id !== astAfter.id) continue
    toSync.set(lineBefore.expression.id, astAfter)
    if (lineAfter instanceof ExpressionStatement) toSync.set(lineBefore.id, lineAfter)
  }
  let oldSpansById: Map<AstId, SourceRange> | undefined
  const oldSpans = () => (oldSpansById ??= spansById(astSpans))
  /**
   * The part of `code`, ranges of the old code, that is at places `isThere` in the new code. Less
   * than half is none: a diff keeps any characters that two texts have in common.
   */
  const partKept = (code: SourceRange[], isThere: (position: number) => boolean) => {
    let size = 0
    for (const { from, to } of code)
      for (let at = from; at < to; at++) if (codeBefore[at]!.trim()) size++
    const kept = keptCharacters(codeBefore, textEdits, code).filter(isThere).length
    return kept * 2 >= size && size > 0 ? kept / size : 0
  }
  const isIn = ({ from, to }: SourceRange, position: number) => from <= position && position < to
  /** Whether a line of the old block is a line of the new one, by its own code (see `ownCode`). */
  const keepsLine = (before: BodyBlock, after: BodyBlock) => {
    const span = newSpans.get(after.id)!
    const inner = blocksIn(after).map(({ id }) => newSpans.get(id)!)
    const isThere = (position: number) =>
      isIn(span, position) && !inner.some((block) => isIn(block, position))
    return iter.some(before.statements(), (statement) => {
      const blocks = blocksIn(statement).map(({ id }) => oldSpans().get(id)!)
      return partKept(ownCode(statement, oldSpans(), blocks), isThere) > 0
    })
  }
  /** Whether the line that the new block is in is the one that the old block was in, by its own code. */
  const keepsHeader = (before: BodyBlock, after: BodyBlock) => {
    const [headerBefore, headerAfter] = [statementOf(before.parent()), statementOf(after.parent())]
    if (headerBefore == null || headerAfter == null) return headerBefore === headerAfter
    const codeOf = (header: Ast, spans: Map<AstId, SourceRange>) =>
      ownCode(
        header,
        spans,
        blocksIn(header).map(({ id }) => spans.get(id)!),
      )
    const code = codeOf(headerAfter, newSpans)
    return (
      partKept(codeOf(headerBefore, oldSpans()), (at) => code.some((range) => isIn(range, at))) > 0
    )
  }
  /** How much of what makes the old tree itself, and not a tree in it, is in the new one. */
  const survival = (before: Ast, after: Ast): number => {
    if (before instanceof App && after instanceof App) {
      const callee = newSpans.get(calleeOf(after).id)!
      return partKept([oldSpans().get(calleeOf(before).id)!], (at) => isIn(callee, at))
    }
    if (before instanceof BodyBlock && after instanceof BodyBlock)
      return keepsLine(before, after) ? 1 : 0
    return 0
  }
  for (const [astAfter, partsAfter] of astsMatchingPartsAfter) {
    // Of several old trees of its type, one in another, the new tree is the one that is still there:
    // the call whose callee it calls (`wrap (foo a)` changed to `foo a` is the call of `foo`), the
    // block that has a line in it. Of a method's block and that of a function in it, of which the
    // edit moved a line out, both have: then it is the outer one, which has more code.
    const found: { ast: Ast; length: number }[] = []
    const hidden: typeof found = []
    for (const part of new Set(partsAfter.map(sourceRangeKey))) {
      const { length } = sourceRangeFromKey(part)
      const [first, ...others] = partAfterToAstsBefore.get(part)!
      if (first!.typeName === astAfter.typeName) found.push({ ast: first!, length })
      for (const ast of others) if (ast.typeName === astAfter.typeName) hidden.push({ ast, length })
    }
    let kept = found[0]
    if (kept == null) continue
    if (found.length + hidden.length > 1) {
      let keptSurvival = survival(kept.ast, astAfter)
      for (const other of [...found.slice(1), ...hidden]) {
        const otherSurvival = survival(other.ast, astAfter)
        if (otherSurvival < keptSurvival) continue
        if (otherSurvival === keptSurvival && other.length <= kept.length) continue
        kept = other
        keptSurvival = otherSurvival
      }
    }
    const isAll = newSpans.get(astAfter.id)!.length === kept.length
    ;(isAll ? toSync : candidates).set(kept.ast.id, astAfter)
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

  const newToOld = new Map<AstId, AstId>()
  for (const [oldId, newAst] of toSync) newToOld.set(newAst.id, oldId)
  /**
   * Whether a block is not the given one, whose kept code it holds, as more of its lines come from
   * other blocks: a function put around lines, the first of which ends in a function, holds all that
   * is kept of that function's block. A block that others' lines were moved into is the old one,
   * however many they are: it has a line it had, and is in the line it was in.
   */
  const isOfOthers = (block: BodyBlock, before: Ast) => {
    let own = 0
    let others = 0
    for (const { id } of block.statements()) {
      const line = newToOld.get(id)
      if (line == null) continue
      if (ast.module.get(line).parentId === before.id) own += 1
      else others += 1
    }
    if (others <= own || !(before instanceof BodyBlock)) return false
    return !((own > 0 || keepsLine(before, block)) && keepsHeader(before, block))
  }

  // Apply any non-optimal span matches from `candidates`, if the nodes involved were not matched during
  // movement-matching.
  for (const [beforeId, after] of candidates) {
    if (oldIdsMatched.has(beforeId) || newIdsMatched.has(after.id)) continue
    // The kept code of a line without a name may be its documentation alone, or be merged with
    // another line's: such lines are left to line matching.
    if (after instanceof ExpressionStatement) continue
    const before = ast.module.get(beforeId)
    if (after instanceof BodyBlock && isOfOthers(after, before)) continue
    if (after.typeName === before.typeName) {
      toSync.set(beforeId, after)
      newToOld.set(after.id, beforeId)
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
  /** The key of an unmatched line: the block it is in (as the old tree's block) and its pattern. */
  const lineKey = (oldBlock: AstId, line: Assignment) => `${oldBlock}:${line.pattern.code()}`
  const unmatchedOldLines = new Map<string, Assignment[]>()
  const oldBlocks: BodyBlock[] = []
  const oldLineExpressions = new Set<AstId>()
  visitRecursive(ast, (oldAst) => {
    if (oldAst instanceof BodyBlock) oldBlocks.push(oldAst)
    if (isLine(oldAst)) oldLineExpressions.add(oldAst.expression.id)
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
   * whether the block itself is matched or not. Lines moved across the border of a block (the last
   * line of a function's body dedented into the method) leave the function's block without a match,
   * as the kept code of it is in two blocks.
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
  const newBlocks: BodyBlock[] = []
  const newLines: Line[] = []
  visitRecursive(parsedRoot, (newAst) => {
    if (newAst instanceof BodyBlock) newBlocks.push(newAst)
    if (!isLine(newAst)) return true
    if (newToOld.has(newAst.id) || newAst.id === parsedRoot.id) return true
    newLines.push(newAst)
    if (newAst instanceof ExpressionStatement) return true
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
  for (const [key, linesOfName] of unmatchedNewLines) {
    const oldLines = unmatchedOldLines.get(key)
    if (linesOfName.length !== 1 || oldLines?.length !== 1) continue
    const newLine = linesOfName[0]!
    const oldLine = oldLines[0]!
    const expressionNow = toSync.get(oldLine.expression.id)
    if (expressionNow != null && !isWithin(expressionNow, newLine)) continue
    toSync.set(oldLine.id, newLine)
    newToOld.set(newLine.id, oldLine.id)
  }

  // Line matching without a name: a line that binds nothing has only its place and its code to be
  // known by, its own code (see `ownCode`). So has one that was given a name, or lost it, in the
  // edit that changed its expression. An unmatched one is the old line it was edited from:
  // - one of the two at least has no name, and they are in the same block (see `blockBefore`);
  // - the new line has the start of what the edit kept of the old one: where a line was split, the
  //   first part is the line; where it went into the body of a new function, the function is not;
  // - if one has a name and the other has none, their expressions start with one word, and most of the
  //   code is kept;
  // - it has code of no other line. Two lines merged into one, or what a diff keeps of a deleted
  //   line and of the edited one next to it, could be either. That holds for a line that is matched
  //   too: it can be matched to a copy of it elsewhere;
  // - neither line's identity is elsewhere (see `keepsIdentity`).
  // Whatever is in doubt is a new line: a node that loses its place is better than one that takes
  // the place of another.
  const keptLines = new Map<AstId, Line>()
  /**
   * Whether the new line may take the identity of the old one. It may not where the old line's
   * expression went to another line, or the new line's expression came from one: the identity goes
   * with the expression, except from an assignment that is kept, which keeps it itself.
   */
  const keepsIdentity = (oldLine: Line, newLine: Line) => {
    const expressionNow = toSync.get(oldLine.expression.id)
    if (expressionNow != null && statementOf(expressionNow)?.id !== newLine.id) return false
    const expressionBefore = newToOld.get(newLine.expression.id)
    if (expressionBefore == null || expressionBefore === oldLine.expression.id) return true
    const source = ast.module.get(expressionBefore).parent()
    if (source == null || !isLine(source)) return true
    if (source.expression.id !== expressionBefore) return true
    return source instanceof Assignment && toSync.has(source.id)
  }
  interface OldStatement {
    statement: Ast
    code: SourceRange[]
    /** The positions in the new code of what the edit kept of its own code. */
    kept: number[]
  }
  const oldStatements: OldStatement[] = []
  /** Where each kept character of the new code comes from. */
  const sourceOf = new Map<number, OldStatement>()
  const newBlockSpans = newBlocks.map(({ id }) => newSpans.get(id)!)
  if (newLines.some(({ id }) => !newToOld.has(id))) {
    const oldBlockSpans = oldBlocks.map(({ id }) => oldSpans().get(id)!)
    for (const block of oldBlocks)
      for (const statement of block.statements()) {
        const code = ownCode(statement, oldSpans(), oldBlockSpans)
        const old = { statement, code, kept: keptCharacters(codeBefore, textEdits, code) }
        oldStatements.push(old)
        for (const position of old.kept) sourceOf.set(position, old)
      }
  }
  const oldLinesGone = oldStatements.filter(({ kept }) => kept.length === 0)
  const holdsAnyOf = (code: SourceRange[], positions: number[]) =>
    positions.some((position) => code.some(({ from, to }) => from <= position && position < to))
  /** Whether `keptSize` characters are more than half of the old line, or of the new one. */
  const isMostlyKept = (old: OldStatement, newCode: SourceRange[], keptSize: number) => {
    const size = (code: string, ranges: SourceRange[]) =>
      ranges.reduce((sum, { from, to }) => sum + code.slice(from, to).replace(/\s/g, '').length, 0)
    return keptSize * 2 > Math.min(size(codeBefore, old.code), size(codeAfter, newCode))
  }
  /**
   * Whether the code that `newLine` kept of `old`, `keptSize` characters, may be there by chance.
   * The edits may be those of a diff, which keeps any characters that two texts have in common.
   */
  const isDoubtful = (
    old: OldStatement,
    newLine: Line,
    newCode: SourceRange[],
    keptSize: number,
  ): boolean => {
    const { statement: oldLine } = old
    const isAlike = (tree: Ast) => {
      const word = isLine(oldLine) ? firstWord(oldLine) : undefined
      return word != null && isLine(tree) && firstWord(tree) === word
    }
    // Another new line starts as the old one did, and either could be it: one in the body of this
    // line (a function put around it), or one with the rest of its code (this line inserted above).
    const span = newSpans.get(newLine.id)!
    const hasBody = newBlockSpans.some((block) => span.contains(block))
    const isSplit = old.kept.length > keptSize
    const couldBeOld = (other: Line) =>
      other !== newLine &&
      !newToOld.has(other.id) &&
      ((hasBody && span.contains(newSpans.get(other.id)!)) ||
        (isSplit && holdsAnyOf(ownCode(other, newSpans, newBlockSpans), old.kept))) &&
      isAlike(other)
    if ((hasBody || isSplit) && newLines.some(couldBeOld)) return true
    // Another line of the block is gone altogether: the new line may be that one, edited or all
    // replaced. It is taken for the old line only if that one starts with another word, and most of
    // the code is kept.
    const gone = oldLinesGone.filter(
      ({ statement }) => statement.parentId === oldLine.parentId && !toSync.has(statement.id),
    )
    if (gone.length === 0) return false
    if (gone.some(({ statement }) => isAlike(statement))) return true
    return !isMostlyKept(old, newCode, keptSize)
  }
  // The lines in the body of a line come before it: one that is matched is not a line that was put
  // in the body.
  for (const newLine of newLines.reverse()) {
    if (newToOld.has(newLine.id)) continue
    const block = newLine.parent()
    const oldBlock = block && blockBefore(block)
    if (oldBlock == null) continue
    const code = ownCode(newLine, newSpans, newBlockSpans)
    const sources = new Set<OldStatement>()
    let keptSize = 0
    for (const { from, to } of code)
      for (let at = from; at < to; at++) {
        const source = sourceOf.get(at)
        if (source == null) continue
        sources.add(source)
        keptSize += 1
      }
    const [source] = sources
    if (source == null || sources.size !== 1) continue
    const oldLine = source.statement
    if (!isLine(oldLine)) continue
    // Of another name it is another line.
    if (oldLine instanceof Assignment && newLine instanceof Assignment) continue
    if (toSync.has(oldLine.id) || oldLine.parentId !== oldBlock) continue
    if (!holdsAnyOf(code, source.kept.slice(0, 1))) continue
    if (!keepsIdentity(oldLine, newLine)) continue
    if (isDoubtful(source, newLine, code, keptSize)) continue
    // With a name typed or deleted as well, not much more may be new; nor is it a copy of a line.
    if (
      oldLine.typeName !== newLine.typeName &&
      (firstWord(oldLine) !== firstWord(newLine) ||
        !isMostlyKept(source, code, keptSize) ||
        oldStatements.some(({ statement }) => statement.code() === newLine.code()))
    )
      continue
    newToOld.set(newLine.id, oldLine.id)
    const { expression: oldExpression } = oldLine
    const { expression: newExpression } = newLine
    if (oldExpression.typeName === newExpression.typeName && !newToOld.has(newExpression.id)) {
      // It may be matched to a part of the new expression (`foo 1` in `foo 1 2`). The line's
      // expression is the whole: then nothing but its fields changes, whatever is edited around it.
      const part = toSync.get(oldExpression.id)
      if (part != null) newToOld.delete(part.id)
      toSync.set(oldExpression.id, newExpression)
      newToOld.set(newExpression.id, oldExpression.id)
    }
    // The old statement is kept only with its expression. An old expression that is now inside the
    // new one gets another parent, and so must the block's line: were the statement kept, another
    // client that gives the same expression a name at the same time would change the line alone,
    // and the merged expression could be left with a parent that is not in the tree.
    if (
      oldLine.typeName === newLine.typeName &&
      newToOld.get(newExpression.id) === oldExpression.id
    )
      toSync.set(oldLine.id, newLine)
    else keptLines.set(newLine.id, oldLine)
  }

  for (const [idBefore, astAfter] of toSync.entries()) {
    const astBefore = ast.module.get(idBefore)
    assert(astBefore.typeName === astAfter.typeName)
    if (astBefore instanceof Assignment) keptLines.set(idBefore, astBefore)
    if (!(astBefore instanceof ExpressionStatement && astAfter instanceof ExpressionStatement))
      continue
    // Movement matching pairs equal statements and equal expressions separately, so with several
    // equal lines a statement may be matched to one and its expression to another. The statement is
    // dropped then: loaded from a file, it has its expression's id, which goes with the expression.
    if (keepsIdentity(astBefore, astAfter)) keptLines.set(idBefore, astBefore)
    else toSync.delete(idBefore)
  }
  return { toSync, keptLines, oldLineExpressions }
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
  { toSync, keptLines, oldLineExpressions }: Correspondence,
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
  const linesBefore = linesBeforeSync(keptLines, metadataSource)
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
  const oldExpressionsLeft: AstId[] = []
  visitRecursive(newRoot, (ast) => {
    if (oldLineExpressions.has(ast.id)) oldExpressionsLeft.push(ast.id)
    const syncFieldsFrom = toSync.get(ast.id)
    const editAst = edit.getVersion(ast)
    if (syncFieldsFrom) syncFields(editAst, syncFieldsFrom, childSplicerFor(ast.id))
    else rewriteRefs(editAst, childSplicerFor(ast.id))
    const before = linesBefore.get(ast.id)
    if (
      before &&
      (editAst instanceof MutableAssignment || editAst instanceof MutableExpressionStatement)
    )
      transfers.push({ line: editAst, before })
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
    if (outgoing && !lineExpressions.has(outgoing.id) && outgoing.externalId === before.identity) {
      outgoing.setExternalId(newExternalId())
      // The state is the line's too. Left on the expression, it would put a node on top of this one
      // when a later edit makes a line of the expression.
      syncNodeMetadata(outgoing.mutableNodeMetadata(), {})
    }
  }
  // The same goes for the expression of a line that is not kept, now in another line (`foo 1` in
  // `bar (foo 1)`): the node it was is gone. It keeps its id, as no line has that.
  for (const id of oldExpressionsLeft) {
    const expression = edit.get(id)
    const line = expression.parent()
    if (line != null && isLine(line) && line.expression.id === id) continue
    syncNodeMetadata(expression.mutableNodeMetadata(), {})
  }
  // A statement without a name has its expression's id once it is loaded from a file, as the two
  // have one span. With documentation the spans differ, and the saved ids would hold that id twice.
  for (const { line } of transfers) {
    if (line instanceof MutableExpressionStatement && line.fields.get('docLine') != null)
      if (line.externalId === line.expression.externalId) line.setExternalId(newExternalId())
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
  keptLines: Map<AstId, Line>,
  metadataSource: Module,
): Map<AstId, LineBefore> {
  const lines = new Map<AstId, LineBefore>()
  for (const [lineId, line] of keptLines) {
    const expression = metadataSource.tryGet(line.expression.id)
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
