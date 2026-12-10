/* eslint-disable camelcase -- argument names are snake_case on the wire */
/** @file The MCP tools and the body nodes of an open function frame, which are read-only. */
import { parseWithSpans } from '$/providers/openedProjects/graph/__tests__/parseWithSpans'
import { GraphDb, asNodeId } from '$/providers/openedProjects/graph/graphDatabase'
import {
  ComputedValueRegistry,
  TypeInfo,
} from '$/providers/openedProjects/project/computedValueRegistry'
import { mockProjectNameStore } from '$/providers/openedProjects/projectNames'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Rect } from '@/util/data/rect'
import type { MethodPointer } from '@/util/methodPointer'
import { stdPath } from '@/util/projectPath'
import type { Identifier } from '@/util/qualifiedName'
import type { McpToolResult } from 'enso-common/src/mcp'
import * as iter from 'enso-common/src/utilities/data/iter'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test, vi } from 'vitest'
import { watchEffect } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'
import type { EditSession } from '../editSession'
import {
  addNodes,
  checkAtTurn,
  editNode,
  removeNodes,
  setNodeComment,
  type EditToolDeps,
} from '../editTools'
import { getGraph, getNode, type GraphToolDeps } from '../graphTools'
import { getProblems, type ProblemToolDeps } from '../problemTools'

const CODE = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        gross.round
    result
`

const pointer: MethodPointer = {
  module: stdPath('Standard.Base.Main'),
  definedOnType: stdPath('Standard.Base.Main'),
  name: 'main' as Identifier,
}

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  host: rangeOf(`prices.map item->
        gross = item * rate
        gross.round`),
  grossExpr: rangeOf('item * rate'),
  roundExpr: rangeOf('gross.round'),
} satisfies Record<string, SourceRange>

/** The graph of {@link CODE} with the frame of `result` open. */
function setup() {
  const { ast, id, eid, getSpan } = parseWithSpans(CODE, spans)
  const host = ast.module.get(id('host'))
  assert(host instanceof Ast.MutableApp)
  host.mutableNodeMetadata().set('frame', { open: true, call: 1 })
  const registry = ComputedValueRegistry.Mock()
  const projectNames = mockProjectNameStore()
  const db = GraphDb.Mock(registry, undefined, projectNames)
  const func = iter.first(ast.statements())
  assert(func instanceof Ast.FunctionDef)
  db.updateExternalIds(ast)
  db.updateNodes(func, { watchEffect })
  db.updateBindings(func, { text: CODE, getSpan })
  const session: Pick<EditSession, 'run'> = {
    async run(_caller, edit) {
      const result = await edit()
      return result.ok ? Ok({ value: result.value, settled: true }) : result
    },
  }
  const deps: EditToolDeps = {
    db,
    currentMethod: { ast: Ok(func), pointer: Ok(pointer) },
    moduleRoot: () => ast,
    printType: projectNames.printProjectPath,
    evaluate: vi.fn(async () => Ok('text')),
    selection: () => [],
    area: () => undefined,
    view: () => ({ rect: Rect.XYWH(0, 0, 800, 600), scale: 1 }),
    session,
    caller: { kind: 'external', name: 'claude-code' },
    deadline: 1,
    createNodes: vi.fn(async () => Ok([])),
    setNodeContent: vi.fn(() => Ok()),
    deleteNodes: vi.fn(async () => Ok()),
    setNodeComment: vi.fn(() => Ok()),
    setVisualization: vi.fn(() => Ok()),
    visualizationSize: vi.fn(() => ({
      width: 1,
      height: 1,
      default_width: true,
      default_height: true,
    })),
  } as unknown as EditToolDeps
  return { deps, db, registry, func, body: asNodeId(eid('grossExpr')), host: asNodeId(eid('host')) }
}

function errorOf(result: McpToolResult): string {
  assert(!result.ok, 'expected an error')
  return result.error
}

test('the database has the body nodes', () => {
  const { db, body } = setup()
  expect(db.nodeIdToNode.get(body)?.frameHost).toBeDefined()
})

test("get_graph lists the top-level nodes only: the host's code has the lambda", async () => {
  const { deps, body, host } = setup()
  const result = await getGraph(deps as GraphToolDeps, { previews: false })
  assert(result.ok)
  const ids = JSON.parse(result.value).nodes.map((n: { id: string }) => n.id)
  expect(ids).not.toContain(body)
  expect(ids).toContain(host)
  const hostSummary = JSON.parse(result.value).nodes.find((n: { id: string }) => n.id === host)
  expect(hostSummary.code).toContain('gross = item * rate')
})

test('a tool given a body node id says it is in a function frame', async () => {
  const { deps, body } = setup()
  for (const result of [
    await getNode(deps, { node_id: body }),
    await editNode(deps, { node_id: body, expression: 'item * 100' }),
    await removeNodes(deps, { node_ids: [body] }),
    await setNodeComment(deps, { node_id: body, text: 'hi' }),
    await addNodes(deps, { statements: ['x = 1'], after_node: body }),
  ]) {
    expect(errorOf(result)).toContain('function frame')
  }
  expect(deps.setNodeContent).not.toHaveBeenCalled()
  expect(deps.deleteNodes).not.toHaveBeenCalled()
  expect(deps.createNodes).not.toHaveBeenCalled()
})

test('checkAtTurn refuses a body node', () => {
  const { deps, body } = setup()
  const result = checkAtTurn(deps, pointer, [body])
  assert(!result.ok)
  expect(result.error.message('')).toContain('function frame')
})

test('get_problems does not list a body node', async () => {
  const { deps, db, registry, body } = setup()
  registry.db.set(body, {
    typeInfo: TypeInfo.fromParsedTypes([], []),
    methodCall: undefined,
    payload: { type: 'Panic', message: 'Oops', trace: [] },
    profilingInfo: [],
    evaluationId: 1,
  })
  const problemDeps: ProblemToolDeps = {
    db,
    currentMethod: deps.currentMethod,
    dataflowErrorMessage: () => undefined,
    diagnostics: () => [],
    methodRange: () => undefined,
    expressionRange: () => undefined,
    lineOf: () => 1,
    isThisModule: () => true,
  }
  const result = await getProblems(problemDeps)
  assert(result.ok)
  expect(JSON.parse(result.value).nodes ?? []).toEqual([])
})
