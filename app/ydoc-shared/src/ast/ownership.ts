/** @file Repair of a module's tree after a merge of concurrent edits. */
import type { ExternalId } from '../yjsModel'
import { xxHash128 } from './ffi'
import { ROOT_ID, type MutableModule } from './mutableModule'
import type { TokenId } from './token'
import { MutableBodyBlock, rewriteRefs, Wildcard, type AstId } from './tree'

// Note [One Owner For Each Node]
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
// A node is held in two places: a field of its parent refers to it, and its own `parent` field
// refers back. Yjs merges two concurrent edits field by field, the higher client id winning each
// field that both changed. An edit that moves a node changes the fields of both parents and the
// node's own; where the other client changed only some of them, the merged tree takes some from
// each edit. A node may then be referred to by its new parent and name its old one, or be referred
// to by both. Printing such a tree fails, and with it every save and every later edit.
//
// The repair gives each node that is referred to one parent, which it names:
// - a node with one reference to it names the node that holds it;
// - of several references, the one the node names keeps it, else the first in the tree. Each other
//   one gets a copy, so what either client wrote is in the text, once at each place;
// - a reference to a node from inside that node (each client put one of two nodes into the other)
//   has nothing to hold: in a block its line goes, anywhere else it gets a placeholder, `_`.
//
// A node that is not there cannot be put right, and nothing is: what would be written in its place
// would be saved over the file, while a module that cannot be printed is not saved. No edit deletes
// a node, and `NodesUndoManager` sees to it that no undo does.
//
// The repair is a function of the document's state alone: fields are visited in the order of their
// names (not in that of a `Y.Map`'s entries, which depends on the order updates arrived in), and the
// ids of the copies are derived from the ids they are made from, and from which of those the module
// has: a node that is there, a copy of the same collision before this one say, is never written
// over. So clients in the same state write the same repair, a merge of their repairs changes
// nothing, and they do not answer each other. It is written so that it gives way to an edit made at
// the same time (`transactYielding`).
//
// Its limits:
// - It mends the tree, not the merge: a change that lost to the other client's change of the same
//   field (a block's list of lines is one) is not in the tree, broken or not.
// - It writes to fields of users' nodes, and an undo does not go past another client's later value:
//   where both clients moved one node, and the one that got the copy undoes its move, the copy
//   stays. A repair that is only a view of the document would not have this, but everything that
//   reads or writes a module (the GUI's reactive tree, the undo stack, the connection, the save)
//   works on the shared document itself, so it would need a second document kept in step with it.
// - Of two equal copies that two clients made at once, Yjs keeps one. An edit that one of them made
//   in its copy before it had the other's repair is lost if that copy is.

/** Whether every node of the tree is referred to once, by the node it names as its parent. */
function hasOneOwnerEach(module: MutableModule): boolean {
  const seen = new Set<AstId>()
  const isSound = (holder: AstId): boolean =>
    module.referredIds(holder).every((id) => {
      if (module.namedParent(id) !== holder || seen.has(id)) return false
      seen.add(id)
      return isSound(id)
    })
  return !module.has(ROOT_ID) || isSound(ROOT_ID)
}

/** A reference to a node, by the node that holds it. */
interface Reference {
  holder: AstId
  /** The reference is from inside the node it is to. */
  isCycle: boolean
}

/** The references to each node of the tree, or `undefined` if one is to a node that is not there. */
function collectReferences(module: MutableModule): Map<AstId, Reference[]> | undefined {
  const references = new Map<AstId, Reference[]>()
  const open = new Set<AstId>()
  let isComplete = true
  const visit = (holder: AstId) => {
    open.add(holder)
    for (const id of module.referredIds(holder)) {
      if (!module.has(id)) {
        isComplete = false
        continue
      }
      const reference = { holder, isCycle: open.has(id) }
      const known = references.get(id)
      if (known) known.push(reference)
      else {
        references.set(id, [reference])
        if (!reference.isCycle) visit(id)
      }
    }
    open.delete(holder)
  }
  visit(ROOT_ID)
  return isComplete ? references : undefined
}

/**
 * Give every node of the module's tree one parent, which it names (Note [One Owner For Each Node]).
 * @returns how many references were put right.
 */
export function repairOwnership(module: MutableModule): number {
  if (hasOneOwnerEach(module)) return 0
  const references = collectReferences(module)
  if (!references) return 0
  return module.transactYielding(() => repairReferences(module, references), 'treeRepair')
}

/** In place of a reference in a block: its line is taken out. */
const NO_LINE = 'ast:None#0' as AstId

function repairReferences(module: MutableModule, allReferences: Map<AstId, Reference[]>): number {
  let repaired = 0
  /** For each holder, by the node it refers to: what each such reference is to be instead. */
  const replacements = new Map<AstId, Map<AstId, (AstId | undefined)[]>>()
  for (const [id, references] of allReferences) {
    const named = module.namedParent(id)
    const candidates = references.filter(({ isCycle }) => !isCycle)
    const owner = candidates.find(({ holder }) => holder === named) ?? candidates[0]!
    if (owner.holder !== named) {
      module.get(id).fields.set('parent', owner.holder)
      repaired += 1
    }
    if (references.length === 1) continue
    references.forEach((reference, nth) => {
      const { holder, isCycle } = reference
      let ofHolder = replacements.get(holder)
      if (!ofHolder) replacements.set(holder, (ofHolder = new Map()))
      const instead = ofHolder.get(id) ?? []
      ofHolder.set(id, instead)
      if (reference === owner) return instead.push(undefined)
      repaired += 1
      if (isCycle && module.get(holder) instanceof MutableBodyBlock) return instead.push(NO_LINE)
      instead.push(copySubtree(module, isCycle ? undefined : id, holder, `${holder}/${id}/${nth}`))
    })
  }
  for (const [id, ofHolder] of replacements) {
    const holder = module.get(id)
    rewriteRefs(holder, (referred) => ofHolder.get(referred)?.shift())
    if (holder instanceof MutableBodyBlock) {
      const lines = holder.fields.get('lines')
      const kept = lines.filter(({ statement }) => statement?.node !== NO_LINE)
      if (kept.length !== lines.length) holder.fields.set('lines', kept)
    }
  }
  return repaired
}

/** An id for a new node, which no node of the module has. */
function derivedId(module: MutableModule, type: string, seed: string): AstId {
  // 52 bits: a safe integer, as the random ids are.
  const id = `ast:${type}#${parseInt(xxHash128(seed).slice(0, 13), 16)}` as AstId
  return module.has(id) ? derivedId(module, type, `${seed}+`) : id
}

function derivedUuid(seed: string): ExternalId {
  const hash = xxHash128(`externalId/${seed}`)
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '4' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-') as ExternalId
}

/**
 * Copy a node and all in it. What would be a copy of a node into itself is a placeholder; so is the
 * copy of `undefined`.
 */
function copySubtree(
  module: MutableModule,
  id: AstId | undefined,
  parent: AstId,
  seed: string,
  copying: Set<AstId> = new Set(),
): AstId {
  const original = id != null && !copying.has(id) ? module.tryGet(id) : undefined
  const newId = derivedId(module, original?.typeName ?? 'Wildcard', seed)
  const ids = {
    id: newId,
    externalId: derivedUuid(newId),
    token: (tokenId: TokenId) =>
      derivedUuid(`${newId}/${original ? tokenId : 'placeholder'}`) as string as TokenId,
  }
  const copy = module.copyAs(original ?? Wildcard.new(), ids, parent)
  if (!original) return newId
  copying.add(original.id)
  const timesHeld = new Map<AstId, number>()
  rewriteRefs(copy, (child) => {
    const nth = timesHeld.get(child) ?? 0
    timesHeld.set(child, nth + 1)
    return copySubtree(module, child, newId, `${newId}/${child}/${nth}`, copying)
  })
  copying.delete(original.id)
  return newId
}
