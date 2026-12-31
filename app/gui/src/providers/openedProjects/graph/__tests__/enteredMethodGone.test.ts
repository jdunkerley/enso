/**
 * @file The graph of an entered method when the method goes: by an undo of the edit that made it, or
 * as its text is deleted. Its nodes are in the module still, and must not be shown: what is done
 * with them would not be in the code.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { findModuleMethod } from '@/util/ast/abstract'
import type { MethodPointer } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { NodesUndoManager } from 'ydoc-shared/nodesUndoManager'
import { SourceRange } from 'ydoc-shared/util/data/text'
import { localUserActionOrigins } from 'ydoc-shared/yjsModel'

const MAIN = 'main =\n    x = foo 1\n    x\n'
const ENTERED = 'entered a =\n    y = a + 1\n    y\n'

/** The graph store of a module with two methods, the second made by an edit, and entered. */
async function setup() {
  const from = MAIN.indexOf('foo 1')
  const spans = { host: SourceRange.unsafeFromBounds(from, from + 'foo 1'.length) }
  const ctx = setupFrameStore(MAIN, spans, 'host', undefined, undefined, true)
  const { module, mod, store, executionContext } = ctx
  assert('doc' in module)
  // As the module store does it: by the name.
  Object.assign(module, {
    getMethodAst: ({ name }: MethodPointer) => {
      const method = findModuleMethod(module.root, name)
      return method ? Ok(method.statement) : Err(`No method with name ${name}`)
    },
  })
  const undo = new NodesUndoManager(module.doc.getMap('nodes'))
  for (const origin of localUserActionOrigins) undo.addTrackedOrigin(origin)
  const typeCode = async (code: string) => {
    undo.stopCapturing()
    module.edit((edit: Ast.MutableModule) => edit.syncToCode(code))
    await nextTick()
    expect(mod.root()!.code()).toBe(code)
  }
  const main = stdPath('Standard.Base.Main')
  executionContext.getStackTop = () => ({
    type: 'ExplicitCall' as const,
    methodPointer: { module: main, definedOnType: main, name: 'entered' as Identifier },
  })
  await nextTick()
  // Its place in the code is found after it is entered, as in the app, where the engine names it.
  await typeCode(ENTERED + MAIN)
  const shown = () => {
    const { ast } = store.currentMethod
    return ast.ok ? ast.value.code() : undefined
  }
  expect(shown()).toBe(ENTERED.trimEnd())
  return { mod, undo, typeCode, shown }
}

test('the undo of the edit that made it leaves no method, and the redo brings it back', async () => {
  const { mod, undo, shown } = await setup()
  undo.undo()
  await nextTick()
  expect(mod.root()!.code()).toBe(MAIN)
  expect(shown()).toBeUndefined()
  undo.redo()
  await nextTick()
  expect(shown()).toBe(ENTERED.trimEnd())
})

test('the deletion of its text leaves no method', async () => {
  const { typeCode, shown } = await setup()
  await typeCode(MAIN)
  expect(shown()).toBeUndefined()
})

test('it is shown while it is renamed, and not when it goes after that', async () => {
  const { typeCode, shown } = await setup()
  const renamed = ENTERED.replace('entered', 'renamed')
  await typeCode(renamed + MAIN)
  expect(shown()).toBe(renamed.trimEnd())
  await typeCode(MAIN)
  expect(shown()).toBeUndefined()
})
