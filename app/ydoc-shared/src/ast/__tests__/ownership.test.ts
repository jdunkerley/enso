/** @file Two clients edit one module at once: every client gets the same tree, and it can be printed. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { assert } from '../../util/assert'
import { applyTextEdits } from '../../util/data/text'
import type { Origin } from '../../yjsModel'
import { spanMapToIdMap } from '../idMap'
import { MutableModule } from '../mutableModule'
import { repairOwnership } from '../ownership'
import { parseModule } from '../parse'
import { printWithSpans } from '../print'
import { SourceDocument } from '../sourceDocument'
import {
  Assignment,
  BodyBlock,
  FunctionDef,
  visitRecursive,
  type Ast,
  type MutableAst,
} from '../tree'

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
    this.undoManager = new Y.UndoManager([doc.getMap('nodes')], {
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
    doc.clientID = clientId * 1000
    return new Client(doc)
  }

  /** Edit as the GUI does: on a fork of the module, merged back as one update. */
  edit(change: (edit: MutableModule) => void, origin: Origin = 'local:userAction') {
    const edit = this.module.edit()
    // Each edit has a client id of its own, as in the GUI, but not a random one.
    this.edits += 1
    ;(edit as unknown as { ydoc: Y.Doc }).ydoc.clientID = this.doc.clientID + this.edits
    change(edit)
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
    const lineExpression = (module: MutableModule, name: string) => {
      const root = module.root()
      assert(root instanceof BodyBlock)
      const main = [...root.statements()][0]
      assert(main instanceof FunctionDef && main.body instanceof BodyBlock)
      for (const line of main.body.statements())
        if (line instanceof Assignment && line.pattern.code() === name) return line.expression
      throw new Error(`no line ${name}`)
    }
    const a = base.fork(10)
    const b = base.fork(20)
    // Each moves the call to another line: both lines hold it, and it names one of them.
    const move = (client: Client, to: string) =>
      client.edit((edit) => {
        const call = edit.getVersion(lineExpression(client.module, 'x') as unknown as MutableAst)
        const target = lineExpression(client.module, to) as unknown as MutableAst
        edit.getVersion(target).replace(call.take())
      })
    move(a, 'y')
    move(b, 'z')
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

test('Undoing a line that the other client moved takes the line, or its expression, out of the tree', () => {
  const base = Client.withText(method('x = 2'))
  const a = base.fork(10)
  a.edit((edit) => edit.syncToCode(method('x = 2\n    y = foo 1')))
  const b = a.fork(20)
  // The undo deletes the nodes of the line; meanwhile the other client has used them elsewhere.
  a.undoManager.undo()
  b.edit((edit) => edit.syncToCode(method('y = foo 1\n    x = (foo 1)')))
  b.edit((edit) => edit.syncToCode(method('y = foo 1\n    x = bar 3')))
  const sentByA = a.fork(30)
  a.receive(b)
  b.receive(sentByA)
  a.expectSound()
  b.expectSound()
  expect(a.text).toBe(b.text)
  expect(a.text).toContain('bar 3')
  expect(a.text).not.toContain('foo 1')
})

test('A module whose own block was deleted is left as it is, not replaced by a placeholder', () => {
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
  'Clients that edit at random at once all get the same tree, which can be printed, seed %i',
  (seed) => {
    const random = randomNumbers(seed)
    const repairs = vi.mocked(console.warn).mock.calls
    let merges = 0
    for (let n = 0; n < 25; n++) {
      const lines = Array.from({ length: 1 + random(4) }, () => LINES[random(LINES.length)]!)
      const base = Client.withText(`main =\n${lines.map((line) => `    ${line}\n`).join('')}`)
      const clients = [base.fork(10), base.fork(20)]
      for (const client of clients)
        for (let edits = 1 + random(3); edits > 0; edits--) editRandomly(client, random)
      // The server gets the updates in another order than the clients do.
      const server = base.fork(15)
      const before = clients.map((client, i) => client.fork(30 + i))
      server.receive(...(random(2) ? before : [...before].reverse()))
      clients.forEach((client, i) => client.receive(before[1 - i]!))
      const all = [...clients, server]
      merges += 1
      for (const client of all) client.expectSound()
      const text = server.text
      expect(all.map((client) => client.text)).toEqual([text, text, text])
      // No repair is answered by another.
      const repaired = repairs.length
      for (const client of all) client.receive(...all)
      for (const client of all) client.expectSound()
      expect(all.map((client) => client.text)).toEqual([text, text, text])
      expect(repairs.length).toBe(repaired)
      // An undo takes back one client's part of a merged tree.
      clients[0]!.undoManager.undo()
      clients[0]!.expectSound()
    }
    // The edits do collide: without the repair these trees could not be printed.
    expect(repairs.length).toBeGreaterThan(merges / 4)
  },
)
