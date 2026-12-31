/** @file The rules of a module's carry-over across a ydoc session replacement (#604). */
import { Ast } from '@/util/ast'
import { describe, expect, test } from 'vitest'
import { answerChanges, applyNumberedChange } from 'ydoc-shared/changesSeen'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import {
  applySavedAsts,
  type CarryOverTarget,
  decideCarryOver,
  OwnTexts,
  planCarryOver,
  rebaseTextChange,
  recordOwnTexts,
  saveAsts,
  type SavedAst,
} from '../carryOver'

const hash = (text: string) => `#${text}`
const id = (name: string) => name as ExternalId

describe('deciding what to do with a snapshot', () => {
  const baseline = 'main =\n    x = 1\n'
  const middle = 'main =\n    x = 12\n'
  const current = 'main =\n    x = 123\n'
  const snapshot = { text: current, ownTexts: new Set([baseline, middle, current].map(hash)) }

  test.each([
    ['the snapshot’s own text', current, 'unchanged'],
    ['the text of the last update from the server', baseline, 'restore'],
    ['a text the client had after it, before its last edits', middle, 'restore'],
    ['a text the client never had', 'main =\n    y = 2\n', 'conflict'],
  ] as const)('a new session that loads %s: %s', (_, loaded, decision) => {
    expect(decideCarryOver(snapshot, loaded, hash)).toBe(decision)
  })

  test('with no texts recorded, only the snapshot’s own text is safe', () => {
    const bare = { text: current, ownTexts: new Set<string>() }
    expect(decideCarryOver(bare, current, hash)).toBe('unchanged')
    expect(decideCarryOver(bare, baseline, hash)).toBe('conflict')
  })
})

describe('planning the metadata merge', () => {
  const position = (x: number) => ({ position: { x, y: 0 } })
  const saved = (
    externalId: string,
    span: string,
    metadata: SavedAst['metadata'],
    type = 'Ident',
  ): SavedAst => ({ span, type, index: 0, externalId: id(externalId), metadata })
  const target = (
    externalId: string,
    span: string,
    metadata: SavedAst['metadata'],
    type = 'Ident',
  ): CarryOverTarget<string> => ({
    node: `node-${externalId}`,
    span,
    type,
    index: 0,
    externalId: id(externalId),
    metadata,
  })

  test('a node found by id gets the saved metadata when it differs', () => {
    expect(
      planCarryOver([saved('a', '0:1', position(5))], [target('a', '9:1', position(1))], false),
    ).toEqual([{ node: 'node-a', metadata: position(5) }])
  })

  test('contacts and an earlier home are carried over, also when nothing else differs', () => {
    const contacts = [{ id: id('p'), gap: null }]
    const home = {
      position: { x: 5, y: 0, home: true as const, contacts, earlier: { x: 5, y: 9 } },
    }
    expect(
      planCarryOver([saved('a', '0:1', home)], [target('a', '0:1', position(5))], false),
    ).toEqual([{ node: 'node-a', metadata: home }])
    expect(planCarryOver([saved('a', '0:1', home)], [target('a', '0:1', home)], false)).toEqual([])
  })

  test('a node whose metadata is the saved one is left alone', () => {
    expect(
      planCarryOver([saved('a', '0:1', position(5))], [target('a', '0:1', position(5))], true),
    ).toEqual([])
  })

  test('a key set to undefined is the same as a missing one', () => {
    expect(
      planCarryOver(
        [saved('a', '0:1', { ...position(5), colorOverride: undefined })],
        [target('a', '0:1', position(5))],
        true,
      ),
    ).toEqual([])
  })

  test('when the text is the snapshot’s, a node not found by id is found by its place and gets its id back', () => {
    expect(
      planCarryOver([saved('old', '4:3', position(5))], [target('new', '4:3', position(1))], true),
    ).toEqual([{ node: 'node-new', externalId: id('old'), metadata: position(5) }])
  })

  test('a node gets its id back even when its metadata is already the saved one', () => {
    expect(
      planCarryOver([saved('old', '4:3', position(5))], [target('new', '4:3', position(5))], true),
    ).toEqual([{ node: 'node-new', externalId: id('old') }])
  })

  test('the place must hold an AST of the same type', () => {
    expect(
      planCarryOver(
        [saved('old', '4:3', position(5), 'App')],
        [target('new', '4:3', position(1), 'Ident')],
        true,
      ),
    ).toEqual([])
  })

  test('an id another node of the module has is not given twice', () => {
    expect(
      planCarryOver(
        [saved('taken', '4:3', position(5))],
        [target('new', '4:3', position(1)), target('taken', '20:3', position(2))],
        true,
      ),
    ).toEqual([{ node: 'node-taken', metadata: position(5) }])
  })

  test('when the text differs, a node not found by id is not matched by its place', () => {
    expect(
      planCarryOver([saved('old', '4:3', position(5))], [target('new', '4:3', position(1))], false),
    ).toEqual([])
  })
})

describe('putting saved ASTs back into a module', () => {
  const code = 'main =\n    x = 1\n    y = x + 1\n'

  function parsed(text: string) {
    const edit = Ast.MutableModule.Transient()
    const root = Ast.parseModule(text, edit)
    edit.setRoot(root)
    return root
  }

  function nodesOf(root: Ast.Ast) {
    const main = [...(root as Ast.BodyBlock).statements()][0] as Ast.FunctionDef
    return [...(main.body as Ast.BodyBlock).statements()].map(
      (statement) => (statement as Ast.MutableAssignment).expression,
    )
  }

  test('the same text parsed afresh gets the old ids and positions back', () => {
    const before = parsed(code)
    nodesOf(before).forEach((node, i) =>
      node.setNodeMetadata({ position: { x: 10 * i, y: 20 * i } }),
    )
    const saved = saveAsts(before)
    expect(saved).toHaveLength(2)

    const after = parsed(code)
    expect(nodesOf(after).map((node) => node.externalId)).not.toEqual(
      nodesOf(before).map((node) => node.externalId),
    )
    expect(applySavedAsts(after, saved, true)).toBe(2)
    expect(nodesOf(after).map((node) => node.externalId)).toEqual(
      nodesOf(before).map((node) => node.externalId),
    )
    expect(nodesOf(after).map((node) => node.nodeMetadata.get('position'))).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 20 },
    ])
  })

  test('an open node (its arguments in rows) is carried over', () => {
    const before = parsed(code)
    const [node] = nodesOf(before)
    node!.setNodeMetadata({ position: { x: 1, y: 2 }, argumentRows: true })
    const after = parsed(code)
    expect(applySavedAsts(after, saveAsts(before), true)).toBe(1)
    expect(nodesOf(after)[0]!.nodeMetadata.get('argumentRows')).toBe(true)
  })

  test.each([true, false])('a nested call opened (%s) is carried over', (open) => {
    const nested = `main =
    a = foo (bar 1)
`
    const call = (root: Ast.MutableAst) => {
      let found: Ast.MutableAst | undefined
      Ast.visitRecursive(root, (ast) => {
        if (ast.code() === 'bar 1') found = ast as Ast.MutableAst
      })
      return found!
    }
    const before = parsed(nested)
    call(before).setWidgetMetadata('ArgumentRows', { open })
    // The file still has the state before.
    const after = parsed(nested)
    call(after).setWidgetMetadata('ArgumentRows', { open: !open })
    call(after).setWidgetMetadata('Other', { kept: 1 })
    expect(applySavedAsts(after, saveAsts(before), true)).toBe(1)
    expect(call(after).widgetMetadata('ArgumentRows')).toEqual({ open })
    expect(call(after).widgetMetadata('Other')).toEqual({ kept: 1 })
    expect(applySavedAsts(after, saveAsts(before), true)).toBe(0)
  })

  test('a nested call whose first opening was undone is closed again', () => {
    const nested = `main =
    a = foo (bar 1)
`
    const before = parsed(nested)
    nodesOf(before)[0]!.setNodeMetadata({ position: { x: 1, y: 2 } })
    // The opening had reached the file; the undo, which removes the key, had not.
    const after = parsed(nested)
    nodesOf(after)[0]!.setNodeMetadata({ position: { x: 1, y: 2 } })
    const calls: Ast.MutableAst[] = []
    Ast.visitRecursive(after, (ast) => {
      if (ast.code() === 'bar 1') calls.push(ast as Ast.MutableAst)
    })
    const call = calls.at(-1)!
    call.setWidgetMetadata('ArgumentRows', { open: true })
    expect(applySavedAsts(after, saveAsts(before), true)).toBe(1)
    expect(call.widgetMetadata('ArgumentRows')).toBeUndefined()
    // With another text there is no telling which call it was.
    call.setWidgetMetadata('ArgumentRows', { open: true })
    applySavedAsts(after, saveAsts(before), false)
    expect(call.widgetMetadata('ArgumentRows')).toEqual({ open: true })
  })

  test('a module whose text differs gets metadata only for the ids it still has', () => {
    const before = parsed(code)
    nodesOf(before).forEach((node) => node.setNodeMetadata({ position: { x: 7, y: 7 } }))
    const saved = saveAsts(before)
    const after = parsed('main =\n    x = 1\n')
    const [keptNode] = nodesOf(after)
    keptNode!.setExternalId(nodesOf(before)[0]!.externalId)
    expect(applySavedAsts(after, saved, false)).toBe(1)
    expect(keptNode!.nodeMetadata.get('position')).toEqual({ x: 7, y: 7 })
  })
})

describe('rebasing my change onto text changed since', () => {
  const base = 'a\nb\nc\nd\n'

  test.each([
    ['nothing changed since', 'a\nB\nc\nd\n', base, 'a\nB\nc\nd\n'],
    ['the text is already mine', 'a\nB\nc\nd\n', 'a\nB\nc\nd\n', 'a\nB\nc\nd\n'],
    ['I changed nothing', base, 'a\nb\nc\nD\n', 'a\nb\nc\nD\n'],
    ['the changes are apart', 'a\nB\nc\nd\n', 'a\nb\nc\nD\n', 'a\nB\nc\nD\n'],
    ['a line was added since', 'A\nb\nc\nd\n', 'a\nb\nc\nd\ne\n', 'A\nb\nc\nd\ne\n'],
  ])('when %s, both changes are kept', (_, mine, theirs, merged) => {
    expect(rebaseTextChange(base, mine, theirs)).toBe(merged)
  })

  test.each([
    ['the same place changed differently', 'a\nB\nc\nd\n', 'a\nbee\nc\nd\n'],
    ['text was added right next to my change', 'a\nB\nc\nd\n', 'a\nbX\nc\nd\n'],
  ])('when %s, nothing is merged', (_, mine, theirs) => {
    expect(rebaseTextChange(base, mine, theirs)).toBeUndefined()
  })
})

describe('recording the texts a module went through', () => {
  test('a text from the server starts the record again', () => {
    const record = new OwnTexts(10, hash)
    record.record('v1', true)
    record.record('v2', false)
    record.record('v3', false)
    expect([...record.snapshot()]).toEqual(['#v1', '#v2', '#v3'])
    record.record('s1', true)
    record.record('v4', false)
    expect([...record.snapshot()]).toEqual(['#s1', '#v4'])
  })

  test('past the limit the oldest texts are forgotten', () => {
    const record = new OwnTexts(3, hash)
    record.record('s', true)
    for (const text of ['v1', 'v2', 'v3', 'v4']) record.record(text, false)
    expect([...record.snapshot()]).toEqual(['#v2', '#v3', '#v4'])
  })

  test('a text the module comes back to counts as recent', () => {
    const record = new OwnTexts(3, hash)
    record.record('s', true)
    record.record('v1', false)
    record.record('s', false)
    record.record('v2', false)
    expect([...record.snapshot()]).toEqual(['#v1', '#s', '#v2'])
  })

  test('what another GUI says of the changes it has is no news of the text', () => {
    const doc = new Y.Doc()
    const text = doc.getText('code')
    const server = {}
    const record = new OwnTexts(10, hash)
    recordOwnTexts(
      doc,
      () => text.toString(),
      record,
      (origin) => origin === server,
    )
    doc.transact(() => text.insert(0, 'local'), 'local:userAction')
    const another = new Y.Doc()
    answerChanges(another)
    another.on('update', (update: Uint8Array) => Y.applyUpdate(doc, update, server))
    applyNumberedChange(another, Y.encodeStateAsUpdate(new Y.Doc()), 'file')
    expect([...record.snapshot()]).toEqual(['#', '#local'])

    doc.transact(() => text.insert(0, 'server '), server)
    expect([...record.snapshot()]).toEqual(['#server local'])
  })

  test('a doc’s transactions are recorded with their origin', () => {
    const doc = new Y.Doc()
    const text = doc.getText('code')
    const server = {}
    const record = new OwnTexts(10, hash)
    const stop = recordOwnTexts(
      doc,
      () => text.toString(),
      record,
      (origin) => origin === server,
    )
    expect([...record.snapshot()]).toEqual(['#'])

    doc.transact(() => text.insert(0, 'local'), 'local:userAction')
    expect([...record.snapshot()]).toEqual(['#', '#local'])

    doc.transact(() => text.insert(0, 'server '), server)
    expect([...record.snapshot()]).toEqual(['#server local'])

    doc.transact(() => text.insert(text.length, '!'))
    stop()
    doc.transact(() => text.insert(text.length, '?'))
    expect([...record.snapshot()]).toEqual([])
  })
})
