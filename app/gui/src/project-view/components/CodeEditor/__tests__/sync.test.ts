import type { ModuleStore } from '$/providers/openedProjects/module'
import { useEnsoSourceSync } from '@/components/CodeEditor/sync'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'
import { MutableModule } from 'ydoc-shared/ast'
import { SourceDocument } from 'ydoc-shared/ast/sourceDocument'
import * as Y from 'yjs'

const errorToasts = vi.hoisted(() => [] as string[])
vi.mock('@/util/toast', () => ({
  useToast: { error: () => ({ show: (message: string) => errorToasts.push(message) }) },
}))

beforeEach(() => {
  vi.useFakeTimers()
  errorToasts.length = 0
})
afterEach(() => void vi.useRealTimers())

const CODE = 'main =\n    x = 1\n    y = 2\n'

/** The editor synchronized with a module, as `module.ts` presents one. */
function setup() {
  const doc = new Y.Doc()
  const module = new MutableModule(doc)
  const source = SourceDocument.Empty()
  module.observe((update) => source.applyUpdate(module, update))
  const initial = module.edit()
  initial.setRoot(Ast.parseBlock(CODE, initial))
  module.applyEdit(initial)

  const store = {
    source,
    ast: module,
    edit: (f: (edit: Ast.MutableModule) => any, options?: { origin?: any }) => {
      const edit = module.edit()
      const result = edit.transact(() => f(edit))
      if (result.ok) module.applyEdit(edit, options?.origin)
      return result
    },
  } as unknown as ModuleStore

  const parent = document.createElement('div')
  const view = new EditorView({ parent, state: EditorState.create({ doc: '' }) })
  const sync = useEnsoSourceSync(shallowRef(store), view)
  view.setState(EditorState.create({ extensions: [sync.updateListener] }))
  // Connecting fills the editor with the module's text.
  effectScope().run(() => sync.connectModuleListener())

  /** Another client's edit, or the server's, arriving at this document. */
  function remoteEdit(change: (code: string) => string) {
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const otherModule = new MutableModule(other)
    const edit = otherModule.edit()
    edit.syncToCode(change(otherModule.root()!.code()))
    otherModule.applyEdit(edit)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)), 'remote')
  }

  /** Type `text` before the first `before` of the editor's text. */
  function type(text: string, before: string) {
    const from = view.state.doc.toString().indexOf(before)
    assert(from >= 0)
    view.dispatch({ changes: { from, insert: text } })
  }

  return { view, source, remoteEdit, type, text: () => view.state.doc.toString() }
}

test('characters typed just before an update from the server arrives are kept, once', async () => {
  const { source, remoteEdit, type, text } = setup()
  type('0', '\n    y')
  remoteEdit((code) => code.replace('y = 2', 'y = 345'))
  await vi.runAllTimersAsync()
  expect(text()).toBe('main =\n    x = 10\n    y = 345\n')
  expect(source.text).toBe(text())
  expect(errorToasts).toEqual([])

  // Typing goes on.
  type('0', '\n    y')
  await vi.runAllTimersAsync()
  expect(text()).toBe('main =\n    x = 100\n    y = 345\n')
  expect(source.text).toBe(text())
  expect(errorToasts).toEqual([])
})

test('typing and an incoming change at once, before and at the same place', async () => {
  const { source, remoteEdit, type, text } = setup()
  // Before the incoming change, which moves what was typed: and two keystrokes not yet applied.
  type('0', '\n    y')
  type('0', '\n    y')
  remoteEdit((code) => code.replace('main =\n', 'main =\n    w = 7\n'))
  await vi.runAllTimersAsync()
  expect(text()).toBe('main =\n    w = 7\n    x = 100\n    y = 2\n')
  expect(source.text).toBe(text())

  // Both on one line.
  type('5', '2\n')
  remoteEdit((code) => code.replace('y = 2', 'yy = 2'))
  await vi.runAllTimersAsync()
  expect(text()).toBe('main =\n    w = 7\n    x = 100\n    yy = 52\n')
  expect(source.text).toBe(text())
  expect(errorToasts).toEqual([])
})
