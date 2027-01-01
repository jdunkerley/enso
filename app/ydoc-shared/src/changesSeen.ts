/** @file Tells the ydoc server which of its changes of a module the GUI had as it made an edit. */
import * as Y from 'yjs'

/* Note [The GUI Says Which Changes It Has]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * The ydoc server changes a module when its file changed, and has to know of every edit it gets
 * whether the person had seen that change (`ydoc-server`, Note [Edits Made Before The GUI Got A
 * Change]). The edit itself does not always show it.
 *
 * So the server numbers its changes, and the GUI answers each. Both are in the module's document,
 * beside its nodes:
 * - the number of a change is in the same update as the change, so the GUI never has one without the
 *   other;
 * - an answer goes over the same connection as the edits, and in their order: what comes before it
 *   was made without the change, and what comes after it with the change. A message on another
 *   channel could overtake an edit;
 * - an answer also has the state of the document before the change. After a lost connection all that
 *   the server missed comes in one update, answers and edits, and this tells them apart. It lists
 *   only what is new since the answer before.
 *
 * The GUI answers in the transaction that brings the change, before anything else reacts to it: a
 * repair of the tree that the change broke comes after the answer (or in one update with it).
 *
 * To take such an update apart, the server needs what the edits in it had written, also where a later
 * one replaced it. Yjs would forget that, so the GUI's document keeps it for a while after a change.
 *
 * The server takes the answers it has read out of the document again with its next change: they would
 * pile up otherwise, and an update of their own would be one more message.
 *
 * A GUI that has never answered cannot tell, and the server guesses.
 */

/** The origin of the transactions that write the GUI's answers. */
export const CHANGES_SEEN_ORIGIN = 'changesSeen'

/** How long the GUI's document forgets nothing after a change of the server's. */
const KEEP_MS = 10_000

const CHANGES = 'fileChanges'
const ANSWERS = 'fileChangesSeen'
const LAST = 'last'

const changesOf = (doc: Y.Doc) => doc.getMap<number>(CHANGES)
const answersOf = (doc: Y.Doc) => doc.getArray<Answer>(ANSWERS)

/** The GUI's answer to a change. */
export interface Answer {
  readonly number: number
  /** Of what the GUI had just before the change, the ends that are new since its last answer. */
  readonly before: readonly (readonly [client: number, clock: number])[]
}

/** The number of the server's next change of its document. */
export function nextChange(doc: Y.Doc): number {
  return (changesOf(doc).get(LAST) ?? 0) + 1
}

/** Apply a change of the server's to its document, which the GUI gets with {@link nextChange}. */
export function applyNumberedChange(doc: Y.Doc, update: Uint8Array, origin: unknown) {
  doc.transact(() => {
    Y.applyUpdate(doc, update, origin)
    changesOf(doc).set(LAST, nextChange(doc))
    forgetAnswers(doc)
  }, origin)
}

/** Take the answers out of the document. They must have been read. */
export function forgetAnswers(doc: Y.Doc, origin?: unknown) {
  const answers = answersOf(doc)
  if (answers.length > 0) doc.transact(() => answers.delete(0, answers.length), origin)
}

/** Whether a transaction at most numbered a change, or answered one: it is no news of the module. */
export function isOnlyOfAnswers({ doc, changed }: Y.Transaction): boolean {
  // Not with `getMap`, which replaces a type that nobody has asked for yet.
  const ofAnswers = new Set<unknown>([doc.share.get(CHANGES), doc.share.get(ANSWERS)])
  return Array.from(changed.keys()).every((type) => ofAnswers.has(type))
}

/** From now on, answer the server's changes in the module's document. */
export function answerChanges(doc: Y.Doc): () => void {
  const changes = changesOf(doc)
  const answered = new Map<number, number>()
  let last: number | undefined
  let keptUntil = 0
  doc.gcFilter = () => Date.now() > keptUntil
  const answer = (state: ReadonlyMap<number, number>) => {
    const number = changes.get(LAST)
    if (number == null || number === last) return
    last = number
    keptUntil = Date.now() + KEEP_MS
    const before = Array.from(state).filter(([client, clock]) => answered.get(client) !== clock)
    for (const [client, clock] of before) answered.set(client, clock)
    doc.transact(() => answersOf(doc).push([{ number, before }]), CHANGES_SEEN_ORIGIN)
  }
  // Not `observeDeep`, which comes after the observers that repair the tree.
  const onChange = (_event: unknown, { beforeState }: Y.Transaction) => answer(beforeState)
  answer(Y.decodeStateVector(Y.encodeStateVector(doc)))
  changes.observe(onChange)
  return () => {
    changes.unobserve(onChange)
    doc.gcFilter = () => true
  }
}

/** An update of the GUI's, as the ydoc server gets it. */
export interface GuiUpdate {
  readonly update: Uint8Array
  /** The answers in it, in their order. */
  readonly answers: readonly Answer[]
}

/**
 * Get the answers out of the updates that come from the GUI into `doc`: to be called with each, in
 * its `update` event.
 */
export function guiUpdateReader(doc: Y.Doc): (update: Uint8Array) => GuiUpdate {
  // Not by their place in the array: the answers of another client can be put in before them.
  let added: Y.Item[] = []
  answersOf(doc).observe((event) => {
    added.push(...event.changes.added)
  })
  return (update) => {
    const items = added.sort((a, b) => a.id.client - b.id.client || a.id.clock - b.id.clock)
    added = []
    return { update, answers: items.flatMap((item) => item.content.getContent() as Answer[]) }
  }
}
