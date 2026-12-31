import { MAX_FRAME_SIDE } from '$/providers/openedProjects/graph/frameLayout'
import { LastPlaces, type SavedPosition } from '$/providers/openedProjects/graph/lastPlaces'
import {
  ComputedValueRegistry,
  translateMethodCall,
  type ExpressionInfo,
  type TypeInfo,
} from '$/providers/openedProjects/project/computedValueRegistry'
import type { FrameSample } from '$/providers/openedProjects/project/executionContext'
import {
  mockProjectNameStore,
  type ProjectNameStore,
} from '$/providers/openedProjects/projectNames'
import { SuggestionDb, type GroupInfo } from '$/providers/openedProjects/suggestionDatabase'
import type { CallableSuggestionEntry } from '$/providers/openedProjects/suggestionDatabase/entry'
import {
  nonReactiveView,
  resumeReactivity,
  resumeShallowReactivity,
  syncSetDiff,
} from '$/utils/reactivity'
import {
  computeNodeColor,
  type NodeColorInfo,
  type NodeColorSource,
} from '@/composables/nodeColors'
import { Ast } from '@/util/ast'
import type { AstId, NodeMetadata } from '@/util/ast/abstract'
import { isAstId, MutableModule } from '@/util/ast/abstract'
import { analyzeBindings, isBoundInScopeOf, type BindingInfo } from '@/util/ast/bindings'
import { frameBodyNodeFromAst, inputNodeFromAst, nodeFromAst, nodeRootExpr } from '@/util/ast/node'
import { sanitizeCachedAppearance, type ValidCachedAppearance } from '@/util/cachedAppearance'
import { arrayEquals, tryGetIndex } from '@/util/data/array'
import { recordEqual } from '@/util/data/object'
import { Vec2 } from '@/util/data/vec2'
import { ReactiveDb, ReactiveIndex, ReactiveMapping } from '@/util/database/reactiveDb'
import {
  methodPointerEquals,
  type MethodCall,
  type MethodPointer,
  type StackItem,
} from '@/util/methodPointer'
import { tryIdentifier } from '@/util/qualifiedName'
import * as iter from 'enso-common/src/utilities/data/iter'
import * as objects from 'enso-common/src/utilities/data/object'
import type { Opt } from 'enso-common/src/utilities/data/opt'
import { unwrap } from 'enso-common/src/utilities/data/result'
import * as set from 'lib0/set'
import {
  computed,
  reactive,
  ref,
  shallowReactive,
  watch,
  type DeepReadonly,
  type Ref,
  type WatchStopHandle,
} from 'vue'
import type { SourceDocument } from 'ydoc-shared/ast/sourceDocument'
import type {
  ExpressionUpdatePayload,
  ProfilingInfo,
  UnavailableReason,
} from 'ydoc-shared/languageServerTypes'
import type { ExternalId, VisualizationMetadata } from 'ydoc-shared/yjsModel'
import { isUuid, visMetadataEquals } from 'ydoc-shared/yjsModel'
import { checkedFunctionFrameOf, type FunctionFrame } from './functionFrame'
import type { ConnectedEdge } from './graph'

export interface MethodCallInfo {
  methodCall: MethodCall
  methodCallSource: Ast.AstId
  suggestion: CallableSuggestionEntry
}

/**
 * Graph database.
 *
 * A class containing a ReactiveDb of nodes and connections with all helpful indexes.
 */
export class GraphDb {
  nodeIdToNode = new ReactiveDb<NodeId, Node>()
  private readonly nodeSources = new Map<NodeId, { data: NodeSource; stop: WatchStopHandle }>()
  private highestZIndex = 0
  readonly lastPlaces = new LastPlaces()
  /**
   * Whether the graph store works out where the nodes of the method are drawn from their saved
   * positions, their homes (`nodePlaces.ts`), and tells it with {@link setPlaces}.
   */
  savesHomes = false
  /** The places of the nodes that are drawn at a draft: see {@link setDrafts}. */
  private readonly placesUnderDrafts = shallowReactive(new Map<NodeId, Vec2>())
  private readonly idToExternalMap = reactive(new Map<Ast.AstId, ExternalId>())
  private readonly idFromExternalMap = reactive(new Map<ExternalId, Ast.AstId>())
  private readonly bindings = new ReactiveDb<AstId, BindingInfo>()
  private readonly identifierToBindingId = new ReactiveIndex(this.bindings, (id, info) => [
    [info.identifier, id],
  ])

  /** Constructor. */
  constructor(
    private readonly suggestionDb: SuggestionDb,
    private readonly groups: Ref<DeepReadonly<GroupInfo[]>>,
    private readonly valuesRegistry: ComputedValueRegistry,
    private readonly projectNames: ProjectNameStore,
    private readonly suggestionsLoadedRef: Readonly<Ref<boolean>>,
  ) {}

  /** Whether the suggestion database has finished its initial load. */
  get suggestionsLoaded(): boolean {
    return this.suggestionsLoadedRef.value
  }

  /**
   * Whether the node's main suggestion entry may just not be known yet: the suggestion database
   * has not finished its initial load, or the node's value is a method call whose entry it does not
   * contain. The latter lasts until the engine sends the entry: libraries' suggestions are loaded
   * in the background and arrive as updates, well after the initial load.
   *
   * Meanwhile the node's group is unknown too, so a colour or icon derived from the node's type is
   * provisional, and the appearance cached from an earlier session is preferred to it. If the
   * entry never arrives (e.g. the method has no suggestion), the node stays pending.
   */
  isNodeSuggestionPending(id: NodeId): boolean {
    if (!this.suggestionsLoaded) return true
    const node = this.nodeIdToNode.get(id)
    if (node == null) return false
    const method = this.getExpressionInfo(node.innerExpr.id)?.methodCall?.methodPointer
    return method != null && this.getNodeMainSuggestion(id) == null
  }

  private nodeIdToPatternExprIds = new ReactiveIndex(this.nodeIdToNode, (id, entry) => {
    const exprs: AstId[] = []
    if (entry.pattern != null && inModule(entry.pattern))
      Ast.visitRecursive(entry.pattern, (ast) => void exprs.push(ast.id))
    return Array.from(exprs, (expr) => [id, expr])
  })

  private nodeIdToExprIds = new ReactiveIndex(this.nodeIdToNode, (id, entry) => {
    const exprs: AstId[] = []
    // The lines of an open frame's body are nodes of their own; the lambda's parameters stay here.
    const bodyLines = new Set(
      this.openFrameOf(id, entry)?.body.map((line) => line.outerAst.id) ?? [],
    )
    Ast.visitRecursive(entry.innerExpr, (ast) => {
      if (bodyLines.has(ast.id)) return false
      exprs.push(ast.id)
      return true
    })
    return Array.from(exprs, (expr) => [id, expr])
  })

  /**
   * Each node's function frame, open or closed (see {@link functionFrameOf}), and whether it is
   * none because a part of the call is not in the module (`stale`). A node inside a frame hosts
   * none.
   */
  private nodeFrameReads = new ReactiveMapping(this.nodeIdToNode, (id, entry) => {
    void this.frameRereadCount.get(id)
    return entry.frameHost == null ? checkedFunctionFrameOf(entry.innerExpr) : NO_FRAME
  })

  /**
   * How many times the frame of each node has been asked to be read again. Nothing tells a computed
   * that the ids an edit removed came back as others: a whole body line replaced in the code editor
   * leaves the node's frame empty for good without a re-read (`functionFrame.spec.ts`, "replacing a
   * whole line of the lambda in one edit works"). A reader that finds the frame stale asks for it
   * from the watcher below, never from the computed itself.
   */
  private readonly frameRereadCount = shallowReactive(new Map<NodeId, number>())
  private readonly frameRereadsLeft = new Map<NodeId, number>()
  private readonly staleFrameWatcher = watch(
    () => {
      const stale: NodeId[] = []
      for (const id of this.nodeIdToNode.keys())
        if (this.nodeFrameReads.lookup(id)?.stale) stale.push(id)
      return stale
    },
    (stale) => {
      const staleSet = new Set(stale)
      for (const id of [...this.frameRereadsLeft.keys()])
        if (!staleSet.has(id)) this.frameRereadsLeft.delete(id)
      for (const id of stale) {
        // Each node has its own few tries: one that stays stale is given up on, the others go on.
        const left = this.frameRereadsLeft.get(id) ?? FRAME_REREADS
        if (left <= 0) continue
        this.frameRereadsLeft.set(id, left - 1)
        setTimeout(() => this.frameRereadCount.set(id, (this.frameRereadCount.get(id) ?? 0) + 1), 0)
      }
    },
    { immediate: true },
  )

  /** The function frame of the node, open or closed. */
  getNodeFrame(id: NodeId): FunctionFrame | undefined {
    return this.nodeFrameReads.lookup(id)?.frame
  }

  /**
   * Whether the node's frame could not be read because a part of its call is not in the module (an
   * edit is half done, or the re-reads ran out): there is no frame to tell it from a node that
   * holds none, and nothing may be concluded from the absence.
   */
  isNodeFrameStale(id: NodeId): boolean {
    return this.nodeFrameReads.lookup(id)?.stale ?? false
  }

  /** The block the node's line is in. A node that is not known is in the method's. */
  blockOf(id: NodeId): NodeBlock {
    const host = this.nodeIdToNode.get(id)?.frameHost
    return host != null ? { kind: 'frame', host } : METHOD_BLOCK
  }

  /** The frame of the node if it is open: its body lines are then nodes. */
  getOpenNodeFrame(id: NodeId): FunctionFrame | undefined {
    const node = this.nodeIdToNode.get(id)
    return node && this.openFrameOf(id, node)
  }

  /** The node's frame if it is open: its body lines are then nodes. */
  private openFrameOf(id: NodeId, node: Node): FunctionFrame | undefined {
    if (node.frameHost != null || !node.frame?.open) return undefined
    return this.getNodeFrame(id)
  }

  connections = new ReactiveIndex(this.bindings, (alias, info) => {
    const srcNode = this.getPatternExpressionNodeId(alias) ?? this.getExpressionNodeId(alias)
    if (srcNode == null) return []
    return Array.from(this.connectionsFromBindings(info, alias, srcNode))
  })

  nodeDependents = new ReactiveIndex(this.nodeIdToNode, (id) => {
    const result = new Set<NodeId>()
    for (const port of this.getNodeUsages(id)) {
      const portNode = this.getExpressionNodeId(port)
      // A use inside an open frame's body is a dependency of the host: the body nodes are not lines
      // of the method, and the order and cycle checks are about the method's lines.
      // Not between the lines of one body: those depend on each other (the message of a line that
      // only passes on the error of the line before it is not shown again).
      const targetHost = portNode != null ? this.nodeIdToNode.get(portNode)?.frameHost : undefined
      const sourceHost = this.nodeIdToNode.get(id)?.frameHost
      const target = targetHost != null && targetHost !== sourceHost ? targetHost : portNode
      if (target != null && target !== id) result.add(target)
    }
    return Array.from(result, (target) => [id, target])
  })

  private *connectionsFromBindings(
    info: BindingInfo,
    alias: AstId,
    srcNode: NodeId | undefined,
  ): Generator<[AstId, AstId]> {
    for (const usage of info.usages) {
      const targetNode = this.getExpressionNodeId(usage)
      // Display only connections to existing targets and different than source node.
      if (targetNode == null || targetNode === srcNode) continue
      yield [alias, usage]
    }
  }

  /** Output port bindings of the node. Lists all bindings that can be dragged out from a node. */
  nodeOutputPorts = new ReactiveIndex(this.nodeIdToNode, (id, entry) => {
    if (entry.pattern == null || !inModule(entry.pattern)) return []
    const ports = new Set<AstId>()
    Ast.visitRecursive(entry.pattern, (ast) => {
      if (this.bindings.has(ast.id)) {
        ports.add(ast.id)
        return false
      }
      return true
    })
    return Array.from(ports, (port) => [id, port])
  })

  nodeMainSuggestionId = new ReactiveMapping(this.nodeIdToNode, (_id, entry) => {
    const expressionInfo = this.getExpressionInfo(entry.innerExpr.id)
    const method = expressionInfo?.methodCall?.methodPointer
    if (method == null) return
    return this.suggestionDb.findByMethodPointer(method)
  })

  /** TODO: Add docs */
  getNodeMainSuggestion(id: NodeId) {
    const suggestionId = this.nodeMainSuggestionId.lookup(id)
    if (suggestionId == null) return
    return this.suggestionDb.get(suggestionId)
  }

  nodeColor = new ReactiveMapping(this.nodeIdToNode, (id, entry): NodeColorInfo => {
    if (entry.colorOverride != null) return { color: entry.colorOverride, source: 'override' }
    return computeNodeColor(
      () => entry.type,
      () => tryGetIndex(this.groups.value, this.getNodeMainSuggestion(id)?.groupIndex),
      () => this.getExpressionInfo(id)?.typeInfo?.primaryType,
      () => entry.cachedAppearance?.color,
      () => this.isNodeSuggestionPending(id),
    )
  })

  /** TODO: Add docs */
  getNodeFirstOutputPort(id: NodeId | undefined): AstId | undefined {
    return id ? (set.first(this.nodeOutputPorts.lookup(id)) ?? this.idFromExternal(id)) : undefined
  }

  /** TODO: Add docs */
  *getNodeUsages(id: NodeId): IterableIterator<AstId> {
    const outputPorts = this.nodeOutputPorts.lookup(id)
    for (const outputPort of outputPorts) {
      yield* this.connections.lookup(outputPort)
    }
  }

  /** @returns True if the identified expression is the destination of a graph connection. */
  isNodeUsage(id: AstId | undefined): boolean {
    if (!id) return false
    return this.connections.reverseLookup(id).size != 0
  }

  /** @returns True if the edge exists in the graph. */
  connectionExists(edge: ConnectedEdge) {
    return isAstId(edge.target) && this.connections.lookup(edge.source).has(edge.target)
  }

  /** TODO: Add docs */
  getExpressionNodeId(exprId: AstId | undefined): NodeId | undefined {
    return exprId && set.first(this.nodeIdToExprIds.reverseLookup(exprId))
  }

  /** TODO: Add docs */
  getPatternExpressionNodeId(exprId: AstId | undefined): NodeId | undefined {
    return exprId && set.first(this.nodeIdToPatternExprIds.reverseLookup(exprId))
  }

  /**
   * The node whose pattern binds the identifier. Only the nodes of the graph count: a name bound
   * inside a function frame's lambda defines no node, the frame being open or closed.
   */
  getIdentDefiningNode(ident: string): NodeId | undefined {
    for (const binding of this.identifierToBindingId.lookup(ident)) {
      const nodeId = this.getPatternExpressionNodeId(binding)
      if (nodeId != null && this.nodeIdToNode.get(nodeId)?.frameHost == null) return nodeId
    }
    return undefined
  }

  /**
   * Every node of `block` that binds the identifier, with the identifier that binds it there: a
   * name may be bound by several lines of a block, one after the other.
   */
  bindingsIn(ident: string, block: NodeBlock): { node: NodeId; binding: AstId }[] {
    const found: { node: NodeId; binding: AstId }[] = []
    for (const binding of this.identifierToBindingId.lookup(ident)) {
      const node = this.getPatternExpressionNodeId(binding)
      if (node != null && sameBlock(this.blockOf(node), block)) found.push({ node, binding })
    }
    return found
  }

  /**
   * What the identifier means where the lines of `block` read it: the node that binds it, or for a
   * parameter of the block's function frame, what the parameter's edges start at. In a frame, a
   * line of the frame comes first, then the frame's parameters, then the nodes of the graph. Which
   * of several lines binding the same name is meant is not decided by the block alone (the first
   * found is): when the name is read by an existing node, `at`, and that node's code reads it, what
   * is meant is what that reading is bound to (the alias analysis of the method), which may be a
   * value from outside the frame although a later line of the frame binds the name too. A reading
   * bound to something that is no value with a port (a local function of the frame's body, the
   * parameter of a function inside the line) means none: nothing is returned, rather than another
   * value that happens to have the name.
   */
  resolveIdentifier(
    ident: string,
    block: NodeBlock = METHOD_BLOCK,
    at?: NodeId,
  ): { node: NodeId } | { parameter: AstId } | undefined {
    const read = at != null ? this.resolveReading(ident, at, block) : undefined
    if (read !== undefined) return read ?? undefined
    if (block.kind === 'frame') {
      for (const binding of this.identifierToBindingId.lookup(ident)) {
        const nodeId = this.getPatternExpressionNodeId(binding)
        if (nodeId != null && this.nodeIdToNode.get(nodeId)?.frameHost === block.host)
          return { node: nodeId }
      }
      const inputs = this.getOpenNodeFrame(block.host)?.inputs ?? []
      for (const input of [...inputs].reverse())
        if (input.source instanceof Ast.Ident && input.source.code() === ident)
          return { parameter: input.source.id }
    }
    const node = this.getIdentDefiningNode(ident)
    return node != null ? { node } : undefined
  }

  /**
   * What the name `ident`, as the code of the node `at` reads it, is bound to; see
   * {@link resolveIdentifier}. `undefined` when the node's code does not read the name (the block
   * then says what it means); `null` when it reads it and the reading is bound to no value with a
   * port.
   *
   * A host's code is its call: the lines of its function frame are nodes of their own, or, with
   * the frame closed, code of another scope, and what they read says nothing of the name at the
   * host (in `data.map row->` with a body line `data = row.x`, the body's `data` is not the
   * receiver's). So the readings inside the host's function are not counted.
   */
  private resolveReading(
    ident: string,
    at: NodeId,
    block: NodeBlock,
  ): { node: NodeId } | { parameter: AstId } | null | undefined {
    const expression = this.nodeIdToNode.get(at)?.innerExpr
    if (expression == null || !inModule(expression)) return undefined
    const ownFunction = this.getNodeFrame(at)?.lambda.id
    const readings: AstId[] = []
    Ast.visitRecursive(expression, (ast) => {
      if (ast.id === ownFunction) return false
      if (ast instanceof Ast.Ident && ast.code() === ident) readings.push(ast.id)
      return true
    })
    const inputs = block.kind === 'frame' ? (this.getOpenNodeFrame(block.host)?.inputs ?? []) : []
    for (const binding of this.identifierToBindingId.lookup(ident)) {
      const usages = this.bindings.get(binding)?.usages
      if (!usages || !readings.some((reading) => usages.has(reading))) continue
      const node = this.getPatternExpressionNodeId(binding)
      if (node != null) return { node }
      if (inputs.some((input) => input.source.id === binding)) return { parameter: binding }
      return null
    }
    return undefined
  }

  /** What the engine said of each selected lambda's call; set by the graph store. */
  private frameSamples: ReadonlyMap<ExternalId, FrameSample> = new Map()
  private frameSampleOf(lambdaId: ExternalId): FrameSample | undefined {
    return this.frameSamples.get(lambdaId)
  }

  /**
   * Read the values of the expressions in the body of an open function frame from the engine's
   * sample of the frame's call, given the sample of each lambda. See {@link getExpressionInfo}.
   */
  useFrameSamples(samples: ReadonlyMap<ExternalId, FrameSample>) {
    this.frameSamples = samples
  }

  /** Where the text of a dataflow error is fetched from: an ordinary expression's, and a body's. */
  private dataflowErrorTexts = {
    ordinary: (_id: ExternalId): string | undefined => undefined,
    body: (_id: ExternalId): string | undefined => undefined,
  }

  /** Set where the text of a dataflow error comes from. See {@link getDataflowErrorMessage}. */
  useDataflowErrorTexts(texts: GraphDb['dataflowErrorTexts']) {
    this.dataflowErrorTexts = texts
  }

  /**
   * The text of the dataflow error an expression has, once fetched. For an expression in the body
   * of a function frame it is the text of the error in the sampled call; while the frame has no
   * sampled call there is none. (The payload of a `DataflowError` carries no text: it is a
   * visualization of the expression that brings it, which for a body expression is keyed to the
   * sample.)
   */
  getDataflowErrorMessage(id: ExternalId): string | undefined {
    const key = this.frameSampleKey(id)
    if (key === undefined) return this.dataflowErrorTexts.ordinary(id)
    return key === null ? undefined : this.dataflowErrorTexts.body(id)
  }

  /**
   * The infos of the body expressions of every sampled frame's call: what the engine reported for
   * them, none of which is in the value registry.
   */
  *sampledBodyInfos(): IterableIterator<[ExternalId, ExpressionInfo]> {
    for (const sample of this.frameSamples.values()) {
      if (sample.state !== 'sampled') continue
      yield* sample.infos
    }
  }

  /** Whether a function frame is open anywhere in the graph: it then has body nodes. */
  private readonly anyFrameOpen = computed(() => {
    for (const node of this.nodeIdToNode.values()) if (node.frameHost != null) return true
    return false
  })

  /** The views of expression infos whose value is hidden, one per info. */
  private withoutValues = new WeakMap<ExpressionInfo, ExpressionInfo>()
  /** The infos of body expressions that have no value in the sampled call, by reason and call. */
  private unavailableInfos = new Map<string, ExpressionInfo>()

  /**
   * The sample of the function frame whose body the expression is in, with the lambda it is for;
   * undefined when it is not in the body of an open frame. A frame whose lambda the execution
   * context has no sample for yet is `pending` with no values.
   */
  /**
   * The node an expression belongs to. The expression index starts at the node's inner expression,
   * so the outer root of a prefixed line (a Write prefix) is found by being the node itself.
   */
  private nodeOfExpression(astId: AstId | undefined): NodeId | undefined {
    const indexed = this.getExpressionNodeId(astId)
    if (indexed != null || astId == null) return indexed
    const external = this.idToExternal(astId)
    return external != null && this.nodeIdToNode.has(external as NodeId) ?
        (external as NodeId)
      : undefined
  }

  /**
   * Whether the expression is in a line of an open function frame's body (the line, or any
   * expression inside it), by membership: whatever the frame's sample says of it, or that the
   * engine samples no calls at all.
   */
  isFrameBodyExpression(id: ExternalId): boolean {
    const nodeId = this.nodeOfExpression(this.idFromExternal(id)) ?? (id as NodeId)
    return this.nodeIdToNode.get(nodeId)?.frameHost != null
  }

  private frameBodyOf(
    astId: AstId | undefined,
  ): { lambdaId: ExternalId; sample: FrameSample } | undefined {
    const nodeId = this.nodeOfExpression(astId)
    const host = nodeId != null ? this.nodeIdToNode.get(nodeId)?.frameHost : undefined
    if (host == null) return undefined
    const lambdaId = this.getNodeFrame(host)?.lambdaId
    if (lambdaId == null) return undefined
    return { lambdaId, sample: this.frameSampleOf(lambdaId) ?? NOT_SAMPLED }
  }

  /**
   * What the engine last reported for the expression. The expressions in the body of an open
   * function frame are the exception: the engine reports them only in its sample of the frame's
   * call, which is what is read here. In a sampled call, a body expression that did not run has a
   * `Pending` payload with the reason. While the call is awaited or did not run, the payload is
   * `Pending` and there is no profiling, but the type and the method call stay (the last ones known,
   * also a method call that is only in the value's function schema, see {@link getMethodCall}),
   * since the widgets, the ports and the colour are laid out from them and the node keeps its size
   * from one call to the next. An engine that does not sample calls sends the values itself.
   */
  getExpressionInfo(id: AstId | ExternalId | undefined): ExpressionInfo | undefined {
    const externalId = isUuid(id) ? id : this.idToExternal(id)
    if (!this.anyFrameOpen.value) return this.valuesRegistry.getExpressionInfo(externalId)
    const astId = isUuid(id) ? this.idFromExternal(id) : id
    const body = this.frameBodyOf(astId)
    if (body == null || body.sample.state === 'unsupported')
      return this.valuesRegistry.getExpressionInfo(externalId)
    const { sample } = body
    const known = externalId != null ? sample.infos.get(externalId) : undefined
    if (sample.state === 'sampled') {
      if (known != null) return known
      const reason = externalId != null ? sample.unavailable.get(externalId) : undefined
      if (reason != null) return this.unavailableInfo(reason, sample.call)
      // The sample wins for the ids it lists; any other (inside a nested lambda of the line, say)
      // is what the engine reports by itself.
      return this.valuesRegistry.getExpressionInfo(externalId)
    }
    if (known == null) return PENDING_INFO
    let hidden = this.withoutValues.get(known)
    if (hidden == null) {
      hidden = withoutValue(known)
      this.withoutValues.set(known, hidden)
    }
    return hidden
  }

  /**
   * Which call's data a visualization of the node asks for, when the node is in the body of a
   * function frame: `lambdaId:revision`, the revision being the one the frame's call was selected
   * at, once the engine has sampled it. `null` while there is no sampled call to read (awaited, not
   * run, not found): the visualization has no data to ask for. `undefined` for any other node, and
   * where the engine sends the values itself.
   */
  frameSampleKey(id: ExternalId, requireValue = false): string | null | undefined {
    if (!this.anyFrameOpen.value) return undefined
    // The expression may be any inside a body line, not the line itself.
    const nodeId = this.nodeOfExpression(this.idFromExternal(id)) ?? (id as NodeId)
    const host = this.nodeIdToNode.get(nodeId)?.frameHost
    const lambdaId = host != null ? this.getNodeFrame(host)?.lambdaId : undefined
    if (lambdaId == null) return undefined
    const sample = this.frameSampleOf(lambdaId)
    if (sample?.state === 'unsupported') return undefined
    if (sample?.state !== 'sampled') return null
    // One decision per id, for the payload, the error text and the visualization alike: the sample
    // decides for the ids it lists, and the engine's own updates for the others (an expression
    // inside a nested lambda of the line, say). `undefined` is "not the sample's".
    if (sample.infos.has(id)) return `${lambdaId}:${sample.selectedAt}`
    if (sample.unavailable.has(id)) {
      // Listed as unavailable: no value to evaluate a visualization of, which would be pending for
      // ever, so a node's own visualization (`requireValue`) asks for none.
      return requireValue ? null : `${lambdaId}:${sample.selectedAt}`
    }
    return undefined
  }

  /**
   * Why an expression in the body of a sampled frame has no value to show, when the call did not
   * observe it (it did not run in the call, or left the body by a tail call); undefined for any
   * other expression. The text is the one its `Pending` payload carries.
   */
  getUnobservedReason(id: ExternalId): string | undefined {
    if (this.frameSampleKey(id) == null) return undefined
    const payload = this.getExpressionInfo(id)?.payload
    return payload?.type === 'Pending' ? payload.message : undefined
  }

  private unavailableInfo(reason: UnavailableReason, call: number): ExpressionInfo {
    const key = `${reason}:${call}`
    let info = this.unavailableInfos.get(key)
    if (info == null) {
      info = {
        ...PENDING_INFO,
        payload: {
          type: 'Pending',
          message:
            reason === 'tailCall' ? 'Value not observed (tail call)' : `Not run in call ${call}`,
        },
      }
      this.unavailableInfos.set(key, info)
    }
    return info
  }

  /**
   * What is known of the expression, its value included, where {@link getExpressionInfo} may show
   * none: the last values of a frame's body are kept for the widgets' layout.
   */
  private lastKnownInfo(id: AstId): ExpressionInfo | undefined {
    const externalId = this.idToExternal(id)
    const body = this.anyFrameOpen.value ? this.frameBodyOf(id) : undefined
    if (body == null || body.sample.state === 'unsupported')
      return this.valuesRegistry.getExpressionInfo(externalId)
    if (externalId == null) return undefined
    const listed = body.sample.infos.get(externalId)
    if (
      listed != null ||
      body.sample.state !== 'sampled' ||
      body.sample.unavailable.has(externalId)
    )
      return listed
    return this.valuesRegistry.getExpressionInfo(externalId)
  }

  /**
   * @returns type info of the expression bound to the given identifier where the lines of `block`
   * read it, or where the node `at` reads it (see {@link resolveIdentifier}), if available. A frame's line and parameter have the
   * type the engine reported for the frame's call.
   */
  getTypeOfIdentifier(
    ident: string,
    block: NodeBlock = METHOD_BLOCK,
    at?: NodeId,
  ): TypeInfo | undefined {
    const resolved = this.resolveIdentifier(ident, block, at)
    if (resolved == null) return undefined
    return 'node' in resolved ?
        this.getExpressionInfo(resolved.node)?.typeInfo
      : this.typeOfParameter(resolved.parameter)
  }

  /**
   * The type a frame's parameter has in the frame's call. The engine reports no value for the
   * parameter itself (its name in the lambda is a pattern, not an expression), but it reports one
   * for every place the body reads it, and each of those is the parameter's value: the type is
   * that of the first one known. A parameter the body does not read has no known type.
   *
   * A place a line reads it is an expression of a body node, which {@link getExpressionInfo} reads
   * from the frame's sample. The returned name of a function that returns a parameter
   * (`item-> item`) is no node: it is among the host's expressions, where nothing is read from a
   * sample, though the sample is where the engine reports it. So each place is also looked up in
   * the sample of the parameter's own function.
   */
  private typeOfParameter(parameter: AstId): TypeInfo | undefined {
    const own = this.getExpressionInfo(parameter)?.typeInfo
    if (own != null) return own
    const host = this.getExpressionNodeId(parameter)
    const lambdaId = host != null ? this.getNodeFrame(host)?.lambdaId : undefined
    const sampled = lambdaId != null ? this.frameSampleOf(lambdaId)?.infos : undefined
    for (const usage of this.bindings.get(parameter)?.usages ?? []) {
      const external = sampled && this.idToExternal(usage)
      const type =
        this.getExpressionInfo(usage)?.typeInfo ??
        (external != null ? sampled?.get(external)?.typeInfo : undefined)
      if (type != null) return type
    }
    return undefined
  }

  /** TODO: Add docs */
  getOutputPortIdentifier(source: AstId | undefined): string | undefined {
    return source ? this.bindings.get(source)?.identifier : undefined
  }

  /** Every binding of the method (a pattern's identifier), with the expressions that use it. */
  *bindingUsages(): Generator<[AstId, ReadonlySet<AstId>]> {
    for (const [id, info] of this.bindings.entries()) yield [id, info.usages]
  }

  /** The bindings of the method that bind the identifier, wherever they are in it. */
  bindingsOf(ident: string): Iterable<AstId> {
    return this.identifierToBindingId.lookup(ident)
  }

  /** TODO: Add docs */
  identifierUsed(ident: string): boolean {
    return this.identifierToBindingId.hasKey(ident)
  }

  /** TODO: Add docs */
  nodeIds(): IterableIterator<NodeId> {
    return this.nodeIdToNode.keys()
  }

  /** TODO: Add docs */
  isNodeId(externalId: ExternalId): externalId is NodeId {
    return this.nodeIdToNode.has(asNodeId(externalId))
  }

  /** TODO: Add docs */
  isKnownFunctionCall(id: AstId): boolean {
    return this.getMethodCallInfo(id) != null
  }

  /** TODO: Add docs */
  getMethodCall(id: AstId): MethodCall | undefined {
    const info = this.getExpressionInfo(id)
    if (info == null) return
    if (info.methodCall) return info.methodCall
    // The schema is part of how the widgets are laid out, so it is read from what the engine
    // reported even where the value itself is hidden (the body of a frame).
    const payload = this.lastKnownInfo(id)?.payload
    if (payload?.type === 'Value' && payload.functionSchema) {
      const translated = translateMethodCall(payload.functionSchema, this.projectNames)
      if (translated.ok) return translated.value
      else
        translated.error.log(
          "Ignoring MethodCall value in functionSchema, because it' ill formatted",
        )
    }
    return
  }

  /** TODO: Add docs */
  getMethodCallInfo(id: AstId): MethodCallInfo | undefined {
    const methodCall = this.getMethodCall(id)
    if (methodCall == null) return
    const suggestion = this.suggestionDb.entryByMethodPointer(methodCall.methodPointer)
    if (suggestion == null) return
    return { methodCall, methodCallSource: id, suggestion }
  }

  /** The CSS colour (or `var(…)` reference) the node is displayed with. */
  getNodeColorStyle(id: NodeId): string {
    return this.nodeColor.lookup(id)?.color ?? 'var(--node-color-no-type)'
  }

  /** Where the node's displayed colour comes from. */
  getNodeColorSource(id: NodeId): NodeColorSource {
    return this.nodeColor.lookup(id)?.source ?? 'none'
  }

  /** TODO: Add docs */
  moveNodeToTop(id: NodeId) {
    const node = this.nodeIdToNode.get(id)
    if (!node) return
    node.zIndex = this.highestZIndex + 1
    this.highestZIndex++
  }

  /** Get the method name from the stack item. */
  stackItemToMethodName(item: StackItem): string | undefined {
    switch (item.type) {
      case 'ExplicitCall': {
        return item.methodPointer.name
      }
      case 'LocalCall': {
        const exprId = item.expressionId
        const info = this.valuesRegistry.getExpressionInfo(exprId)
        return info?.methodCall?.methodPointer.name
      }
    }
  }

  /**
   * Scan the block to identify nodes.
   *
   * Run when nodes are added or deleted, change external ID, or the chain of expressions outside any node's root
   * expression changes.
   */
  updateNodes(
    functionAst_: Ast.FunctionDef,
    { watchEffect }: { watchEffect: (f: () => void) => WatchStopHandle },
  ) {
    const currentNodeIds = new Set<NodeId>()
    const body = [...functionAst_.bodyExpressions()]
    const args = functionAst_.argumentDefinitions
    const update = (
      nodeId: NodeId,
      ast: Ast.Expression | Ast.Statement,
      isInput: boolean,
      isOutput: boolean,
      argIndex: number | undefined,
      frameHost?: NodeId,
    ) => {
      const oldNode = nonReactiveView(this.nodeSources.get(nodeId)?.data)
      if (oldNode) {
        const node = resumeShallowReactivity<NodeSource>(oldNode)
        if (oldNode.isOutput !== isOutput) node.isOutput = isOutput
        if (oldNode.isInput !== isInput) node.isInput = isInput
        if (oldNode.argIndex !== argIndex) node.argIndex = argIndex
        if (oldNode.outerAst.id !== ast.id) node.outerAst = ast
        if (oldNode.frameHost !== frameHost) node.frameHost = frameHost
      } else {
        const data = shallowReactive({ isOutput, outerAst: ast, isInput, argIndex, frameHost })
        const stop = watchEffect(() =>
          this.updateNodeStructure(
            nodeId,
            data.outerAst,
            data.isOutput,
            data.isInput,
            data.argIndex,
            data.frameHost,
          ),
        )
        this.nodeSources.set(nodeId, { data, stop })
      }
      currentNodeIds.add(nodeId)
    }
    args.forEach((argDef, index) => {
      const argPattern = argDef.pattern.node
      const nodeId = asNodeId(argPattern.externalId)
      update(nodeId, argPattern, true, false, index)
    })
    body.forEach((outerAst, index) => {
      const nodeId = nodeIdFromOuterAst(outerAst)
      if (!nodeId) return
      const isLastInBlock = index === body.length - 1
      update(nodeId, outerAst, false, isLastInBlock, undefined)
      // The lines of an open frame are nodes too, marked with their host. Reading the host's
      // `frame` here makes opening and closing it scan the nodes again.
      const host = this.nodeIdToNode.get(nodeId)
      const frame = host && this.openFrameOf(nodeId, host)
      for (const line of frame?.body ?? []) {
        update(asNodeId(line.externalId), line.outerAst, false, false, undefined, nodeId)
      }
    })
    for (const [nodeId, info] of this.nodeSources.entries()) {
      if (!currentNodeIds.has(nodeId)) {
        // Still in the code: its line is in a function now, whose frame is closed.
        if (this.lastPlaces.lost(nodeId) && holdsExternalId(functionAst_, nodeId))
          this.lastPlaces.forget(nodeId)
        this.placesUnderDrafts.delete(nodeId)
        info.stop()
        this.nodeIdToNode.delete(nodeId)
        this.nodeSources.delete(nodeId)
      }
    }
  }

  /** Scan a node's content from its outer expression down to, but not including, its inner expression. */
  private updateNodeStructure(
    nodeId: NodeId,
    ast: Ast.Statement | Ast.Expression,
    isOutput: boolean,
    isInput: boolean,
    argIndex?: number,
    frameHost?: NodeId,
  ) {
    // The node's line may have left the module while the node keeps its expression: an undo takes
    // back the name a returned line of a function frame was given (its assignment goes, the
    // expression returns to its old statement). This effect can run before the scan of the nodes
    // (`updateNodes`) has given the node its new line, and reading a line that is not in the
    // module throws, which would end the flush with the graph half-updated. The scan runs in the
    // same flush and brings this effect back with the new line.
    if (!inModule(ast)) return
    const newNode =
      frameHost != null ? frameBodyNodeFromAst(ast, frameHost)
      : isInput ? inputNodeFromAst(ast as Ast.Expression, argIndex ?? 0)
      : nodeFromAst(ast as Ast.Statement, isOutput)
    if (!newNode) return
    const oldNode = this.nodeIdToNode.getUntracked(nodeId)
    if (oldNode == null) {
      const nodeMeta = newNode.rootExpr.nodeMetadata
      const metadataPosition = nodeMeta.get('position')
      if (frameHost != null) this.lastPlaces.forget(nodeId)
      else if (metadataPosition && !metadataPosition.inFrame)
        this.lastPlaces.found(nodeId, metadataPosition)
      const pos = metadataPosition ?? this.lastPlaces.lost(nodeId)
      const savedPosition = scenePositionFromMetadata(pos)
      // A body node's place is laid out by the graph store from its saved place in the frame
      // (`framePosition`); until the layout, it sits on its host, never unplaced (which would make
      // it place itself).
      const hostPosition =
        frameHost != null ? this.nodeIdToNode.getUntracked(frameHost)?.position : undefined
      const metadataFields = {
        position:
          frameHost != null ?
            hostPosition && !hostPosition.equals(Vec2.Infinity) ?
              hostPosition
            : Vec2.Zero
          : (savedPosition ?? Vec2.Infinity),
        home: frameHost == null && savedPosition ? pos : undefined,
        height: pos?.h,
        vis: nodeMeta.get('visualization'),
        colorOverride: nodeMeta.get('colorOverride'),
        isExpanded: (nodeMeta.get('displayMode') ?? 'expanded') === 'expanded',
        argumentRows: nodeMeta.get('argumentRows') === true,
        cachedAppearance: sanitizeCachedAppearance(nodeMeta.get('cachedAppearance')),
        ...(frameHost != null ? NO_FRAME_FIELDS : frameFieldsOfMetadata(nodeMeta)),
        framePosition: frameHost != null ? bodyPositionFromMetadata(pos) : undefined,
      }
      this.nodeIdToNode.set(nodeId, {
        ...newNode,
        ...metadataFields,
        zIndex: this.highestZIndex,
      })
    } else {
      const {
        type,
        outerAst,
        pattern,
        rootExpr,
        innerExpr,
        primaryApplication,
        prefixes,
        conditionalPorts,
        argIndex,
        frameHost: newFrameHost,
      } = newNode
      const node = resumeReactivity(oldNode)
      if (oldNode.type !== type) node.type = type
      if (oldNode.frameHost !== newFrameHost) {
        node.frameHost = newFrameHost
        this.placesUnderDrafts.delete(nodeId)
        // The line was re-indented into or out of a lambda, keeping its id. Its saved position is
        // read again for its new block, as for a node new to the database (the frame closed): a
        // position saved for the other kind of block is none, so a line that left its frame waits
        // for the normal placement (rather than stays where it was stacked under its host), and a
        // line that entered one is stacked by its frame. Nothing is written for it here.
        const pos = rootExpr.nodeMetadata.get('position')
        if (newFrameHost == null) {
          const place = scenePositionFromMetadata(pos)
          node.position = place ?? Vec2.Infinity
          node.home = place && pos
          node.framePosition = undefined
        } else {
          node.home = undefined
          node.framePosition = bodyPositionFromMetadata(pos)
          this.lastPlaces.forget(nodeId)
        }
      }
      type NodeAstField = objects.ExtractKeys<Node, Ast.Ast | undefined>
      const updateAst = (field: NodeAstField) => {
        // Also when one of the two is absent: an expression that has left the module (a pattern
        // the line lost with its name) has no id to read, as an absent one has none.
        const was = oldNode[field]
        const now = newNode[field]
        if ((was == null) !== (now == null) || was?.id !== now?.id) node[field] = now as any
      }
      const astFields: NodeAstField[] = ['outerAst', 'pattern', 'rootExpr', 'innerExpr']
      const rootReplaced = oldNode.rootExpr.id !== rootExpr.id
      astFields.forEach(updateAst)
      // An edit that replaces the node's root expression (an argument written into its call makes
      // the call the function of a new application) gives the new root a copy of the old root's
      // metadata, and no metadata update tells what the same edit wrote into that copy. The frame's
      // flag is written that way, with the lambda it is the frame of (`createNodeFrame` in
      // `graph.ts`): a flag the new root holds is the node's, and with it every frame field of that
      // root, read as for a node new to the database (an undo brings back a root that never had
      // the call chosen since: the node must not keep that call beside the root's flag). A new
      // root without a flag says nothing (a line retyped in the code editor may get a root with
      // none, and its frame stays): the flag is taken away only by a metadata update, as the undo
      // of `createNodeFrame` makes on the old root.
      if (rootReplaced) {
        // Read from the new root both ways: an undo may bring back a root that was never opened,
        // and tells of no change to its metadata.
        const argumentRows = rootExpr.nodeMetadata.get('argumentRows') === true
        if (oldNode.argumentRows !== argumentRows) node.argumentRows = argumentRows
        // Likewise its home, which the same edit may have written into the copy.
        const saved = rootExpr.nodeMetadata.get('position')
        if (this.savesHomes && newFrameHost == null && saved && !saved.inFrame) {
          node.home = saved
          this.lastPlaces.found(nodeId, saved)
        }
      }
      if (rootReplaced && newFrameHost == null) {
        const fields = frameFieldsOfMetadata(rootExpr.nodeMetadata)
        if (fields.frame) {
          const { frame, frameCall, frameLegacyCall, frameSize } = fields
          if (frame.open !== node.frame?.open || frame.call !== node.frame?.call) node.frame = frame
          if (frameCall !== node.frameCall) node.frameCall = frameCall
          if (frameLegacyCall !== node.frameLegacyCall) node.frameLegacyCall = frameLegacyCall
          if (
            frameSize?.width !== node.frameSize?.width ||
            frameSize?.height !== node.frameSize?.height
          )
            node.frameSize = frameSize
        }
      }
      if (oldNode.primaryApplication.function !== newNode.primaryApplication.function) {
        node.primaryApplication.function = newNode.primaryApplication.function
      }
      if (oldNode.primaryApplication.selfArgument !== newNode.primaryApplication.selfArgument) {
        node.primaryApplication.selfArgument = newNode.primaryApplication.selfArgument
      }
      if (
        !arrayEquals(
          (oldNode.primaryApplication.accessChain as AstId[] | null) ?? [],
          newNode.primaryApplication.accessChain ?? [],
        )
      ) {
        node.primaryApplication.accessChain = newNode.primaryApplication.accessChain
      }
      if (!recordEqual(oldNode.prefixes, prefixes)) node.prefixes = prefixes
      syncSetDiff(node.conditionalPorts, oldNode.conditionalPorts, conditionalPorts)
      // Ensure new fields can't be added to `NodeAstData` without this code being updated.
      const _allFieldsHandled = {
        type,
        outerAst,
        pattern,
        rootExpr,
        innerExpr,
        primaryApplication,
        prefixes,
        conditionalPorts,
        argIndex,
        frameHost: newFrameHost,
      } satisfies AllNodeFieldsFromAst
    }
  }

  /** The method whose bindings were last analysed ({@link updateBindings}). */
  private boundMethod: Ast.FunctionDef | undefined

  /**
   * Whether the method binds the name in its own scope, where its lines read it: a line's name, a
   * parameter of the method, a function defined in it (which is no node). A name bound inside a
   * lambda or a local function (another node's function parameter, a line of a frame) is not in
   * that scope. From the alias analysis of the method.
   */
  isNameBoundInMethodScope(ident: string): boolean {
    const method = this.boundMethod
    if (method == null) return false
    for (const bindingId of this.identifierToBindingId.lookup(ident)) {
      const binding = method.module.tryGet(bindingId)
      if (binding != null && isBoundInScopeOf(binding, method)) return true
    }
    return false
  }

  /** Deeply scan the function to perform alias-analysis. */
  updateBindings(func: Ast.FunctionDef, moduleSource: Pick<SourceDocument, 'text' | 'getSpan'>) {
    this.boundMethod = func
    const newBindings = analyzeBindings(func, moduleSource)
    for (const id of this.bindings.keys()) {
      if (!newBindings.has(id)) this.bindings.delete(id)
    }
    for (const [id, newInfo] of newBindings) {
      const oldInfo = this.bindings.getUntracked(id)
      if (oldInfo == null) {
        this.bindings.set(id, newInfo)
      } else {
        const info = resumeReactivity(oldInfo)
        if (oldInfo.identifier !== newInfo.identifier) info.identifier = newInfo.identifier
        syncSetDiff(info.usages, oldInfo.usages, newInfo.usages)
      }
    }
  }

  /** TODO: Add docs */
  updateExternalIds(topLevel: Ast.Ast) {
    const idToExternalNew = new Map()
    const idFromExternalNew = new Map()
    Ast.visitRecursive(topLevel, (ast) => {
      idToExternalNew.set(ast.id, ast.externalId)
      idFromExternalNew.set(ast.externalId, ast.id)
    })
    const updateMap = <K, V>(map: Map<K, V>, newMap: Map<K, V>) => {
      for (const key of map.keys()) if (!newMap.has(key)) map.delete(key)
      for (const [key, value] of newMap) map.set(key, value)
    }
    updateMap(this.idToExternalMap, idToExternalNew)
    updateMap(this.idFromExternalMap, idFromExternalNew)
  }

  /**
   * Draw these nodes of the method, and no others, at drafts of their places: a drag. `position` is
   * where a node is drawn, for whatever reads it: its edges, its frame, the snap lines. This is the
   * only place that sets it to a draft. What lays the graph out reads {@link placeOf} instead.
   */
  setDrafts(drafts: ReadonlyMap<NodeId, Vec2>) {
    for (const [id, place] of [...this.placesUnderDrafts]) {
      if (drafts.has(id)) continue
      this.placesUnderDrafts.delete(id)
      const node = this.nodeIdToNode.get(id)
      if (node) this.setPlace(id, node, place)
    }
    for (const [id, draft] of drafts) {
      const node = this.nodeIdToNode.get(id)
      if (!node || node.frameHost != null) continue
      if (!this.placesUnderDrafts.has(id)) this.placesUnderDrafts.set(id, node.position)
      if (!node.position.equals(draft)) node.position = draft
    }
  }

  /** The node's place in the scene: where it is drawn, unless that is a draft. */
  placeOf(id: NodeId): Vec2 | undefined {
    return this.placesUnderDrafts.get(id) ?? this.nodeIdToNode.get(id)?.position
  }

  /** Draw nodes of the method at these places ({@link savesHomes}). */
  setPlaces(places: ReadonlyMap<NodeId, Vec2>) {
    for (const [id, place] of places) {
      const node = this.nodeIdToNode.get(id)
      if (node && node.frameHost == null) this.setPlace(id, node, place)
    }
  }

  private setPlace(id: NodeId, node: Node, place: Vec2) {
    if (this.placeOf(id)?.equals(place)) return
    if (this.placesUnderDrafts.has(id)) this.placesUnderDrafts.set(id, place)
    else node.position = place
  }

  /**
   * Apply the provided metadata updates. `byOwnUndo`: they are made by an undo or a redo of this
   * client.
   */
  updateMetadata(astId: Ast.AstId, changes: NodeMetadata, byOwnUndo = false) {
    const nodeId = asNodeId(this.idToExternal(astId))
    if (nodeId == null) return
    // Also for a node that is not in the graph now (another method is shown).
    const backTo =
      changes.has('position') && !changes.get('position') ?
        this.lastPlaces.removed(nodeId, byOwnUndo)
      : undefined
    const node = this.nodeByRootAstId(astId)
    if (!node) return
    if (changes.has('position')) {
      const newPos = changes.get('position')
      if (node.frameHost != null) {
        // A place in the frame, or none (an undo of the first move): the frame lays it out.
        const place = bodyPositionFromMetadata(newPos)
        if (place?.x !== node.framePosition?.x || place?.y !== node.framePosition?.y)
          node.framePosition = place
      } else {
        // A place in a frame (of a line re-indented out of it, written by another client) is no
        // scene position: it changes nothing.
        const newPosVec = scenePositionFromMetadata(newPos)
        if (newPos && newPosVec) this.lastPlaces.arrived(nodeId, newPos)
        const place = newPosVec ?? scenePositionFromMetadata(backTo)
        if (place) node.home = newPosVec ? newPos : backTo
        if (place && !this.savesHomes) this.setPlace(nodeId, node, place)
      }
      // The height is saved in the position: with no position (an undo of the first resize of a line
      // in a frame, which saved both), there is no saved height either. A node of the method that
      // lost its position keeps both (`lastPlaces.ts`).
      const height = (newPos ?? this.lastPlaces.lost(nodeId))?.h
      if (height !== node.height) node.height = height
    }
    if (changes.has('frameSize') && node.frameHost == null) {
      const size = copyFrameSize(changes.get('frameSize'))
      if (size?.width !== node.frameSize?.width || size?.height !== node.frameSize?.height)
        node.frameSize = size
    }
    if ((changes.has('frame') || changes.has('frameCall')) && node.frameHost == null) {
      // `changes` has the keys that changed: the other half of the frame is what the node has.
      if (changes.has('frameCall')) node.frameCall = changes.get('frameCall')
      if (changes.has('frame')) node.frameLegacyCall = changes.get('frame')?.call
      const open = changes.has('frame') ? changes.get('frame') : node.frame
      // A removed `frameCall` is the legacy call or 1, as a reload reads it.
      const newFrame = open && {
        open: open.open,
        call: node.frameCall ?? node.frameLegacyCall ?? 1,
      }
      if (newFrame?.open !== node.frame?.open || newFrame?.call !== node.frame?.call)
        node.frame = newFrame
    }
    if (changes.has('visualization')) {
      const newVis = changes.get('visualization')
      if (!visMetadataEquals(newVis, node.vis)) node.vis = newVis
    }
    if (changes.has('colorOverride')) {
      node.colorOverride = changes.get('colorOverride')
    }
    if (changes.has('cachedAppearance')) {
      node.cachedAppearance = sanitizeCachedAppearance(changes.get('cachedAppearance'))
    }
    if (changes.has('displayMode')) {
      // A removed display mode (an undo of the first collapse) is the default, as a reload reads it.
      const expanded = (changes.get('displayMode') ?? 'expanded') === 'expanded'
      if (node.isExpanded !== expanded) node.isExpanded = expanded
    }
    if (changes.has('argumentRows')) {
      const argumentRows = changes.get('argumentRows') === true
      if (node.argumentRows !== argumentRows) node.argumentRows = argumentRows
    }
  }

  /** TODO: Add docs */
  nodeByRootAstId(astId: Ast.AstId): Node | undefined {
    const nodeId = asNodeId(this.idToExternal(astId))
    return nodeId != null ? this.nodeIdToNode.get(nodeId) : undefined
  }

  /** Get the ID of the `Ast` corresponding to the given `ExternalId` as of the last synchronization. */
  idFromExternal(id: ExternalId | undefined): AstId | undefined {
    return id ? this.idFromExternalMap.get(id) : id
  }
  /**
   * Get the external ID corresponding to the given `AstId` as of the last synchronization.
   *
   *  Note that if there is an edit in progress (i.e. a `MutableModule` containing changes that haven't been committed
   *  and observed), this may be different from the value return by calling `toExternal` on the edited `Ast` object.
   *
   *  When performing an edit and obtaining an ID to be sent to the engine, always use `Ast.toExternal`, which gives the
   *  ID the node will have once it is committed.
   *
   *  When looking up a node in data previously obtained from the engine, the choice depends on the situation:
   *  - If the data being looked up should be inherited from the previous holder of the `ExternalId`, use the current
   *    `toExternal`.
   *  - If the data should be associated with the `Ast` that the engine was referring to, use `idToExternal`.
   *  Either choice is an approximation that will be used until the engine provides an update after processing the edit.
   */
  idToExternal(id: AstId | undefined): ExternalId | undefined {
    return id ? this.idToExternalMap.get(id) : undefined
  }

  /** Iterate over all connections with helper data (nodes and identifier). */
  *iterateConnections() {
    for (const [targetExprId, sourceExprIds] of this.connections.allReverse()) {
      const targetNode = this.getExpressionNodeId(targetExprId)
      for (const sourceExprId of sourceExprIds) {
        const sourceNode = this.getPatternExpressionNodeId(sourceExprId)
        const nodeWithSource = sourceNode ?? this.getExpressionNodeId(sourceExprId)
        // If source is not in pattern nor expression of any node, it's a function argument.
        const stringIdentifier = this.getOutputPortIdentifier(sourceExprId)
        const identifier = stringIdentifier ? unwrap(tryIdentifier(stringIdentifier)) : undefined
        yield {
          sourceExprId,
          targetExprId,
          sourceNode,
          targetNode,
          /// A node with source port.
          ///
          /// It differs from `sourceNode` because it is defined also when
          /// the connection source is in expression, not pattern; for example, when its
          /// lambda.
          nodeWithSource,
          identifier,
        }
      }
    }
  }

  /**
   * Synchronously replace all instances of specific method pointer usage within the value registry and
   * suggestion database.
   *
   * FIXME: This is a hack in order to make function renaming from within that function work correctly.
   * Execution contexts don't send expression updates about their parent frames, so we end up with an
   * outdated methodPointer on the parent frame's expression. We have to update the valueRegistry and
   * suggestionDb entries to keep it working correctly. Both need to be updated synchronously to avoid
   * flashing.
   */
  insertSyntheticMethodPointerUpdate(
    oldMethodPointer: MethodPointer,
    newMethodPointer: MethodPointer,
  ) {
    // The values of a frame's body are not in the registry.
    for (const value of iter.chain(
      this.valuesRegistry.db.values(),
      // Also what a pending frame keeps of its last sample: it lays out by it meanwhile.
      iter.chain(...[...this.frameSamples.values()].map((sample) => sample.infos.values())),
    )) {
      if (
        value.methodCall != null &&
        methodPointerEquals(value.methodCall.methodPointer, oldMethodPointer)
      ) {
        value.methodCall.methodPointer = newMethodPointer
      }
    }

    const suggestion = this.suggestionDb.findByMethodPointer(oldMethodPointer)
    const suggestionEntry = suggestion != null ? this.suggestionDb.get(suggestion) : null
    if (suggestionEntry != null) {
      Object.assign(suggestionEntry, {
        definedIn: newMethodPointer.module,
        memberOf: newMethodPointer.definedOnType,
        name: newMethodPointer.name,
      })
    }
  }
  /** TODO: Add docs */
  static Mock(
    registry = ComputedValueRegistry.Mock(),
    db = new SuggestionDb(),
    projectNames = mockProjectNameStore(),
    suggestionsLoaded: Readonly<Ref<boolean>> = ref(true),
    groups: DeepReadonly<GroupInfo[]> = [],
  ): GraphDb {
    return new GraphDb(db, ref(groups), registry, projectNames, suggestionsLoaded)
  }

  /** TODO: Add docs */
  mockNode(binding: string, id: NodeId, code?: string): Node {
    const edit = MutableModule.Transient()
    const ident = unwrap(tryIdentifier(binding))
    const expression = Ast.parseExpression(code ?? '0', edit)!
    const outerAst = Ast.Assignment.new(ident, expression, { edit })
    const pattern = outerAst.pattern

    const node: Node = {
      type: 'component',
      position: Vec2.Zero,
      home: undefined,
      height: undefined,
      vis: undefined,
      prefixes: { enableRecording: undefined },
      primaryApplication: { function: null, accessChain: null, selfArgument: null },
      colorOverride: undefined,
      cachedAppearance: undefined,
      conditionalPorts: new Set(),
      outerAst,
      pattern,
      rootExpr: expression,
      innerExpr: expression,
      zIndex: this.highestZIndex,
      argIndex: undefined,
      isExpanded: false,
      argumentRows: false,
      frameHost: undefined,
      frame: undefined,
      frameCall: undefined,
      frameSize: undefined,
      frameLegacyCall: undefined,
      framePosition: undefined,
    }
    const bindingId = pattern.id
    this.nodeIdToNode.set(id, node)
    this.bindings.set(bindingId, { identifier: binding, usages: new Set() })
    return node
  }
}

/**
 * Whether the expression is in its module still. A node of the graph can hold, until it is scanned
 * again, a line or a pattern that an edit has taken out of the module: a line that loses its name
 * keeps its node (an undo of naming the line a function frame returns), and the bindings may be
 * read again before the node is. Nothing can be read off such an expression (its fields are gone),
 * so what is derived from it is empty until the scan, which runs in the same flush.
 */
function inModule(ast: Ast.Ast): boolean {
  return ast.module.tryGet(ast.id) != null
}

/** Whether the code of `ast` holds the expression with this id. */
function holdsExternalId(ast: Ast.Ast, id: ExternalId): boolean {
  let holds = false
  Ast.visitRecursive(ast, (child) => {
    holds ||= child.externalId === id
    return !holds
  })
  return holds
}

/**
 * The saved place of a node in a frame, from its `position` metadata: relative to the frame's
 * content origin, clamped to be never negative. `undefined` for none: no position, a scene position
 * (not marked `inFrame`: saved for the line while it was a node of the method), and `(0, 0)`, which
 * is what the file holds for a node with a visualization and no position (`nodeMetadataToFile`):
 * the GUI never saves that place (see `BODY_MIN_X` in `frameLayout.ts`).
 */
export function bodyPositionFromMetadata(
  pos: { readonly x: number; readonly y: number; readonly inFrame?: true } | undefined,
): Vec2 | undefined {
  if (pos == null || !pos.inFrame || (pos.x === 0 && pos.y === 0)) return undefined
  return new Vec2(Math.max(0, pos.x), Math.max(0, pos.y))
}

/**
 * The saved scene position of a node of a method, from its `position` metadata. `undefined` for
 * none, and for a place in a frame (marked `inFrame`: saved for the line while it was in a lambda).
 */
export function scenePositionFromMetadata(
  pos: { readonly x: number; readonly y: number; readonly inFrame?: true } | undefined,
): Vec2 | undefined {
  return pos != null && !pos.inFrame ? new Vec2(pos.x, pos.y) : undefined
}

/** The block a node's line is in: the method's body, or the body of one open frame's lambda. */
export type NodeBlock = { kind: 'method' } | { kind: 'frame'; host: NodeId }
const METHOD_BLOCK: NodeBlock = Object.freeze({ kind: 'method' })

/** Whether two blocks are the same. */
export function sameBlock(a: NodeBlock, b: NodeBlock): boolean {
  return a.kind === 'method' ? b.kind === 'method' : b.kind === 'frame' && a.host === b.host
}

/**
 * True when a value defined in `source` may be used in `target`: a value of the method may be used
 * anywhere (in a frame it is a capture), a value of a frame's body only in that body.
 */
export function inScope(source: NodeBlock, target: NodeBlock): boolean {
  return source.kind === 'method' || sameBlock(source, target)
}

function copyFrameSize(
  size: Readonly<{ width: number; height: number }> | undefined,
): { width: number; height: number } | undefined {
  const sane = (side: number) => Number.isFinite(side) && side > 0 && side <= MAX_FRAME_SIDE
  return size && sane(size.width) && sane(size.height) ?
      { width: size.width, height: size.height }
    : undefined
}

/**
 * The frame a node's metadata describes: whether it is open, and the call it shows (the first, when
 * none was chosen). A call saved with the open flag, in the shape it was first saved in, is read
 * when there is no `frameCall`.
 */
function frameOfMetadata(
  meta: Pick<NodeMetadata, 'get'>,
): { open: boolean; call: number } | undefined {
  const frame = meta.get('frame')
  return frame && { open: frame.open, call: meta.get('frameCall') ?? frame.call ?? 1 }
}

/** The frame fields of a node, as its root expression's metadata gives them. */
function frameFieldsOfMetadata(meta: Pick<NodeMetadata, 'get'>) {
  return {
    frame: frameOfMetadata(meta),
    frameCall: meta.get('frameCall'),
    frameSize: copyFrameSize(meta.get('frameSize')),
    frameLegacyCall: meta.get('frame')?.call,
  }
}
/** The frame fields of a node that holds no frame: a line of a frame's body. */
const NO_FRAME_FIELDS = {
  frame: undefined,
  frameCall: undefined,
  frameSize: undefined,
  frameLegacyCall: undefined,
} satisfies ReturnType<typeof frameFieldsOfMetadata>

/** How many times in a row the frame of a node is read again after finding its AST not whole. */
const FRAME_REREADS = 20
const NO_FRAME = { frame: undefined, stale: false } as const

/** Source code data of the specific node. */
const PENDING: ExpressionUpdatePayload = Object.freeze({ type: 'Pending' })
const NO_PROFILING: ProfilingInfo[] = []
/** The info of an expression about which nothing is known yet: it has not run. */
const PENDING_INFO: ExpressionInfo = Object.freeze({
  typeInfo: undefined,
  methodCall: undefined,
  payload: PENDING,
  profilingInfo: NO_PROFILING,
  evaluationId: 0,
})
/** What the execution context holds for a frame it has not registered yet: nothing is known. */
const NOT_SAMPLED: FrameSample = Object.freeze({
  state: 'pending',
  call: 1,
  selectedAt: 0,
  infos: new Map(),
  unavailable: new Map(),
})

/**
 * A view of `info` without its value: the type and method call read through to it (the registry
 * updates an info in place), the payload is `Pending`.
 */
function withoutValue(info: ExpressionInfo): ExpressionInfo {
  return {
    get typeInfo() {
      return info.typeInfo
    },
    get methodCall() {
      return info.methodCall
    },
    payload: PENDING,
    profilingInfo: NO_PROFILING,
    get evaluationId() {
      return info.evaluationId
    },
  }
}

interface NodeSource {
  /** The outer AST of the node (see {@link NodeDataFromAst.outerAst}). */
  outerAst: Ast.Ast
  /**
   * Whether the node is `output` of the function or not. Mutually exclusive with `isInput`.
   * Output node is the last node in a function body and has no pattern.
   */
  isOutput: boolean
  /**
   * Whether the node is `input` of the function or not. Mutually exclusive with `isOutput`.
   * Input node is a function argument.
   */
  isInput: boolean
  /** The index of the argument in the function's argument list, if the node is an input node. */
  argIndex: number | undefined
  /** The node whose open function frame holds this node, if any. */
  frameHost: NodeId | undefined
}

declare const brandNodeId: unique symbol

/** An unique node identifier, shared across all clients. It is the ExternalId of node's root expression. */
export type NodeId = string & ExternalId & { [brandNodeId]: never }
export type NodeType = 'component' | 'output' | 'input'
export function asNodeId(id: ExternalId): NodeId
export function asNodeId(id: ExternalId | undefined): NodeId | undefined
/** TODO: Add docs */
export function asNodeId(id: ExternalId | undefined): NodeId | undefined {
  return id != null ? (id as NodeId) : undefined
}

/** Given the outermost AST for a node, returns its {@link NodeId}. */
export function nodeIdFromOuterAst(outerAst: Ast.Statement | Ast.Expression) {
  const { root } = nodeRootExpr(outerAst)
  return root && asNodeId(root.externalId)
}

/** Given a node, returns its {@link NodeId}. */
export function nodeId({ rootExpr }: { rootExpr: Ast.Expression }): NodeId {
  return asNodeId(rootExpr.externalId)
}

export type NodeDataFromAst = ComponentNodeData | InputNodeData | OutputNodeData

interface AllNodeFieldsFromAst {
  type: NodeType
  /**
   * The statement or top-level expression.
   *
   * If the function has a body block, the nodes derived from the block are statements:
   * - Assignment expressions (`a = b`)
   * - Expression-statements (unnamed nodes and output nodes)
   * If the function has a single-line body, the corresponding node will be an expression.
   *
   * Nodes for the function's inputs have (pattern) expressions as their outer ASTs.
   */
  outerAst: Ast.Statement | Ast.Expression
  /**
   * The bound expression. If `outerAst` is an assignment statement, this will be part of the side
   * to the left of its operator. If this is an input node, it will inside the argument definition.
   */
  pattern: Ast.Expression | undefined
  /**
   * The value of the node. The right side of the assignment, if `outerAst` is an assignment
   * expression, else the entire `outerAst`.
   */
  rootExpr: Ast.Expression
  /**
   * The expression displayed by the node. This is `rootExpr`, minus the prefixes, which are in
   * `prefixes`.
   */
  innerExpr: Ast.Expression
  /**
   Prefixes that are present in `rootExpr` but omitted in `innerExpr` to ensure a clean output.
   */
  prefixes: Record<'enableRecording', Ast.AstId[] | undefined>
  /** An optional information about the primary application of the node. */
  primaryApplication: PrimaryApplication
  /** Ports that are not targetable by default; they can be targeted while holding the modifier key. */
  conditionalPorts: Set<Ast.AstId>
  /** The index of the argument in the function's argument list, if the node is an input node. */
  argIndex: number | undefined
  /**
   * The node whose open function frame holds this node, if any: the node is a line of a lambda
   * written as an argument of the host's call (see `functionFrame.ts`).
   */
  frameHost: NodeId | undefined
}

export interface ComponentNodeData extends AllNodeFieldsFromAst {
  type: 'component'
  /** A statement; for the body node of a one-line lambda in a frame, that body expression. */
  outerAst: Ast.Statement | Ast.Expression
}

export interface InputNodeData extends AllNodeFieldsFromAst {
  type: 'input'
  outerAst: Ast.Expression
  argIndex: number
}

/** Type predicate for nodes of type `input`. */
export function isInputNode(node: Node): node is Node & InputNodeData {
  return node.type === 'input'
}

export interface OutputNodeData extends AllNodeFieldsFromAst {
  type: 'output'
  outerAst: Ast.Statement
}

export interface NodeDataFromMetadata {
  /**
   * Where the node is drawn, in scene coordinates. For a node in a frame it is laid out by the graph
   * store from its saved place in the frame ({@link framePosition}) and the frame's position.
   */
  position: Vec2
  /**
   * The saved position of a node of the method, whole; `undefined` for one that is not placed, and for
   * a node in a frame. When it is lost by an undo (`lastPlaces.ts`), the last one.
   */
  home: SavedPosition | undefined
  /** The function frame hanging below this node, if it has been opened. */
  frame: { open: boolean; call: number } | undefined
  /**
   * The call saved for the frame, kept when the frame is closed or its flag is undone: the call is
   * its own metadata key.
   */
  frameCall: number | undefined
  /** The size the user gave the open frame: it is at least as large as what fits its content. */
  frameSize: { width: number; height: number } | undefined
  /** The call saved with the open flag in the shape it was first saved in: read without a `frameCall`. */
  frameLegacyCall: number | undefined
  /**
   * For a node in a frame, its saved place: relative to the frame's content origin (the top-left of
   * the area under the host's row), never negative. `undefined` when the line has no place of its
   * own: the frame stacks it (see {@link bodyPositionFromMetadata}).
   */
  framePosition: Vec2 | undefined
  height: number | undefined
  vis: Opt<VisualizationMetadata>
  colorOverride: Opt<string>
  isExpanded: boolean
  /** The arguments of the node's call are drawn one per row (see `argumentRows.ts`). */
  argumentRows: boolean
  cachedAppearance: ValidCachedAppearance | undefined
}

export type Node = NodeDataFromAst &
  NodeDataFromMetadata & {
    zIndex: number
  }

export interface PrimaryApplication {
  /**
   * A child AST in a syntactic position to be a self-argument input to the node.
   * Usually it is either an Ident or a Wildcard, but consult `primaryApplication` function for details.
   */
  selfArgument: Ast.AstId | null
  /** The function that is the subject of the primary application. */
  function: Ast.AstId | null
  /** All components of the property access chain from {@link function}. */
  accessChain: Ast.AstId[] | null
}

/** Custom equality check for {@link PrimaryApplication}. */
export function primaryApplicationEquals(a: PrimaryApplication, b: PrimaryApplication) {
  return (
    a.selfArgument === b.selfArgument &&
    a.function === b.function &&
    arrayEquals(a.accessChain ?? [], b.accessChain ?? [])
  )
}

/** Returns an empty {@link PrimaryApplication}. */
export function emptyPrimaryApplication(): PrimaryApplication {
  return {
    selfArgument: null,
    function: null,
    accessChain: null,
  }
}
