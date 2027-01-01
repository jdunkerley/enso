import {
  ARGUMENT_ROWS_KEY,
  assignLanes,
  lanesWidth,
  savedCallOpen,
} from '$/providers/openedProjects/graph/argumentRows'
import {
  createDisplacement,
  type GraphChange,
  type NodeChange,
} from '$/providers/openedProjects/graph/displacement'
import { parameterFilledBy } from '$/providers/openedProjects/graph/frameCall'
import {
  insertFrameStatements,
  namesWrittenIn,
  type SettledInsertion,
} from '$/providers/openedProjects/graph/frameInsertion'
import {
  BODY_LEFT,
  BODY_MIN_X,
  BODY_ROW_HEIGHT,
} from '$/providers/openedProjects/graph/frameLayout'
import { useFrameRelayout } from '$/providers/openedProjects/graph/frameRelayout'
import {
  clampFrameSize,
  frameOfReturnPort,
  useFrames,
  type FrameChange,
} from '$/providers/openedProjects/graph/frames'
import {
  valueNamed,
  type FrameInput,
  type FunctionFrame,
} from '$/providers/openedProjects/graph/functionFrame'
import {
  asNodeId,
  GraphDb,
  inScope,
  nodeIdFromOuterAst,
  sameBlock,
  type Node,
  type NodeBlock,
  type NodeId,
} from '$/providers/openedProjects/graph/graphDatabase'
import { isReference, isWrittenNothing } from '$/providers/openedProjects/graph/methodResult'
import {
  useNodePlaces,
  type CachedSizes,
  type PlacesChange,
  type PlacesEdit,
  type PlacesNode,
} from '$/providers/openedProjects/graph/nodePlaces'
import {
  ARRIVAL_MS,
  useRowsRelayout,
  useSizesWithoutSelection,
} from '$/providers/openedProjects/graph/rowsRelayout'
import { useStaleFrameMetadata } from '$/providers/openedProjects/graph/staleFrameMetadata'
import {
  useUnconnectedEdges,
  type LiftedEdge,
  type UnconnectedEdge,
} from '$/providers/openedProjects/graph/unconnectedEdges'
import type { RequiredImport } from '$/providers/openedProjects/module/imports'
import type { ProjectStore } from '$/providers/openedProjects/project'
import type { ProjectNameStore } from '$/providers/openedProjects/projectNames'
import type { SuggestionDbStore } from '$/providers/openedProjects/suggestionDatabase'
import type { Typename } from '$/providers/openedProjects/suggestionDatabase/entry'
import type { UpdateHandler, UpdateResult } from '$/providers/openedProjects/widgetRegistry'
import { useCallbackRegistry } from '$/utils/data/callbacks'
import { proxyRefs, useWatchContext } from '$/utils/reactivity'
import { DEFAULT_NODE_SIZE, usePlacement } from '@/components/ComponentBrowser/placement'
import type { NodePlace } from '@/components/GraphEditor/layoutEdit'
import { inferPrefixFromAst, typeToPrefix } from '@/composables/nodeCreation'
import type { ArgumentRow } from '@/providers/argumentRow'
import { portAstId, type PortId } from '@/providers/portInfo'
import { assert, assertNever } from '@/util/assert'
import { Ast } from '@/util/ast'
import type { AstId, Identifier, MutableModule } from '@/util/ast/abstract'
import { isAstId, isIdentifier } from '@/util/ast/abstract'
import { analyzeBindings, nameResolvesTo } from '@/util/ast/bindings'
import { nodeRootExpr } from '@/util/ast/node'
import { partition } from '@/util/data/array'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { primitiveEquals } from '@/util/equals'
import type { MethodPointer } from '@/util/methodPointer'
import { andThen, Err, Ok, unwrap, type Result } from 'enso-common/src/utilities/data/result'
import { map, set } from 'lib0'
import {
  computed,
  markRaw,
  nextTick,
  onScopeDispose,
  reactive,
  ref,
  shallowReactive,
  shallowRef,
  toRef,
  watch,
  watchEffect,
  type ComputedRef,
  type Ref,
  type ShallowReactive,
  type ShallowRef,
} from 'vue'
import {
  normalizePosition,
  positionEquals,
  type CachedAppearance,
  type NodePositionMetadata,
} from 'ydoc-shared/ast'
import { spanMapToSpanGetter } from 'ydoc-shared/ast/idMap'
import type { ExpressionUpdate } from 'ydoc-shared/languageServerTypes'
import { reachable } from 'ydoc-shared/util/data/graph'
import type { ExternalId, Origin, VisualizationMetadata } from 'ydoc-shared/yjsModel'
import {
  defaultLocalOrigin,
  isLocalUserActionOrigin,
  visMetadataEquals,
} from 'ydoc-shared/yjsModel'
import type { ModuleStore } from '../module'

const FALLBACK_BINDING_PREFIX = 'node'

const VIS_METADATA_DEFAULTS: VisualizationMetadata = {
  identifier: null,
  visible: false,
  width: null,
  height: null,
}

/**
 * What a function whose body was emptied returns: its first parameter the body can name, one whose
 * pattern is a plain name (`item`, `~item`, `item : Integer`; not a wildcard, nor a pattern such as
 * `Just item`) that no later parameter binds again (in `x-> x->` that is the second `x`); `Nothing`
 * when no parameter can be named.
 */
function passThroughResult(inputs: readonly Pick<FrameInput, 'pattern' | 'source'>[]): string {
  for (const [i, input] of inputs.entries()) {
    const name = parameterName(input)
    if (name != null && !inputs.slice(i + 1).some((later) => bindsName(later.pattern, name)))
      return name
  }
  return 'Nothing'
}

/**
 * The name a parameter binds when its pattern is a plain name, suspended (`~item`) or not. A type
 * or constructor identifier (`Just`, `État`) is a constructor to match, which binds nothing.
 */
function parameterName(input: Pick<FrameInput, 'source'>): string | undefined {
  const name = input.source instanceof Ast.Ident ? input.source.code() : undefined
  return name != null && !Ast.isTypeOrConsIdentifier(name) ? name : undefined
}

/** Whether a parameter's pattern binds the (lowercase) `name`: it holds that name anywhere. */
function bindsName(pattern: Ast.Ast, name: string): boolean {
  let found = false
  Ast.visitRecursive(pattern, (ast) => {
    if (ast instanceof Ast.Ident && ast.code() === name) found = true
    return !found
  })
  return found
}

export type {
  Node,
  NodeBlock,
  NodeDataFromAst,
  NodeDataFromMetadata,
  NodeId,
} from '$/providers/openedProjects/graph/graphDatabase'

export interface NodeEditInfo {
  id: NodeId
  initialCursorPos: number
}

/**
 * A registered information about connectible port.
 *
 * When some widget wants to be connectible port, it registers itself using `addPortInstance`.
 * This information is then used to display edges and handle connect/disconnect operations.
 */
export class PortViewInstance {
  /** Constructor making the object non-reactive (only the rect and type are reactive field). */
  constructor(
    public rect: ShallowRef<Rect | undefined>,
    public expectedType: Ref<Typename | undefined>,
    public nodeId: NodeId,
    public onUpdate: UpdateHandler,
    /** The line of its open node the port is on; `undefined` on the first line, or on one line. */
    public row: Readonly<Ref<ArgumentRow | undefined>> = ref(undefined),
  ) {
    markRaw(this)
  }
}

function useAssociatedFlag<K extends string>({
  onCleanup,
}: {
  onCleanup?: (cleanup: (key: K) => void) => void
}): {
  add: (key: K) => void
  delete: (key: K) => void
  get: (key: K) => boolean
  set: (key: K, value: boolean) => void
  exists: ComputedRef<boolean>
} {
  const flagged = shallowReactive(new Set<K>())
  onCleanup?.((key) => flagged.delete(key))
  return {
    add: flagged.add.bind(flagged),
    delete: flagged.delete.bind(flagged),
    get: flagged.has.bind(flagged),
    set: (key: K, value: boolean) => {
      if (value) flagged.add(key)
      else flagged.delete(key)
    },
    exists: computed(() => flagged.size !== 0),
  }
}

function useAssociatedValue<K extends string, V>({
  onCleanup,
}: {
  onCleanup?: (cleanup: (key: K) => void) => void
}): ShallowReactive<Map<K, V>> {
  const values = shallowReactive(new Map<K, V>())
  onCleanup?.((key) => values.delete(key))
  return values
}

/**
 * A store containing state of currently displayed graph.
 */
export type GraphStore = ReturnType<typeof createGraphStore>

/** Constructor of {@link GraphStore} */
export function createGraphStore(
  proj: ProjectStore,
  suggestionDb: SuggestionDbStore,
  projectNames: ProjectNameStore,
  module: ModuleStore,
  /**
   * `savesHomes`: a saved position is a node's home, and what pushes it is worked out and not saved
   * (`nodePlaces.ts`). Off in tests of the old way only, which goes with step 10 of
   * `docs/superpowers/plans/2026-12-30-pushed-nodes-are-derived.md`.
   */
  { savesHomes = true }: { savesHomes?: boolean } = {},
) {
  const { run: cleanup, register: onCleanup } =
    useCallbackRegistry<Parameters<(key: NodeId) => void>>()

  const nodeState = {
    nodeHovered: useAssociatedFlag({ onCleanup }),
    nodeDetailedView: useAssociatedFlag({ onCleanup }),
    nodeOutputVisible: useAssociatedFlag({ onCleanup }),
    nodeOutputHovered: useAssociatedFlag({ onCleanup }),
    /** Nodes with a message (error, panic, warning) below them, reported by `GraphNode`. */
    nodeHasMessage: useAssociatedFlag({ onCleanup }),
    /** The measured width of the message of each node that shows one in full, by `GraphNode`. */
    nodeMessageWidths: useAssociatedValue<NodeId, number>({ onCleanup }),
    nodeRects: useAssociatedValue<NodeId, Rect>({ onCleanup }),
    nodeOutputAnimations: useAssociatedValue<NodeId, number>({ onCleanup }),
    /** Nodes whose outermost call shows an argument after its name, reported by `WidgetFunction`. */
    nodeShowsArguments: useAssociatedFlag({ onCleanup }),
    /** Each node's measured size without its visualization, reported by `GraphNode`. */
    nodeBareSizes: useAssociatedValue<NodeId, Vec2>({ onCleanup }),
    /** Whether the node's arguments were drawn in rows when that size was measured. */
    nodeMeasuredInRows: useAssociatedFlag({ onCleanup }),
  } as const
  const { nodeRects, nodeOutputAnimations } = nodeState
  /**
   * How far the port of each open frame's parameter has appeared (0 to 1), by the parameter's
   * source: what `nodeOutputAnimations` is to a node's output port, reported by the parameter's
   * "add component" button (`FrameInputButton`), which appears with it. The arrow stub on the chip's
   * port band grows with it, as a node's grows with its port (`GraphEdge`'s
   * `animateFromSourceHover`).
   */
  const frameInputAnimations = shallowReactive(new Map<AstId, number>())

  const currentMethodPointer = computed((): Result<MethodPointer> => {
    const executionStackTop = proj.executionContext.getStackTop()
    switch (executionStackTop.type) {
      case 'ExplicitCall': {
        return Ok(executionStackTop.methodPointer)
      }
      case 'LocalCall': {
        const exprId = executionStackTop.expressionId
        const info = db.getExpressionInfo(exprId)
        const ptr = info?.methodCall?.methodPointer
        if (!ptr) return Err("Unknown method pointer of execution stack's top frame")
        return Ok(ptr)
      }
      default:
        return assertNever(executionStackTop)
    }
  })

  function getExecutedMethodAst(edit?: Ast.Module): Result<Ast.FunctionDef> {
    return andThen(currentMethodPointer.value, (ptr) => module.getMethodAst(ptr, edit))
  }

  // The currently visible nodes' areas (including visualization; a host with an open function frame
  // reports its frame, message and visualization too), and the open function frames.
  const visibleNodeAreas = computed(() => {
    const result: Rect[] = []
    for (const [id, rect] of nodeRects.entries()) {
      if (db.isNodeId(id)) result.push(rect)
    }
    for (const { layout } of frames.openFrames.value.values()) result.push(layout.outline)
    return result
  })
  function visibleArea(nodeId: NodeId): Rect | undefined {
    if (!db.isNodeId(nodeId)) return
    return nodeRects.get(nodeId)
  }

  const db = new GraphDb(
    suggestionDb.entries,
    toRef(suggestionDb, 'groups'),
    proj.computedValueRegistry,
    projectNames,
    toRef(suggestionDb, 'loaded'),
  )
  /** The nodes the user is dragging: no layout moves them under the pointer. */
  const draggedNodes = shallowReactive(new Set<NodeId>())
  /** The room the edges into each open node's rows need left of it: see {@link connectedRows}. */
  const laneWidths = shallowReactive(new Map<NodeId, number>())
  const frames = useFrames(
    db,
    bareSizeOf,
    (id) => nodeState.nodeHasMessage.get(id),
    (id) => nodeState.nodeMessageWidths.get(id),
    (hostId) => frameBodyNotRun(hostId),
    (id) => draggedNodes.has(id),
    (id) => laneWidths.get(id) ?? 0,
    (id) => unselectedSizeOf(id),
  )
  const portInstances = shallowReactive(new Map<PortId, Set<PortViewInstance>>())
  const editedNodeInfo = ref<NodeEditInfo>()
  const immediateMethodAst = computed<Result<Ast.FunctionDef>>(() => getExecutedMethodAst())

  // When renaming a function, we temporarily lose track of edited function AST. Ensure that we
  // still resolve it before the refactor code change is received.
  const lastKnownResolvedMethodAstId = ref<AstId>()
  watch(immediateMethodAst, (ast) => {
    if (ast.ok) lastKnownResolvedMethodAstId.value = ast.value.id
    else console.log('immediateMethodAst', ast.error)
  })
  watch(
    () => proj.executionContext.getStackTop(),
    () => {
      lastKnownResolvedMethodAstId.value = undefined
    },
  )

  const fallbackMethodAst = computed(() => {
    const id = lastKnownResolvedMethodAstId.value
    // The module has the nodes of a method that was deleted, or whose making was undone, too.
    const ast = id != null && module.ast?.isInTree(id) ? module.ast.tryGet(id) : undefined
    if (ast instanceof Ast.FunctionDef) return ast
    return undefined
  })

  const methodAst = computed(() => {
    const imm = immediateMethodAst.value
    if (imm.ok) return imm
    const flb = fallbackMethodAst.value
    if (flb) return Ok(flb)
    return imm
  })

  if (module.root) {
    db.updateExternalIds(module.root)
  }
  const unobserveModule = module.observe((update) => {
    if (
      module.root &&
      (update.nodesAdded.size != 0 ||
        update.nodesDeleted.size != 0 ||
        update.nodesUpdated.size != 0 ||
        update.updateRoots.size != 0)
    ) {
      db.updateExternalIds(module.root)
    }
    // We can cast maps of unknown metadata fields to `NodeMetadata` because all `NodeMetadata` fields are optional.
    const nodeMetadataUpdates = update.metadataUpdated as any as {
      id: AstId
      changes: Ast.NodeMetadata
    }[]
    const byOwnUndo = module.undoManager.isUndoingOrRedoing
    for (const { id, changes } of nodeMetadataUpdates) db.updateMetadata(id, changes, byOwnUndo)
    layoutRules.moduleUpdated(update)
  })
  onScopeDispose(unobserveModule)

  const watchContext = useWatchContext()

  /** The method whose nodes are in the graph database: after a change of the method, not yet its own. */
  const nodesOfMethod = shallowRef<AstId>()
  const afterUpdate: (() => void)[] = []

  /** `func` callback will be executed once after next call to `updateNodes`. */
  function doAfterUpdate(func: () => void) {
    afterUpdate.push(func)
  }

  watchEffect(() => {
    if (!methodAst.value.ok) return
    db.updateNodes(methodAst.value.value, watchContext)
    nodesOfMethod.value = methodAst.value.value.id
    for (const cb of afterUpdate) {
      cb()
    }
    afterUpdate.length = 0
  })

  watchEffect(() => {
    if (methodAst.value.ok && module.source.text)
      db.updateBindings(methodAst.value.value, module.source)
  })

  /**
   * Generate unique identifier from `prefix` and some numeric suffix.
   * @param prefix - of the identifier
   * @param ignore - a list of identifiers to consider as unavailable. Useful when creating multiple identifiers in a batch.
   */
  function generateLocallyUniqueIdent(
    prefix?: string | undefined,
    ignore: Set<Identifier> = new Set(),
  ): Identifier {
    // FIXME: This implementation is not robust in the context of a synchronized document,
    // as the same name can likely be assigned by multiple clients.
    // Consider implementing a mechanism to repair the document in case of name clashes.
    const identPrefix = prefix && isIdentifier(prefix + 1) ? prefix : FALLBACK_BINDING_PREFIX
    for (let i = 1; ; i++) {
      const ident = identPrefix + i
      assert(isIdentifier(ident))
      if (!db.identifierUsed(ident) && !ignore.has(ident)) return ident
    }
  }

  /**
   * A new name for the value of a node that has none (the line a function frame returns), as a new
   * node is named: after its type (`float1`), else after its expression (`prod1`).
   */
  function newNameFor(nodeId: NodeId, edit?: MutableModule): Identifier {
    const type = db.getExpressionInfo(nodeId)?.typeInfo?.primaryType.path
    const expression = db.nodeIdToNode.get(nodeId)?.innerExpr
    return generateLocallyUniqueIdent(
      type ? typeToPrefix(type) : expression && inferPrefixFromAst(expression),
      namesInMethod(edit),
    )
  }

  /**
   * Every name written in the executed method (as `edit` has it), bound or read: the names a new
   * line of a function frame must not be given. A name the function reads from outside the method
   * (a value of the module) is none of the method's bindings, and a line named so would take its
   * place for the lines that read it. One set serves choosing a name and asking whether it is
   * taken, so that both mean the same; the locals of other methods are not in it.
   */
  function namesInMethod(edit?: MutableModule): Set<Identifier> {
    const method = getExecutedMethodAst(edit)
    if (!method.ok) return new Set()
    return namesWrittenIn(edit ? edit.getVersion(method.value) : method.value)
  }

  const unconnectedEdges = useUnconnectedEdges()

  const editedNodeDisconnectedTarget = computed(() =>
    editedNodeInfo.value ?
      db.nodeIdToNode.get(editedNodeInfo.value.id)?.primaryApplication.selfArgument
    : undefined,
  )

  const connectedEdges = computed(() => {
    const edges = new Array<ConnectedEdge>()
    for (const [target, sources] of db.connections.allReverse()) {
      if (target === editedNodeDisconnectedTarget.value) continue
      for (const source of sources) {
        const edge = { source, target }
        if (!unconnectedEdges.isDisconnected(edge)) {
          edges.push(edge)
        }
      }
    }
    return edges
  })

  function deleteNodes(ids: Iterable<NodeId>) {
    return module.edit(async (edit) => {
      const deletedNodes = new Set<NodeId>()
      let resultRemoved = false
      const selected = [...ids]
      for (const id of selected) {
        const node = db.nodeIdToNode.get(id)
        if (!node) continue
        if (node.type !== 'component') continue
        const usages = db.getNodeUsages(id)
        for (const usage of usages) {
          const nodeId = getPortPrimaryInstance(usage)?.nodeId
          // Skip ports on already deleted nodes.
          if (nodeId && deletedNodes.has(nodeId)) continue
          // The line that returns the deleted value by its name goes with it: the function then
          // returns nothing, as when a returned node is deleted.
          const returned = deleteReturnedName(usage, node, edit)
          if (returned === 'method') resultRemoved = true
          if (returned) continue

          // A use with no editing widget (inside a closed function frame's lambda, drawn as a
          // summary) is blanked directly, as a widget would.
          if (isAstId(usage) && getPortPrimaryInstance(usage) == null) {
            edit.replaceValue(usage, Ast.Wildcard.new(edit))
            continue
          }
          const result = await updatePortValue(usage, undefined, edit, false)
          if (!result.ok) return result
        }
        const outerAst = edit.getVersion(node.outerAst)
        if (outerAst.isStatement()) Ast.deleteFromParentBlock(outerAst)
        deletedNodes.add(id)
        cleanup(id)
      }
      // Then the output node: its line may have gone already, with the value it returned.
      for (const id of selected) {
        if (!deleteOutputLine(id, edit)) continue
        resultRemoved = true
        deletedNodes.add(id)
        cleanup(id)
      }
      afterDeletingNodes(deletedNodes, edit, resultRemoved)
      return Ok()
    })
  }

  /**
   * Delete the line of the output node `id`, what it computes with it. A written `Nothing` stays:
   * it is what deleting an output leaves.
   */
  function deleteOutputLine(id: NodeId, edit: MutableModule): boolean {
    const node = db.nodeIdToNode.get(id)
    if (node?.type !== 'output' || isWrittenNothing(node.innerExpr)) return false
    const method = getExecutedMethodAst(edit)
    if (!method.ok) return false
    const last = [...edit.getVersion(method.value).bodyAsBlock().statements()].at(-1)
    if (!(last instanceof Ast.MutableExpressionStatement) || nodeIdFromOuterAst(last) !== id)
      return false
    Ast.deleteFromParentBlock(last)
    return true
  }

  /**
   * If `usage`, a use of the value of `deleted`, is a line that returns it by its name, delete
   * that line in `edit`: the last line of an open frame's function (drawn as no node, see
   * `FrameResult`), or of the method `deleted` is a line of (its output node). Left in place, the
   * use would be blanked to `_`, and the function would return a function.
   */
  function deleteReturnedName(
    usage: AstId,
    deleted: Node,
    edit: MutableModule,
  ): 'frame' | 'method' | undefined {
    const host = db.getExpressionNodeId(usage)
    const result = host != null ? db.getOpenNodeFrame(host)?.result : undefined
    if (result?.kind === 'name') {
      const line = edit.tryGet(usage)?.parent()
      if (line?.id === result.line.id && line instanceof Ast.MutableExpressionStatement) {
        Ast.deleteFromParentBlock(line)
        return 'frame'
      }
    }
    if (deleted.frameHost != null) return
    let name = edit.tryGet(usage)
    while (name?.parent() instanceof Ast.MutableGroup) name = name.mutableParent()
    const line = name?.parent()
    if (!(line instanceof Ast.MutableExpressionStatement)) return
    const body = line.parent()
    if (!(body instanceof Ast.MutableBodyBlock) || body.id !== deleted.outerAst.parent()?.id) return
    if ([...body.statements()].at(-1)?.id !== line.id) return
    Ast.deleteFromParentBlock(line)
    return 'method'
  }

  /**
   * What follows the deletion of the nodes `deleted` in `edit`, however they were deleted: a
   * function left with no code in its body returns its first parameter (the state a new function
   * starts from; a line that is no node, a local function's definition, is code too), and the nodes
   * the deleted ones were pushing return.
   */
  function afterDeletingNodes(
    deleted: ReadonlySet<NodeId>,
    edit: MutableModule,
    resultRemoved = false,
  ) {
    // The frames lines were deleted from, with their lambdas as they were before the edit.
    const editedFrames = new Map<NodeId, FunctionFrame>()
    for (const id of deleted) {
      const host = db.nodeIdToNode.get(id)?.frameHost
      const frame = host != null ? db.getOpenNodeFrame(host) : undefined
      if (host != null && frame) editedFrames.set(host, frame)
    }
    for (const frame of editedFrames.values()) {
      const block = frame.block && edit.tryGet(frame.block.id)
      const gone =
        block instanceof Ast.BodyBlock ?
          block.statements().next().done === true
        : frame.body.every((line) => deleted.has(asNodeId(line.externalId)))
      const body = frame.bodyAst
      // The innermost lambda of the chain, whose right-hand side is the body: rewritten as a
      // whole, so that the parameter keeps its ids and the spacing is `item-> item`.
      const innermost = body?.parentId != null ? edit.tryGet(body.parentId) : undefined
      if (!gone || frame.inputs.length === 0 || !(innermost instanceof Ast.MutableOprApp)) continue
      const lhs = innermost.lhs?.code()
      if (lhs != null) innermost.syncToCode(`${lhs}-> ${passThroughResult(frame.inputs)}`)
    }
    settleMethodResult(deleted, resultRemoved, edit)
    editLayout({ removed: deleted, edit })
  }

  /**
   * What a method returns after lines of it were deleted. Once its result is deleted (the name it
   * returns, or its output node) it returns `Nothing`: a bare expression left last would become
   * the result by itself, so it is given a name. A body with no code left is given `Nothing`;
   * `main`, the program, may be left with none when it had no result to delete.
   */
  function settleMethodResult(
    deleted: ReadonlySet<NodeId>,
    resultRemoved: boolean,
    edit: MutableModule,
  ) {
    const ofMethod = (id: NodeId) => db.nodeIdToNode.get(id)?.frameHost == null
    if (!resultRemoved && ![...deleted].some(ofMethod)) return
    const current = getExecutedMethodAst(edit)
    if (!current.ok) return
    const method = edit.getVersion(current.value)
    const body = method.bodyAsBlock()
    const last = [...body.statements()].at(-1)
    if (last == null) {
      if (!resultRemoved && method.name.code() === 'main') return
      const nothing = Ast.Ident.new(edit, 'Nothing' as Identifier)
      body.push(nothing)
      module.addDetectedImports(edit, nothing)
    } else if (resultRemoved && last instanceof Ast.MutableExpressionStatement) {
      nameLine(last, edit)
    }
  }

  /**
   * Make the value of the component `id`, a line of the method, what the method returns: its name,
   * given to it if it has none, becomes the last line. An output that only named a value gives way
   * to it; one that computes something stays above, under a name.
   */
  function useAsOutput(id: NodeId) {
    const node = db.nodeIdToNode.get(id)
    if (node?.type !== 'component' || node.frameHost != null)
      return Err('Only a component of the method can be its output.')
    return module.edit((edit) => {
      const current = getExecutedMethodAst(edit)
      if (!current.ok) return current
      const method = edit.getVersion(current.value)
      const body = method.bodyAsBlock()
      const line = [...body.statements()].find((statement) => nodeIdFromOuterAst(statement) === id)
      let name: string
      if (line instanceof Ast.MutableAssignment && line.pattern instanceof Ast.MutableIdent)
        name = line.pattern.code()
      else if (line instanceof Ast.MutableExpressionStatement) name = nameLine(line, edit)
      else return Err('This component has no name to return.')
      const last = [...body.statements()].at(-1)
      const value = Ast.Ident.new(edit, name as Identifier)
      if (last instanceof Ast.MutableExpressionStatement && isReference(last.expression, method)) {
        // The output node stays, and shows the new value.
        last.expression.replaceValue(value)
      } else {
        if (last instanceof Ast.MutableExpressionStatement) nameLine(last, edit)
        body.push(value)
      }
      return Ok()
    })
  }

  /** The name the method returns: its last line, when that is a bare name. */
  const methodResultName = computed(() => {
    const method = getExecutedMethodAst()
    if (!method.ok) return undefined
    const body = method.value.body
    const last = body instanceof Ast.BodyBlock ? [...body.statements()].at(-1) : undefined
    const value =
      last instanceof Ast.ExpressionStatement ? Ast.unwrapGroups(last.expression) : undefined
    return value instanceof Ast.Ident ? value.code() : undefined
  })

  /** Give the line `statement`, which has no name, a new one, where it stands. */
  function nameLine(statement: Ast.MutableExpressionStatement, edit: MutableModule): Identifier {
    const name = newNameFor(asNodeId(statement.expression.externalId), edit)
    const documentation = statement.mutableDocumentationText().toString() || undefined
    const expression = statement.expression.take()
    statement.replace(Ast.Assignment.new(name, expression, { edit, documentation }))
    return name
  }

  /**
   * Delete and Connect Around: write each name at its port (the plan of `analyzeConnectAround`),
   * then delete the nodes `ids`, in one edit. If any port does not take its name, nothing changes
   * and the error is returned: no line is deleted while a use of its name is left.
   */
  function connectAroundAndDelete(
    ids: Iterable<NodeId>,
    reconnections: readonly { port: AstId; ident: Identifier }[],
  ) {
    return module.edit(async (edit) => {
      for (const { port, ident } of reconnections) {
        // A use with no editing widget (a `case` scrutinee, or inside a closed function frame's
        // lambda) takes the name directly, as a widget would.
        if (getPortPrimaryInstance(port) == null) {
          edit.replaceValue(port, Ast.Ident.new(edit, ident))
          continue
        }
        const result = await updatePortValue(port, Ast.Ident.new(edit, ident), edit)
        if (!result.ok) return result
      }
      const deleted = new Set<NodeId>()
      let resultRemoved = false
      for (const id of ids) {
        const node = db.nodeIdToNode.get(id)
        if (!node || (node.type === 'output' && isWrittenNothing(node.innerExpr))) continue
        // Read from the edit: the database is not updated with the reconnections above.
        const outerAst = edit.getVersion(node.outerAst)
        if (outerAst.isStatement()) {
          Ast.deleteFromParentBlock(outerAst)
          deleted.add(id)
          if (node.type === 'output') resultRemoved = true
        }
      }
      afterDeletingNodes(deleted, edit, resultRemoved)
      return Ok()
    })
  }

  /** Replace a node's expression, adding the imports it needs, in one edit; Err when nothing changed. */
  function setNodeContent(
    id: NodeId,
    content: string,
    withImports?: RequiredImport[] | undefined,
  ): Result {
    const node = db.nodeIdToNode.get(id)
    if (!node) return Err(`No node ${id}`)
    return module.edit((edit) => {
      const editExpr = edit.getVersion(node.innerExpr)
      editExpr.syncToCode(content)
      if (withImports) {
        // TODO: substituting conflicting names does not work (enso-org/enso#9356).
        module.addMissingImports(edit, withImports)
      }
      module.addDetectedImports(edit, editExpr)
      return Ok()
    })
  }

  /**
   * Set nodes' positions, displacing nothing (only {@link editLayout} lays out). The
   * lines of a frame given together are one move of that frame (see {@link setBodyNodePlaces}).
   * Call it at most once per frame per transaction, for the same reason as `editLayout`.
   */
  function writeNodePositions(moves: Iterable<readonly [NodeId, Vec2]>, edit?: MutableModule) {
    const byFrame = new Map<NodeId, Map<NodeId, Vec2>>()
    for (const [nodeId, position] of moves) {
      const host = db.nodeIdToNode.get(nodeId)?.frameHost
      if (host != null) {
        map.setIfUndefined(byFrame, host, () => new Map()).set(nodeId, position)
        continue
      }
      const metadata = module.mutableNodeMetadata(db.idFromExternal(nodeId), edit)
      if (!metadata) continue
      const oldPos = metadata.get('position')
      const newPos = scenePosition(position, oldPos ?? db.lastPlaces.lost(nodeId))
      if (!positionEquals(oldPos, newPos)) metadata.set('position', newPos)
    }
    for (const [host, positions] of byFrame) setBodyNodePlaces(host, positions, edit)
  }

  /**
   * A saved position in the scene, with the saved height of `saved`. A node that is put where it is
   * (the one that the others are aligned with) keeps all of `saved`, its contacts too.
   */
  function scenePosition(position: Vec2, saved: NodePositionMetadata | undefined) {
    if (saved && !saved.inFrame && saved.x === position.x && saved.y === position.y) return saved
    return normalizePosition({ ...position.xy(), h: saved?.h })
  }

  /** A saved place in a frame (marked as one), with the saved height of `saved`. */
  function framePlace(place: Vec2, saved: NodePositionMetadata | undefined) {
    return normalizePosition({ ...place.xy(), h: saved?.h, inFrame: true })
  }

  /** A place in a frame as the GUI saves it: clear of the frame's left border and of the row. */
  function clampBodyPlace(place: Vec2): Vec2 {
    return new Vec2(Math.max(BODY_MIN_X, place.x), Math.max(0, place.y))
  }

  /**
   * Save the places of the nodes whose saved position an undo of this client removed (see
   * `lastPlaces.ts`). Every layout edit of the user calls it first (`editLayout` does): what the edit
   * writes goes over it.
   */
  function saveLostPlaces(edit?: MutableModule, except?: ReadonlySet<NodeId>) {
    for (const [id, position] of db.lastPlaces.toSave()) {
      const metadata = module.mutableNodeMetadata(db.idFromExternal(id), edit)
      if (!metadata || metadata.get('position') || except?.has(id)) continue
      db.lastPlaces.saving(id)
      metadata.set('position', { ...position })
    }
  }

  /**
   * The least position a node may be moved to, in scene coordinates: for a node in a frame, the
   * frame's content origin (the drag stops at the frame's left edge and at the node's row);
   * `undefined` for any other node.
   */
  function nodePositionFloor(nodeId: NodeId): Vec2 | undefined {
    const host = db.nodeIdToNode.get(nodeId)?.frameHost
    const origin =
      host != null ? frames.openFrames.value.get(host)?.layout.contentOrigin : undefined
    return origin?.add(new Vec2(BODY_MIN_X, 0))
  }

  /**
   * Move lines of a host's frame to `positions` (scene coordinates). A line in a frame saves its
   * place relative to the frame's content origin, so moving the host rewrites nothing. (Every place
   * being relative is the reason for a path of its own; what the user sees is the same as for any
   * node.) The first place saved in a frame saves those of the frame's other lines too, at their
   * places in the stack (see `useFrames`' `bodyHomes`): a line without one is stacked below the
   * placed lines, and would jump. Every line given takes its new place, so the lines given are
   * moved as one: none of them is saved where it was. A line put where it is laid out (a click is a
   * drag that goes nowhere) is no move: if no line moves, nothing is written, and a frame no one
   * edited stays so. The lines are put on their places at once, as `updateMetadata` puts any other
   * node.
   */
  function setBodyNodePlaces(
    host: NodeId,
    positions: ReadonlyMap<NodeId, Vec2>,
    edit?: MutableModule,
  ) {
    const origin = frames.openFrames.value.get(host)?.layout.contentOrigin
    if (!origin) return
    const laidOut = frames.bodyPlaces(host)
    const places = new Map<NodeId, Vec2>()
    for (const [nodeId, position] of positions) {
      const place = clampBodyPlace(position.sub(origin))
      const current = laidOut.get(nodeId)
      if (!current || !clampBodyPlace(current).equals(place)) places.set(nodeId, place)
    }
    if (places.size === 0) return
    saveFramePlaces(host, places, edit)
    for (const [nodeId, place] of places) {
      const metadata = module.mutableNodeMetadata(db.idFromExternal(nodeId), edit)
      if (!metadata) continue
      const oldPos = metadata.get('position')
      const newPos = framePlace(place, oldPos)
      if (!positionEquals(oldPos, newPos)) metadata.set('position', newPos)
      const node = db.nodeIdToNode.get(nodeId)
      const absolute = origin.add(place)
      if (node && !node.position.equals(absolute)) node.position = absolute
    }
  }

  /**
   * Save the places of the lines of a host's frame that have none, except those of `except` (the
   * lines being given a place in the same update): once one line has a place, the lines without one
   * are stacked below it, and would jump. Each is saved at its place in the stack laid out at bare
   * sizes, from which the layout draws it where it is drawn now: growth stays draw-only, and a line
   * pushed by another's visualization comes back when it closes.
   */
  function saveFramePlaces(
    host: NodeId,
    except: ReadonlyMap<NodeId, unknown>,
    edit?: MutableModule,
  ) {
    for (const [id, current] of frames.bodyHomes(host)) {
      if (except.has(id)) continue
      const metadata = module.mutableNodeMetadata(db.idFromExternal(id), edit)
      // Whether it has a place is the node's: a saved scene position (of a line re-indented into
      // the frame) is no place in it (see `GraphDb.updateNodes`), and is overwritten.
      if (metadata && db.nodeIdToNode.get(id)?.framePosition == null)
        metadata.set('position', framePlace(clampBodyPlace(current), metadata.get('position')))
    }
  }

  /**
   * The places (as `position` metadata) of new lines of a host's frame put at `positions` (scene
   * coordinates), in the same order, to be saved with {@link editLayout}; `undefined` when the frame
   * is not open.
   */
  function newBodyNodePlaces(
    host: NodeId,
    positions: readonly Vec2[],
  ): NodePositionMetadata[] | undefined {
    const origin = frames.openFrames.value.get(host)?.layout.contentOrigin
    return (
      origin &&
      positions.map((position) => framePlace(clampBodyPlace(position.sub(origin)), undefined))
    )
  }

  /**
   * The least position a new line of a host's open frame is created at, in scene coordinates: the
   * column the frame's stacked lines stand in, below the node's row. (A line may be dragged further
   * left afterwards, see {@link nodePositionFloor}; a new one is not put there, where its name and
   * menu would be outside the frame.) `undefined` when the frame is not open.
   */
  function newBodyNodeFloor(host: NodeId): Vec2 | undefined {
    return frames.openFrames.value.get(host)?.layout.contentOrigin.add(new Vec2(BODY_LEFT, 0))
  }

  /** The areas of the lines of a host's open frame, as drawn (with their visualizations). */
  function frameBodyAreas(host: NodeId): Rect[] {
    const areas: Rect[] = []
    for (const line of frames.openFrames.value.get(host)?.frame.body ?? []) {
      const rect = nodeRects.get(asNodeId(line.externalId))
      if (rect) areas.push(rect)
    }
    return areas
  }

  /**
   * Start a move of the nodes `ids` by hand (a drag). Until it ends nothing is saved: the nodes are
   * drawn at drafts (see {@link dragNodePositions}). The drag starts from where each node is drawn: a
   * line of a frame drawn below its saved place, pushed by a line that grew, is taken from there, and
   * does not jump under the pointer. The frame's lines with no saved place keep their places in the
   * stack, as the first saved move will save them (see {@link saveFramePlaces}): they are drawn as
   * lines with saved places are.
   */
  function startNodesDrag(ids: Iterable<NodeId>) {
    const dragged = new Set(ids)
    const drafts = new Map<NodeId, Vec2>()
    const hosts = new Set<NodeId>()
    for (const id of dragged) {
      const host = db.nodeIdToNode.get(id)?.frameHost
      if (host == null || hosts.has(host)) continue
      hosts.add(host)
      const homes = frames.bodyHomes(host)
      for (const [line, place] of frames.bodyPlaces(host)) {
        if (dragged.has(line)) drafts.set(line, place)
        else if (db.nodeIdToNode.get(line)?.framePosition == null) {
          const home = homes.get(line)
          if (home) drafts.set(line, home)
        }
      }
    }
    frames.setDraftPlaces(drafts)
    setNodesDragged(dragged)
  }

  /**
   * Draw the nodes that are still dragged at `moves` (scene coordinates). A dragged node that is not
   * among them has left the drag, and is drawn at its place again.
   *
   * The position of a line of a frame is left to its frame's layout, which draws it at its draft
   * (`useFrames`): the layout is its only writer. Were the position also set here, as the content
   * origin plus the place, it could differ from the layout's (the host's position plus the row height
   * plus the place) by a rounding, with a row of fractional height (measured at a zoom other than
   * 100%), and the two would rewrite it in turn forever.
   */
  function dragNodePositions(moves: Iterable<readonly [NodeId, Vec2]>) {
    const drafts = new Map<NodeId, Vec2>()
    const lines = new Map<NodeId, Vec2>()
    const dragged = new Set<NodeId>()
    for (const [id, position] of moves) {
      dragged.add(id)
      const host = db.nodeIdToNode.get(id)?.frameHost
      if (host == null) {
        drafts.set(id, position)
        continue
      }
      const origin = frames.openFrames.value.get(host)?.layout.contentOrigin
      if (origin) lines.set(id, clampBodyPlace(position.sub(origin)))
    }
    for (const id of [...draggedNodes]) {
      if (dragged.has(id)) continue
      draggedNodes.delete(id)
      frames.dropDraftPlace(id)
    }
    frames.moveDraftPlaces(lines)
    db.setDrafts(drafts)
  }

  /**
   * The saved place of a node, by which a drag notices that something else moved it: in the scene, or
   * in its frame for a line (`undefined`: it has none there).
   */
  function savedPlaceOf(id: NodeId): Vec2 | undefined {
    const node = db.nodeIdToNode.get(id)
    return node?.frameHost != null ? node.framePosition : layoutRules.savedPlaceOf(id)
  }

  /**
   * End the drag: the drafts are dropped, and the nodes `moved` (those that ended away from where
   * they started) are moved by hand there, in one edit worked out from the graph without the drafts
   * (see {@link setNodePositions}). A node that did not move writes nothing: its place, or its lack of
   * one in its frame, is as before the drag, and so is where it is drawn.
   */
  function endNodesDrag(moved: Iterable<readonly [NodeId, Vec2]>) {
    frames.setDraftPlaces(new Map())
    db.setDrafts(new Map())
    setNodesDragged([])
    setNodePositions(moved)
  }

  /** A frame is being opened: its layout is being made (it is not among the open frames yet). */
  let openingFrame: NodeId | undefined
  /** The nodes in rows (or just put on one line) that are being laid out for their size. */
  let layingOutRows: ReadonlyMap<NodeId, unknown> | undefined
  function setNodesDragged(ids: Iterable<NodeId>) {
    draggedNodes.clear()
    for (const id of ids) draggedNodes.add(id)
  }

  /**
   * One edit of the layout by the user: what it opens, closes, resizes, moves, creates and removes,
   * **in one call**, before anything else of the edit is written. The nodes around it make room and
   * return in the same edit, and so in the same undo step.
   *
   * Call it once per outer transaction. It is worked out from the node database, which is updated only
   * when the transaction commits: a second call in the same edit would see the graph as it was before
   * the first, and write old places back.
   *
   * It is the only way to change a node's place: outside this file nothing writes a `position`
   * (`positionWrites.test.ts`).
   */
  function editLayout(change: LayoutEdit) {
    if (change.edit) return layoutRules.editIn(change)
    module.batchEdits(() => layoutRules.editIn(change))
    layoutRules.edited()
  }

  /** How long after its rows are opened or closed a node may take to be drawn. */
  const ROWS_DRAWN_MS = 500

  /** What differs between the two ways to keep nodes clear of what is open: see {@link layoutRules}. */
  interface LayoutRules {
    /**
     * {@link editLayout} inside a batch that is open already. `resizedTo` has the new places of
     * `changed` nodes, which are not moved by hand: they go on pushing.
     */
    editIn(change: LayoutEdit, resizedTo?: ReadonlyMap<NodeId, Vec2>): void
    /** A frame is about to be created on the node in `edit`, or an open one to get this size. */
    beforeFrameCreated(id: NodeId, edit: MutableModule): void
    beforeFrameResized(id: NodeId, size: { width: number; height: number } | undefined): void
    /** Rows of these nodes are about to be opened or closed; `inRows`: whether they are in rows then. */
    beforeRowsChanged(ids: readonly NodeId[], inRows: boolean): void
    /** The user is about to give a node another height. */
    beforeHeightChanged(id: NodeId): void
    /** The batch of an edit has ended: the nodes are drawn where it leaves them. */
    edited(): void
    moduleUpdated(update: Ast.ModuleUpdate): void
    /** The place in the scene by which a drag notices that something else moved the node. */
    savedPlaceOf(id: NodeId): Vec2 | undefined
    /** The positions to save for nodes that are placed automatically. */
    firstPositions(places: ReadonlyMap<NodeId, Vec2>): ReadonlyMap<NodeId, NodePositionMetadata>
    /** Whether the layout can be edited: see `useNodePlaces`' `isReady`. */
    isReady: Readonly<Ref<boolean>>
    /** The sizes to save of each node ({@link setNodeCachedAppearances}); `undefined`: none now. */
    sizesToCache: Readonly<Ref<ReadonlyMap<NodeId, CachedSizes> | undefined>>
    /**
     * Whether these are to be saved: the method has run since it was opened, or the user has edited the
     * layout. Until then nodes grow as the engine answers, and a project only opened must not change.
     */
    canSaveSizes: Readonly<Ref<boolean>>
    /** Whether the sizes that the picture depends on are known, measured or saved. */
    areSizesKnown: Readonly<Ref<boolean>>
    frameRelayout: Pick<ReturnType<typeof useFrameRelayout>, 'expectLayout'>
    rowsRelayout: Pick<ReturnType<typeof useRowsRelayout>, 'begin' | 'record'>
  }

  /** Every push is saved, in the edit that causes it or, for a size measured later, on its own. */
  function savedPushes(): LayoutRules {
    const displacement = createDisplacement({
      nodes: function* () {
        for (const [id, node] of db.nodeIdToNode.entries()) {
          // A node in a frame is laid out by its frame, which is part of its host's box.
          if (node.frameHost != null) continue
          yield {
            id,
            // Not where a drag draws it: a layout during the drag would save that.
            position: db.placeOf(id) ?? node.position,
            vis: node.vis,
            // The size the layout last gave the frame: its measured size may have changed since.
            frame: frameRelayout.laidOutSize(id),
            // A node being dragged is kept off by a frame or by rows that grow; with none involved it
            // is pushed as any node is.
            fixed:
              node.type === 'input' ||
              (draggedNodes.has(id) &&
                (frames.openFrames.value.size > 0 ||
                  openingFrame != null ||
                  layingOutRows != null)),
          }
        }
      },
      bareSize: (id) => {
        const laidOut = rowsRelayout.laidOutSize(id)
        const size = laidOut ?? bareSizeOf(id)
        // Laid out for its rows, but not yet for any size of them: it grows from one line.
        return laidOut == null && size && drawsInRows(id) && layingOutRows?.has(id) ?
            new Vec2(size.x, BODY_ROW_HEIGHT)
          : size
      },
      readDisplaced: (id, edit) =>
        module.mutableNodeMetadata(db.idFromExternal(id), edit)?.get('displaced'),
      write: (id, { position, displaced }, edit) => {
        writeNodePositions([[id, position]], edit)
        module.mutableNodeMetadata(db.idFromExternal(id), edit)?.set('displaced', displaced)
      },
    })

    function editIn(
      { changed, moved, created, createdIn, createdElsewhere, removed, edit }: LayoutEdit,
      resizedTo?: ReadonlyMap<NodeId, Vec2>,
    ) {
      saveLostPlaces(edit, removed)
      // A line of a frame is part of its host's box: the displacement does not see it, and a frame that
      // grows is laid out by `frameRelayout`.
      const isOutside = (id: NodeId) => !isFrameBodyNode(id)
      layOut(
        {
          changed: changed && new Map([...changed].filter(([id]) => isOutside(id))),
          moved: moved && new Map([...moved].filter(([id]) => isOutside(id))),
          removed: removed && new Set([...removed].filter(isOutside)),
        },
        edit,
      )
      const places = moved ?? resizedTo
      if (places) writeNodePositions(places, edit)
      // As for a moved line, the first place saved in a frame saves those of its other lines too.
      if (createdIn != null) saveFramePlaces(createdIn, new Map(), edit)
      for (const [ast, position] of [...(created ?? []), ...(createdElsewhere ?? [])])
        ast.mutableNodeMetadata().set('position', position)
    }

    /** Lay out around nodes about to change, recording the frame sizes the layout was given. */
    function layOut(change: GraphChange, edit?: MutableModule) {
      const { changed = new Map(), moved = new Map(), removed = new Set() } = change
      if (changed.size === 0 && moved.size === 0 && removed.size === 0) return
      displacement.layOut(change, edit)
      for (const [id, update] of changed)
        if ('frame' in update) frameRelayout.record(id, update.frame)
    }

    // A frame that changes size by itself (measured, a widget growing, a line added) makes room as
    // one opened does. The layout follows from the measurements: it is not a step to undo.
    const frameRelayout = useFrameRelayout({
      openHosts: () => frames.openFrames.value.keys(),
      isMeasured: frames.isMeasured,
      frameSize: (hostId) => frames.frameSize(hostId),
      layOut: (sizes) =>
        module.batchEdits(
          () => layOut({ changed: new Map(Array.from(sizes, ([id, frame]) => [id, { frame }])) }),
          'local:derivedMetadata',
        ),
    })

    /** The nodes in rows that are laid out by themselves (one in a frame is part of its frame). */
    function* openNodes(): Generator<NodeId> {
      // Most nodes are closed: nothing else of them is read, so that a change of it says nothing here.
      for (const [id, node] of db.nodeIdToNode.entries())
        if (drawsInRows(id) && node.frameHost == null && node.position.isFinite()) yield id
    }

    /**
     * Lay out around nodes for their size in rows, or on one line (`undefined`: by something that
     * brought its own layout). Returns whether that moved anything.
     */
    function layOutRows(sizes: ReadonlyMap<NodeId, Vec2 | undefined>): boolean {
      layingOutRows = sizes
      try {
        const moved = displacement.layOut({
          changed: new Map(
            Array.from(sizes, ([id, size]) => {
              const bare = size ?? bareSizeOf(id)
              return [id, bare ? { bare } : {}]
            }),
          ),
          // With a layout of its own already there, a node pushes nothing new.
          pushes: [...sizes.values()].some((size) => size != null),
        })
        for (const [id, size] of sizes) rowsRelayout.record(id, drawsInRows(id) ? size : undefined)
        return moved
      } finally {
        layingOutRows = undefined
      }
    }

    // An open node makes room as an open frame does, for all of its own size: see `useRowsRelayout`.
    const rowsRelayout = useRowsRelayout({
      openNodes,
      isOpen: (id) => (db.nodeIdToNode.has(id) ? drawsInRows(id) : undefined),
      measuredSize: (id) =>
        nodeState.nodeMeasuredInRows.get(id) === drawsInRows(id) ?
          nodeState.nodeBareSizes.get(id)
        : undefined,
      isSettled: (id) => {
        const expression = db.nodeIdToNode.get(id)?.innerExpr
        const info = expression && db.getExpressionInfo(expression.externalId)
        return info != null && (info.methodCall != null || info.payload.type !== 'Pending')
      },
      isSoleSelected: (id) => nodeState.nodeDetailedView.get(id),
      layOut(sizes, how) {
        let moved = false
        module.batchEdits(
          () => (moved = layOutRows(sizes)),
          how === 'action' ? 'local:userAction' : 'local:derivedMetadata',
        )
        return moved
      },
      holdStep: () => module.undoManager.holdStep(),
    })

    return {
      editIn,
      beforeFrameCreated: (_, edit) => saveLostPlaces(edit),
      beforeFrameResized: () => saveLostPlaces(),
      beforeRowsChanged: () => saveLostPlaces(),
      beforeHeightChanged: () => saveLostPlaces(),
      edited() {},
      moduleUpdated(update) {
        // An undo or redo has no origin of ours (nor does what the server changes, which is as good).
        if (update.origin == null) rowsRelayout.restored()
        else if (isLocalUserActionOrigin(update.origin))
          rowsRelayout.edited(nodesEditedIn(openNodes(), update.nodesAdded, update.nodesUpdated))
      },
      savedPlaceOf: (id) => db.placeOf(id),
      firstPositions: (places) => new Map(Array.from(places, ([id, place]) => [id, place.xy()])),
      isReady: ref(true),
      sizesToCache: shallowRef(),
      canSaveSizes: ref(false),
      areSizesKnown: ref(true),
      frameRelayout,
      rowsRelayout,
    }
  }

  /** A frame without what is not saved of it: see {@link FrameChange}. */
  const SETTLED: FrameChange = { withoutDrafts: true, withoutSelection: true }

  const nodesEditedBy = (...changed: Iterable<AstId>[]) =>
    nodesEditedIn(db.nodeIdToNode.keys(), ...changed)

  /** Those of the nodes `ids` whose line holds one of the `changed` ASTs. */
  function nodesEditedIn(ids: Iterable<NodeId>, ...changed: Iterable<AstId>[]): Set<NodeId> {
    const lines = new Map(Array.from(ids, (id) => [db.nodeIdToNode.get(id)!.outerAst.id, id]))
    const edited = new Set<NodeId>()
    if (lines.size === 0) return edited
    for (const id of changed.flatMap((ids) => [...ids])) {
      let ast = module.ast?.tryGet(id)
      while (ast && !lines.has(ast.id)) ast = ast.parent()
      if (ast) edited.add(lines.get(ast.id)!)
    }
    return edited
  }

  /** Whether the engine has run the method, and whether the user has edited it, since it was opened. */
  function useMethodState() {
    /** When its first run ended. */
    const ranAt = ref<number>()
    const hasEdited = ref(false)
    const top = () => proj.executionContext.getStackTop()
    watch(top, () => {
      ranAt.value = undefined
      hasEdited.value = false
    })
    const context = proj.executionContext
    // The engine does not say what it ran: until it has the method that is shown, that is the one that
    // was left. A run may fail before it has any value.
    const ended = () => {
      if (context.isStackSynced()) ranAt.value ??= Date.now()
    }
    context.on('executionComplete', ended)
    context.on('executionFailed', ended)
    onScopeDispose(() => {
      context.off('executionComplete', ended)
      context.off('executionFailed', ended)
    })
    // It may have ended before this store was made.
    if (context.hasRunStack()) ended()
    return { ranAt, hasEdited }
  }

  /**
   * The sizes that nodes are laid out with by {@link derivedPushes}: on one line, and in rows. Those of
   * now, without what only selecting the node adds, and those it last had the other way.
   */
  function useRowSizes() {
    const measuredIn = (rows: boolean) =>
      useSizesWithoutSelection({
        isOpen: (id) => nodeState.nodeMeasuredInRows.get(id) === rows,
        measuredSize: (id) => nodeState.nodeBareSizes.get(id),
        isSoleSelected: (id) => nodeState.nodeDetailedView.get(id),
        unselectedCounts: true,
      })
    const [onLine, inRows] = [measuredIn(false), measuredIn(true)]
    /** Also of nodes that are gone: they may come back. */
    const [lastLine, lastRows] = [new Map<NodeId, Vec2>(), new Map<NodeId, Vec2>()]
    const changedAt = shallowReactive(new Map<NodeId, number>())

    function get(id: NodeId) {
      const isMeasuredInRows = nodeState.nodeMeasuredInRows.get(id)
      const [line, rows] = [onLine.get(id), inRows.get(id)]
      if (line && !isMeasuredInRows) lastLine.set(id, line)
      if (rows && isMeasuredInRows) lastRows.set(id, rows)
      const isMeasured = nodeState.nodeBareSizes.has(id)
      const drawn = drawsInRows(id)
      if (!drawn && !isMeasuredInRows)
        return { bare: isMeasured ? line : undefined, rows: undefined, isMeasured }
      // Its first line, as wide as it was on one line, here or when it was saved.
      const width =
        lastLine.get(id)?.x ?? db.nodeIdToNode.get(id)?.cachedAppearance?.bareSize?.width ?? rows?.x
      return {
        bare: isMeasured && width != null ? new Vec2(width, BODY_ROW_HEIGHT) : undefined,
        rows: drawn ? lastRows.get(id) : undefined,
        isMeasured: isMeasured && drawn === isMeasuredInRows,
      }
    }

    return {
      get,
      /** The whole node as {@link bareSizeOf} has it. */
      unselectedSize(id: NodeId): Vec2 | undefined {
        const { bare, rows } = get(id)
        return (openingFrame !== id && rows) || bare
      },
      lastRows: (id: NodeId) =>
        db.nodeIdToNode.get(id)?.argumentRows ? (lastRows.get(id) ?? get(id).bare) : undefined,
      edited(id: NodeId) {
        onLine.edited(id)
        inRows.edited(id)
      },
      /** The rows of the node are being changed: until it is drawn. A line in a frame counts for its host. */
      rowsChanged: (id: NodeId) =>
        void changedAt.set(db.nodeIdToNode.get(id)?.frameHost ?? id, Date.now()),
      isChanging: (id: NodeId) => Date.now() - (changedAt.get(id) ?? -Infinity) <= ROWS_DRAWN_MS,
    }
  }

  /** The user's edits save homes; the pushes follow from them on each client (`nodePlaces.ts`). */
  function derivedPushes(): LayoutRules {
    db.savesHomes = true
    // Before the first layout, which reads it.
    const sizes = useRowSizes()
    unselectedSizeOf = sizes.unselectedSize
    const { ranAt, hasEdited } = useMethodState()
    const canSaveSizes = computed(() => ranAt.value != null || hasEdited.value)
    const places = useNodePlaces(nodesToDerive, (places) => db.setPlaces(places), {
      /** Nodes grow for what the engine answers. What the user does ends that. */
      arrivalEnd: (measuredAt) =>
        hasEdited.value ? -Infinity
        : ranAt.value == null ? Infinity
        : Math.max(measuredAt, ranAt.value) + ARRIVAL_MS,
      method: () => nodesOfMethod.value,
    })
    onScopeDispose(module.beforeEditApplied(convertWithCode))

    function* nodesToDerive(): Generator<PlacesNode> {
      for (const [id, node] of db.nodeIdToNode.entries()) {
        // A node in a frame is laid out by its frame, which is part of its host's box.
        if (node.frameHost != null) continue
        const { home, vis, frameSize, argumentRows } = node
        const frame = db.getOpenNodeFrame(id)
        const lines = frame?.body.map((line) => {
          const lineId = asNodeId(line.externalId)
          const node = db.nodeIdToNode.get(lineId)
          return [lineId, node?.vis, node?.framePosition]
        })
        const { bare, rows, isMeasured: isDrawn } = sizes.get(id)
        const isMeasured = isDrawn && (!frame || frames.isMeasured(id))
        yield {
          id,
          home,
          displaced: home && !home.home ? node.rootExpr.nodeMetadata.get('displaced') : undefined,
          bare,
          rows,
          vis,
          frame: frame && frames.frameExtent(id, undefined, SETTLED),
          draftFrame:
            frame && frames.hasDrafts(id, frame) ?
              frames.frameExtent(id, undefined, { withoutSelection: true })
            : undefined,
          isMeasured,
          inRows: isInRows(id),
          isChanging: sizes.isChanging(id),
          // (Not read otherwise: what is written there lays nothing out again.)
          cached: isMeasured ? undefined : node.cachedAppearance,
          fixed: node.type === 'input',
          savedSize: JSON.stringify([
            [vis?.visible, vis?.width, vis?.height, argumentRows],
            ...(frame ? [frameSize, lines] : []),
          ]),
        }
      }
    }

    /**
     * A node whose saved position an undo of another client removed is only drawn at its last place
     * (`lastPlaces.ts`): written here, the redo of that client would do nothing. Unless it is `put`
     * somewhere by this edit.
     */
    function writeHomes(
      homes: ReadonlyMap<NodeId, NodePlace>,
      edit: MutableModule | undefined,
      put?: { has(id: NodeId): boolean },
    ) {
      for (const [id, place] of homes) {
        const metadata = module.mutableNodeMetadata(db.idFromExternal(id), edit)
        if (!metadata) continue
        const saved = metadata.get('position')
        const lost = saved ? undefined : db.lastPlaces.lost(id)
        if (lost && !put?.has(id)) continue
        const position = homePosition(place, (saved ?? lost)?.h)
        if (!positionEquals(saved, position)) metadata.set('position', position)
        if (metadata.get('displaced')) metadata.set('displaced', undefined)
      }
    }

    function homePosition({ home, contacts, earlier }: NodePlace, h: number | undefined) {
      const byNode = contacts.map(({ id, gap }) => ({ id: id as NodeId, gap }))
      return normalizePosition({ ...home, h, home: true, contacts: byNode, earlier })
    }

    function saveHomes(change: PlacesEdit, edit?: MutableModule) {
      const homes = places.edit(change)
      const { moved, changed } = change
      writeHomes(homes, edit, {
        has: (id) => moved?.has(id) === true || changed?.get(id)?.left != null,
      })
      return homes
    }

    /**
     * What the user writes into the code of an old method makes room in it, by the nodes that are open.
     * That is lost when only the code is saved: the places that are saved are those from before. So such
     * an edit gives the nodes their homes, as an edit of the layout does.
     */
    function convertWithCode(edit: MutableModule, origin: Origin = defaultLocalOrigin) {
      const [was, now] = [methodAst.value, getExecutedMethodAst(edit)]
      if (!isLocalUserActionOrigin(origin) || !places.isOpenAndOld()) return
      if (!was.ok || !now.ok || was.value.code() === now.value.code()) return
      // The nodes that it leaves in the method. It may have replaced the root of one.
      const roots = new Map<NodeId, AstId | undefined>()
      for (const { pattern } of now.value.argumentDefinitions)
        roots.set(asNodeId(pattern.node.externalId), pattern.node.id)
      for (const line of now.value.bodyExpressions()) {
        const id = nodeIdFromOuterAst(line)
        if (id != null) roots.set(id, nodeRootExpr(line).root?.id)
      }
      for (const [id, place] of places.edit({ converts: true })) {
        const metadata = module.mutableNodeMetadata(roots.get(id), edit)
        const saved = metadata?.get('position')
        // (Not one that the edit itself has put somewhere.)
        if (!metadata || !saved || saved.home || saved.inFrame) continue
        metadata.set('position', homePosition(place, saved.h))
        if (metadata.get('displaced')) metadata.set('displaced', undefined)
      }
    }

    /** The sizes that hosts have after an edit of the lines in their frames. */
    function framesAfter({ moved, removed }: LayoutEdit): Map<NodeId, PlacesChange> {
      const places = new Map<NodeId, Map<NodeId, Vec2>>()
      for (const [id, position] of moved ?? []) {
        const host = db.nodeIdToNode.get(id)?.frameHost
        const layout = host != null ? frames.openFrames.value.get(host)?.layout : undefined
        if (host == null || !layout) continue
        const place = clampBodyPlace(position.sub(layout.contentOrigin))
        // The other lines are saved where they are with it (`saveFramePlaces`).
        map.setIfUndefined(places, host, () => frames.bodyHomes(host)).set(id, place)
      }
      const hosts = new Set(places.keys())
      for (const id of removed ?? []) {
        const host = db.nodeIdToNode.get(id)?.frameHost
        if (host != null && !removed?.has(host)) hosts.add(host)
      }
      return new Map(
        Array.from(hosts, (host) => {
          const change: FrameChange = { ...SETTLED, places: places.get(host) ?? new Map() }
          if (removed) change.removed = removed
          return [host, { frame: frames.frameExtent(host, undefined, change) }]
        }),
      )
    }

    return {
      editIn(change, resizedTo) {
        const { changed, moved, created, createdIn, createdElsewhere, removed, leaving, edit } =
          change
        hasEdited.value = true
        saveLostPlaces(edit, removed)
        const isOutside = ([id]: readonly [NodeId, unknown]) => !isFrameBodyNode(id)
        const nodes = framesAfter(change)
        for (const [id, { position, ...changes }] of [...(changed ?? [])].filter(isOutside))
          nodes.set(id, {
            ...('vis' in changes ? { vis: changes.vis } : {}),
            // Closed, the frame gives way to the node's rows, if it has them.
            ...('frame' in changes ?
              { frame: changes.frame, rows: changes.frame ? undefined : sizes.lastRows(id) }
            : {}),
            left: position?.x,
          })
        const newNodes = Array.from(created ?? [], ([ast, position]) => ({ ast, position })).filter(
          ({ position }) => !position.inFrame,
        )
        const homes = saveHomes(
          {
            changed: nodes,
            moved: new Map([...(moved ?? [])].filter(isOutside)),
            created: new Map(
              newNodes.map(({ ast, position }) => [
                asNodeId(ast.externalId),
                {
                  place: Vec2.FromXY(position),
                  size: DEFAULT_NODE_SIZE,
                  vis: ast.nodeMetadata.get('visualization'),
                },
              ]),
            ),
            removed,
          },
          edit,
        )
        const lines = [...(moved ?? []), ...(resizedTo ?? [])].filter((move) => !isOutside(move))
        if (lines.length > 0) writeNodePositions(lines, edit)
        // As for a moved line, the first place saved in a frame saves those of its other lines too.
        if (createdIn != null) saveFramePlaces(createdIn, new Map(), edit)
        for (const [ast, position] of created ?? []) {
          const place = homes.get(asNodeId(ast.externalId))
          const saved = place && !position.inFrame ? homePosition(place, position.h) : position
          ast.mutableNodeMetadata().set('position', saved)
        }
        for (const [ast, position] of createdElsewhere ?? [])
          ast
            .mutableNodeMetadata()
            .set('position', { x: Math.round(position.x), y: Math.round(position.y), home: true })
        // In the function they are moved into, nothing pushes them: they are at home as drawn here.
        const drawn = Array.from(leaving ?? [], (id): [NodeId, NodePlace] => {
          const { x, y } = db.placeOf(id) ?? Vec2.Zero
          const home = { x: Math.round(x), y: Math.round(y) }
          return [id, { home, contacts: [], earlier: undefined }]
        })
        writeHomes(new Map(drawn), edit)
      },
      beforeFrameCreated(id, edit) {
        hasEdited.value = true
        saveLostPlaces(edit)
        // Its size is not known before the function is in the graph: only that it is open.
        saveHomes({ changed: new Map([[id, { frame: Vec2.Zero }]]) }, edit)
      },
      beforeFrameResized(id, userSize) {
        hasEdited.value = true
        saveLostPlaces()
        const frame = frames.frameExtent(id, undefined, { ...SETTLED, userSize })
        saveHomes({ changed: new Map([[id, { frame }]]) })
      },
      beforeHeightChanged(id) {
        hasEdited.value = true
        saveLostPlaces()
        const node = db.nodeIdToNode.get(id)?.frameHost ?? id
        saveHomes({ changed: new Map([[node, { resizes: true }]]) })
      },
      beforeRowsChanged(ids, inRows) {
        hasEdited.value = true
        saveLostPlaces()
        // How large they will be is not known before they are drawn; on one line, it is. (So a node that
        // comes back when rows inside this one are closed may lie on one that was dropped in its way.)
        const changed = new Map<NodeId, PlacesChange>()
        for (const id of ids) {
          const host = db.nodeIdToNode.get(id)?.frameHost
          const rows = inRows ? (sizes.get(id).rows ?? sizes.get(id).bare) : undefined
          changed.set(host ?? id, host != null ? { resizes: true } : { rows, resizes: true })
        }
        saveHomes({ changed })
      },
      edited: () => places.derive(),
      moduleUpdated(update) {
        const { origin, metadataUpdated, widgetMetadataUpdated } = update
        if (origin != null && isLocalUserActionOrigin(origin)) {
          const edited = nodesEditedBy(update.nodesAdded, update.nodesUpdated)
          if (edited.size > 0) hasEdited.value = true
          for (const id of edited) sizes.edited(id)
        }
        // Rows, also of a nested call, by an edit, an undo or another client.
        const toggled = metadataUpdated.flatMap(({ id, changes }) =>
          changes.has('argumentRows') ? [id] : [],
        )
        if (toggled.length > 0 || widgetMetadataUpdated.size > 0)
          for (const id of nodesEditedBy(toggled, widgetMetadataUpdated)) sizes.rowsChanged(id)
      },
      savedPlaceOf(id) {
        const home = db.nodeIdToNode.get(id)?.home
        return home && Vec2.FromXY(home)
      },
      firstPositions(moved) {
        const homes = places.edit({ moved })
        // Only their own: no other node is moved off the undo stack.
        return new Map(
          Array.from(moved, ([id, { x, y }]) => {
            const home = { x: Math.round(x), y: Math.round(y) }
            const place = homes.get(id) ?? { home, contacts: [], earlier: undefined }
            return [id, homePosition(place, undefined)]
          }),
        )
      },
      isReady: places.isReady,
      sizesToCache: places.sizes,
      canSaveSizes,
      areSizesKnown: computed(() => {
        const method = methodAst.value
        return method.ok && nodesOfMethod.value === method.value.id && places.areSizesKnown.value
      }),
      // A frame that is measured, or grows, makes room by that: there is nothing to lay out.
      frameRelayout: { expectLayout() {} },
      // Likewise rows.
      rowsRelayout: { begin() {}, record() {} },
    }
  }

  /** {@link bareSizeOf} without what only selecting the node adds, where that matters: `derivedPushes`. */
  let unselectedSizeOf = bareSizeOf
  const layoutRules: LayoutRules = savesHomes ? derivedPushes() : savedPushes()
  const { frameRelayout, rowsRelayout } = layoutRules

  /**
   * A node's measured size without its visualization. While it is measured in rows only, though it is
   * on one line by now, it is as high as a line (its width there is not known yet).
   */
  function bareSizeOf(id: NodeId): Vec2 | undefined {
    const size = nodeState.nodeBareSizes.get(id)
    if (!size || !nodeState.nodeMeasuredInRows.get(id)) return size
    return drawsInRows(id) && openingFrame !== id ? size : new Vec2(size.x, BODY_ROW_HEIGHT)
  }

  /**
   * Whether the node is a line of a function frame: laid out by its frame, and its value is in
   * scope only there (see `GraphDb.blockOf`).
   */
  function isFrameBodyNode(nodeId: NodeId | undefined): boolean {
    return nodeId != null && db.nodeIdToNode.get(nodeId)?.frameHost != null
  }

  /**
   * Set a node's metadata. The file keeps a node's metadata only with its position, so a line of a
   * frame with no place yet is given its place in the stack, and the frame's other lines theirs
   * (see {@link saveFramePlaces}), in the same update as `write`: no client sees the stack between.
   * (A path of its own because only a frame's lines are drawn without a saved position.) `changes`
   * says whether `write` would change anything: a write that changes nothing saves no places.
   */
  function setNodeMetadata(
    nodeId: NodeId,
    changes: (metadata: Ast.MutableNodeMetadata) => boolean,
    write: (metadata: Ast.MutableNodeMetadata) => void,
  ) {
    const metadata = module.mutableNodeMetadata(db.idFromExternal(nodeId))
    if (!metadata || !changes(metadata)) return
    const host = db.nodeIdToNode.get(nodeId)?.frameHost
    const saved = metadata.get('position')
    const place =
      host != null && db.nodeIdToNode.get(nodeId)?.framePosition == null ?
        frames.bodyHomes(host).get(nodeId)
      : undefined
    if (host == null || place == null) return write(metadata)
    module.batchEdits(() => {
      saveFramePlaces(host, new Map([[nodeId, place]]))
      metadata.set('position', framePlace(clampBodyPlace(place), saved))
      write(metadata)
    })
  }

  /**
   * Whether the node's arguments are drawn in rows: it is open, and no function frame hangs from it
   * (a frame hangs from the node's single line).
   */
  function isInRows(nodeId: NodeId): boolean {
    return db.nodeIdToNode.get(nodeId)?.argumentRows === true && db.getOpenNodeFrame(nodeId) == null
  }

  /**
   * Whether the node has rows: it is open, and it is a call that shows an argument. An open node
   * keeps its choice while something else is written in it, and is laid out as any other then.
   */
  function drawsInRows(nodeId: NodeId): boolean {
    return isInRows(nodeId) && nodeState.nodeShowsArguments.get(nodeId)
  }

  /**
   * Whether the node's rows can be opened or closed: its call shows an argument (an open node can
   * always be closed), and no function frame hangs from it.
   */
  function canOpenRows(nodeId: NodeId): boolean {
    const node = db.nodeIdToNode.get(nodeId)
    if (!node || db.getOpenNodeFrame(nodeId) != null) return false
    return node.argumentRows || nodeState.nodeShowsArguments.get(nodeId)
  }

  /** Put the arguments of the nodes that can be opened in rows, or on one line: one undo step. */
  function setArgumentRows(nodeIds: Iterable<NodeId>, open: boolean) {
    const changed = [...nodeIds].filter(
      (id) => canOpenRows(id) && db.nodeIdToNode.get(id)?.argumentRows !== open,
    )
    if (changed.length === 0) return
    changingRows(changed, open, () => {
      for (const id of changed)
        setNodeMetadata(
          id,
          (metadata) => (metadata.get('argumentRows') === true) !== open,
          (metadata) => metadata.set('argumentRows', open ? true : undefined),
        )
    })
  }

  /** Open all the nodes that can be opened if any of them is closed, else close them. */
  function toggleArgumentRows(nodeIds: Iterable<NodeId>) {
    const ids = [...nodeIds].filter(canOpenRows)
    setArgumentRows(
      ids,
      ids.some((id) => db.nodeIdToNode.get(id)?.argumentRows !== true),
    )
  }

  /**
   * Put the arguments of `call`, a call that is an argument in the node, in rows or on one line. The
   * choice is saved on the call.
   */
  function setCallRows(nodeId: NodeId, call: AstId, open: boolean) {
    const ast = module.ast?.tryGet(call)
    if (ast == null || savedCallOpen(ast) === open) return
    // Closed, it is written rather than removed: Yjs may not bring a removed key back on undo.
    changingRows([nodeId], isInRows(nodeId), () =>
      module.setWidgetMetadata(call, ARGUMENT_ROWS_KEY, { open }),
    )
  }

  /**
   * Do `write`, which changes the rows of these nodes, as one undo step that takes in the room they
   * then make (see `useRowsRelayout`). `inRows` is whether they are in rows afterwards.
   */
  function changingRows(nodeIds: readonly NodeId[], inRows: boolean, write: () => void) {
    const release = module.undoManager.holdStep()
    try {
      // A line of a frame changes the size of its frame, which makes the room.
      rowsRelayout.begin(
        nodeIds.filter((id) => !isFrameBodyNode(id)),
        inRows,
      )
      module.batchEdits(() => {
        layoutRules.beforeRowsChanged(nodeIds, inRows)
        write()
      })
      layoutRules.edited()
    } finally {
      release()
    }
  }

  function setNodeHeight(nodeId: NodeId, height: number | undefined) {
    const positionOf = (metadata: Ast.MutableNodeMetadata) =>
      metadata.get('position') ?? db.lastPlaces.lost(nodeId)
    setNodeMetadata(
      nodeId,
      (metadata) => {
        const pos = positionOf(metadata)
        // A node with no position has its height saved once it has one; a line of a frame has one
        // as it is laid out.
        return pos != null ? pos.h !== height : isFrameBodyNode(nodeId)
      },
      (metadata) =>
        module.batchEdits(() => {
          layoutRules.beforeHeightChanged(nodeId)
          const pos = positionOf(metadata)
          if (pos && pos.h !== height)
            metadata.set('position', normalizePosition({ ...pos, h: height }))
        }),
    )
  }

  function setNodeDisplayMode(nodeId: NodeId, mode: 'expanded' | 'collapsed') {
    setNodeMetadata(
      nodeId,
      (metadata) => metadata.get('displayMode') !== mode,
      (metadata) => metadata.set('displayMode', mode),
    )
  }

  function overrideNodeColor(nodeId: NodeId, color: string | undefined) {
    setNodeMetadata(
      nodeId,
      (metadata) => metadata.get('colorOverride') !== color,
      (metadata) => metadata.set('colorOverride', color),
    )
  }

  function getNodeColorOverride(node: NodeId) {
    return db.nodeIdToNode.get(node)?.colorOverride ?? undefined
  }

  /**
   * Save nodes' computed appearance in their metadata. This is derived data, so it is written off
   * the undo stack. `sizes` are saved with it, and are apart from it: a node that is in only one of
   * the two keeps what is saved of the other.
   */
  function setNodeCachedAppearances(
    appearances: ReadonlyMap<NodeId, CachedAppearance>,
    sizes: ReadonlyMap<NodeId, CachedSizes> = new Map(),
  ) {
    module.batchEdits(() => {
      for (const nodeId of new Set([...appearances.keys(), ...sizes.keys()])) {
        const metadata = module.mutableNodeMetadata(db.idFromExternal(nodeId))
        const { bareSize, openSize, ...look } = metadata?.get('cachedAppearance') ?? {}
        const size = sizes.get(nodeId) ?? { bareSize, openSize }
        const cached = {
          ...(size.bareSize ? { bareSize: size.bareSize } : {}),
          ...(size.openSize ? { openSize: size.openSize } : {}),
          ...(appearances.get(nodeId) ?? look),
        }
        const isEmpty = !appearances.has(nodeId) && Object.keys(cached).length === 0
        metadata?.set('cachedAppearance', isEmpty ? undefined : cached)
      }
    }, 'local:derivedMetadata')
  }

  /**
   * Set nodes' visualization metadata, making room for a visualization that grows and letting the
   * neighbours back when it shrinks, in the same edit. `left` is a node's new left edge: the left
   * resize handle changes a width and a horizontal place together.
   *
   * A layout edit ({@link editLayout}): once per outer transaction, with every node in one call.
   */
  function setNodesVisualization(
    updates: Iterable<readonly [NodeId, Partial<VisualizationMetadata>, left?: number | undefined]>,
  ) {
    const changes = new Map<NodeId, { vis: VisualizationMetadata | undefined; position?: Vec2 }>()
    const places = new Map<NodeId, Vec2>()
    for (const [nodeId, update, left] of updates) {
      const metadata = module.mutableNodeMetadata(db.idFromExternal(nodeId))
      if (!metadata) continue
      const saved = metadata.get('visualization')
      const data = Object.assign({ ...VIS_METADATA_DEFAULTS }, saved, update)
      const vis = visMetadataEquals(data, VIS_METADATA_DEFAULTS) ? undefined : data
      const place = left != null ? placeWithoutGrowth(nodeId) : undefined
      const position = place && new Vec2(left!, place.y)
      // What is as it was makes no step of the undo stack.
      const isSame = vis && saved ? visMetadataEquals(vis, saved) : !vis && !saved
      if (isSame && (!position || position.equals(place))) continue
      if (position) places.set(nodeId, position)
      changes.set(nodeId, { vis, ...(position ? { position } : {}) })
    }
    if (changes.size === 0) return
    module.batchEdits(() => {
      // Lay out first: until this edit commits, the node database describes the graph as it was.
      layoutRules.editIn({ changed: withHostFrames(changes) }, places)
      for (const [nodeId, { vis }] of changes)
        module.mutableNodeMetadata(db.idFromExternal(nodeId))?.set('visualization', vis)
    })
    layoutRules.edited()
  }

  /** Where a node is in the scene, for a line of a frame when nothing in the frame has grown. */
  function placeWithoutGrowth(nodeId: NodeId): Vec2 | undefined {
    const host = db.nodeIdToNode.get(nodeId)?.frameHost
    if (host == null) return db.placeOf(nodeId)
    const place = frames.bodyHomes(host).get(nodeId)
    return place && frames.openFrames.value.get(host)?.layout.contentOrigin.add(place)
  }

  /**
   * A body node of a function frame is not laid out itself (its frame places it), but its
   * visualization changes the size of the frame, so the layout takes the frame's new size for its
   * host. The changes of the body nodes are replaced by that.
   */
  function withHostFrames<C extends { vis: VisualizationMetadata | undefined }>(
    changes: ReadonlyMap<NodeId, C>,
  ): ReadonlyMap<NodeId, NodeChange> {
    const overrides = new Map<NodeId, VisualizationMetadata | undefined>()
    const hosts = new Set<NodeId>()
    for (const [id, { vis }] of changes) {
      const host = db.nodeIdToNode.get(id)?.frameHost
      if (host == null) continue
      overrides.set(id, vis)
      hosts.add(host)
    }
    if (hosts.size === 0) return changes
    const laidOut = new Map<NodeId, NodeChange>()
    for (const [id, change] of changes) if (!overrides.has(id)) laidOut.set(id, change)
    for (const host of hosts) {
      if (!db.nodeIdToNode.get(host)?.frame?.open) continue
      laidOut.set(host, { ...laidOut.get(host), frame: frames.frameSize(host, overrides) })
    }
    return laidOut
  }

  function setNodeVisualization(
    nodeId: NodeId,
    update: Partial<VisualizationMetadata>,
    left?: number,
  ) {
    setNodesVisualization([[nodeId, update, left]])
  }

  /**
   * Move nodes by hand (a finished drag, Align, Spacing, Tidy up). The nodes they were pushing
   * return, and every node given forgets the place it was pushed from, even one whose position
   * does not change.
   *
   * A layout edit ({@link editLayout}): once per outer transaction, with every node in one call.
   */
  function setNodePositions(moves: Iterable<readonly [NodeId, Vec2]>) {
    const moved = new Map(moves)
    if (moved.size > 0) editLayout({ moved })
  }

  /**
   * Set the function frame of a node: open or closed, and the sampled call. Opening and closing
   * make room for the frame as a visualization does, in the same edit; a change of the call alone
   * is view state, kept off the undo stack.
   */
  function setNodeFrame(nodeId: NodeId, frame: { open: boolean; call: number }) {
    const node = db.nodeIdToNode.get(nodeId)
    if (!node || node.frameHost != null) return
    const openChanges = (node.frame?.open ?? false) !== frame.open
    // Two keys: the open flag is a step of the undo stack, the call is not (a step through the calls
    // must not stand between the opening and its undo, nor conflict with another client's opening).
    if (openChanges || node.frame == null) {
      // Closed, its rows are drawn again, and make room.
      if (openChanges && !frame.open && node.argumentRows) rowsRelayout.begin([nodeId], true)
      module.batchEdits(() => {
        if (openChanges) {
          let size: Vec2 | undefined
          if (frame.open) openingFrame = nodeId
          try {
            size = frame.open ? frames.frameSize(nodeId) : undefined
            // The frame hangs from one line: a node in rows is put on it.
            const bare = frame.open && node.argumentRows ? bareSizeOf(nodeId) : undefined
            layoutRules.editIn({
              changed: new Map([[nodeId, { frame: size, ...(bare ? { bare } : {}) }]]),
            })
          } finally {
            openingFrame = undefined
          }
          if (frame.open) rowsRelayout.record(nodeId, undefined)
          // No size yet (the host is not placed): lay the frame out once it can be sized, rather
          // than take that first size for the layout of a project just loaded.
          if (frame.open && size == null) frameRelayout.expectLayout(nodeId)
        }
        module.mutableNodeMetadata(db.idFromExternal(nodeId))?.set('frame', { open: frame.open })
      })
      layoutRules.edited()
    }
    if (frame.call !== (node.frame?.call ?? 1)) {
      module.batchEdits(() => {
        module.mutableNodeMetadata(db.idFromExternal(nodeId))?.set('frameCall', frame.call)
      }, 'local:derivedMetadata')
    }
  }

  /**
   * Create a node's function: `write` writes the lambda into an argument of the node's call, and
   * the node's frame is marked open in the same edit, so one undo removes the lambda and the frame.
   * The frame cannot be sized before the lambda is in the graph: its first measured size is laid
   * out as an opening, pushing the nodes in its way.
   *
   * Writing an argument usually replaces the node's root expression (the call becomes the
   * function of a new application, which takes a copy of the root's metadata). So the mark is set
   * on the root before `write` runs, to be copied with it, and on the root the line has afterwards:
   * the new root shows the frame (`GraphDb.updateNodeStructure` reads it), and the undo, which
   * brings the old root back, reports the mark's removal from it as any metadata update. The node
   * holds the lambda from the moment it holds the mark, so the stale-metadata clearing never sees
   * one without the other.
   */
  function createNodeFrame(
    nodeId: NodeId,
    write: (edit: MutableModule) => UpdateResult | Promise<UpdateResult>,
  ): UpdateResult | Promise<UpdateResult> {
    const node = db.nodeIdToNode.get(nodeId)
    // A body line holds no frame of its own (no nesting yet): see `setNodeFrame`.
    if (!node || node.frameHost != null) return Err('This node cannot hold a function frame.')
    const line = node.outerAst
    const result = module.edit((edit) => {
      layoutRules.beforeFrameCreated(nodeId, edit)
      module.mutableNodeMetadata(db.idFromExternal(nodeId), edit)?.set('frame', { open: true })
      const mark = (result: UpdateResult): UpdateResult => {
        if (!result.ok) return result
        const root = nodeRootExpr(edit.getVersion(line)).root
        const metadata = module.mutableNodeMetadata(root?.id, edit)
        if (metadata == null) return Err('The node is no longer in the module.')
        metadata.set('frame', { open: true })
        return result
      }
      const result = write(edit)
      return result instanceof Promise ? result.then(mark) : mark(result)
    })
    const written = (result: UpdateResult) => {
      if (result.ok) frameRelayout.expectLayout(nodeId)
      return result
    }
    return result instanceof Promise ? result.then(written) : written(result)
  }

  /**
   * Save the size the user gave a frame (`undefined`: automatic). It is a step of the undo stack,
   * like the open flag: the frame laid out by its size is what an undo goes back to.
   */
  function setNodeFrameSize(nodeId: NodeId, size: { width: number; height: number } | undefined) {
    const node = db.nodeIdToNode.get(nodeId)
    if (!node || node.frameHost != null) return
    frames.setDraftSize(nodeId, undefined)
    if (node.frameSize?.width === size?.width && node.frameSize?.height === size?.height) return
    const saved = size && clampFrameSize(size)
    module.batchEdits(() => {
      layoutRules.beforeFrameResized(nodeId, saved)
      module.mutableNodeMetadata(db.idFromExternal(nodeId))?.set('frameSize', saved)
    })
    layoutRules.edited()
  }

  // The engine samples the chosen call of each open frame's lambda: tell it when a frame opens,
  // closes or changes its call, whoever changed the metadata (this view, undo, another client).
  const sampledCalls = computed(() => {
    const calls = new Map<ExternalId, number>()
    for (const [id, node] of db.nodeIdToNode.entries()) {
      if (node.frameHost != null || !node.frame?.open) continue
      const frame = db.getNodeFrame(id)
      if (frame) calls.set(frame.lambdaId, node.frame.call)
    }
    return calls
  })
  watch(
    sampledCalls,
    (now, before) => {
      for (const [id, call] of now)
        if (before?.get(id) !== call) proj.executionContext.setCallSample(id, call)
      for (const id of before?.keys() ?? [])
        if (!now.has(id)) proj.executionContext.setCallSample(id, null)
    },
    { immediate: true },
  )
  // When the lambda ran fewer times than the call chosen (the input shrank), the frame moves to the
  // last call that ran. Only the answer to the frame's own call counts: the execution context
  // keeps any other from deciding anything. Not when the count ends at the first call that failed: a
  // body that fails (half-typed code, say) stops the call that runs it, so the count is where it
  // stopped, and the call chosen is still the right one once the code is fixed.
  watch(
    () => {
      const clamped: [NodeId, number][] = []
      for (const { hostId, frame } of frames.openFrames.value.values()) {
        const sample = proj.executionContext.frameSamples.get(frame.lambdaId)
        const call = db.nodeIdToNode.get(hostId)?.frame?.call
        const entry = sample?.state === 'notReached' ? sample.entry : undefined
        if (
          entry != null &&
          entry.totalCalls > 0 &&
          sample?.call === call &&
          entry.firstFailedCall !== entry.totalCalls
        )
          clamped.push([hostId, entry.totalCalls])
      }
      return clamped
    },
    (clamped) => {
      for (const [hostId, call] of clamped) setNodeFrame(hostId, { open: true, call })
    },
  )

  // The `frame` metadata belongs to the lambda it was saved for: drop it once the node has held
  // none for a while (not on every keystroke), or it would open a frame on a lambda written there
  // later.
  useStaleFrameMetadata(db, (stale) => {
    module.batchEdits(() => {
      for (const id of stale)
        for (const key of ['frame', 'frameCall', 'frameSize'] as const)
          module.mutableNodeMetadata(db.idFromExternal(id))?.set(key, undefined)
    }, 'local:derivedMetadata')
  })
  /**
   * Whether the values in the body of a host's open frame are not shown: the engine has not
   * answered the frame's call yet (a new call was chosen and its answer is awaited, or the selection
   * failed), or it answered that the call did not run. An engine that does not sample calls never
   * answers: whatever it reports is shown.
   */
  function frameBodyValuesHidden(hostId: NodeId): boolean {
    const frame = db.getNodeFrame(hostId)
    if (frame == null) return false
    const state = proj.executionContext.frameSamples.get(frame.lambdaId)?.state ?? 'pending'
    return state !== 'sampled' && state !== 'unsupported'
  }
  /**
   * Whether the lambda of a host's open frame did not run in the last run (it was not evaluated,
   * not found, or ran no call): its body nodes draw no visualization, so none has room in the frame.
   * Not while a call is merely awaited or beyond the last that ran: the frame keeps its size then.
   */
  function frameBodyNotRun(hostId: NodeId): boolean {
    const lambdaId = db.getNodeFrame(hostId)?.lambdaId
    const sample = lambdaId != null ? proj.executionContext.frameSamples.get(lambdaId) : undefined
    if (sample == null) return false
    return (
      sample.state === 'notEvaluated' ||
      sample.state === 'notFound' ||
      (sample.state === 'notReached' && sample.entry?.totalCalls === 0)
    )
  }
  db.useFrameSamples(proj.executionContext.frameSamples)
  // The data a visualization of a body expression asks for is that of the sampled call: the
  // project keys every visualization by the frame's call.
  proj.setFrameSampleKey((id, requireValue) => db.frameSampleKey(id, requireValue))
  db.useDataflowErrorTexts({
    ordinary: (id) => proj.dataflowErrors.lookup(id)?.value?.message,
    body: (id) => proj.bodyDataflowErrors.lookup(id)?.value?.message,
  })
  // The text of a dataflow error is fetched by a visualization of its expression: ask for it for the
  // body expressions that failed in the sampled calls (they are not in the value registry, whose
  // entries the project fetches the text of).
  const bodyDataflowErrorIds = computed(() => {
    const ids = new Set<ExternalId>()
    for (const [id, info] of db.sampledBodyInfos())
      if (info.payload.type === 'DataflowError') ids.add(id)
    return ids
  })
  watch(
    bodyDataflowErrorIds,
    (now, before) => {
      const tracked = proj.bodyDataflowErrors.db
      for (const id of now) if (!tracked.has(id)) tracked.set(id, {})
      for (const id of before ?? []) if (!now.has(id)) tracked.delete(id)
    },
    { immediate: true },
  )

  function updateNodeRect(nodeId: NodeId, rect: Rect) {
    nodeRects.set(nodeId, rect)
    if (rect.pos.equals(Vec2.Infinity)) {
      nodesToPlace.push(nodeId)
    }
  }

  function updateNodeOutputAnim(nodeId: NodeId, progress: number) {
    nodeOutputAnimations.set(nodeId, progress)
  }

  const nodesToPlace = reactive<NodeId[]>([])
  const { place: placeNode, input: placeInputNode } = usePlacement(visibleNodeAreas, Rect.Zero)

  watch(nodesToPlace, (nodeIds) =>
    nextTick(() => {
      if (nodeIds.length === 0) return
      const [inputNodes, nonInputNodes] = partition(
        // A node can be queued more than once (its rect reported twice before this runs); it is
        // placed once. Within the batch below the database does not yet see a position written
        // earlier in it, so a second entry would be placed again, elsewhere.
        // A line of a frame is placed by its frame, never by the placement of new nodes.
        [...new Set(nodeIds)].filter((id) => !isFrameBodyNode(id)),
        (id) => db.nodeIdToNode.get(id)?.type === 'input',
      )
      const nonInputNodesSortedByLines = pickInCodeOrder(new Set(nonInputNodes))
      const inputNodesSortedByArgIndex = inputNodes.sort((a, b) => {
        const nodeA = db.nodeIdToNode.get(a)
        const nodeB = db.nodeIdToNode.get(b)
        if (!nodeA || !nodeB) return 0
        return (nodeA.argIndex ?? 0) - (nodeB.argIndex ?? 0)
      })
      const nodesToProcess = [...nonInputNodesSortedByLines, ...inputNodesSortedByArgIndex]
      nodesToPlace.length = 0
      module.batchEdits(() => {
        const placed = new Map<NodeId, Vec2>()
        for (const nodeId of nodesToProcess) {
          const nodeType = db.nodeIdToNode.get(nodeId)?.type
          const rect = nodeRects.get(nodeId)
          if (!rect) continue
          if (!module.mutableNodeMetadata(db.idFromExternal(nodeId))) continue
          // Placed meanwhile (a saved position arrived). A saved position does not count while the
          // node is unplaced: it is a place in the frame the line was re-indented out of.
          if (!db.nodeIdToNode.get(nodeId)?.position.equals(Vec2.Infinity)) continue
          let position
          if (nodeType === 'input') {
            const allNodes = [...db.nodeIdToNode.entries()]
            const nonInputNodes = allNodes.filter(([_, node]) => node.type !== 'input')
            const nonInputNodeRects = nonInputNodes.map(([id]) => nodeRects.get(id) ?? Rect.Zero)
            position = placeInputNode(nonInputNodeRects, rect.size)
          } else {
            position = placeNode([], rect.size)
          }
          placed.set(nodeId, position)
          nodeRects.set(nodeId, new Rect(position, rect.size))
        }
        for (const [nodeId, position] of layoutRules.firstPositions(placed)) {
          const metadata = module.mutableNodeMetadata(db.idFromExternal(nodeId))
          // A saved height stays (a line re-indented out of a frame keeps it): only the place is
          // not carried across blocks.
          const saved = metadata?.get('position')
          const height = saved?.h
          metadata?.set('position', height != null ? { ...position, h: height } : position)
          if (saved?.inFrame) db.framePlaces.replace(nodeId, saved, position)
        }
      }, 'local:autoLayout')
      layoutRules.edited()
    }),
  )

  // A line that an undo brought back into its frame has its place there again (`framePlaces.ts`).
  watch(db.framePlaces.toSave, (places) => {
    if (places.size === 0) return
    module.batchEdits(() => {
      for (const [id, place] of places)
        module.mutableNodeMetadata(db.idFromExternal(id))?.set('position', { ...place })
    }, 'local:autoLayout')
    places.clear()
  })

  function unregisterNodeRect(id: NodeId) {
    nodeRects.delete(id)
  }

  function addPortInstance(id: PortId, instance: PortViewInstance) {
    map.setIfUndefined(portInstances, id, set.create).add(instance)
  }

  function removePortInstance(id: PortId, instance: PortViewInstance) {
    const instances = portInstances.get(id)
    if (!instances) return
    instances.delete(instance)
    if (instances.size === 0) portInstances.delete(id)
  }

  function setEditedNode(id: NodeId | null, cursorPosition: number | null) {
    if (!id) {
      editedNodeInfo.value = undefined
      return
    }
    if (cursorPosition == null) {
      console.warn('setEditedNode: cursorPosition is null')
      return
    }
    editedNodeInfo.value = { id, initialCursorPos: cursorPosition }
  }

  function getPortPrimaryInstance(id: PortId): PortViewInstance | undefined {
    const instances = portInstances.get(id)
    return instances && set.first(instances)
  }

  /**
   * Get the bounding rectangle of a port view, within the coordinate system of the node it belongs
   * to. If the port is currently not connected or interacted with, `undefined` may be returned.
   */
  function getPortRelativeRect(id: PortId): Rect | undefined {
    return getPortPrimaryInstance(id)?.rect.value
  }

  /**
   * The port an edge being dragged is over, when it takes that edge: what is drawn for it is what
   * is drawn once it is dropped there.
   */
  const draggedOverPort = ref<PortId>()

  /** Whether any node is open: else no edge goes into a row. */
  const hasRows = computed(() => [...db.nodeIdToNode.values()].some((node) => node.argumentRows))
  /** The rows of each open node that an edge goes into, or is being dragged over. */
  const connectedRows = computed(() => {
    const nodes = new Map<NodeId, { rows: Map<PortId, RowEnd>; lanes: Map<PortId, number> }>()
    if (!hasRows.value) return nodes
    const add = (port: PortId, edge: ConnectedEdge | undefined) => {
      const row = getPortRow(port)
      const nodeId = row && getPortNodeId(port)
      if (row == null || nodeId == null) return
      const { rows } = map.setIfUndefined(nodes, nodeId, () => ({
        rows: new Map<PortId, RowEnd>(),
        lanes: new Map<PortId, number>(),
      }))
      // Of the edges into one row the last is drawn over the others.
      rows.set(row.id, { row, edge: edge ?? rows.get(row.id)?.edge })
    }
    for (const edge of connectedEdges.value) add(edge.target, edge)
    if (draggedOverPort.value != null) add(draggedOverPort.value, undefined)
    for (const node of nodes.values())
      node.lanes = assignLanes([...node.rows.values()].map(({ row }) => row))
    return nodes
  })

  watchEffect(() => {
    for (const nodeId of [...laneWidths.keys()])
      if (!connectedRows.value.has(nodeId)) laneWidths.delete(nodeId)
    for (const [nodeId, { rows }] of connectedRows.value) {
      // Not for an edge that is only dragged over a row: the node would move from under it.
      const connected = [...rows.values()].flatMap(({ row, edge }) => (edge ? [row] : []))
      const lanes = assignLanes(connected)
      const width = lanesWidth(Math.max(0, ...[...lanes.values()].map((lane) => lane + 1)))
      if (laneWidths.get(nodeId) !== width) laneWidths.set(nodeId, width)
    }
  })

  /** The lane beside the node of the edges into one of its rows: 0 is nearest the node. */
  function rowLane(nodeId: NodeId, row: PortId): number | undefined {
    return connectedRows.value.get(nodeId)?.lanes.get(row)
  }

  /** The rows of the node that edges go into, with the edge drawn over the others at each. */
  function rowEnds(nodeId: NodeId): RowEnd[] {
    return [...(connectedRows.value.get(nodeId)?.rows.values() ?? [])]
  }

  /** The line a drawn port is on; `undefined` on the node's first line or a closed node. */
  function getPortRow(id: PortId): ArgumentRow | undefined {
    return getPortPrimaryInstance(id)?.row.value
  }

  function getPortExpectedType(id: PortId): Typename | undefined {
    return getPortPrimaryInstance(id)?.expectedType.value
  }

  /** Whether the port is drawn: it can be hovered and connected to (see {@link isPortEnabled}). */
  function isPortDrawn(id: PortId): boolean {
    return getPortRelativeRect(id) != null
  }

  /**
   * Whether the port takes a connection: it is drawn, and while an edge is dragged from a value, the
   * value has a name to write there (a line with no binding, such as a frame's returned line, has
   * none) and may be used there (see {@link canConnect}).
   */
  function isPortEnabled(id: PortId): boolean {
    if (!isPortDrawn(id)) return false
    const source = unconnectedEdges.mouseEditedEdge.value?.source
    if (source == null) return true
    if (db.getOutputPortIdentifier(source) == null) return false
    const target = getPortNodeId(id)
    return target == null || canConnect(source, target, id)
  }

  /**
   * Whether the value `source` may be used in the node `target`, at its port `port` if given: it is
   * in scope there (see {@link inScope}), and its name, written there, means it (see
   * {@link nameResolvesTo}): a frame's parameter or line, or a lambda's parameter, of the same
   * name hides it. The host's own value is not defined in its frame: the call runs the lambda
   * before it returns that value. Both are judged where the port is: a port of a host that lies in
   * its open frame's body (in a local function's definition, which is no node) is in the frame.
   */
  function canConnect(source: AstId, target: NodeId, port?: PortId): boolean {
    const returnHost = frameOfReturnPort(port)
    if (returnHost != null) return canReturn(returnHost, source)
    const targetNode = db.nodeIdToNode.get(target)
    // A missing argument's port (a placeholder) is where its call is.
    const portAst = port != null ? portAstId(port) : undefined
    const atPort = portAst != null ? module.ast?.tryGet(portAst) : undefined
    const at = atPort ?? (targetNode && module.ast?.tryGet(targetNode.outerAst.id))
    const from = sourceBlock(source)
    const to = atPort != null ? blockOfPort(target, atPort) : db.blockOf(target)
    if (!inScope(from, to)) return false
    if (from.kind === 'method' && to.kind === 'frame' && getSourceNodeId(source) === to.host)
      return false
    const name = db.getOutputPortIdentifier(source)
    const sourceAst = module.ast?.tryGet(source)
    if (name == null || sourceAst == null || at == null) return true
    const sameName = [...db.bindingsOf(name)].flatMap((id) => module.ast?.tryGet(id) ?? [])
    return nameResolvesTo(at, sourceAst, sameName)
  }

  /**
   * Whether the value `source` may be what the function of a host's open frame returns: it is one
   * of the function's own values (a line of the frame, or a parameter), it has a name to write as
   * the last line, and no later line or parameter takes that name. A value from outside the frame
   * is not accepted: `return` shows what the function makes of its inputs.
   */
  function canReturn(host: NodeId, source: AstId): boolean {
    const frame = db.getOpenNodeFrame(host)
    if (!frame) return false
    const from = sourceBlock(source)
    if (from.kind !== 'frame' || from.host !== host) return false
    const name = db.getOutputPortIdentifier(source)
    if (name == null) return false
    return returnedBinding(frame, name) === source
  }

  /**
   * The value the bare name `name`, written as the last line of the frame's function, would mean:
   * the reading `functionFrame.ts` gives a returned name (`valueNamed`), over every statement of
   * the body, so that what `return` accepts is what is then drawn as its edge.
   */
  function returnedBinding(frame: FunctionFrame, name: string): AstId | undefined {
    return valueNamed(frame.block ? [...frame.block.statements()] : [], frame.inputs, name)
  }

  /**
   * Make the value named `name` what the function of a host's open frame returns: its last line
   * becomes that bare name, which is drawn as the edge from the value to `return` and not as a node.
   * A returned line that is an expression stays, as an unused line, and is given the name
   * `keptAs` for that (a line with no name would be the function's result wherever it stands
   * last, and a statement with no effect anywhere else); a returned name gives way to the new one;
   * a function that returned nothing gains the line. The value already returned changes nothing.
   * Returns whether the code changed.
   */
  function setFrameResult(host: NodeId, name: string, edit: MutableModule): Result<boolean> {
    const frame = db.getOpenNodeFrame(host)
    const hostNode = db.nodeIdToNode.get(host)
    if (!frame || !hostNode) return Err('The function frame is not open.')
    if (!isIdentifier(name)) return Err(`${name} is not a name.`)
    const result = frame.result
    if (result.kind === 'name' && result.name === name) return Ok(false)
    if (result.kind === 'name' && !frame.block) {
      // A one-line function returning a name (`item-> item`): the name is its whole body.
      edit.getVersion(frame.bodyAst).replace(Ast.Ident.new(edit, name))
      return Ok(true)
    }
    const returned = Ast.ExpressionStatement.new(Ast.Ident.new(edit, name), { edit })
    const insertion: SettledInsertion =
      result.kind === 'node' ?
        { kind: 'replaceResult', binding: newNameFor(asNodeId(result.id)) }
        // A returned name is replaced; after an assignment the line is simply added.
      : { kind: 'replaceResult', binding: undefined }
    const inserted = insertFrameStatements(
      edit,
      frame,
      hostNode.innerExpr,
      [returned],
      result.kind === 'none' ? { kind: 'beforeResult' } : insertion,
      frameParameterFilled(hostNode.innerExpr, frame.lambda.id),
    )
    return inserted.ok ? Ok(true) : inserted
  }

  /**
   * The parameter of the host's call that its frame's function `lambda` fills (see
   * `parameterFilledBy`): only by what the engine reported for the node's call; `undefined` for a
   * call it has said nothing of. `host` may be an edit's version of the host's expression.
   */
  function frameParameterFilled(host: Ast.Expression, lambda: AstId): string | undefined {
    return parameterFilledBy(host, lambda, db)
  }

  /**
   * The block a value is defined in, by the expression edges start from: a frame's parameter is in
   * its frame's body, a node's binding in the node's block.
   */
  function sourceBlock(source: AstId): NodeBlock {
    const chipHost = frames.inputHosts.value.get(source)
    if (chipHost != null) return { kind: 'frame', host: chipHost }
    const node = getSourceNodeId(source)
    return node != null ? db.blockOf(node) : { kind: 'method' }
  }

  /**
   * The block a port of the node `target` is in: the node's own block, except for a port of a host
   * inside its open frame's block, which no line's node holds (a local function's definition).
   */
  function blockOfPort(target: NodeId, port: Ast.Ast): NodeBlock {
    const block = db.getOpenNodeFrame(target)?.block
    if (block != null)
      for (let ast: Ast.Ast | undefined = port; ast != null; ast = ast.parent())
        if (ast.id === block.id) return { kind: 'frame', host: target }
    return db.blockOf(target)
  }

  /**
   * Whether a node made from the value `source` may be created at a point of the scene: a value of
   * a function frame (a line's, a parameter's) makes a node in its own frame only. It means nothing
   * outside it, and the node belongs in the frame, not where it was dropped.
   */
  function canCreateFrom(source: AstId, point: Vec2): boolean {
    const block = sourceBlock(source)
    return block.kind !== 'frame' || sameBlock(block, blockAt(point))
  }

  /** The block whose area holds a point of the scene: an open frame's body, or the method. */
  function blockAt(point: Vec2): NodeBlock {
    for (const [hostId, { layout }] of frames.openFrames.value) {
      if (layout.rect.contains(point) && point.y >= layout.contentOrigin.y)
        return { kind: 'frame', host: hostId }
    }
    return { kind: 'method' }
  }

  /**
   * Return the node ID that has the given `id` as its pattern or primary port.
   * Technically this is either a component or the input node, as input nodes do not have patterns.
   */
  function getSourceNodeId(id: AstId): NodeId | undefined {
    const known = db.getPatternExpressionNodeId(id) || getPortPrimaryInstance(id)?.nodeId
    if (known) return known
    // A node with no name (the line a function frame returns): its expression stands for its value.
    const external = db.idToExternal(id)
    return external != null && db.isNodeId(external) ? external : undefined
  }

  function getPortNodeId(id: PortId): NodeId | undefined {
    return (isAstId(id) && db.getExpressionNodeId(id)) || getPortPrimaryInstance(id)?.nodeId
  }

  function getOutputPortNodeId(id: PortId): NodeId | undefined {
    if (!isAstId(id)) return undefined
    const [nodeId] = db.nodeOutputPorts.reverseLookup(id)
    return nodeId
  }

  /**
   * Emit a value update to a port view under specific ID. Returns Err if the port view is
   * not registered.
   *
   * The properties are analogous to {@link WidgetUpdate fields}.
   */
  function updatePortValue(
    id: PortId,
    value: Ast.Owned<Ast.MutableExpression> | undefined,
    edit?: MutableModule,
    directInteraction: boolean = true,
  ): UpdateResult | Promise<UpdateResult> {
    const update = getPortPrimaryInstance(id)?.onUpdate
    if (!update) return Err('Port not registered')
    return update({
      edit,
      portUpdate: { value, origin: id },
      directInteraction,
    })
  }

  /**
   * Take note of the connected `edge` whose end was lifted and dropped on empty space (see
   * `liftedEdge`): what it connects and the code of its port, as they are now.
   */
  function liftEdge(edge: ConnectedEdge) {
    const { source, target } = edge
    const code = isAstId(target) ? module.ast?.tryGet(target)?.code() : undefined
    unconnectedEdges.liftedEdge.value = { target, source, code }
  }

  /** The lifted edge, which is the caller's to disconnect from here on. */
  function takeLiftedEdge(): LiftedEdge | undefined {
    const lifted = unconnectedEdges.liftedEdge.value
    unconnectedEdges.liftedEdge.value = undefined
    return lifted
  }

  /**
   * Whether the edge `lifted` is still the connection it was at the drop: its port is still in the
   * tree (in `edit`'s version when given) with the code it had, and still reads the binding it
   * read. A port whose code was changed since (in the code editor, by another client, by undo),
   * that reads another binding of the name, or whose node is gone (deleted, its frame closed, the
   * method left) is not.
   */
  function liftedEdgeStands(lifted: LiftedEdge, edit?: MutableModule): boolean {
    const { target, source, code } = lifted
    if (!isAstId(target)) return getPortPrimaryInstance(target) != null
    const ast = edit ?? module.ast
    if (!ast?.isInTree(target) || ast.get(target).code() !== code) return false
    return db.connections.lookup(source).has(target)
  }

  /**
   * Disconnect the edge `lifted` in `edit` (see {@link disconnectPortIn}) if it still stands
   * ({@link liftedEdgeStands}); otherwise nothing is written, and nothing is said: the connection
   * that was lifted is gone already, and what the port holds now is another's.
   * Returns whether it was disconnected.
   */
  function disconnectLiftedEdgeIn(lifted: LiftedEdge, edit: MutableModule): boolean {
    if (!liftedEdgeStands(lifted, edit)) return false
    const result = disconnectPortIn(lifted.target, edit)
    if (!result.ok) result.error.log(`Failed to disconnect edge from port ${lifted.target}`)
    return result.ok
  }

  // A lifted edge that is no longer the connection it was is forgotten, so that the browser it
  // opened, or a later one, disconnects nothing in its place. An ordinary watcher: it reads the
  // AST and the graph database.
  watch(
    () => {
      const lifted = unconnectedEdges.liftedEdge.value
      return lifted != null && !liftedEdgeStands(lifted)
    },
    (gone) => {
      if (gone) unconnectedEdges.liftedEdge.value = undefined
    },
  )
  // Another method's graph has none of this one's edges, whatever its ports are.
  watch(
    () => proj.executionContext.getStackTop(),
    () => (unconnectedEdges.liftedEdge.value = undefined),
  )

  /**
   * Disconnect the edge into the port `target` in `edit`, at once: the port's own update when it
   * answers synchronously, else, for a port that is an expression, a placeholder in its place.
   * For a caller that disconnects as part of another edit (a node created from the lifted edge).
   */
  function disconnectPortIn(target: PortId, edit: MutableModule): Result<void> {
    const updated = updatePortValue(target, undefined, edit, false)
    if (!(updated instanceof Promise) && updated.ok) return updated
    if (isAstId(target) && edit.tryGet(target) != null) {
      edit.replaceValue(target, Ast.Wildcard.new(edit))
      return Ok()
    }
    return updated instanceof Promise ? Err('The port did not answer at once.') : updated
  }

  // expose testing hooks
  ;(window as any)._mockExpressionUpdate = mockExpressionUpdate
  ;(window as any)._mockExpressionIds = mockExpressionIds

  /** The ids of every expression whose code is the located one (a call and its function part may read the same). */
  function mockExpressionIds(locator: string | { binding: string; expr: string }): ExternalId[] {
    const { binding, expr } =
      typeof locator === 'string' ? { binding: locator, expr: undefined } : locator
    const nodeId = db.getIdentDefiningNode(binding)
    assert(nodeId != null)
    if (!expr) return [nodeId]
    const node = db.nodeIdToNode.get(nodeId)
    assert(node != null)
    const ids: ExternalId[] = []
    Ast.visitRecursive(node.innerExpr, (ast) => {
      if (ast.code() === expr) ids.push(ast.externalId)
    })
    assert(ids.length > 0)
    return ids
  }

  function mockExpressionId(locator: string | { binding: string; expr: string }): ExternalId {
    const ids = mockExpressionIds(locator)
    assert(ids.length === 1)
    return ids[0]!
  }

  function mockExpressionUpdate(
    locator: string | { binding: string; expr: string },
    update: Partial<Omit<ExpressionUpdate, 'expressionId'>>,
  ) {
    const expressionId = mockExpressionId(locator)
    const update_: ExpressionUpdate = {
      expressionId,
      profilingInfo: [],
      fromCache: false,
      payload: { type: 'Value' },
      type: [],
      hiddenType: [],
    }
    Object.assign(update_, update)
    proj.computedValueRegistry.processUpdates([update_])
  }

  /**
   * Iterate over code lines, return node IDs from `ids` set in the order of code positions. The
   * lines of an open frame's body follow their host's line, in the body's order.
   */
  function pickInCodeOrder(ids: Set<NodeId>): NodeId[] {
    if (ids.size === 0) return []
    const func = getExecutedMethodAst()
    // The method can be gone while its nodes are still selected.
    if (!func.ok) return []
    const body = func.value.bodyExpressions()
    const result: NodeId[] = []
    for (const expr of body) {
      const nodeId = nodeIdFromOuterAst(expr)
      if (!nodeId) continue
      if (ids.has(nodeId)) result.push(nodeId)
      for (const line of db.getOpenNodeFrame(nodeId)?.body ?? []) {
        const lineId = asNodeId(line.externalId)
        if (ids.has(lineId)) result.push(lineId)
      }
    }
    return result
  }

  /** The block of lines of `block` in `edit`: the method's body or a frame's lambda's. */
  function blockAst(edit: MutableModule, block: NodeBlock): Ast.MutableBodyBlock | undefined {
    if (block.kind === 'method')
      return edit.getVersion(unwrap(getExecutedMethodAst(edit))).bodyAsBlock()
    const frameBlock = db.getOpenNodeFrame(block.host)?.block
    return frameBlock && edit.getVersion(frameBlock)
  }

  /**
   * Reorders nodes so the `targetNodeId` node is placed after `sourceNodeId`. Does nothing if the
   * relative order is already correct.
   *
   * Additionally, every statement of the block that depends on the target's line, transitively,
   * and would end up before its new place is also moved after it, keeping the relative order: node
   * lines and statements that are not nodes (a local function's definition, a bare expression)
   * alike, so that no name comes to mean another binding. If the source itself depends on the
   * target, the edge is a cycle (`'circular'`) and nothing moves.
   *
   * Nor does anything move when the new order would change what the code means: when a name used
   * anywhere in the method would refer to another binding (`'rebinds'`: a line moved below a line
   * of its block that binds a name it reads, or a line left above a binding it read), or the block
   * would return another line's value (`'changesResult'`: another line would become its last
   * expression, or its last line would no longer be).
   *
   * Lines are reordered within their block (the method's body, or a frame's lambda's). For a value
   * of the method used in a frame's body, it is the host's line that is placed after the source. A
   * value used where it is not in scope (see {@link inScope}) reorders nothing.
   */
  function ensureCorrectNodeOrder(edit: MutableModule, sourceNodeId: NodeId, targetNodeId: NodeId) {
    const sourceBlock = db.blockOf(sourceNodeId)
    const targetBlock = db.blockOf(targetNodeId)
    if (!inScope(sourceBlock, targetBlock)) return false
    if (!sameBlock(sourceBlock, targetBlock) && targetBlock.kind === 'frame') {
      // The host's own value used in its lambda: the call would need its own result.
      if (targetBlock.host === sourceNodeId) return 'circular'
      targetNodeId = targetBlock.host
    }
    const sourceExpr = db.nodeIdToNode.get(sourceNodeId)?.outerAst.id
    const targetExpr = db.nodeIdToNode.get(targetNodeId)?.outerAst.id
    const body = blockAst(edit, sourceBlock)
    assert(sourceExpr != null)
    assert(targetExpr != null)
    if (body == null) return false
    const lines = body.lines
    const sourceIdx = lines.findIndex((line) => line.statement?.node.id === sourceExpr)
    const targetIdx = lines.findIndex((line) => line.statement?.node.id === targetExpr)
    if (sourceIdx < 0 || targetIdx < 0) return false

    // If source is placed after its new target, the nodes needs to be reordered.
    if (sourceIdx <= targetIdx) return false
    // Every statement of the block that depends on the target's line, transitively: node lines and
    // statements that are not nodes (a local function's definition reads a binding as a node does).
    const dependents = statementDependents(edit, body)
    const after = reachable([targetExpr], (id) => dependents.get(id) ?? [])
    after.add(targetExpr)
    // The source depends on the target: the edge would make a circular dependency, and no reordering
    // can help.
    if (after.has(sourceExpr)) return 'circular'
    // Reordered on a fork, kept only if the lines still mean what they meant.
    const reordered = edit.edit()
    const reorderedBody = blockAst(reordered, sourceBlock)
    assert(reorderedBody != null)
    reorderedBody.updateLines((lines) => {
      // Pick subset of lines to reorder, i.e. lines between and including target and source.
      const linesToSort = lines.splice(targetIdx, sourceIdx - targetIdx + 1)
      // Split those lines into two buckets, whether or not they depend on the target.
      const [linesAfter, linesBefore] = partition(
        linesToSort,
        (line) => line.statement != null && after.has(line.statement.node.id),
      )
      // Recombine all lines after splitting, keeping existing dependants below the target.
      lines.splice(targetIdx, 0, ...linesBefore, ...linesAfter)
      return lines
    })
    if (returnedStatement(reorderedBody) !== returnedStatement(body)) return 'changesResult'
    if (!usageBindingsEqual(usageBindings(edit), usageBindings(reordered))) return 'rebinds'
    edit.applyEdit(reordered)
  }

  /** The statement whose value a block returns: its last, if that is an expression. */
  function returnedStatement(block: Ast.BodyBlock): AstId | undefined {
    let last: Ast.Statement | undefined
    for (const statement of block.statements()) last = statement
    return last instanceof Ast.ExpressionStatement ? last.id : undefined
  }

  /** The binding each use of a name in the executed method refers to, by the use's id. */
  function usageBindings(edit: MutableModule): Map<AstId, AstId> {
    const root = edit.root()
    const func = getExecutedMethodAst(edit)
    const result = new Map<AstId, AstId>()
    if (!root || !func.ok) return result
    const { code, info } = Ast.printWithSpans(root)
    const bindings = analyzeBindings(edit.getVersion(func.value), {
      text: code,
      getSpan: spanMapToSpanGetter(info.nodes),
    })
    for (const [binding, { usages }] of bindings)
      for (const usage of usages) result.set(usage, binding)
    return result
  }

  function usageBindingsEqual(a: ReadonlyMap<AstId, AstId>, b: ReadonlyMap<AstId, AstId>) {
    return a.size === b.size && [...a].every(([usage, binding]) => b.get(usage) === binding)
  }

  /**
   * The dependents of each statement of `block`, by the statement's id: the statements that use a
   * binding made in it (at any depth: a local function's definition uses what its body reads).
   */
  function statementDependents(edit: MutableModule, block: Ast.BodyBlock) {
    const statementOf = (id: AstId): AstId | undefined => {
      let ast: Ast.Ast | undefined = edit.tryGet(id)
      while (ast != null && ast.parentId !== block.id) ast = ast.parent()
      return ast?.id
    }
    const dependents = new Map<AstId, Set<AstId>>()
    for (const [binding, usages] of db.bindingUsages()) {
      const definedIn = statementOf(binding)
      if (definedIn == null) continue
      for (const usage of usages) {
        const usedIn = statementOf(usage)
        if (usedIn != null && usedIn !== definedIn)
          map.setIfUndefined(dependents, definedIn, () => new Set()).add(usedIn)
      }
    }
    return dependents
  }

  function isConnectedSource(portId: AstId): boolean {
    return (
      db.connections.lookup(portId).size > 0 ||
      unconnectedEdges.cbEditedEdge.value?.source === portId ||
      unconnectedEdges.mouseEditedEdge.value?.source === portId
    )
  }

  function isConnectedTarget(portId: PortId): boolean {
    return isAstId(portId) && db.connections.reverseLookup(portId).size > 0
  }

  function isTargetBeingDraggedAwayFrom(portId: PortId): boolean {
    const edge = unconnectedEdges.mouseEditedEdge.value
    return (
      edge?.createdFrom === 'edge' &&
      edge?.target !== portId &&
      edge?.disconnectedEdgeTarget === portId
    )
  }

  function nodeCanBeEntered(id: NodeId): boolean {
    const methodCall = db.getExpressionInfo(id)?.methodCall
    if (!methodCall || !proj.moduleProjectPath?.ok) return false
    if (!methodCall.methodPointer.definedOnType.equals(proj.moduleProjectPath.value)) {
      // Cannot enter node that is not defined on current module.
      // TODO: Support entering nodes in other modules within the same project.
      return false
    }
    return true
  }

  return proxyRefs({
    db: markRaw(db),
    mockExpressionUpdate,
    doAfterUpdate,
    editedNodeInfo,
    visibleNodeAreas,
    visibleArea,
    unregisterNodeRect,
    generateLocallyUniqueIdent,
    newNameFor,
    namesInMethod,
    usageBindings,
    canCreateFrom,
    deleteNodes,
    useAsOutput,
    methodResultName,
    connectAroundAndDelete,
    pickInCodeOrder,
    ensureCorrectNodeOrder,
    overrideNodeColor,
    getNodeColorOverride,
    setNodeCachedAppearances,
    setNodeContent,
    startNodesDrag,
    dragNodePositions,
    savedPlaceOf,
    endNodesDrag,
    nodePositionFloor,
    newBodyNodePlaces,
    newBodyNodeFloor,
    frameBodyAreas,
    setNodeHeight,
    setNodeDisplayMode,
    setNodeVisualization,
    setNodesVisualization,
    setNodePositions,
    setNodeFrame,
    createNodeFrame,
    setFrameInputPlace: frames.setInputPlace,
    setFrameDraftSize: frames.setDraftSize,
    setNodeFrameSize,
    setNodesDragged,
    frameBodyValuesHidden,
    frameSize: (hostId: NodeId) => frames.frameSize(hostId),
    frameExtent: (hostId: NodeId) => frames.frameExtent(hostId),
    openFrames: frames.openFrames,
    frameSourceRects: frames.sourceRects,
    frameHostPortSources: frames.hostPortSources,
    frameInputHosts: frames.inputHosts,
    frameInputAnimations,
    frameOutputEdges: frames.outputEdges,
    editLayout,
    isLayoutReady: layoutRules.isReady,
    sizesToCache: layoutRules.sizesToCache,
    canSaveSizes: layoutRules.canSaveSizes,
    areSizesKnown: layoutRules.areSizesKnown,
    updateNodeRect,
    updateNodeOutputAnim,
    addPortInstance,
    removePortInstance,
    getPortRelativeRect,
    getPortRow,
    draggedOverPort,
    rowLane,
    rowEnds,
    isInRows,
    drawsInRows,
    canOpenRows,
    setArgumentRows,
    toggleArgumentRows,
    setCallRows,
    getPortExpectedType,
    getPortNodeId,
    getOutputPortNodeId,
    getSourceNodeId,
    isPortDrawn,
    isPortEnabled,
    canConnect,
    isFrameBodyNode,
    sourceBlock,
    blockAt,
    setFrameResult,
    liftEdge,
    takeLiftedEdge,
    liftedEdgeStands,
    disconnectLiftedEdgeIn,
    frameParameterFilled,
    frameReturnTargets: frames.returnTargets,
    updatePortValue,
    setEditedNode,
    isConnectedSource,
    isConnectedTarget,
    isTargetBeingDraggedAwayFrom,
    nodeCanBeEntered,
    connectedEdges,
    currentMethod: proxyRefs({
      ast: methodAst,
      pointer: currentMethodPointer,
    }),
    ...unconnectedEdges,
    ...nodeState,
  })
}

/** An edge, which may be connected or unconnected. */
export type Edge = ConnectedEdge | UnconnectedEdge

export interface ConnectedEdge {
  source: AstId
  target: PortId
}

/** What one edit does to the layout: see `editLayout`. */
export interface LayoutEdit extends Pick<GraphChange, 'changed' | 'moved' | 'removed'> {
  /** Nodes that exist only in `edit`, with the positions to save: they push nothing yet. */
  created?: Iterable<readonly [Ast.MutableAst, NodePositionMetadata]> | undefined
  /** The host of the open frame that the new nodes are lines of (see `newBodyNodePlaces`). */
  createdIn?: NodeId | undefined
  /** As `created`, for nodes in another method than the one shown: a collapse makes one. */
  createdElsewhere?: Iterable<readonly [Ast.MutableAst, NodePositionMetadata]> | undefined
  /** Of `removed`, the nodes that are moved into another method. */
  leaving?: ReadonlySet<NodeId> | undefined
  /** The edit that all this is a part of; absent, it is an edit of its own. */
  edit?: MutableModule | undefined
}

/** Where edges go into a row of an open node. */
export interface RowEnd {
  row: ArgumentRow
  /** The edge drawn over the others; `undefined` when one is only dragged over the row. */
  edge: ConnectedEdge | undefined
}

/** Equality function for {@link ConnectedEdge}. */
export function connectedEdgeEquals(a: ConnectedEdge, b: ConnectedEdge) {
  return primitiveEquals(a.source, b.source) && primitiveEquals(a.target, b.target)
}

/** Check if edge is connected at both ends. */
export function isConnected(edge: Edge): edge is ConnectedEdge {
  return edge.source != null && edge.target != null
}
