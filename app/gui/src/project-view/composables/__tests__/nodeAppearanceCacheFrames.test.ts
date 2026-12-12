/** @file The appearance cache leaves the body nodes of an open function frame alone. */
import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import { GraphDb, asNodeId, type NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  ComputedValueRegistry,
  TypeInfo,
} from '$/providers/openedProjects/project/computedValueRegistry'
import { useNodeAppearanceCache } from '@/composables/nodeAppearanceCache'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { stdPath } from '@/util/projectPath'
import * as iter from 'enso-common/src/utilities/data/iter'
import { expect, test, vi } from 'vitest'
import { effectScope, nextTick, watchEffect } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    result = [1, 2].map item->
        gross = item * 2
        gross.round
    result
`

test('only the nodes of the graph get a cached appearance, not the lines of an open frame', async () => {
  const from = CODE.indexOf('[1, 2].map')
  const to = CODE.indexOf('\n    result\n')
  const { ast, id, eid, getSpan } = parseWithSpans(CODE, {
    host: SourceRange.unsafeFromBounds(from, to),
    gross: SourceRange.unsafeFromBounds(CODE.indexOf('item * 2'), CODE.indexOf('item * 2') + 8),
  })
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  host.mutableNodeMetadata().set('frame', { open: true, call: 1 })
  const registry = ComputedValueRegistry.Mock()
  const db = GraphDb.Mock(registry)
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  db.updateNodes(func, { watchEffect })
  db.updateBindings(func, { text: CODE, getSpan })
  const body: NodeId = asNodeId(eid('gross'))
  expect(db.nodeIdToNode.get(body)?.frameHost).toBeDefined()
  const setNodeCachedAppearances = vi.fn()
  const graph = { db, setNodeCachedAppearances }
  effectScope().run(() =>
    useNodeAppearanceCache(
      graph as never,
      () => '#123456',
      () => true,
    ),
  )
  // The values arrive after the cache starts watching, as they do in the editor.
  for (const id of db.nodeIdToNode.keys()) {
    registry.db.set(id, {
      typeInfo: TypeInfo.fromParsedTypes([stdPath('Standard.Base.Data.Numbers.Integer')], []),
      methodCall: undefined,
      payload: { type: 'Value' },
      profilingInfo: [],
      evaluationId: 1,
    })
  }
  await nextTick()
  await nextTick()
  expect(setNodeCachedAppearances).toHaveBeenCalled()
  const written = [...setNodeCachedAppearances.mock.calls.flatMap(([map]) => [...map.keys()])]
  expect(written).toContain(asNodeId(eid('host')))
  expect(written).not.toContain(body)
})
