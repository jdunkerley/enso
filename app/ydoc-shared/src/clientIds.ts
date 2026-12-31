/** @file The Yjs client ids that a module's edits and the repairs of its tree are made under. */
import * as random from 'lib0/random'
import * as Y from 'yjs'

/**
 * The client ids of edits are this or higher, those of repairs lower: of two concurrent changes of
 * one field, Yjs keeps that of the higher id.
 */
export const LOWEST_EDIT_CLIENT_ID = 2 ** 30

const guarded = new WeakSet<Y.Doc>()
const repairing = new WeakSet<Y.Doc>()

/**
 * Give the document an id for edits, if it has one for repairs. Presence (`Awareness`) is announced
 * under the id that the document has as it is made, so this comes first there.
 */
export function takeEditClientId(doc: Y.Doc) {
  while (doc.clientID < LOWEST_EDIT_CLIENT_ID) doc.clientID = random.uint32()
}

/**
 * See to it that every edit made in the document from now on is made under an id for edits. Yjs
 * draws a document's id from all 32-bit numbers, and may do so again at any time. So it is looked at
 * as each local transaction begins: that of an undo, or of a single write to a field, too.
 */
export function keepEditsAboveRepairs(doc: Y.Doc) {
  if (guarded.has(doc)) return
  guarded.add(doc)
  doc.on('beforeTransaction', ({ local }: Y.Transaction) => {
    if (local && !repairing.has(doc)) takeEditClientId(doc)
  })
}

/**
 * Make changes that give way to any edit made at the same time. Each call draws another client id,
 * which the document does not have: Yjs takes two changes for one if they have the same client id
 * and number, and documents that got one each never agree again. What is left is that two clients
 * draw the same id for repairs that neither has seen of the other: one in a billion, for each pair
 * of such repairs.
 */
export function transactBelowEdits<T>(doc: Y.Doc, f: () => T, origin: unknown): T {
  const { clientID } = doc
  let id
  do id = random.uint32() % LOWEST_EDIT_CLIENT_ID
  while (doc.store.clients.has(id))
  doc.clientID = id
  repairing.add(doc)
  try {
    return doc.transact(f, origin)
  } finally {
    repairing.delete(doc)
    doc.clientID = clientID
  }
}
