/** @file Two clients edit one module at once: every client gets the same tree, and it can be printed. */
import * as random from 'lib0/random'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { LOWEST_EDIT_CLIENT_ID } from '../../clientIds'
import { NodesUndoManager } from '../../nodesUndoManager'
import { assert } from '../../util/assert'
import { applyTextEdits } from '../../util/data/text'
import type { Origin } from '../../yjsModel'
import { spanMapToIdMap } from '../idMap'
import { MutableModule } from '../mutableModule'
import { repairOwnership } from '../ownership'
import { parseExpression, parseModule } from '../parse'
import { printWithSpans } from '../print'
import { SourceDocument } from '../sourceDocument'
import {
  App,
  Assignment,
  BodyBlock,
  FunctionDef,
  visitRecursive,
  type Ast,
  type AstId,
  type MutableAst,
} from '../tree'

vi.mock('lib0/random', async (importOriginal) => {
  const original = await importOriginal<typeof random>()
  return { ...original, uint32: vi.fn(original.uint32) }
})

beforeEach(() => {
  // Each repair is logged.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** A client's copy of a module: the text its editor shows follows the module's updates. */
class Client {
  readonly module: MutableModule
  readonly undoManager: Y.UndoManager
  /** The text as the code editor has it: the edits of the source document applied one by one. */
  editorText = ''
  private edits = 0
  readonly source = SourceDocument.Empty()
  private constructor(readonly doc: Y.Doc) {
    this.module = new MutableModule(doc)
    this.undoManager = new NodesUndoManager(doc.getMap('nodes'), {
      trackedOrigins: new Set(['local:userAction']),
    })
    this.source.observe((edits) => {
      this.editorText = applyTextEdits(this.editorText, edits)
    })
    this.module.observe((update) => this.source.applyUpdate(this.module, update))
  }

  static withText(code: string) {
    const doc = new Y.Doc()
    new MutableModule(doc).syncToCode(code)
    return new Client(doc)
  }

  /** Where two clients changed one field, the change of the higher `clientId` is kept. */
  fork(clientId: number) {
    const doc = new Y.Doc()
    Y.applyUpdateV2(doc, Y.encodeStateAsUpdateV2(this.doc))
    // Above the ids that repairs are made under, as nearly every random id is.
    doc.clientID = LOWEST_EDIT_CLIENT_ID + clientId * 10_000_000
    return new Client(doc)
  }

  /** Edit as the GUI does: on a fork of the module, merged back as one update. */
  edit(change: (edit: MutableModule) => void, origin: Origin = 'local:userAction') {
    const edit = this.module.edit()
    // Each edit has a client id of its own, as in the GUI, but not a random one.
    this.edits += 1
    ;(edit as unknown as { ydoc: Y.Doc }).ydoc.clientID = this.doc.clientID + this.edits
    change(edit)
    this.undoManager.stopCapturing()
    this.module.applyEdit(edit, origin)
  }

  receive(...others: Client[]) {
    for (const { doc } of others)
      Y.applyUpdateV2(
        this.doc,
        Y.encodeStateAsUpdateV2(doc, Y.encodeStateVector(this.doc)),
        'provider',
      )
  }

  get text() {
    return this.module.root()!.code()
  }

  /** Check that the tree is sound, and that nothing here has another text than the tree. */
  expectSound() {
    expect(repairOwnership(this.module)).toBe(0)
    expect(this.source.text).toBe(this.text)
    expect(this.editorText).toBe(this.text)
  }

  savedIds() {
    const spans = printWithSpans(this.module.root()!).info
    return [...spanMapToIdMap(spans).entries()].map(([, id]) => id)
  }
}

const method = (lines: string) => `main =\n    a = 1\n    ${lines}\n    a\n`

function lineExpression(module: MutableModule, name: string) {
  const root = module.root()
  assert(root instanceof BodyBlock)
  const main = [...root.statements()][0]
  assert(main instanceof FunctionDef && main.body instanceof BodyBlock)
  for (const line of main.body.statements())
    if (line instanceof Assignment && line.pattern.code() === name) return line.expression
  throw new Error(`no line ${name}`)
}

/** Move the expression of the line `from` to the line `to`, leaving `_`. */
function moveCall(client: Client, to: string, from = 'x') {
  client.edit((edit) => moveExpression(edit, from, to))
}

function moveExpression(edit: MutableModule, from: string, to: string) {
  const call = (lineExpression(edit, from) as unknown as MutableAst).take()
  ;(lineExpression(edit, to) as unknown as MutableAst).replace(call)
}

/** Change the argument of the call in the line `name`; the call is the node it was. */
function changeArgument(client: Client, name: string, code: string) {
  client.edit((edit) => {
    const call = lineExpression(edit, name)
    assert(call instanceof App)
    ;(call.argument as unknown as MutableAst).replace(parseExpression(code, edit)! as any)
  })
}

/** Two clients exchange what they have; `firstToGet` gets, and repairs, before the other does. */
function exchange(a: Client, b: Client, firstToGet: 'a' | 'b' = 'a') {
  const [first, second] = firstToGet === 'a' ? [a, b] : [b, a]
  first.receive(second)
  second.receive(first)
  a.expectSound()
  b.expectSound()
  expect(a.text).toBe(b.text)
}

/** Make both edits of `before` at once, exchange them, and return what each client then has. */
function editAtOnce(before: string, first: string, second: string, higher: 'first' | 'second') {
  const base = Client.withText(method(before))
  const a = base.fork(higher === 'first' ? 20 : 10)
  const b = base.fork(higher === 'second' ? 20 : 10)
  a.edit((edit) => edit.syncToCode(method(first)))
  b.edit((edit) => edit.syncToCode(method(second)))
  const sentByA = a.fork(30)
  a.receive(b)
  b.receive(sentByA)
  return { a, b }
}

describe('A tree that two edits left with a node named by one parent and held by another', () => {
  test.each([
    { before: 'x = foo (bar 1)', first: 'b = bar 1\n    x = foo b', second: 'x = foo (bar 2)' },
    { before: 'x = foo 1', first: 'x = foo 1 2', second: 'x = foo 3' },
    { before: 'foo 1', first: '(foo 1)', second: 'foo 1\n    z = 3' },
    { before: 'c 1\n    foo', first: 'c 1 foo', second: 'c 1\n    (foo)' },
  ])('$before, to $first and $second', ({ before, first, second }) => {
    for (const higher of ['first', 'second'] as const) {
      const { a, b } = editAtOnce(before, first, second, higher)
      a.expectSound()
      b.expectSound()
      expect(a.text).toBe(b.text)
      // The two repairs are the same: exchanged, they change nothing.
      const text = a.text
      a.receive(b)
      b.receive(a)
      a.expectSound()
      b.expectSound()
      expect([a.text, b.text]).toEqual([text, text])
      // And the module can be edited again.
      a.edit((edit) => edit.syncToCode(method('done')))
      b.receive(a)
      expect(b.text).toBe(method('done'))
      b.expectSound()
    }
  })

  test('a node held in two places is in the text of both, under different ids', () => {
    const base = Client.withText(method('x = foo 1\n    y = bar\n    z = baz'))
    const a = base.fork(10)
    const b = base.fork(20)
    // Each moves the call to another line: both lines hold it, and it names one of them.
    moveCall(a, 'y')
    moveCall(b, 'z')
    const sentByA = a.fork(30)
    a.receive(b)
    b.receive(sentByA)
    for (const client of [a, b]) {
      client.expectSound()
      expect(client.text).toBe(method('x = _\n    y = foo 1\n    z = foo 1'))
      const ids = client.savedIds()
      expect(new Set(ids).size).toBe(ids.length)
    }
    expect(a.savedIds()).toEqual(b.savedIds())
  })
})

describe('A copy that a repair made', () => {
  /** Both clients move the call of `from`, `a` to `y` and `b` to `z`: `y` gets the copy. */
  function moveAtOnce(a: Client, b: Client, from: 'x' | 'z') {
    moveCall(a, 'y', from)
    if (from === 'x') moveCall(b, 'z')
    else
      b.edit((edit) => {
        moveExpression(edit, 'z', 'x')
        moveExpression(edit, 'x', 'z')
      })
  }

  test.each(['a', 'b'] as const)(
    'is not written over when the same collision comes again, repaired by %s first',
    (firstToGet) => {
      const base = Client.withText(method('x = foo 1\n    y = bar\n    z = baz\n    w = zoo'))
      const a = base.fork(10)
      const b = base.fork(20)
      moveAtOnce(a, b, 'x')
      exchange(a, b, firstToGet)
      expect(a.text).toBe(method('x = _\n    y = foo 1\n    z = foo 1\n    w = zoo'))
      const copied = lineExpression(a.module, 'y').id
      // The copy is moved, and changed there.
      moveCall(b, 'w', 'y')
      changeArgument(b, 'w', '9')
      expect(lineExpression(b.module, 'w').id).toBe(copied)
      exchange(a, b, firstToGet)
      moveAtOnce(a, b, 'z')
      exchange(a, b, firstToGet)
      expect(a.text).toBe(method('x = _\n    y = foo 1\n    z = foo 1\n    w = foo 9'))
      for (const client of [a, b]) {
        const ids = client.savedIds()
        expect(new Set(ids).size).toBe(ids.length)
      }
    },
  )

  test.each(['a', 'b'] as const)('can be edited, and %s hears of it first', (firstToGet) => {
    const base = Client.withText(method('x = foo 1\n    y = bar\n    z = baz'))
    const a = base.fork(10)
    const b = base.fork(20)
    moveAtOnce(a, b, 'x')
    exchange(a, b, firstToGet)
    changeArgument(a, 'y', '7')
    changeArgument(b, 'z', '8')
    exchange(a, b, firstToGet)
    expect(a.text).toBe(method('x = _\n    y = foo 7\n    z = foo 8'))
  })

  test('two clients that made it at once have one, edited before they knew of each other or not', () => {
    const base = Client.withText(method('x = foo 1\n    y = bar\n    z = baz'))
    const a = base.fork(10)
    const b = base.fork(20)
    moveAtOnce(a, b, 'x')
    const sentByA = a.fork(30)
    a.receive(b)
    b.receive(sentByA)
    changeArgument(a, 'y', '7')
    exchange(a, b)
    // Of the two copies Yjs keeps one, and what was done in the other goes with it.
    expect([
      method('x = _\n    y = foo 7\n    z = foo 1'),
      method('x = _\n    y = foo 1\n    z = foo 1'),
    ]).toContain(a.text)
    changeArgument(b, 'y', '8')
    exchange(a, b)
    expect(a.text).toBe(method('x = _\n    y = foo 8\n    z = foo 1'))
  })
})

test('A repair is made under a client id that is new to the document, and below that of any edit', () => {
  const { a, b } = editAtOnce('x = foo 1', 'x = foo 1 2', 'x = foo 3', 'first')
  const low = (client: Client) =>
    [...client.doc.store.clients.keys()].filter((id) => id < LOWEST_EDIT_CLIENT_ID)
  // Each made the same repair under an id of its own.
  expect([low(a).length, low(b).length]).toEqual([1, 1])
  expect(low(a)).not.toEqual(low(b))

  const doc = new Y.Doc()
  const taken = LOWEST_EDIT_CLIENT_ID / 2
  doc.clientID = taken
  doc.getMap('other').set('a', 1)
  const module = new MutableModule(doc)
  // The generator gives the id that is taken, and then another.
  vi.mocked(random.uint32).mockReturnValueOnce(taken).mockReturnValueOnce(7)
  let used = 0
  module.transactYielding(() => {
    used = doc.clientID
    doc.getMap('other').set('b', 1)
  }, 'treeRepair')
  expect(used).toBe(7)
})

test('Whatever an edit is made by, its client id is above those of repairs', () => {
  const client = Client.withText(method('x = 1'))
  const { doc, module, undoManager } = client
  const line = lineExpression(module, 'x') as unknown as MutableAst
  const edits: [string, () => void][] = [
    ['an edit of the text', () => module.syncToCode(method('x = 2'))],
    ['a transaction', () => module.transact(() => line.setWidgetMetadata('a', 1))],
    ['the state of a widget', () => line.setWidgetMetadata('b', 1)],
    ['the state of a node', () => line.mutableNodeMetadata().set('position', { x: 1, y: 2 })],
    ['undo', () => undoManager.undo()],
    ['redo', () => undoManager.redo()],
  ]
  for (const [what, edit] of edits) {
    undoManager.stopCapturing()
    // Yjs may give the document any id at any time, here twice one that is too low.
    vi.mocked(random.uint32).mockReturnValueOnce(6)
    doc.clientID = 5
    const before = Y.encodeStateVector(doc)
    if (what === 'undo') doc.transact(() => line.setWidgetMetadata('c', 1), 'local:userAction')
    if (what === 'undo') doc.clientID = 5
    edit()
    expect(Y.encodeStateVector(doc), what).not.toEqual(before)
    expect(doc.clientID, what).toBeGreaterThanOrEqual(LOWEST_EDIT_CLIENT_ID)
    expect(
      [...doc.store.clients.keys()].filter((id) => id < LOWEST_EDIT_CLIENT_ID),
      what,
    ).toEqual([])
  }
})

test('A repair is not a step of the undo stack, and undoing the edit leaves a sound tree', () => {
  const { a } = editAtOnce(
    'x = foo (bar 1)',
    'b = bar 1\n    x = foo b',
    'x = foo (bar 2)',
    'second',
  )
  expect(console.warn).toHaveBeenCalled()
  expect(a.undoManager.undoStack).toHaveLength(1)
  a.undoManager.undo()
  a.expectSound()
  a.undoManager.redo()
  a.expectSound()
})

test('A repair gives way to an edit made at the same time', () => {
  const base = Client.withText(method('x = foo 1\n    y = bar\n    z = baz'))
  const a = base.fork(10)
  const b = base.fork(20)
  moveCall(a, 'y')
  moveCall(b, 'z')
  // One client has seen the first move only, and changes the line it was made to; another has seen
  // both, and repairs the tree by writing a copy to that line.
  const third = base.fork(1)
  third.receive(a)
  const repairing = base.fork(30)
  repairing.receive(a, b)
  expect(repairing.text).toBe(method('x = _\n    y = foo 1\n    z = foo 1'))
  third.edit((edit) => {
    const y = lineExpression(third.module, 'y') as unknown as MutableAst
    edit.getVersion(y).syncToCode('7')
  })
  third.receive(b, repairing)
  repairing.receive(third)
  for (const client of [third, repairing]) {
    client.expectSound()
    expect(client.text).toBe(method('x = _\n    y = 7\n    z = foo 1'))
  }
})

describe('Undo', () => {
  test.each(['first', 'second'] as const)(
    'by each side after both changed one line, %s wins: no field is left without a value',
    (higher) => {
      const { a, b } = editAtOnce('x = foo 1', 'x = foo 1 2', 'x = foo 3', higher)
      for (const client of [a, b]) {
        client.undoManager.undo()
        client.expectSound()
        client.undoManager.redo()
        client.expectSound()
        client.undoManager.undo()
        client.expectSound()
      }
      a.receive(b)
      b.receive(a)
      a.receive(b)
      a.expectSound()
      b.expectSound()
      expect(a.text).toBe(b.text)
      expect(a.text).toBe(method('x = foo 1'))
    },
  )

  test('by the client whose list of lines was kept puts back the list from before its edit', () => {
    const { a } = editAtOnce('x = 1', 'top = 0\n    x = 1', 'x = 1\n    bottom = 2', 'first')
    expect(a.text).toBe(method('top = 0\n    x = 1'))
    a.undoManager.undo()
    a.expectSound()
    expect(a.text).toBe(method('x = 1'))
    a.undoManager.redo()
    a.expectSound()
    expect(a.text).toBe(method('top = 0\n    x = 1'))
  })

  test('of several steps takes them back one by one, past a value that another client lost', () => {
    const base = Client.withText(method('x = 1'))
    const a = base.fork(20)
    const b = base.fork(10)
    a.edit((edit) => edit.syncToCode(method('x = 1\n    y = 2')))
    b.edit((edit) => edit.syncToCode(method('x = 1\n    z = 3')))
    a.receive(b)
    a.edit((edit) => edit.syncToCode(method('x = 1\n    y = 2\n    w = 4')))
    const texts = [a.text]
    for (let step = 0; step < 2; step++) {
      a.undoManager.undo()
      a.expectSound()
      texts.push(a.text)
    }
    expect(texts).toEqual([
      method('x = 1\n    y = 2\n    w = 4'),
      method('x = 1\n    y = 2'),
      method('x = 1'),
    ])
    a.undoManager.redo()
    a.undoManager.redo()
    a.expectSound()
    expect(a.text).toBe(texts[0])
  })

  test('takes back one step, also where another client changed the same field at once', () => {
    const a = Client.withText(method('x = 1')).fork(20)
    a.edit((edit) => edit.syncToCode(method('x = 777')))
    const b = a.fork(10)
    a.edit((edit) => edit.syncToCode(method('x = 777\n    w = 4')))
    b.edit((edit) => edit.syncToCode(method('x = 777\n    z = 3')))
    a.receive(b)
    expect(a.text).toBe(method('x = 777\n    w = 4'))
    a.undoManager.undo()
    a.expectSound()
    expect(a.text).toBe(method('x = 777'))
    expect(a.undoManager.undoStack).toHaveLength(1)
    a.undoManager.redo()
    expect(a.text).toBe(method('x = 777\n    w = 4'))
    expect(a.undoManager.undoStack).toHaveLength(2)
  })

  test('of a deletion takes back one step, also where another client changed the lines at once', () => {
    const a = Client.withText(method('x = 1\n    y = 2')).fork(20)
    a.edit((edit) => edit.syncToCode(method('x = 777\n    y = 2')))
    const b = a.fork(10)
    a.edit((edit) => edit.syncToCode(method('x = 777')))
    b.edit((edit) => edit.syncToCode(method('x = 777\n    y = 2\n    z = 3')))
    a.receive(b)
    expect(a.text).toBe(method('x = 777'))
    a.undoManager.undo()
    a.expectSound()
    expect(a.text).toBe(method('x = 777\n    y = 2'))
    expect(a.undoManager.undoStack).toHaveLength(1)
  })

  test('does not take away what another client changed later', () => {
    const a = Client.withText(method('x = 1')).fork(20)
    a.edit((edit) => edit.syncToCode(method('x = 2')))
    const b = a.fork(10)
    b.edit((edit) => edit.syncToCode(method('x = 3')))
    a.receive(b)
    a.undoManager.undo()
    a.expectSound()
    expect(a.text).toBe(method('x = 3'))
  })

  test('takes the nodes of the undone edit out of the tree, though the module has them', () => {
    const a = Client.withText(method('x = 1')).fork(10)
    a.edit((edit) => edit.syncToCode(method('x = 1\n    y = foo (bar 2)')))
    const nodes: AstId[] = []
    visitRecursive(lineExpression(a.module, 'y'), (ast) => !!nodes.push(ast.id))
    const kept = lineExpression(a.module, 'x').id
    const areInTree = () => nodes.map((id) => a.module.isInTree(id))
    expect(nodes.length).toBeGreaterThan(3)
    expect(areInTree()).toEqual(nodes.map(() => true))
    a.undoManager.undo()
    expect(nodes.every((id) => a.module.has(id))).toBe(true)
    expect(areInTree()).toEqual(nodes.map(() => false))
    expect(a.module.isInTree(kept)).toBe(true)
    a.undoManager.redo()
    expect(areInTree()).toEqual(nodes.map(() => true))
    expect(a.module.isInTree('ast:App#1' as AstId)).toBe(false)
  })

  test('of a line leaves its nodes to the client that has used them since', () => {
    const base = Client.withText(method('x = 2'))
    const a = base.fork(10)
    a.edit((edit) => edit.syncToCode(method('x = 2\n    y = foo 1')))
    const b = a.fork(20)
    a.undoManager.undo()
    expect(a.text).toBe(method('x = 2'))
    b.edit((edit) => edit.syncToCode(method('x = 2\n    y = foo 1\n    z = 3')))
    const sentByA = a.fork(30)
    a.receive(b)
    b.receive(sentByA)
    for (const client of [a, b]) {
      client.expectSound()
      expect(client.text).toBe(method('x = 2\n    y = foo 1\n    z = 3'))
    }
  })
})

test('A module with a node missing is left as it is: nothing is written in its place', () => {
  const doc = new Y.Doc()
  const module = new MutableModule(doc)
  module.syncToCode(method('x = 1'))
  module.delete(module.root()!.id)
  const before = Y.encodeStateAsUpdateV2(doc)
  expect(repairOwnership(module)).toBe(0)
  expect(Y.encodeStateAsUpdateV2(doc)).toEqual(before)
  expect(() => module.root()!.code()).toThrow()
})

test('An edit made while another was waiting to be applied leaves a sound tree', () => {
  // An edit whose changes are found asynchronously is made on a fork taken before it waits.
  const client = Client.withText(method('x = foo (bar 1)'))
  const waiting = client.module.edit()
  client.edit((edit) => edit.syncToCode(method('b = bar 1\n    x = foo b')))
  waiting.syncToCode(method('x = foo (bar 2)'))
  client.module.applyEdit(waiting)
  client.expectSound()
})

// === Random edits ===

/** A generator of numbers from a fixed seed (mulberry32), so that a failure can be repeated. */
function randomNumbers(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % below
  }
}

const LINES = [
  'foo 1',
  'x = foo 1',
  'y = foo (bar 2)',
  'foo',
  'rate * 3',
  'xs.map i->\n        d = i\n        foo 1',
  'r = xs.map i->\n        bar 2\n        d',
  '## doc\n    foo 1',
  'data.sort 1',
  'if a then\n        foo 1',
]
const WORDS = ['7', 'zoo', '(bar 9)', 'foo 5', 'a b', 'x']

/** A random change of a method's text: of a word, or of its lines. */
function changedText(code: string, random: (below: number) => number): string {
  const pick = <T>(items: readonly T[]) => items[random(items.length)]!
  const lines = code.slice('main =\n'.length).split('\n').slice(0, -1)
  if (lines.length === 0) return code
  const at = random(lines.length)
  switch (random(8)) {
    case 0:
      lines.splice(at, 0, `    ${pick(LINES)}`)
      break
    case 1:
      if (lines.length > 1) lines.splice(at, 1)
      break
    case 2:
      lines.splice(at, 0, `    ${pick(['', 'r = '])}xs.map i->`)
      for (let i = at + 1; i < lines.length; i++) lines[i] = `    ${lines[i]}`
      break
    case 3:
      lines[at] = lines[at]!.replace(/\S.*$/, (line) => `(${line})`)
      break
    case 4:
      lines[at] += pick([' 5', ' + 1', '.abs'])
      break
    default: {
      const words = [...lines[at]!.matchAll(/\w+/g)]
      if (words.length === 0) break
      const { 0: word, index } = pick(words)
      lines[at] = lines[at]!.slice(0, index) + pick(WORDS) + lines[at]!.slice(index + word.length)
    }
  }
  return `main =\n${lines.join('\n')}\n`
}

/** A random edit of a client's module: of its text, or an expression moved in its tree. */
function editRandomly(client: Client, random: (below: number) => number) {
  if (random(4) > 0) {
    const code = changedText(client.text, random)
    // What the parser does not print as it was is no edit that a client can have made.
    if (parseModule(code).code() === code) client.edit((edit) => edit.syncToCode(code))
    return
  }
  const expressions: Ast[] = []
  visitRecursive(client.module.root()!, (ast) => {
    if (ast.isExpression() && ast.parentId && !(ast instanceof BodyBlock)) expressions.push(ast)
    return true
  })
  const isWithin = (inner: Ast | undefined, outer: Ast) => {
    for (let ast = inner; ast != null; ast = ast.parent()) if (ast.id === outer.id) return true
    return false
  }
  if (expressions.length < 2) return
  const moved = expressions[random(expressions.length)]!
  const target = expressions[random(expressions.length)]!
  if (isWithin(moved, target) || isWithin(target, moved)) return
  client.edit((edit) => {
    const taken = edit.getVersion(moved as unknown as MutableAst).take()
    edit.getVersion(target as unknown as MutableAst).replace(taken)
  })
}

test.each([1, 2, 3])(
  'Clients that edit and undo at random at once all get the same tree, which can be printed, seed %i',
  { timeout: 30_000 },
  (seed) => {
    const random = randomNumbers(seed)
    const repairs = vi.mocked(console.warn).mock.calls
    for (let n = 0; n < 15; n++) {
      const lines = Array.from({ length: 1 + random(4) }, () => LINES[random(LINES.length)]!)
      const base = Client.withText(`main =\n${lines.map((line) => `    ${line}\n`).join('')}`)
      const clients = [base.fork(10), base.fork(20), base.fork(15)]
      for (let round = 0; round < 4; round++) {
        for (const client of clients)
          for (let steps = random(3); steps > 0; steps--) {
            const step = random(10)
            if (step < 3) client.undoManager.undo()
            else if (step < 4) client.undoManager.redo()
            else editRandomly(client, random)
            client.expectSound()
          }
        // Each gets the edits of the others in another order. Two may repair what they have before
        // the third edit arrives, and in different ways: they agree once they have the repairs too.
        const exchange = () => {
          const sent = clients.map((client, i) => client.fork(30 + i))
          clients.forEach((client, i) => client.receive(...sent.slice(i + 1), ...sent.slice(0, i)))
          for (const client of clients) client.expectSound()
        }
        exchange()
        exchange()
        exchange()
        const { text } = clients[0]!
        expect(clients.map((client) => client.text)).toEqual([text, text, text])
        // No repair is answered by another for ever.
        const repaired = repairs.length
        exchange()
        expect(clients.map((client) => client.text)).toEqual([text, text, text])
        expect(repairs.length).toBe(repaired)
      }
    }
    // The edits do collide: without the repair these trees could not be printed.
    expect(repairs.length).toBeGreaterThan(5)
  },
)
