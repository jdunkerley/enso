/** @file The undo manager of a module's syntax tree. */
import * as Y from 'yjs'
import { keepEditsAboveRepairs } from './clientIds'

type Step = Y.UndoManager['undoStack'][number]

/** The parts of a node's metadata that an undo does not take away for good. */
const KEPT_METADATA: ReadonlySet<string> = new Set(['externalId', 'position', 'displaced'])

/**
 * An undo manager for the nodes of a module, whose steps leave a tree that can be printed when other
 * clients edit the module too. It differs from `Y.UndoManager` in two things.
 *
 * It does not delete the nodes that the undone edit made. Another client may have used one since,
 * whose edit would then hold nothing. No edit deletes a node: one that no other refers to is not in
 * the tree. So that a module has a node does not say that it is in the code: `Module.isInTree` does.
 *
 * It does not leave a node without one of its fields. Where two clients set one field at once, one
 * value is kept. When the client whose value it is undoes its edit, `Y.UndoManager` deletes the
 * value, and does not put the earlier one back, since the other client's (lost) value stands between
 * them. A block without its list of lines is a method without its code. Here the undo puts back the
 * value that its own edit replaced. That is done only for the value that the field has: one that
 * another client set later is not touched, as with `Y.UndoManager`, and unlike with its option
 * `ignoreRemoteMapChanges`. Most of the state of a graph node can be absent, and is undone as
 * `Y.UndoManager` does it. But not where the node is ({@link KEPT_METADATA}): the first edit of the
 * layout of an old method writes that of every node, so two clients that edit it at the same moment set
 * all of them at once, and one undo would leave the whole method without places.
 *
 * It relies on how Yjs works inside, and Yjs does not promise to keep that: run
 * `ast/__tests__/ownership.test.ts` and the GUI's undo tests at every update of Yjs (written for
 * 13.6.32, the version in the lockfile). It takes for granted that
 * - `undo` and `redo` take a step off the array `undoStack` or `redoStack` before they do anything
 *   with it, go on to the next if it changed nothing, and take for a change that `deleteFilter`
 *   returned `true`;
 * - within one transaction, they put back what they can of what the step deleted, and then call
 *   `deleteFilter` for what it inserted, the last first;
 * - deleting an item that is already deleted does nothing;
 * - a step's `insertions` and `deletions` are sets for `isDeleted`;
 * - the values that a key of a `Y.Map` had are the `left` neighbours of the `Item` in `_map`, and
 *   those that a step deleted keep their `content` (`keepItem`);
 * - `redone` leads from a deleted item to the one that took its place.
 */
export class NodesUndoManager extends Y.UndoManager {
  /** The step that is being undone or redone. */
  private poppedStep: () => Step | undefined = () => undefined

  /** Create an undo manager for a module's map of nodes. */
  constructor(
    private readonly nodes: Y.Map<any>,
    options?: ConstructorParameters<typeof Y.UndoManager>[1],
  ) {
    super([nodes], options)
    keepEditsAboveRepairs(this.doc)
    // Where the earlier value is put back, `item` is deleted already, and deleting it does nothing.
    // The answer is `true` all the same: Yjs takes a step that deletes nothing for one that changed
    // nothing, and would undo the step below it too.
    this.deleteFilter = (item) => !this.isOfNewNode(item) && (this.putBackEarlierValue(item), true)
  }

  /** Undo the last step. */
  override undo(): Step | null {
    return this.popping(this.undoStack, () => super.undo())
  }

  /** Redo the last step undone. */
  override redo(): Step | null {
    return this.popping(this.redoStack, () => super.redo())
  }

  private popping(stack: Step[], pop: () => Step | null): Step | null {
    // Steps that change nothing are passed over, so more than one may be popped.
    const steps = [...stack]
    this.poppedStep = () => steps[stack.length]
    try {
      return pop()
    } finally {
      this.poppedStep = () => undefined
    }
  }

  /** Whether `item` is a node that the undone step made, or in one. */
  private isOfNewNode(item: Y.Item): boolean {
    const step = this.poppedStep()
    let node: Y.Item | null = item
    while (node && node.parent !== this.nodes)
      node = node.parent instanceof Y.AbstractType ? node.parent._item : null
    return !!step && !!node && Y.isDeleted(step.insertions, node.id)
  }

  /**
   * If `item` is the value of a node's field, set the field to the value that the undone step
   * replaced, as a part of the undo. That deletes `item`.
   */
  private putBackEarlierValue(item: Y.Item): void {
    const step = this.poppedStep()
    const { parent: fields, parentSub: field } = item
    if (!step || field == null || !(fields instanceof Y.Map)) return
    const isNode = fields._item?.parent === this.nodes
    if (!isNode && !KEPT_METADATA.has(field)) return
    if (fields._map.get(field) !== item) return
    let earlier = item.left
    while (
      earlier &&
      (!Y.isDeleted(step.deletions, earlier.id) || Y.isDeleted(step.insertions, earlier.id))
    )
      earlier = earlier.left
    if (!(earlier?.content instanceof Y.ContentAny)) return
    fields.set(field, earlier.content.arr[0])
    // As Yjs marks a value that it puts back itself, so that an undo of an earlier step finds it.
    earlier.redone = fields._map.get(field)!.id
  }
}
