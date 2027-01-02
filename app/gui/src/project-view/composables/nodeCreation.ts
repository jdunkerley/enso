import type { GraphStore, NodeId } from '$/providers/openedProjects/graph'
import {
  freeReads,
  insertFrameStatements,
  METHOD_TARGET,
  namesWrittenIn,
  returnedExpression,
  settleInsertion,
  type CreationSource,
  type CreationTarget,
  type FrameInsertion,
} from '$/providers/openedProjects/graph/frameInsertion'
import { functionFrameOf } from '$/providers/openedProjects/graph/functionFrame'
import { asNodeId, sameBlock, type NodeBlock } from '$/providers/openedProjects/graph/graphDatabase'
import { givenSize } from '$/providers/openedProjects/graph/lastPlaces'
import type { ModuleStore } from '$/providers/openedProjects/module'
import type { RequiredImport } from '$/providers/openedProjects/module/imports'
import type { ImportLeftOut } from '$/providers/openedProjects/module/writtenImports'
import type { Typename } from '$/providers/openedProjects/suggestionDatabase/entry'
import type { ToValue } from '$/utils/reactivity'
import {
  DEFAULT_NODE_SIZE,
  mouseDictatedPlacement,
  seekHorizontal,
  seekVertical,
  usePlacement,
} from '@/components/ComponentBrowser/placement'
import type { GraphNavigator } from '@/providers/graphNavigator'
import { Ast } from '@/util/ast'
import { isIdentifier, type Identifier } from '@/util/ast/abstract'
import { partition } from '@/util/data/array'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { qnLastSegment, tryQualifiedName } from '@/util/qualifiedName'
import * as iter from 'enso-common/src/utilities/data/iter'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { nextTick, toValue } from 'vue'
import { normalizePosition, type NodePositionMetadata } from 'ydoc-shared/ast'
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
  /**
   * What the other nodes created with this one call it in their code, until every node has its name.
   * Unlike `binding` it says nothing of the name this node is given.
   */
  placeholder?: Identifier | undefined
  /** Whether the node is selected once created; it is by default. */
  select?: boolean | undefined
  /** What was chosen in the visualizations of the node this one is a copy of. */
  visualizationSettings?: Ast.VisualizationSettings | undefined
  requiredImports?: RequiredImport[] | undefined
  /** Import lines that came with the node's code (a pasted example): added where the module lacks them. */
  imports?: readonly string[] | undefined
}

/** TODO: Add docs */
export function useNodeCreation(
  moduleStore: ToValue<
    Pick<ModuleStore, 'edit' | 'addMissingImports' | 'addMissingImportLines' | 'addDetectedImports'>
  >,
  graphStore: ToValue<GraphStore>,
  viewport: ToValue<GraphNavigator['viewport']>,
  sceneMousePos: ToValue<GraphNavigator['sceneMousePos']>,
  onCreated: (nodes: Set<NodeId>) => void,
  /** The nodes could not be written where they were asked for (see `frameBodyAsBlock`). */
  onRefused?: (reason: string) => void,
  /** The nodes were created, but these names of their {@link NodeCreationOptions.imports} are taken. */
  onImportsLeftOut?: (leftOut: readonly ImportLeftOut[]) => void,
) {
  function tryMouse() {
    const pos = toValue(sceneMousePos)
    return pos ? mouseDictatedPlacement(pos) : undefined
  }

  function tryMouseRelative(offset: Vec2) {
    const pos = toValue(sceneMousePos)
    return pos ? mouseDictatedPlacement(pos.add(offset)) : undefined
  }

  /** Where `placement` alone puts a node; `place` finds free room for the graph-aware strategies. */
  function strategyPosition(
    placement: PlacementStrategy,
    place: (nodes?: Iterable<Rect>) => Vec2,
  ): Vec2 {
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

  /** Where a new node of `block` is put (see {@link placeNodes}). */
  function placeNode(placement: PlacementStrategy, block: NodeBlock): Vec2 {
    return positionsIn([placement], block)[0]!
  }

  /**
   * Where a group of new nodes of size `size`, made from the value of `source`, is put: as one new
   * node is, below the source where the whole group is clear of what is there.
   */
  function placeGroup(source: NodeId, size: Vec2, block: NodeBlock): Vec2 {
    const seek = block.kind === 'frame' ? 'down' : 'right'
    const { place } = usePlacement([...obstacles(block)], viewport, seek)
    return place(iter.filterDefined([toValue(graphStore).visibleArea(source)]), size)
  }

  /**
   * Where new nodes of `block` are put, one position per placement. The strategies and the search
   * for free room are the graph's (`placement.ts`) in a function frame too. Three things are the
   * frame's own, because a frame is a bounded area whose lines stand in a column, with `return` and
   * the call picker docked on its bottom edge:
   * - Free room is looked for downwards, not to the right: a node moved right along the lowest row
   *   ends up above `return`, where every edge into `return` runs behind it, and beside a line whose
   *   end its name is then drawn over. Moved down, it is the next line of the stack, and the frame
   *   grows with it (`layoutFrame` keeps its "add component" button inside the frame).
   * - No node is put left of the column the stacked lines stand in, or above the frame's content
   *   (`GraphStore.newBodyNodeFloor`): nodes placed together (a paste) are moved as one, so they
   *   keep their arrangement, right and down alike.
   * - A place given by the pointer is kept clear of the frame's lines too, with the gap of the
   *   stack: on the graph a node may be dropped anywhere, in a frame it would cover a line or leave
   *   no room for the edge between them.
   */
  function positionsIn(placements: readonly PlacementStrategy[], block: NodeBlock): Vec2[] {
    const graph = toValue(graphStore)
    const inFrame = block.kind === 'frame'
    const floor = inFrame ? graph.newBodyNodeFloor(block.host) : undefined
    // The nodes of this batch placed so far: they are not in the graph yet.
    const batch = new Array<Rect>()
    const taken = new Array<Rect>()
    const { place } = usePlacement(taken, viewport, inFrame ? 'down' : 'right')
    const positions = new Array<Vec2>(placements.length)
    const settle = (index: number, position: Vec2) => {
      positions[index] = position
      const rect = new Rect(position, Vec2.Zero)
      batch.push(rect)
      taken.push(rect)
    }
    if (inFrame) taken.push(...obstacles(block))
    const independent = placements.flatMap((placement, index) =>
      isIndependent(placement) ? [{ index, position: strategyPosition(placement, place) }] : [],
    )
    const shift =
      floor && independent.length > 0 ?
        new Vec2(
          Math.max(0, floor.x - Math.min(...independent.map(({ position }) => position.x))),
          Math.max(0, floor.y - Math.min(...independent.map(({ position }) => position.y))),
        )
      : Vec2.Zero
    // Graph-independent placement strategies normally specify an exact position for the node,
    // regardless of other nodes. However, when creating multiple nodes at once, the newly-created
    // nodes should never overlap with each other; so, after determining the intended position of
    // each graph-independent placement its position is adjusted if necessary, considering only the
    // other uncommitted nodes already placed in the same batch.
    if (inFrame) {
      // In a frame the places are also kept clear of its lines, and the nodes move as one: each
      // keeps its place among the others (pasted side by side, they stay side by side), and all go
      // down by what the one most in the way needs. Only nodes asked for the same place are put
      // one below the other: the estimate of a node's width (`DEFAULT_NODE_SIZE`) is wider than
      // most nodes, and would part neighbours that fit.
      const lines = [...taken]
      const arranged = new Array<Vec2>()
      for (const { position } of independent) {
        const preferred = position.add(shift)
        const samePlace = arranged.filter(
          (other) =>
            Math.abs(other.x - preferred.x) < DEFAULT_NODE_SIZE.y &&
            Math.abs(other.y - preferred.y) < DEFAULT_NODE_SIZE.y,
        )
        arranged.push(
          samePlace.length === 0 ?
            preferred
          : seekVertical(
              new Rect(preferred, DEFAULT_NODE_SIZE),
              arranged
                .filter((other) => Math.abs(other.x - preferred.x) < DEFAULT_NODE_SIZE.y)
                .map((other) => new Rect(other, Vec2.Zero)),
            ),
        )
      }
      let down = 0
      // Each pass that moves the nodes puts at least one of them below one more line, and a node
      // never comes back above a line it is below: there are at most nodes × lines such moves,
      // and the pass after the last finds every node clear of every line.
      const passes = arranged.length * lines.length + 1
      for (let pass = 0; pass < passes; pass++) {
        const needed = Math.max(
          0,
          ...arranged.map((place) => {
            const moved = place.add(new Vec2(0, down))
            return seekVertical(new Rect(moved, DEFAULT_NODE_SIZE), lines).y - moved.y
          }),
        )
        if (needed <= 0) break
        down += needed
      }
      independent.forEach(({ index }, at) => settle(index, arranged[at]!.add(new Vec2(0, down))))
    } else {
      for (const { index, position } of independent)
        settle(index, seekHorizontal(new Rect(position.add(shift), DEFAULT_NODE_SIZE), batch))
      taken.push(...obstacles(block))
    }
    placements.forEach((placement, index) => {
      if (isIndependent(placement)) return
      const found = strategyPosition(placement, place)
      if (!floor) return settle(index, found)
      const preferred = new Vec2(Math.max(floor.x, found.x), Math.max(floor.y, found.y))
      settle(index, seekVertical(new Rect(preferred, DEFAULT_NODE_SIZE), taken))
    })
    return positions
  }

  function placeNodes(
    nodesOptions: Iterable<NodeCreationOptions>,
    block: NodeBlock,
  ): NodeCreationOptions[] {
    const options = [...nodesOptions]
    const positions = positionsIn(
      options.map(({ placement }) => placement),
      block,
    )
    // Independent placements first, as they are placed first (callers rely on neither order).
    const [independentIndices, dependentIndices] = partition(
      options.map((_, index) => index),
      (index) => isIndependent(options[index]!.placement),
    )
    return [...independentIndices, ...dependentIndices].map((index) => ({
      ...options[index]!,
      metadata: {
        ...options[index]!.metadata,
        // A copied node keeps the size that the user gave it.
        position: normalizePosition({
          ...positions[index]!.xy(),
          ...givenSize(options[index]!.metadata?.position),
        }),
      },
    }))
  }

  /**
   * Where nodes created from a value are written: in the value's block (see `GraphStore.blockOf`).
   * In a function frame the rule is "adding a component never changes what the function returns":
   * new lines go before the returned line, also those made from a value the function returns by
   * its name. A returned line with no name has no name to read it by, so one is chosen here, where
   * the gesture starts (the component browser writes the new node's code with it); when the nodes
   * are created the line is given it, the new lines go after it, and the function returns it by
   * that name (`fromResult`). The target also says what the nodes are made from (`CreationSource`):
   * their code reads it by a name, and is written only where that name still means it.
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
    // The source as the new nodes' code reads it: by the name its port binds.
    const name = port != null ? graph.db.getOutputPortIdentifier(port) : undefined
    const named: CreationSource | undefined =
      port != null && name != null && isIdentifier(name) ? { name, binding: port } : undefined
    if (block.kind !== 'frame') return { block, source: named }
    const frame = graph.db.getOpenNodeFrame(block.host)
    const returned = frame && returnedExpression(frame)?.id
    if (
      frame == null ||
      returned == null ||
      frame.result.kind !== 'node' ||
      sourceNode !== frame.result.id
    )
      return { block, insertion: undefined, source: named }
    // The returned line, which has no name: which line it is is said with the request, see
    // `FrameInsertion`.
    const chosen = graph.newNameFor(sourceNode)
    return {
      block,
      insertion: { kind: 'fromResult', binding: chosen, lambda: frame.lambda.id, returned },
      source: { name: chosen, binding: undefined },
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
   * step; it receives the names of the new nodes, one for each, in the order the nodes are created
   * in (see `placeNodes`), which is the order of `nodesOptions` when they share a kind of
   * placement. Every new node has a name, in a function frame too: a new line is never what the
   * function returns (see `FrameInsertion`).
   *
   * Nothing is written when no expression of `nodesOptions` can be parsed.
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
    const unselected = new Set<NodeId>()
    const createdIdentifiers = new Set<Identifier>()
    const identifiersRenameMap = new Map<Identifier, Identifier>()
    let importsLeftOut: readonly ImportLeftOut[] = []
    const result = attempt(() =>
      toValue(moduleStore).edit((edit) => {
        const statements = new Array<Ast.Owned<Ast.MutableStatement>>()
        const identifiers: Ast.Identifier[] = []
        const parsed = placedNodes.flatMap((options) => {
          const rhs = Ast.parseExpression(options.expression, edit)
          if (!rhs) console.error('Cannot create node: invalid expression', options.expression)
          return rhs ? [{ options, rhs }] : []
        })
        // Nothing to create: the block is left as it is (a frame's lambda is not rewritten, its
        // returned line is not named, for lines that are not written).
        if (parsed.length === 0) return Err(NOTHING_PARSED)
        // Before the imports that the code is found to need: these say which they are.
        const imports = new Set(parsed.flatMap(({ options }) => options.imports ?? []))
        if (imports.size > 0)
          importsLeftOut = toValue(moduleStore).addMissingImportLines(
            edit,
            imports,
            parsed.map(({ rhs }) => rhs),
          )
        // The function as the module has it now, and where its new lines go in it: the graph
        // database's frame may be a tick behind (two creations in one handler), and the target was
        // decided when the gesture started.
        const hostNode = host != null ? graph.db.nodeIdToNode.get(host) : undefined
        const hostExpression = hostNode && edit.tryGet(hostNode.innerExpr.id)
        const frame =
          host != null && graph.db.getOpenNodeFrame(host) && hostExpression?.isExpression() ?
            functionFrameOf(hostExpression)
          : undefined
        if (host != null && (!frame || !hostExpression?.isExpression()))
          return Err('The function frame is not open.')
        const drafts = parsed.map(({ rhs }) => rhs)
        // Where the new lines read the value they are made from: see `CreationSource`.
        const source = target.source
        const allReads =
          source ? drafts.flatMap((draft) => freeReads(draft).get(source.name) ?? []) : []
        // A new line of a frame is given no name its function may read from outside (a line named
        // as a value of the module would take its place there), nor one the new lines write.
        const inMethod = frame ? graph.namesInMethod(edit) : undefined
        const reserved =
          inMethod &&
          new Set([...inMethod, ...drafts.flatMap((draft) => [...namesWrittenIn(draft)])])
        const unavailable = () =>
          reserved ? new Set([...reserved, ...createdIdentifiers]) : createdIdentifiers
        // A name the returned line is to be given is not a new node's, whether it is given or not:
        // the new lines' code is written with it.
        if (target.insertion?.kind === 'fromResult')
          createdIdentifiers.add(target.insertion.binding)
        const settling =
          frame &&
          settleInsertion(
            edit,
            frame,
            target,
            allReads.length > 0,
            (name) => inMethod?.has(name) === true,
            () =>
              graph.generateLocallyUniqueIdent(
                existingNameToPrefix(source?.name ?? ''),
                unavailable(),
              ),
          )
        if (settling?.ok === false) return settling
        const settled = settling?.value
        if (settled?.rename) {
          // Only where the lines read the source: an identifier spelled the same that the line binds
          // itself (a function's parameter) is another name.
          for (const id of allReads) {
            const read = edit.tryGet(id)
            if (read instanceof Ast.MutableIdent) read.setToken(settled.rename.to)
          }
          createdIdentifiers.add(settled.rename.to)
        }
        // In a frame a node's place is saved relative to the frame, as a dragged line's is.
        const places =
          host != null ?
            graph.newBodyNodePlaces(
              host,
              parsed.map(({ options }) => Vec2.FromXY(options.metadata!.position!)),
            )
          : undefined
        if (host != null && places == null) return Err('The function frame is not open.')
        // Every name first, then the code: a copied node may read one that comes after it in the
        // list (the nodes are copied in the order they were selected in), and reads it by the
        // name that one is given here.
        const names = parsed.map(({ options, rhs }) => {
          const ident = getIdentifier(rhs, options, unavailable())
          createdIdentifiers.add(ident)
          identifiers.push(ident)
          if (options.binding && isIdentifier(options.binding) && options.binding !== ident)
            identifiersRenameMap.set(options.binding, ident)
          if (options.placeholder) identifiersRenameMap.set(options.placeholder, ident)
          return ident
        })
        // For the same reason the lines are written so that each stands below those it reads.
        const order = inDependencyOrder(copiedNodesRead(parsed))
        const createdAt: [Ast.MutableExpression, NodePositionMetadata][] = []
        const lines = parsed.map(({ options: placed, rhs }, index) => {
          assert(placed.metadata?.position != null, 'Node should already be placed')
          const place = places?.[index]
          const size = givenSize(placed.metadata.position)
          const options =
            place ?
              {
                ...placed,
                metadata: {
                  ...placed.metadata,
                  position: normalizePosition({ ...place, ...size }),
                },
              }
            : placed
          const id = asNodeId(rhs.externalId)
          const ident = names[index]!
          const { position, ...metadata } = options.metadata!
          rhs.setNodeMetadata(metadata)
          Ast.setVisualizationSettings(rhs, options.visualizationSettings ?? {})
          createdAt.push([rhs, position!])
          const { documentation } = options
          const statement = Ast.Assignment.new(ident, rhs, { edit, documentation })
          afterCreation(edit, statement, options, identifiersRenameMap)
          created.add(id)
          if (placed.select === false) unselected.add(id)
          graph.nodeRects.set(id, new Rect(Vec2.FromXY(placed.metadata.position), Vec2.Zero))
          return statement
        })
        graph.editLayout({ created: createdAt, createdIn: host, edit })
        for (const index of order) statements.push(lines[index]!)
        // What must bind the name the new lines read their source by, once they are written.
        let readsBinding = allReads.length > 0 && !frame ? source?.binding : undefined
        if (frame && settled && hostExpression?.isExpression()) {
          const inserted = insertFrameStatements(
            edit,
            frame,
            hostExpression,
            statements,
            settled.insertion,
            // Asked only for a function that is to become a block: see `frameBodyAsBlock`.
            frame.block ? undefined : graph.frameParameterFilled(hostExpression, frame.lambda.id),
          )
          if (!inserted.ok) return inserted
          readsBinding = settled.readsBinding === 'named' ? inserted.value : settled.readsBinding
          if (settled.readsBinding === 'named' && readsBinding == null)
            return Err(SOURCE_UNREADABLE)
        } else {
          insertNodeStatements(edit.getVersion(methodAst.value).bodyAsBlock(), statements)
        }
        // Written where they are, the lines must read the value they were made from: the name may
        // mean another value there (a line that binds it again stands between), or none.
        if (readsBinding != null && !readsMean(edit, allReads, readsBinding))
          return Err(SOURCE_UNREADABLE)
        inSameEdit?.(edit, identifiers)
        return Ok()
        // A refusal is told to the user (`onRefused`): it is no error of the program.
      }, CREATION_EDIT),
    )
    if (result?.ok === false) {
      for (const id of created) graph.nodeRects.delete(id)
      // Expressions that do not parse are reported where they are read.
      if (result.error.payload !== NOTHING_PARSED) onRefused?.(`${result.error.payload}`)
      return new Set()
    }
    if (importsLeftOut.length > 0) onImportsLeftOut?.(importsLeftOut)
    graph.doAfterUpdate(() => onCreated(new Set([...created].filter((id) => !unselected.has(id)))))
  }

  /**
   * Run the edit that creates nodes. An exception in it (a state of the module this code did not
   * foresee) leaves the module as it was, since an edit is applied only when it returns: it is
   * logged as the error it is, and the user is told as for any refusal, rather than left with a
   * gesture that did nothing.
   */
  function attempt<T>(edit: () => T): T | ReturnType<typeof Err<string>> {
    try {
      return edit()
    } catch (error) {
      console.error('The components were not created.', error)
      return Err(UNEXPECTED)
    }
  }

  /**
   * Whether the identifiers `reads` are bound to `binding` in the method as `edit` has it, by the
   * alias analysis of the code `edit` prints. When the method cannot be analysed (it throws on a
   * module it cannot map), nothing is known, and the creation goes on as it did before this check.
   */
  function readsMean(edit: Ast.MutableModule, reads: Ast.AstId[], binding: Ast.AstId): boolean {
    try {
      const bound = toValue(graphStore).usageBindings(edit)
      return reads.every((read) => bound.get(read) === binding)
    } catch (error) {
      console.warn('Could not check what the new components read', error)
      return true
    }
  }

  /** We resolve import conflicts and substitute identifiers if needed. */
  function afterCreation(
    edit: Ast.MutableModule,
    assignment: Ast.MutableAssignment,
    options: NodeCreationOptions,
    /** What every copied node that was given another name is called now (see `createNodes`). */
    identifiersRenameMap: ReadonlyMap<Ast.Identifier, Ast.Identifier>,
  ) {
    // When nodes are copied, we need to substitute original names with newly assigned.
    // Every name of the new node's code is one it was copied with: it is renamed once, to what
    // the node copied under that name is called now. Renaming name by name would rename a name
    // twice when one node's new name is another's old one (`x` pasted as `x1` beside a node copied
    // as `x1`, itself pasted as `x2`: `x + 1` must become `x1 + 1`, not `x2 + 1`). The map is
    // complete before the first node is rewritten: a node may read one that is created after it.
    if (identifiersRenameMap.size > 0) {
      Ast.visitRecursive(assignment.expression, (ast) => {
        if (!(ast instanceof Ast.MutableIdent)) return
        const renamed = identifiersRenameMap.get(ast.code() as Ast.Identifier)
        if (renamed != null) ast.setToken(renamed)
      })
    }

    // Resolve import conflicts.
    const conflicts =
      toValue(moduleStore).addMissingImports(
        edit,
        options.requiredImports ?? [],
        assignment.expression,
      ) ?? []
    for (const _conflict of conflicts) {
      // TODO: Substitution does not work, because we interpret imports wrongly. To be fixed in
      // https://github.com/enso-org/enso/issues/9356
      // substituteQualifiedNameByPattern(assignment, conflict.pattern, conflict.fullyQualified)
    }
    toValue(moduleStore).addDetectedImports(edit, assignment)
  }

  let delayedNodesToCreate: {
    options: NodeCreationOptions
    target: CreationTarget
    inSameEdit?: ((edit: Ast.MutableModule) => void) | undefined
  }[] = []

  /**
   * Create a node on the next tick, with the others asked for until then. `inSameEdit` runs in the
   * edit that creates the node, after it is inserted (see {@link createNodes}): it is not run, and
   * nothing it would change is changed, when the creation is refused.
   */
  function scheduleCreateNode(
    options: NodeCreationOptions,
    target: CreationTarget = METHOD_TARGET,
    inSameEdit?: (edit: Ast.MutableModule) => void,
  ) {
    delayedNodesToCreate.push({ options, target, inSameEdit })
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
        for (const target of targets) {
          const nodes = toCreate.filter((node) => sameTarget(node.target, target))
          const also = nodes.flatMap((node) => (node.inSameEdit ? [node.inSameEdit] : []))
          createNodes(
            nodes.map((node) => node.options),
            also.length > 0 ? (edit) => also.forEach((run) => run(edit)) : undefined,
            target,
          )
        }
      })
    }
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

  return { scheduleCreateNode, createNodes, placeNode, placeGroup, targetFrom, targetAt }
}

const CREATION_EDIT = { logLevel: 'warn', logPreamble: 'The components were not created.' } as const
const UNEXPECTED = 'Something unexpected happened; nothing was changed.'
const NOTHING_PARSED = 'No expression to create a component from.'
const SOURCE_UNREADABLE =
  'The value it was made from can no longer be read by its name where the component would be written.'

/**
 * For each node to create, the others of the list whose value its code reads, by the name each was
 * copied with (`binding`; only copied nodes have one). As the renaming does, this goes by every
 * identifier of the code.
 */
function copiedNodesRead(
  nodes: readonly { options: NodeCreationOptions; rhs: Ast.Expression }[],
): Set<number>[] {
  const copiedAs = new Map<string, number>()
  nodes.forEach(({ options }, index) => {
    if (options.binding) copiedAs.set(options.binding, index)
    if (options.placeholder) copiedAs.set(options.placeholder, index)
  })
  return nodes.map(({ rhs }, index) => {
    const read = new Set<number>()
    if (copiedAs.size > 0)
      Ast.visitRecursive(rhs, (ast) => {
        const other = ast instanceof Ast.Ident ? copiedAs.get(ast.code()) : undefined
        if (other != null && other !== index) read.add(other)
      })
    return read
  })
}

/**
 * The indices of `reads` in an order in which each comes after those it reads, otherwise as they
 * are: nodes that read none of the others keep their order (so the order is unchanged for nodes
 * that are not copies), and nodes that read each other in a circle keep theirs.
 */
function inDependencyOrder(reads: readonly ReadonlySet<number>[]): number[] {
  const order: number[] = []
  const visited = new Set<number>()
  const visit = (index: number) => {
    if (visited.has(index)) return
    visited.add(index)
    for (const read of [...(reads[index] ?? [])].sort((a, b) => a - b)) visit(read)
    order.push(index)
  }
  reads.forEach((_, index) => visit(index))
  return order
}

function fromResult(insertion: FrameInsertion | undefined) {
  return insertion?.kind === 'fromResult' ? insertion : undefined
}

function sameTarget(a: CreationTarget, b: CreationTarget): boolean {
  const [first, second] = [fromResult(a.insertion), fromResult(b.insertion)]
  return (
    sameBlock(a.block, b.block) &&
    a.insertion?.kind === b.insertion?.kind &&
    first?.binding === second?.binding &&
    first?.lambda === second?.lambda &&
    first?.returned === second?.returned &&
    a.source?.name === b.source?.name &&
    a.source?.binding === b.source?.binding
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
