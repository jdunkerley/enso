import type { GraphStore, NodeId } from '$/providers/openedProjects/graph'
import {
  insertFrameStatements,
  METHOD_TARGET,
  type CreationTarget,
} from '$/providers/openedProjects/graph/frameInsertion'
import { asNodeId, sameBlock, type NodeBlock } from '$/providers/openedProjects/graph/graphDatabase'
import type { ModuleStore } from '$/providers/openedProjects/module'
import type { RequiredImport } from '$/providers/openedProjects/module/imports'
import type { Typename } from '$/providers/openedProjects/suggestionDatabase/entry'
import type { ToValue } from '$/utils/reactivity'
import {
  DEFAULT_NODE_SIZE,
  mouseDictatedPlacement,
  seekHorizontal,
  usePlacement,
} from '@/components/ComponentBrowser/placement'
import type { GraphNavigator } from '@/providers/graphNavigator'
import { Ast } from '@/util/ast'
import { isIdentifier, substituteIdentifier, type Identifier } from '@/util/ast/abstract'
import { partition } from '@/util/data/array'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { qnLastSegment, tryQualifiedName } from '@/util/qualifiedName'
import { identity } from '@vueuse/core'
import * as iter from 'enso-common/src/utilities/data/iter'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { nextTick, toValue } from 'vue'
import { assert, assertNever } from 'ydoc-shared/util/assert'
import { mustExtend } from 'ydoc-shared/util/types'

export type NodeCreation = ReturnType<typeof useNodeCreation>

type GraphIndependentPlacement =
  | { type: 'fixed'; position: Vec2 }
  | { type: 'mouse' }
  | { type: 'mouseRelative'; posOffset: Vec2 }
  | { type: 'mouseEvent'; position: Vec2 }
type GraphAwarePlacement = { type: 'viewport' } | { type: 'source'; node: NodeId }
export type PlacementStrategy = GraphIndependentPlacement | GraphAwarePlacement

function isIndependent(
  strategy: GraphIndependentPlacement | GraphAwarePlacement,
): strategy is GraphIndependentPlacement {
  if (strategy.type === 'viewport' || strategy.type === 'source') {
    mustExtend<typeof strategy, GraphAwarePlacement>()
    return false
  } else {
    mustExtend<typeof strategy, GraphIndependentPlacement>()
    return true
  }
}

export interface NodeCreationOptions<Placement extends PlacementStrategy = PlacementStrategy> {
  placement: Placement
  expression: string
  binding?: string | undefined
  /** The prefix of the new node's name when `binding` is absent. Unlike `binding`, it is never a rename. */
  namePrefix?: string | undefined
  type?: Typename | undefined
  documentation?: string | undefined
  metadata?: Ast.NodeMetadataFields | undefined
  requiredImports?: RequiredImport[] | undefined
}

/** TODO: Add docs */
export function useNodeCreation(
  moduleStore: ToValue<Pick<ModuleStore, 'edit' | 'addMissingImports' | 'addDetectedImports'>>,
  graphStore: ToValue<GraphStore>,
  viewport: ToValue<GraphNavigator['viewport']>,
  sceneMousePos: ToValue<GraphNavigator['sceneMousePos']>,
  onCreated: (nodes: Set<NodeId>) => void,
  /** The nodes could not be written where they were asked for (see `frameBodyAsBlock`). */
  onRefused?: (reason: string) => void,
) {
  function tryMouse() {
    const pos = toValue(sceneMousePos)
    return pos ? mouseDictatedPlacement(pos) : undefined
  }

  function tryMouseRelative(offset: Vec2) {
    const pos = toValue(sceneMousePos)
    return pos ? mouseDictatedPlacement(pos.add(offset)) : undefined
  }

  function placeNode(placement: PlacementStrategy, place: (nodes?: Iterable<Rect>) => Vec2): Vec2 {
    return (
      placement.type === 'viewport' ? place()
      : placement.type === 'mouse' ? (tryMouse() ?? place())
      : placement.type === 'mouseRelative' ? (tryMouseRelative(placement.posOffset) ?? place())
      : placement.type === 'mouseEvent' ? mouseDictatedPlacement(placement.position)
      : placement.type === 'source' ?
        place(iter.filterDefined([toValue(graphStore).visibleArea(placement.node)]))
      : placement.type === 'fixed' ? placement.position
      : assertNever(placement)
    )
  }

  /**
   * What is in a new node's way in `block`: for the method, every node (with its visualization and
   * its open frame); in a function frame, the frame's own lines, since the frame is the area the
   * node is placed in.
   */
  function obstacles(block: NodeBlock): Iterable<Rect> {
    const graph = toValue(graphStore)
    return block.kind === 'frame' ? graph.frameBodyAreas(block.host) : graph.visibleNodeAreas
  }

  /** The placement of a new node among the nodes of `block` (see {@link placeNode}). */
  function placementIn(block: NodeBlock) {
    return usePlacement(() => obstacles(block), viewport).place
  }

  function placeNodes(
    nodesOptions: Iterable<NodeCreationOptions>,
    block: NodeBlock,
  ): NodeCreationOptions[] {
    const rects = new Array<Rect>()
    const { place } = usePlacement(rects, viewport)
    const [independentNodesOptions, dependentNodesOptions] = partition(nodesOptions, (options) =>
      isIndependent(options.placement),
    )
    const doPlace =
      (adjust: (pos: Vec2) => Vec2 = identity) =>
      (options: NodeCreationOptions) => {
        const position = adjust(placeNode(options.placement, place))
        rects.push(new Rect(position, Vec2.Zero))
        return {
          ...options,
          metadata: { ...options.metadata, position: position.xy() },
        }
      }
    const placedOptions = []
    // Graph-independent placement strategies normally specify an exact position for the node,
    // regardless of other nodes. However, when creating multiple nodes at once, the newly-created
    // nodes should never overlap with each other; so, after determining the intended position of
    // each graph-independent placement its position is adjusted if necessary, considering only the
    // other uncommitted nodes already placed in the same batch.
    const adjust = (pos: Vec2) => seekHorizontal(new Rect(pos, DEFAULT_NODE_SIZE), rects)
    placedOptions.push(...Array.from(independentNodesOptions, doPlace(adjust)))
    rects.push(...obstacles(block))
    placedOptions.push(...Array.from(dependentNodesOptions, doPlace()))
    return placedOptions
  }

  /**
   * Where nodes created from a value are written: in the value's block (see `GraphStore.blockOf`).
   * In a function frame the rule is "the result stays the result": nodes made from the value the
   * function returns continue it and become what it returns; any other go before the returned line.
   * A returned line has no name to continue from, so one is chosen here, where the gesture starts
   * (the component browser writes the new node's code with it); it is given to the line when the
   * nodes are created.
   * @param port - What edges from the value start at: a node's output port, or a frame's parameter.
   * @param node - The node whose value it is, when the caller knows it.
   */
  function targetFrom(port: Ast.AstId | undefined, node?: NodeId): CreationTarget {
    const graph = toValue(graphStore)
    const sourceNode = node ?? (port != null ? graph.getSourceNodeId(port) : undefined)
    const block =
      sourceNode != null ? graph.db.blockOf(sourceNode)
      : port != null ? graph.sourceBlock(port)
      : METHOD_TARGET.block
    if (block.kind !== 'frame') return { block }
    const result = graph.db.getOpenNodeFrame(block.host)?.result
    if (result?.kind === 'node' && sourceNode === result.id)
      return { block, insertion: { kind: 'continueResult', binding: graph.newNameFor(sourceNode) } }
    const returnsSource =
      result?.kind === 'name' &&
      (result.binding === port ||
        (sourceNode != null && graph.db.nodeOutputPorts.lookup(sourceNode).has(result.binding)))
    return {
      block,
      insertion: returnsSource ? { kind: 'continueResult', binding: undefined } : undefined,
    }
  }

  /**
   * Where nodes created at a point of the scene are written (the pointer, when nothing is
   * selected): in the function frame the point is in, before its returned line, else in the method.
   */
  function targetAt(point: Vec2 | undefined): CreationTarget {
    return point != null ? { block: toValue(graphStore).blockAt(point) } : METHOD_TARGET
  }

  /**
   * Create nodes in `target` (the method's body when not given). `inSameEdit` runs inside the edit
   * that creates the nodes, after they are inserted, so a caller's own change is the same undo
   * step; it receives the new nodes' names, in the order of `nodesOptions`.
   */
  function createNodes(
    nodesOptions: Iterable<NodeCreationOptions>,
    inSameEdit?: (edit: Ast.MutableModule, identifiers: readonly Ast.Identifier[]) => void,
    target: CreationTarget = METHOD_TARGET,
  ) {
    const placedNodes = placeNodes(nodesOptions, target.block)
    if (placedNodes.length === 0) return new Set()
    const graph = toValue(graphStore)
    const methodAst = graph.currentMethod.ast
    if (!methodAst.ok) {
      methodAst.error.log(`BUG: Cannot add node: No current function.`)
      return new Set()
    }
    const host = target.block.kind === 'frame' ? target.block.host : undefined
    const created = new Set<NodeId>()
    const createdIdentifiers = new Set<Identifier>()
    const identifiersRenameMap = new Map<Identifier, Identifier>()
    const result = toValue(moduleStore).edit((edit) => {
      const statements = new Array<Ast.Owned<Ast.MutableStatement>>()
      const identifiers: Ast.Identifier[] = []
      const parsed = placedNodes.flatMap((options) => {
        const rhs = Ast.parseExpression(options.expression, edit)
        if (!rhs) console.error('Cannot create node: invalid expression', options.expression)
        return rhs ? [{ options, rhs }] : []
      })
      // In a frame a node's place is saved relative to the frame, as a dragged line's is.
      const places =
        host != null ?
          graph.newBodyNodePlaces(
            host,
            parsed.map(({ options }) => Vec2.FromXY(options.metadata!.position!)),
            edit,
          )
        : undefined
      if (host != null && places == null) return Err('The function frame is not open.')
      parsed.forEach(({ options: placed, rhs }, index) => {
        const place = places?.[index]
        const options =
          place ? { ...placed, metadata: { ...placed.metadata, position: place } } : placed
        assert(placed.metadata?.position != null, 'Node should already be placed')
        const id = asNodeId(rhs.externalId)
        // The node that continues what a function returns is its returned line: it has no name.
        const returned = target.insertion?.kind === 'continueResult' && index === parsed.length - 1
        if (returned) {
          rhs.setNodeMetadata(options.metadata ?? {})
          const statement = Ast.ExpressionStatement.new(rhs, {
            edit,
            documentation: options.documentation,
          })
          afterCreation(edit, statement, undefined, options, identifiersRenameMap)
          statements.push(statement)
        } else {
          const ident = getIdentifier(rhs, options, createdIdentifiers)
          createdIdentifiers.add(ident)
          identifiers.push(ident)
          statements.push(
            newAssignmentNode(edit, ident, rhs, options, identifiersRenameMap).rootExpression,
          )
        }
        created.add(id)
        graph.nodeRects.set(id, new Rect(Vec2.FromXY(placed.metadata.position), Vec2.Zero))
      })
      if (host != null) {
        const frame = graph.db.getOpenNodeFrame(host)
        const hostNode = graph.db.nodeIdToNode.get(host)
        if (!frame || !hostNode) return Err('The function frame is not open.')
        const inserted = insertFrameStatements(
          edit,
          frame,
          hostNode.innerExpr,
          statements,
          target.insertion ?? { kind: 'beforeResult' },
        )
        if (!inserted.ok) return inserted
      } else {
        insertNodeStatements(edit.getVersion(methodAst.value).bodyAsBlock(), statements)
      }
      inSameEdit?.(edit, identifiers)
      return Ok()
    })
    if (result?.ok === false) {
      for (const id of created) graph.nodeRects.delete(id)
      onRefused?.(`${result.error.payload}`)
      return new Set()
    }
    graph.doAfterUpdate(() => onCreated(created))
  }

  /** We resolve import conflicts and substitute identifiers if needed. */
  function afterCreation(
    edit: Ast.MutableModule,
    assignment: Ast.MutableAssignment | Ast.MutableExpressionStatement,
    ident: Ast.Identifier | undefined,
    options: NodeCreationOptions,
    identifiersRenameMap: Map<Ast.Identifier, Ast.Identifier>,
  ) {
    // When nodes are copied, we need to substitute original names with newly assigned.
    if (options.binding && ident != null) {
      if (isIdentifier(options.binding) && options.binding !== ident)
        identifiersRenameMap.set(options.binding, ident)
    }
    for (const [old, replacement] of identifiersRenameMap.entries()) {
      substituteIdentifier(assignment, old, replacement)
    }

    // Resolve import conflicts.
    const conflicts =
      toValue(moduleStore).addMissingImports(edit, options.requiredImports ?? []) ?? []
    for (const _conflict of conflicts) {
      // TODO: Substitution does not work, because we interpret imports wrongly. To be fixed in
      // https://github.com/enso-org/enso/issues/9356
      // substituteQualifiedNameByPattern(assignment, conflict.pattern, conflict.fullyQualified)
    }
    toValue(moduleStore).addDetectedImports(edit, assignment)
  }

  let delayedNodesToCreate: { options: NodeCreationOptions; target: CreationTarget }[] = []

  function scheduleCreateNode(
    options: NodeCreationOptions,
    target: CreationTarget = METHOD_TARGET,
  ) {
    delayedNodesToCreate.push({ options, target })
    // Delay node creation to next tick, batch multiple synchronous createNode calls together
    // to avoid node name collisions.
    if (delayedNodesToCreate.length === 1) {
      nextTick(() => {
        const toCreate = delayedNodesToCreate
        delayedNodesToCreate = []
        // One edit per target: the nodes of a batch nearly always share theirs.
        const targets: CreationTarget[] = []
        for (const { target } of toCreate)
          if (!targets.some((known) => sameTarget(known, target))) targets.push(target)
        for (const target of targets)
          createNodes(
            toCreate.filter((node) => sameTarget(node.target, target)).map((node) => node.options),
            undefined,
            target,
          )
      })
    }
  }

  function newAssignmentNode(
    edit: Ast.MutableModule,
    ident: Ast.Identifier,
    rhs: Ast.Owned<Ast.MutableExpression>,
    options: NodeCreationOptions,
    identifiersRenameMap: Map<Ast.Identifier, Ast.Identifier>,
  ) {
    rhs.setNodeMetadata(options.metadata ?? {})
    const { documentation } = options
    const assignment = Ast.Assignment.new(ident, rhs, { edit, documentation })
    afterCreation(edit, assignment, ident, options, identifiersRenameMap)
    const id = asNodeId(rhs.externalId)
    return { rootExpression: assignment, id }
  }

  function getIdentifier(
    expr: Ast.Ast,
    options: NodeCreationOptions,
    alreadyCreated: Set<Ast.Identifier>,
  ): Ast.Identifier {
    const namePrefix =
      options.binding ? existingNameToPrefix(options.binding)
      : options.namePrefix ? options.namePrefix
      : options.type ? typeToPrefix(options.type)
      : inferPrefixFromAst(expr)
    const ident = toValue(graphStore).generateLocallyUniqueIdent(namePrefix, alreadyCreated)
    return ident
  }

  return { scheduleCreateNode, createNodes, placeNode, placementIn, targetFrom, targetAt }
}

function sameTarget(a: CreationTarget, b: CreationTarget): boolean {
  return (
    sameBlock(a.block, b.block) &&
    a.insertion?.kind === b.insertion?.kind &&
    (a.insertion?.kind === 'continueResult' ? a.insertion.binding : undefined) ===
      (b.insertion?.kind === 'continueResult' ? b.insertion.binding : undefined)
  )
}

const operatorCodeToName: Record<string, string> = {
  '+': 'sum',
  '-': 'diff',
  '*': 'prod',
  '/': 'quot',
}

/** Try to infer binding name from AST. This is used when type information from the engine is not available yet. */
export function inferPrefixFromAst(expr: Ast.Ast): string | undefined {
  if (expr instanceof Ast.Vector) return 'vector'
  if (expr instanceof Ast.NumericLiteral) return expr.code().includes('.') ? 'float' : 'integer'
  if (expr instanceof Ast.TextLiteral) return 'text'
  if (expr instanceof Ast.OprApp && expr.operator.ok) {
    return operatorCodeToName[expr.operator.value.code()]
  }
  return undefined
}

/**
 * Convert Typename into short binding prefix.
 * In general, we want to use the last segment of the qualified name.
 * In case of generic types, we want to discard any type parameters.
 */
export function typeToPrefix(type: Typename): string {
  const [firstPart] = type.split(' ') // Discard type parameters, if any.
  const fqn = tryQualifiedName(firstPart ?? type)
  if (fqn.ok) {
    return qnLastSegment(fqn.value).toLowerCase()
  } else {
    return type.toLowerCase()
  }
}

/**
 * Strip number suffix from binding name, effectively returning a valid prefix.
 * The reverse of graphStore.generateLocallyUniqueIdent
 */
function existingNameToPrefix(name: string): string {
  return name.replace(/\d+$/, '')
}

/**
 * Insert the given statements into the given block, at a location appropriate for new nodes.
 *
 * The location will be after any statements in the block that bind identifiers; if the block ends in an expression
 * statement, the location will be before it so that the value of the block will not be affected.
 */
export function insertNodeStatements(
  bodyBlock: Ast.MutableBodyBlock,
  statements: Ast.Owned<Ast.MutableStatement>[],
) {
  const lines = bodyBlock.lines
  const lastStatement = lines[lines.length - 1]?.statement?.node
  const index =
    (
      lastStatement instanceof Ast.MutableAssignment ||
      lastStatement instanceof Ast.MutableFunctionDef
    ) ?
      lines.length
    : lines.length - 1
  bodyBlock.insert(index, ...statements)
}
