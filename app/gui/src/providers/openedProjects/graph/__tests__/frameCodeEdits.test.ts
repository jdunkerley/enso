/**
 * @file Edits of the code of an open function frame's lambda, made in the code editor or arriving
 * from elsewhere (a collaborator, or the language server's file-change path), with the graph store
 * and the readers each drawn node has (`GraphNode`'s message and its width) live, over a module that
 * works as the app's does: reactive, edited on a fork and updated in one Yjs update.
 *
 * Real-engine run 4, R1: with a frame open, replacing a whole body line in the code editor left the
 * module with a child missing. A synchronous watcher of a node's message read the AST in the middle
 * of Yjs's integration of the edit; its throw aborted the integration, and only part of the edit
 * reached the module.
 */
import {
  answeredFrameSample,
  callSampleEntry,
  setupFrameStore,
} from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { useNodeMessageWidth } from '@/components/GraphEditor/GraphNode/messageWidth'
import { useNodeMessage } from '@/components/GraphEditor/GraphNode/nodeMessage'
import { waitForTexts } from '@/mcp/problemTools'
import { assert } from '@/util/assert'
import { Ast } from '@/util/ast'
import { Ok } from 'enso-common/src/utilities/data/result'
import { expect, test, vi } from 'vitest'
import { effectScope, nextTick, onScopeDispose, watchEffect, type EffectScope } from 'vue'
import { SourceRange, textChangeToEdits } from 'ydoc-shared/util/data/text'
import * as Y from 'yjs'

// The resize observer exists in the app, and the shared one is made when `events.ts` is loaded:
// the path the node's message measurement takes there is the one under test.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const CODE = `main =
    prices = [12.5, 8, 20]
    rate = 1.2
    result = prices.map item->
        gross = item * rate
        gross.round
    result
`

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
  lambda: rangeOf(`item->
        gross = item * rate
        gross.round`),
} satisfies Record<string, SourceRange>

function setup() {
  const ctx = setupFrameStore(CODE, spans, 'host', { open: true, call: 1 }, undefined, true)
  const { store, scope, eid, executionContext } = ctx
  // The engine answered the frame's call: the body's values (and so its messages) are shown.
  executionContext.frameSamples.set(
    eid('lambda'),
    answeredFrameSample(callSampleEntry(eid('lambda'), 1, 3)),
  )
  // What `GraphNodes` draws: a node component per node, each with its message and the report of
  // the message's width (`GraphNode.vue`), made and dropped as the nodes come and go.
  const nodeScopes = new Map<string, EffectScope>()
  const reported = new Map<string, number | undefined>()
  scope.run(() =>
    watchEffect(() => {
      const ids = new Set(store.db.nodeIdToNode.keys())
      for (const [id, nodeScope] of nodeScopes) {
        if (!ids.has(id as never)) {
          nodeScope.stop()
          nodeScopes.delete(id)
        }
      }
      for (const id of ids) {
        if (nodeScopes.has(id)) continue
        const nodeScope = effectScope(true)
        nodeScopes.set(id, nodeScope)
        nodeScope.run(() => {
          const message = useNodeMessage({ graphDb: store.db, expand: true, nodeId: id })
          // As `GraphNode.vue` measures its message: only under an open frame or in a body.
          const element = document.createElement('div')
          useNodeMessageWidth({
            target: () =>
              store.db.nodeIdToNode.get(id)?.frameHost != null || store.openFrames.get(id) ?
                element
              : undefined,
            scale: () => 1,
            shown: () => {
              const host = store.db.nodeIdToNode.get(id)?.frameHost
              const hidden = host != null && store.frameBodyValuesHidden(host)
              return !hidden && message.visibleMessage.value != null
            },
            report: (width) => reported.set(id, width),
          })
        })
      }
    }),
  )
  // The node scopes go with the store.
  scope.run(() => onScopeDispose(() => nodeScopes.forEach((s) => s.stop())))
  // Record what reads the graph while Yjs integrates an update: from the update's transaction
  // starting until its observers are called, the tree is half-updated.
  const doc = (ctx.mod as unknown as { nodes: Y.Map<unknown> }).nodes.doc!
  let integrating = false
  doc.on('beforeTransaction', (transaction: Y.Transaction) => {
    if (!transaction.local) integrating = true
  })
  doc.on('beforeObserverCalls', () => (integrating = false))
  const readsWhileIntegrating: string[] = []
  for (const method of [
    'getExpressionInfo',
    'getNodeFrame',
    'getExpressionNodeId',
    'getDataflowErrorMessage',
    'frameSampleKey',
  ] as const) {
    const original = store.db[method].bind(store.db) as (...args: unknown[]) => unknown
    vi.spyOn(store.db, method).mockImplementation(((...args: unknown[]) => {
      if (integrating) readsWhileIntegrating.push(method)
      return original(...args)
    }) as never)
  }
  return { ...ctx, nodeScopes, reported, readsWhileIntegrating }
}

type Ctx = ReturnType<typeof setup>

/** The module's code, or the error printing it throws. */
function moduleCode(ctx: Ctx): string {
  try {
    return ctx.mod.root()?.code() ?? '<no root>'
  } catch (error) {
    return `<broken module: ${error}>`
  }
}

/** Every child a node of the module refers to is in the module. */
function danglingChildren(ctx: Ctx): string[] {
  const dangling: string[] = []
  const root = ctx.mod.root()
  if (!root) return ['<no root>']
  const visit = (ast: Ast.Ast) => {
    for (const child of ast.concreteChildren({ verbatim: true, indent: '' })) {
      if (child == null) {
        dangling.push(`${ast.id}: undefined child`)
        continue
      }
      if (typeof child.node === 'string' && !ctx.mod.has(child.node as Ast.AstId))
        dangling.push(`${ast.id} -> ${child.node}`)
      else if (typeof child.node === 'string') visit(ctx.mod.get(child.node as Ast.AstId))
    }
  }
  try {
    visit(root)
  } catch (error) {
    dangling.push(String(error))
  }
  return dangling
}

/** Change the code as the code editor does (`CodeEditor/sync.ts`): one edit, on a fork. */
function editInCodeEditor(ctx: Ctx, newCode: string) {
  const edits = textChangeToEdits(moduleCode(ctx), newCode)
  ctx.module.edit(
    (edit) => {
      edit.applyTextEdits(edits, ctx.mod)
      return Ok()
    },
    { origin: 'local:userAction:CodeEditor' },
  )
}

/**
 * Change the code as an update from elsewhere does: another replica of the document (a
 * collaborator, or the language server applying a file change to its copy) edits the code and the
 * update reaches this document under a remote origin.
 */
function editElsewhere(ctx: Ctx, newCode: string) {
  const doc = (ctx.mod as unknown as { nodes: Y.Map<unknown> }).nodes.doc!
  const remoteDoc = new Y.Doc()
  Y.applyUpdateV2(remoteDoc, Y.encodeStateAsUpdateV2(doc))
  const remote = new Ast.MutableModule(remoteDoc)
  const stateBefore = Y.encodeStateVector(remoteDoc)
  remote.transact(() => remote.syncToCode(newCode))
  Y.applyUpdateV2(doc, Y.encodeStateAsUpdateV2(remoteDoc, stateBefore), 'remote')
}

/**
 * The MCP tool `get_problems` waits for the texts of the dataflow errors it lists, which are read
 * through the graph database (and so the AST). The wait must not read them while an update is
 * integrated.
 */
function startWaitingForTexts(ctx: Ctx) {
  const ids = [ctx.eid('grossExpr'), ctx.eid('roundExpr')]
  return ctx.scope.run(() =>
    waitForTexts(ids, (id) => ctx.store.db.getDataflowErrorMessage(id), 200),
  )!
}

const editors = { 'the code editor': editInCodeEditor, 'an external update': editElsewhere }

const lambdaLines = `result = prices.map item->
        gross = item * rate
        gross.round`

const cases: { name: string; to: string; bodyLines: string[] }[] = [
  {
    name: 'replace a body line',
    to: `result = prices.map item->
        gross = item * 3
        gross.round`,
    bodyLines: ['item * 3', 'gross.round'],
  },
  {
    name: 'replace the last body line',
    to: `result = prices.map item->
        gross = item * rate
        gross.floor`,
    bodyLines: ['item * rate', 'gross.floor'],
  },
  {
    name: 'delete a body line',
    to: `result = prices.map item->
        item * rate`,
    bodyLines: ['item * rate'],
  },
  {
    name: 'add a body line',
    to: `result = prices.map item->
        gross = item * rate
        net = gross - 1
        net.round`,
    bodyLines: ['item * rate', 'gross - 1', 'net.round'],
  },
  {
    name: 'replace the lambda with a one-liner',
    to: `result = prices.map item-> item * rate`,
    bodyLines: ['item * rate'],
  },
  {
    name: "change the lambda's parameter",
    to: `result = prices.map price->
        gross = price * rate
        gross.round`,
    bodyLines: ['price * rate', 'gross.round'],
  },
  {
    name: 'delete the host node',
    to: ``,
    bodyLines: [],
  },
]

for (const [via, edit] of Object.entries(editors)) {
  for (const { name, to, bodyLines } of cases) {
    test(`${name} with the frame open, through ${via}: the module is what was typed`, async () => {
      const ctx = setup()
      const { store, nodeId } = ctx
      await nextTick()
      expect(store.db.nodeIdToNode.get(nodeId('grossExpr'))?.frameHost).toBe(nodeId('host'))
      const newCode =
        to === '' ? CODE.replace(`    ${lambdaLines}\n`, '') : CODE.replace(lambdaLines, to)
      // A tool call is waiting for texts when the edit arrives.
      const waiting = startWaitingForTexts(ctx)
      let thrown: unknown
      try {
        edit(ctx, newCode)
      } catch (error) {
        thrown = error
      }
      await nextTick()
      await waiting
      expect(thrown).toBeUndefined()
      // Nothing read the graph from inside the update (a synchronous watcher of the AST would).
      expect(ctx.readsWhileIntegrating).toEqual([])
      expect(danglingChildren(ctx)).toEqual([])
      expect(moduleCode(ctx)).toBe(newCode)
      expect(ctx.module.source.text).toBe(newCode)
      // The graph follows: the lines of an open frame are body nodes of their host.
      const nodes = [...store.db.nodeIdToNode.entries()]
      const bodyNodes = nodes.filter(([, n]) => n.frameHost != null)
      const host = nodes.find(([, n]) => n.rootExpr.code().startsWith('prices.map'))
      if (to === '') {
        // The host is what the edit deleted.
        expect(host).toBeUndefined()
        expect(bodyNodes).toEqual([])
      } else {
        assert(host != null)
        expect(store.db.getNodeFrame(host[0])?.lambda).toBeDefined()
        expect(bodyNodes.map(([, n]) => n.rootExpr.code())).toEqual(bodyLines)
        expect(bodyNodes.every(([, n]) => n.frameHost === host[0])).toBe(true)
      }
      ctx.scope.stop()
    })
  }
}
