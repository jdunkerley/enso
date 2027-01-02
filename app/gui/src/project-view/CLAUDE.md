# project-view/

The **ProjectView feature** subtree: graph editor, code editor, visualizations,
component browser, markdown/plain-text editors, circular menus, documentation
panes. Everything that's specific to viewing and editing an open Enso project
lives here. Import via the `@/` path alias.

This is **not** "the Vue half" — Vue is the main framework of the entire GUI.
This directory is a feature subtree, as `src/dashboard/` is another.

## What belongs here (and what doesn't)

- **Belongs**: code whose meaning depends on an open project — graph rendering,
  AST editing, component browser, per-node widgets, the Yjs session glue,
  visualization hosts.
- **Doesn't belong**: general-purpose UI primitives, cross-feature utilities,
  framework-level infrastructure. Those are _commons_ and should live at `src/`
  directly (`src/components/`, `src/composables/`, `src/providers/`,
  `src/util/`, …) so both ProjectView and other features can share them.

Historically, many commons ended up inside this directory because it was the
only Vue location. The plan is to progressively **move commons out of
`project-view/` into proper places under `src/`**. When you add something here,
ask first: is this ProjectView-specific, or would another feature want it too?

## Structure

- `components/` — Vue SFCs specific to ProjectView. Large-feature components get
  their own sub-folder (e.g. `GraphEditor/`, `CodeEditor/`, `ComponentBrowser/`,
  `DocumentationEditor/`, `MarkdownEditor/`). Truly shared components should
  move to `src/components/`.
- `composables/` — Vue composables (`useX()`). ProjectView-specific composables
  only; share-worthy ones belong at `src/composables/`.
- `stores/` — App-wide reactive state for the ProjectView session. These are
  **plain Vue composables that `provide()` a reactive shape**
  (`createContextStore` pairs), and the GUI has no Pinia dependency. A
  `provideXxx()` is paired with a `useXxx()`/`injectXxx()`.
- `providers/` — Pure `inject`/`provide` keys, no logic. Use when a single typed
  slot is enough and a full store is overkill.
- `assets/` — Static SVGs/images used inside ProjectView.
- `util/` — Pure TS utilities (no Vue imports in most files). Move to
  `src/util/` when something stops being ProjectView-specific.
- `bindings.ts` — Keyboard shortcuts for ProjectView (see `app/gui/shortcuts.md`
  for the user-facing list). The graph editor's (`graphBindings`) are
  user-rebindable: defined in `$/configurations/graphInputBindings`, they follow
  the window's store, `$/providers/inputBindings` (#170). Every other namespace
  there is fixed, with the reason noted above it.

## Interop with the Dashboard subtree

Cross-subtree wiring with the Dashboard (`src/dashboard/`) should go through
`src/providers/` (the `$/providers/` alias), not by reaching into the other
subtree's internals.

## Graph editor

`GraphEditor.vue` is the heart of ProjectView. It renders an SVG scene plus
positioned Vue components per node, talks to Yjs (via `ydoc-shared`) for
collaborative edits, and uses `y-protocols` for awareness (cursors, selections).
New interactions typically become composables in `components/GraphEditor/` or
`composables/`.

When the project's ydoc session is replaced, the view is unmounted with the old
stores and mounted again with new ones (`reconnectProject`). `GraphEditor.vue`
registers a capture of its own state with `registerViewCarryOver` and takes it
back on mount (`takeViewCarryOver`): the selection (external ids), whether the
bottom dock is open, and an open component browser with its input
(`components/GraphEditor/viewCarryOver.ts`; the browser's `restoredInput` prop,
`input.capture`/`restore`). The right panel, the dock's tab and the viewport
outlive the view already. State added to the view that a user would miss after a
reconnect belongs there too (#604).

## Saved view and the first view

Each graph's pan and zoom is saved in `localStorage` (`stores/persisted.ts`,
`enso-graph-state`), keyed by the project's own UUID (`details.internalId`, from
`.enso/project.json`) and the method. Not by the asset id: a local asset id is
the project's path, which a new "New Project 1" takes over from a deleted one,
saved view included. A graph with no saved view is shown by
`components/GraphEditor/initialView.ts`, always at 100%, however many nodes it
has: centred on each axis where it fits, otherwise from its left/top edge (one
margin in), overflowing right/bottom. It is never zoomed out to fit. The view
keeps following the graph until the first key, press or wheel, because node
sizes are measured from widgets that render after the graph first appears.

## Nodes make room

What is open on a node (its visualization, its function frame, its arguments in
rows) moves the nodes in its way, and they go back when it closes. **A saved
`position` is where the user put the node, its home** (marked `home: true`,
`Node.home`). What pushes it is worked out on each client from the homes and the
present sizes, and never saved: `$/providers/openedProjects/graph/nodePlaces.ts`
with the pure functions `derivePushes`, `layoutEdit` and `solveSavedPicture` in
`components/GraphEditor/`. `Node.position` is where the node is drawn. The
design is
`docs/superpowers/specs/2026-12-30-pushed-nodes-are-derived-design.md`.

- **Only an edit of the user writes a position**, and the first automatic
  placing of a new node. A measurement writes nothing. An edit may give a new
  home to a node that was not touched, when it would come back onto another
  ("settling").
- **Two sizes.** `PlacesNode.bare` is the node's first line, on one line, which
  says in which direction it pushes; its whole size, with what is open on it, is
  what others are kept clear of. A height given by hand (`position.h`, also in
  the file) is part of what is open: the node's line is then `BODY_ROW_HEIGHT`,
  whatever is measured. So is a width given by hand (`position.w`, see
  "Arguments in rows", "A node made wider").
- **A node that is merely tall covers** (`PushNode.covers`: a table typed in, a
  text of several lines, with nothing open and no height given). It moves only a
  node that would be hidden under it, to `COVER_GAP` below, and that one moves
  only what it hides in turn, or would pass: no node gets above one that was
  above it. Nothing is saved for it, so this also holds for a project that is
  only opened; the homes of a method saved by an older version are solved
  without it.
- **A smaller size waits 500 ms** when only a measurement made it so; whatever
  is saved of the size (`PlacesNode.savedSize`), and a change of rows, is used
  at once. What only selecting a node adds to its width is not laid out
  (`useSizesWithoutSelection`).
- **A method saved by an older version** has no marks, and places where nodes
  were drawn. Its homes are found once all is measured, again while its nodes
  still grow as the engine answers, and kept in memory for each method. The
  first edit of the layout writes them all, in its own undo step. So does the
  first edit of its code by the user while something is open (`convertWithCode`,
  through `module.beforeEditApplied`), or the room that the edit makes would be
  lost.
- **Only a layout edit settles** what would come back onto another node, with
  the sizes known at that moment: a visualization, a frame or the node's rows
  closed. Something that gets smaller by a measurement (after a new height,
  typing, rows closed inside it) settles nothing, since that would be a write
  that no undo step holds.
- **The first picture:** the sizes of open and pushed nodes are saved in
  `cachedAppearance` (`useNodeAppearanceCache`, from `graph.sizesToCache`), off
  the undo stack, once all is measured, the method has run or the user has
  edited it (`graph.canSaveSizes`), and they have stayed the same for 1 s. They
  are used, node by node, until each is measured. The saved view and the first
  fit wait for `graph.areSizesKnown`, for 2.5 s at most (`stores/persisted.ts`).
- **Tests:** `homes*.test.ts` on the store (`homesHarness.ts`),
  `nodePlaces.test.ts`. `EXHAUSTIVE=1` runs every sequence of up to four actions
  in `homesSequences.test.ts`; run it after a change of the store's side.

For every edit of the layout:

- **One layout edit is one call of `graph.editLayout`**: the nodes that are
  opened, closed or resized, moved by hand, created and removed, and the
  caller's edit, if any. It lays out before anything is written, in one edit, so
  the pushes share the action's undo step. `setNodeVisualization`,
  `setNodesVisualization`, `setNodePositions` and `setNodeFrame` go through it.
  Nothing else writes a `position` (`positionWrites.test.ts` searches the
  sources), a new node's included. A drag goes through `startNodesDrag`,
  `dragNodePositions` (on every step of the drag, with every node still dragged)
  and `endNodesDrag` (the moved nodes, by hand; one that did not move writes
  nothing). **Nothing is written before the drop:** the nodes are drawn at
  drafts, which `position` in the node database shows (`GraphDb.setDrafts`, the
  only place that sets it to one), so edges, frames and snap lines follow the
  pointer. What lays the graph out reads `GraphDb.placeOf`, the place under the
  draft; a drag that finds that place changed (`graph.savedPlaceOf`) lets go of
  the node. `setNodePositions` puts every node it is given where it says, moved
  or not, so a finished drag passes only the nodes that actually moved: a click
  is not a move.
- **`editLayout` calls `saveLostPlaces` first**, and so must any other edit of
  the user that changes the layout (a height, a frame's size). When two clients
  move a node at once and this one undoes, the node's position is gone from the
  metadata; it stays where it was, and the user's next layout edit saves the
  place (`$/providers/openedProjects/graph/lastPlaces.ts`). A line that leaves a
  function frame gets a place in the method; when the dedent is undone it is
  back at its place in the frame, which this client remembers until the line is
  moved (`framePlaces.ts`).
- **Call a layout setter at most once per outer transaction**, passing every
  node in that one call: the node database it lays out against is updated only
  when the transaction commits, so a second call in the same `batchEdits` or
  edit sees the graph as it was before the first.
- **Rectangles are computed, not measured**: from metadata and
  `graph.nodeBareSizes`. `graph.nodeRects` lags by a frame. A change to how a
  visualization sizes itself goes in `visualizationSize`, which the store shares
  with the component.
- **A Ctrl-hover preview floats over the graph**: it is in neither the computed
  rectangles nor `graph.nodeRects` (`GraphNode.vue`), so it moves no node and
  the node's edges and output port stay on the bare node. Only a pinned
  visualization reroutes edges.
- **A drag holds one undo step** (`module.undoManager.holdStep`): a
  visualization's handle and a node's height handle write as they drag, so a
  pause before the release must not split it. It must release the step on every
  way a drag can end: finish, cancel, the window losing focus (`ResizeHandles`
  ends the drag then), the handles unmounting, the editor going. A node drag
  holds one only around the drop, its one edit, to keep it apart from the edits
  before and after. Overlapping holds make one step that ends with the last
  release; `stopCapturing()` from anything else (the deselect-all boundary)
  still ends it.

**Files of before homes** have the pushes in the positions, and where they came
from in `displaced`. It is only read now: `solveSavedPicture` finds the homes
with it, and the edit that saves them removes it. The tests read such methods
from `oldMethods.ts` and `oldGraphs.ts`, which the old layout
(`docs/superpowers/specs/2026-11-13-node-displacement-design.md`) saved before
it was removed.

## A method’s result

The output node is the method’s last line when that is not an assignment. Once
it is deleted, or the component it names, the method returns `Nothing`
(`settleMethodResult` in `graph.ts`): never leave a bare expression last, and
never `_`. `graph.useAsOutput` writes a component’s name as the last line; the
menu offers it only in a function other than the project’s `main`. Frames keep
their own rule (`deleteNodes`, below). The design is
`docs/superpowers/specs/2026-12-31-delete-input-output-nodes-design.md`.

## Function frames

A lambda written as an argument (`prices.map item-> …`) opens into a frame
attached to its node (spec
`docs/superpowers/specs/2026-12-10-function-frames-design.md`; editing inside
it: `docs/superpowers/specs/2026-12-13-function-frames-editing-design.md`):

- **The model** is `$/providers/openedProjects/graph/functionFrame.ts`
  (`functionFrameOf`: the first lambda-literal argument of the node's outermost
  call; a curried chain is one frame). The host's `frame` metadata
  (`{ open, call }`) is saved in the file and is the only state.
- **Body nodes are real graph-database nodes** (`frameHost` set), created by
  `GraphDb.updateNodes` while the frame is open, so values, hover and
  visualizations work unchanged. **Editing inside a frame is editing**: a body
  node is selected, moved, edited, connected, deleted and copied through the
  same functions as any node. A node's line is in a _block_ (`GraphDb.blockOf`:
  the method's body, or one open frame's lambda); `pickInCodeOrder`,
  `ensureCorrectNodeOrder` (an outside value used in a body orders the host),
  `deleteNodes` (emptying a body leaves `item-> item`) and `nodeDependents` work
  per block, and `canConnect` is checked where a connection is validated
  (`isPortEnabled`, `GraphEdges`): `inScope` (a body's values do not leave it),
  and the source's name, written at the target port, must mean the source
  (`nameResolvesTo` in `util/ast/bindings.ts`, from the alias analysis'
  bindings): a frame's parameter or line, or the parameter of any lambda around
  the port, of the same name refuses it, on the main graph too. A selection
  holds one block (`scopeOf`/`scopeAt` in `useSelection`; an element gone from
  the database is dropped before scopes are compared). What a body node does not
  do is refused by action: entered, collapsed, its Write toggle, holding a
  frame, tidy up and the MCP tools. A body node's place is node metadata like
  any node's, but **relative to the frame's content origin** (the left end of
  the row's bottom edge, `layout.contentOrigin`), never negative, and marked
  `inFrame: true` (also in the file); every reader ignores a position whose
  marker does not match the node's block (`bodyPositionFromMetadata`,
  `scenePositionFromMetadata`), so write a body place only through `framePlace`
  and a scene position only through a layout edit (`writeHomes`) in `graph.ts`;
  `position` in memory is absolute (`frames.ts` lays it out from
  `Node.framePosition`, and `setBodyNodePlaces` converts back and puts the node
  there at once). `layoutFrame` takes the places as input and stacks the lines
  without one below them; the first place saved in a frame saves its other
  lines' places too, so nothing jumps. The file keeps a node's metadata only
  with its position (`nodeMetadataToFile`), so any other metadata set on a line
  with no place (height, colour, display mode: `graph.setNodeMetadata`) saves
  the places first, in the same update; a visualization is kept by the file's
  `(0, 0)` placeholder. A frame no one edited saves nothing and is stacked in
  code order. A saved `(0, 0)` is no place (the file's placeholder for a node
  with a visualization and no position, `nodeMetadataToFile`): the GUI never
  saves an `x` below `BODY_MIN_X`. Anything that iterates `nodeIdToNode` for
  layout must still skip body nodes (`node.frameHost != null`): the pushes, tidy
  up, the appearance cache, collapsing (a body node counts as its host) and the
  MCP tools do. `getIdentDefiningNode` finds the nodes of the graph only;
  `GraphDb.resolveIdentifier(ident, block)` says what a name means where the
  lines of a block read it (a line of the frame, then its parameters, then the
  graph's nodes), and the component browser looks names and types up with it.
  The block alone does not say which of two bindings of a name a line means: for
  a node being edited the browser passes the node (`at`), and the name is what
  that node's own code is bound to in the alias analysis (a line may read a
  value from outside the frame although a line below it binds the name). For a
  host, the readings inside its own function are not counted (they are another
  scope's: in `data.map row->` with a line `data = row.x`, the body's `data` is
  not the receiver's), and a reading bound to something with no port (a local
  function, a parameter of a function inside the line) means no value, never an
  outer value of the same name. A parameter's type is the type of a place the
  body reads it, looked up in the frame's sample too: the returned name of
  `item-> item` is no body node, so it is among the host's expressions. A
  frame's body reads its values from the engine's snapshot of the frame's call
  (`GraphDb.getExpressionInfo` reads `executionContext.frameSamples`, never the
  value registry, for a body expression that the sample lists; an id it does not
  list (inside a nested lambda of a line, say) is what the engine reports by
  itself, in the registry; so does the node message; both roots of a line with a
  Write prefix, outer and inner, are resolved through the sample). Expressions
  that did not run in the sampled call are `Pending` with the reason; while the
  call is awaited, or the lambda did not run (not evaluated, not found, no
  calls), they are `Pending` and the body nodes are dimmed with no message or
  visualization (`graph.frameBodyValuesHidden`). The type and method call stay
  (the last ones known): widgets, ports and colour are laid out from them, so a
  body node keeps its size while a step is awaited and stepping lays out
  nothing. Only when the lambda did not run is a body visualization's room given
  up (`graph.frameBodyNotRun`). A node that has held no lambda for a second
  (`staleFrameMetadata.ts`, counted from the last change; never while its code
  has a syntax error) loses its `frame` metadata. Editing the lambda in the code
  editor passes through states without one, and the frame survives those.
- **Creating a function**: an unset argument whose declared type is a function
  type (`functionTypeParameters` in `@/util/typeText.ts`, the one reader of a
  type's text: an arrow outside every bracket, or such a type in a union with
  `Nothing`; a result that is a function type gives its parameters too) shows a
  `+` after its quiet name (`widgets/WidgetFunctionCreate.vue`), only where the
  function would be the node's frame (`WidgetFunctionCreate/createMatch.ts`: a
  prefix application of the node's outermost call, no frame yet, not a body
  line). Pressing it writes the pass-through lambda (`item-> item`,
  `accumulator-> item-> accumulator`: names from the named function type, else
  `x`, `y`, `z`; a name the method binds in its own scope,
  `GraphDb.isNameBoundInMethodScope`, takes a number) through the widget update
  every argument value goes through, and marks the frame open in the same edit
  (`graph.createNodeFrame`), so one undo removes both. A lambda that an argument
  comes to stand after is put in parentheses by `insertPrefixArgument`, or the
  tree repair would wrap the call and the node would lose its frame. An argument
  written after a function is written **by name**, from its widget as from the
  argument menu (`prices.map (item-> item) on_problems=..Ignore`): behind a
  positional one the function could not be given a second line. A function that
  spans lines can stand neither in parentheses nor before another argument, so
  the argument is written by name **before** it (`insertArgumentBeforeFunction`
  in `graph/frameInsertion.ts`: `prices.map on_problems=..Ignore item->` and the
  block), under the rule that moves a function behind named arguments
  (`functionLastRefusal`, shared with `makeLastArgument`; the parameter the
  function fills comes from `parameterFilledBy`), read back from its text: the
  same call, and the same function as the node's frame (a second function
  written before the last would be the first, which `functionFrameOf` shows, so
  it is refused); when that cannot be shown safe nothing is written and a toast
  says why. The call's outermost application stays, so the frame stays open.
  Writing an argument usually **replaces the node's root expression**, whose
  metadata is a copy made during the edit, and no metadata update reports what
  an edit wrote into a new root. So the flag is set on the old root before the
  write (copied with it) and on the root the line has afterwards, and
  `GraphDb.updateNodeStructure` adopts a frame flag found on a replaced root,
  with every frame field of that root (`frameFieldsOfMetadata`); it never clears
  one there (a line retyped in the code editor may get a root with no flag, and
  its frame stays), and the undo clears it through the old root's metadata
  update. The text sync (`syncToCode.ts` in `ydoc-shared`) gives a line's new
  root the outgoing root's id and every field of its node state (`nodeStateOf`,
  `syncNodeMetadata`: position, visualization, colour, frame, and the rest), so
  a reused expression never brings back the state it had as an earlier root. A
  line is the same line when the edit keeps its assignment, or, failing that,
  when the new assignment binds the pattern the old one bound ("line matching"
  in `calculateCorrespondence`): a selection holding the `=` replaced in the
  code editor would otherwise make a new node. A name alone decides only where
  nothing else could be meant: the two lines are in the same block (the one
  block of the matched owner, a method or a function), they are the only
  unmatched lines of it that bind the name, and the old line's expression was
  not matched into another line (it takes its identity and state there, as
  before line matching: `x = call` typed again as `total = call` and `x = 0`).
  Every line's identity and state are read before any line is changed
  (`linesBeforeSync`), since one edit may exchange two lines' expressions. A
  line that binds no name is an `ExpressionStatement`, which shares its span
  with its expression. Unchanged ones are matched by span; an edited one is the
  old line of the same block whose own code (`ownCode`: not its documentation,
  not the lines of a function in it) it was edited from: it has the start of
  what the edit kept of that code, and nothing of another line's. In doubt the
  line is new (`isDoubtful`): two lines merged, a line of which nothing is kept,
  one of two like lines where the other is gone, one with a new line that starts
  as the old one did in its body or above the rest of its code. The lines in a
  body are matched before their host, so that they are not taken for it. A node
  that loses its place is better than one that takes another's. A line that gets
  a name, or loses it, keeps its id only with an expression left as it was. An
  expression that stops being a line gives up its node state with its id.
  `syncToCodeLines.test.ts` lists the cases. Anything else written into a node's
  metadata in the same edit as an argument needs the same care.
- **Creating nodes in a frame** goes through `createNodes` like any creation,
  with a `CreationTarget` (`graph/frameInsertion.ts`): the block, and for a
  frame where in the lambda the lines go. The target is decided once, where the
  gesture starts (`useNodeCreation.targetFrom` for a node or a parameter chip,
  `targetAt` for the pointer; `createWithComponentBrowser` keeps it until the
  browser closes), so the browser is placed among that block's nodes and what it
  commits is written there. Placement is the graph's (`placement.ts`) with the
  frame as its bounds (`positionsIn` in `nodeCreation.ts`, the one place that
  says what is frame-specific): only the frame's own lines are obstacles, free
  room is looked for down the column (`usePlacement`'s `seek`), not to the
  right, no new node is left of the stack's column (`graph.newBodyNodeFloor`),
  and a place given by the pointer keeps the stack's gap from the lines too.
  Nodes placed together (a paste) move as one, right and down, so they keep
  their arrangement; only nodes asked for the same place are put one below the
  other. A node is placed with an estimated width (`DEFAULT_NODE_SIZE`); it is
  not placed again once measured (see the spec, "Not built"). `layoutFrame`
  leaves room under the lowest line for its "add component" button
  (`RETURN_GAP`). The rule is **adding a component never changes what the
  function returns** (only a drop on `return`, a code edit or deleting the
  returned line does): new lines go before the returned line, also those made
  from a value returned by its name. Nodes made from the returned line, which
  has no name, are `fromResult`: the line is given a name (chosen when the
  browser opens, `Usage.sourceName`) where it stands, the new lines go after it,
  and the bare name is appended as the last line (`SettledInsertion`
  `afterResult`), so the same node feeds `return` through `FrameResult` `name`.
  Every new line has a name of its own. (`replaceResult`, which makes the last
  new line the result, is `setFrameResult`'s alone.) `fromResult` is a
  **request**: it says which function and which returned expression it means
  (`FrameInsertion.lambda`, `.returned`), and `createNodes` reads the function
  again inside the edit (`functionFrameOf` on the edit's version of the host,
  then `settleInsertion`). The graph database's frame may be a tick behind (two
  creations in one handler: the table visualization's "create components"; the
  second finds the line named by the first and goes before the returned name)
  and the browser may have been open while the result changed. Never decide it
  from `db.getOpenNodeFrame` inside the edit. **A new line reads its source or
  is not written**: the target says what the nodes are made from
  (`CreationSource`: the name their code reads it by, and the identifier that
  binds it; a returned line has no name yet). Lines that do not read the name go
  before the result and nothing is named. Lines that read it are written only
  where the name means the source: a returned line still there is given the name
  (the lines after it, and it returned by that name, when still returned; named
  where it stands, the lines before the result, when not; read by the name it
  has when named since), and after the lines are inserted `createNodes` checks
  with the alias analysis of the edit (`graph.usageBindings`) that every reading
  is bound to the source. A source that is gone, a name another edit took, a
  line that binds the name again above the new one: the creation is refused with
  the toast and nothing changes. The same check runs for a node made from a port
  on the main graph. A read is a **free** occurrence (`freeReads`, the alias
  analysis of the draft alone): in `item -> item + 1` nothing reads an outer
  `item`. A name chosen for the returned line that was taken meanwhile is
  replaced by a free one, in those occurrences only, and not by a name the draft
  writes. A frame line is given no name written anywhere in the method, bound or
  read (`graph.namesInMethod`: a name the function reads from outside the method
  would be shadowed); the same set says whether a chosen name is taken, so
  another method's locals do not count. `inSameEdit` gets one name for each new
  node. Nothing is written when no expression parses. **A line is looked up
  among its block's own statements, never by `parent()`** (`statementHolding`):
  the code editor's replacement of a line makes a new statement with a new
  expression and leaves the old ones in the module, still naming the block as
  their parent, so a draft made from that line is refused (the value is gone),
  not written onto a statement the block no longer holds. An exception inside
  the creating edit writes nothing (`ModuleStore.edit` applies an edit only when
  it returns), is logged, and is told through `onRefused` like any refusal. The
  target of an open browser is carried over a session replacement
  (`viewCarryOver.ts`): the frame's function, the source and the returned line
  it is made from, each by its external id and by what it is, because **an
  external id survives a replacement only for an AST with node metadata**
  (`module/carryOver.ts`): a lambda, an identifier and a line with no saved
  place get new ids. The function is the same when it has the id it had or is
  the same code (`comparableCode`: token by token, text literals verbatim, so
  spacing counts only inside a text). The source is found by its id, else by
  what it was (`CarriedBinding`), never by its name alone: a parameter by its
  place in the function, a node by its name and its expression's code when
  exactly one node of the block has both (`GraphDb.bindingsIn`). A frame that is
  gone, closed or holds another function, and a source that is gone, renamed or
  not to be told from another, drop the draft with a toast; the restored browser
  gets its port back (`restoredSourcePort`), so its edge and type filter return.
  A one-line lambda becomes a block (`frameBodyAsBlock`): a block cannot be in
  parentheses nor before another argument, so the lambda is moved to the end of
  the call. That is only right when the arguments after it are named and none of
  them is named as the parameter the lambda fills (`wrap (x-> x + 1) f=10` and
  `wrap f=10 x-> …` differ when `wrap`'s parameter is `f`): the parameter comes
  from `graph.frameParameterFilled` (`frameCall.ts`'s `parameterFilledBy`). It
  matches the arguments as the widgets do, through the same function
  (`callArgumentMatching` in `util/callTree.ts`), and reads **only what the
  engine reported for the node's call** (kept while the call's expression is the
  same one, so an error typed elsewhere in the file does not take it away). A
  call the engine said nothing of (not run, or its receiver failed) is not
  guessed at, neither as a function of the module (a local of that name shadows
  it) nor by the methods of its name (one may be another type's): **the move is
  refused**, and the toast says what to do. A lambda given by name needs none,
  but is not moved behind an argument of its own name; one already last needs
  none. A moved named value that is not one operand goes in parentheses
  (`(on_problems = f 0)` becomes `on_problems=(f 0)`). Otherwise the edit is
  refused with a toast: also a body continued on the next line (`item-> item`
  with `. round` below), and whenever what was written does not read back as
  meant (`checkFrameBlock`: a block lambda, the same call by callee, argument
  names and values with the function last, and the same lines in the same
  order). A one-line function is never continued on its line: a line made from
  the parameter `item-> item` returns makes the block `node1 = item.round` /
  `item`, under the same rules. A new line is indented as its neighbours
  (`MutableBodyBlock.insert`); indentation is compared in the lexer's columns, a
  tab being four (`indentColumns` in `ydoc-shared`). A new line's place is saved
  as a dragged line's is (`graph.newBodyNodePlaces`): never set its absolute
  position. Paste uses the same target (`pasteTarget` in `GraphEditor.vue`: the
  frame whose lines are selected, else the one under the pointer); where the
  pointer is not in that frame the nodes are placed from one `anchor` (where a
  node made from the selected line goes) plus their copied offsets. Nodes placed
  together go down until each is clear of every line (at most nodes × lines
  passes). Pasted nodes' references to each other are renamed in one pass, from
  the names they were copied with (`afterCreation`), and only after every pasted
  node has its new name: the nodes come in the order they were selected in, so
  one may read another that comes after it. For the same reason the lines are
  written so that each stands below the pasted lines it reads
  (`inDependencyOrder`); nodes that read none of the others keep their order.
  **A second press on the port an edge was started from** (`GraphEdges`'s
  `pressedAgainOnPort`: a double click never reaches the port's own handler, the
  edge interaction takes the press) asks for a node from the port, placed as
  with Enter, not at the pointer. The press must hit the port: it is compared
  with the first press in the scene (`startScenePosition`), not on the screen,
  so after a pan or zoom a press where the port was is an ordinary drop. **An
  edge whose end is lifted and dropped on empty space is disconnected in the
  creating edit**, not at the drop (`graph.liftedEdge` hides it meanwhile;
  `scheduleCreateNode`'s `inSameEdit` runs `graph.disconnectLiftedEdgeIn`): a
  refused creation leaves the connection, a cancelled browser disconnects
  (`disconnectLiftedEdge`). The lifted edge is kept with its source and its
  port's code as they were at the drop, and is disconnected **only while it is
  still that connection** (`graph.liftedEdgeStands`: the port has that code and
  reads that binding); a port given another value meanwhile (the code editor
  keeps an identifier's id) is left alone, silently, and the node is created all
  the same. It is forgotten when the connection goes (its node deleted, its
  frame closed) or the method is left, by an ordinary watcher in the store, and
  only that edge is hidden: a newer connection into the port is drawn.
- **`return`** is a port (`frameReturnPort(host)`, registered by `GraphFrame` as
  `WidgetPort` registers a node's), so hovering, refusing, dropping and drawing
  an edge into it are the code of any port. What is frame-only is what it
  accepts (`graph.canConnect` → `canReturn`: a named value of the frame's own
  block that the name still means on the last line; one lookup,
  `functionFrame.ts`'s `valueNamed`, reads a returned name for the drop and for
  the edge, over every statement of the body: a local function's definition
  takes its name too, though it is no node) and what a write to it does
  (`graph.setFrameResult`: the last line becomes the bare name; a returned
  expression stays as a named, unused line). `FrameResult` says what feeds it:
  `node`, `name` (a last line that is the bare name of a line or parameter of
  the function is no body node, only the edge), or `none` (no edge). Pressing
  the edge into `return` lifts its source end (`GraphEdge.click`): dropped on
  another node of the frame that node is returned, dropped on nothing it goes
  back. Any edge end lifted in a frame and dropped on the canvas outside it
  keeps its connection: `GraphEdges` asks `graph.canCreateFrom` before it
  disconnects, as `handleEdgeDrop` does before it opens the browser. Deleting
  the value returned by name deletes the name's line too (`deleteReturnedName`).
  Naming the returned line and undoing it means a line gains and loses its name
  **keeping its node**: until the nodes are scanned again the node holds a
  statement and a pattern that have left the module, and reading anything off
  those throws, which would end Vue's flush for good (the graph then stops
  updating). `GraphDb` therefore asks `inModule` before reading a node's line or
  pattern (`updateNodeStructure`, the pattern indexes), and `updateAst` treats a
  pattern that is gone as different from none.
- **Tidy up** lays out a host with an open frame as one box: its node, its
  frame, its visualization and its message (`useGraphTidy.tidySize`: the node's
  area, which holds all of them once drawn, and the frame's layout down to
  `layout.bottom` until then), so nothing is placed over them. The body nodes
  are left out, and what a lambda captures stays a dependency of the host.
- **Stacking**: the frame layer (`GraphFrames`, z-index 0) is above the edges'
  overlay (-1) and under the nodes, so an edge crossing the frame never hides
  the stepper or a chip; the frame's tint is faint enough to see it through.
- **Edges**: a parameter's edges start at the bottom centre of its input chip
  (`layout.inputs`, on the row's bottom edge) and are **one cubic curve** each
  (`chipEdgePath` in `GraphEdge/layout.ts`, used by `GraphEdge` for any edge
  whose source is a chip: to a port, into `return`, dragged to the pointer): it
  leaves the chip and reaches the port vertically, so the standard arrow
  (`orient="0"`) points straight down. There is no stem. Only a target above the
  chip and close to its column, which one curve cannot reach without doubling
  back, falls back to the ordinary routing. The host's value leaves from the
  host's output port on the **bottom edge of its box** (`layout.outline`: the
  frame, or the visualization attached under it), at the x of the node's own
  port (`frames.sourceRects`: a zero-height rectangle on the edge, so even a
  sideways edge starts on it). There is no dot: the port is the node's own band
  (`GraphNodeOutputPorts` takes `layout.outline` for a host with an open frame,
  so the band wraps the whole bottom edge and both corners, and
  `CreateNodeFromPortButton` hangs from it). It shows by the rules of a node's
  port, except that hovering the host node does not show it: only the pointer
  near the frame's bottom edge (its hover area), a dragged suggestion or an
  unconnected port. The host node shows none of its own. The edge from what the
  function returns ends in the top of the `return` chip
  (`graph.frameOutputEdges`; its end is `graph.frameReturnTargets`, since
  `return` is in no node's row); nothing inside the frame is linked to the
  host's port. When the host's message (shown in full) hangs below the box, the
  rectangle reaches down past it, so the host's edges never run through it. A
  parameter chip is its value's output port, as a node's, a little smaller:
  pressing it starts an edge (`FrameInputChip`). Its **"add component" button**
  (`FrameInputButton`, drawn by `GraphFrame` at `layout.inputButtons`) hangs
  straight down on a straight stem under the centre of the chip's left round end
  (`INPUT_BUTTON_STEM` below the row, `INPUT_BUTTON_RADIUS` 8), the look and
  appear animation of a node's; it shows while the pointer
  (`navigator.sceneMousePos`) is in the chip's zone (its column in the row, its
  port band, the stem and the button; zones of two chips never overlap) and
  never while an edge is dragged or the browser is open. It shows whether or not
  the parameter is used (a node's shows only on an unconnected port). Its port
  band (`layout.inputBands`: `INPUT_PORT_BAND_RISE` above the row's bottom edge
  to `INPUT_PORT_BAND_DEPTH` below it) is an element of the chip (placed from
  where the chip was measured, `layout.inputBandTops`: in a tall row the chip
  may stand anywhere, and the row between the two is the node's, so a press
  there is a press on the chip); the pointer on it makes the chip call
  `graph.suggestEdgeFromOutput` with the parameter, so the arrow and the press
  are one element, as a node's port does, and `GraphEdge` draws that suggestion
  from a chip as a stub (`chipStub`: straight down to the pointer, thinner, the
  small arrow marker), grown by the parameter's own progress
  (`graph.frameInputAnimations`, reported by the button, read by
  `animateFromSourceHover` before the host's `nodeOutputAnimations`). A click on
  the `+` emits `createNodeFromParameter` (through `GraphFrames`) to
  `GraphEditor`'s `handleEdgeDrop` at the button's centre: the same
  `CreationTarget` and placement as an edge from the chip dropped there. A drag
  off it calls `graph.createEdgeFromOutput` as the chip does. Other nodes' edges
  are not routed around a frame: one that runs down the same column (`prices` to
  a node below the host) passes behind it, as behind any node, and is not the
  host's edge.
- **Call sampling** (protocol:
  `docs/superpowers/plans/2026-12-11-call-samples-snapshot.md` section 1): the
  graph store keeps `executionContext.setCallSample(lambda, call)` for every
  open frame's lambda (`null` when it closes). The execution context sends the
  whole set as `executionContext/setCallSamples` under a revision it increments
  with every change, and one `FrameSample` per lambda
  (`executionContext.frameSamples`: `pending`, `sampled`, `notReached`,
  `notEvaluated`, `notFound`, `unsupported`) is filled from the engine's
  `executionContext/callSamples`. An entry answers the selection only when its
  revision is at least the one the call was selected at and it is for that call;
  any other only refreshes `last`, the counts the stepper and the failed chip
  show (dimmed) while the answer is awaited. A new context bumps the revision
  and sends the set again. The engine's values for the call (`values`, in the
  `expressionUpdates` item shape, and `unavailable`) are never in the value
  registry. A call beyond the last that ran (`notReached` with calls) moves the
  frame's call to the last, unless the count ends at the first failed call
  (`firstFailedCall === totalCalls`): a body that fails (code half-typed in the
  editor) stops its `map`. `notEvaluated` and `notReached` with no calls read
  `not run`, `notFound` reads `not found`. The engine's `features`
  (initialization reply, `LanguageServer.features`) must list `callSamples`;
  without it, or on "method not found", sampling is unsupported
  (`executionContext.callSamplingUnsupported`, reset when the context is
  recreated): nothing is sent, the body shows whatever the engine reports, and
  the frame reads `calls not reported`. A failed request is logged once, the
  lambdas stay `pending`, and the whole set is sent again (500 ms, doubling up
  to 30 s; after 8 retries it is given up on until the set changes). A frame
  that waits for a set the engine refused, or that was given up on, also reads
  `calls not reported` (`executionContext.callsNotReported(lambda)`); the other
  frames keep their pickers. The engine runs by itself when a selection is added
  or changed; the client sends a `recompute` only for a selection that waits and
  was made after the last set whose run is still going (`callSampleRanAt`).
  Every visualization of a body expression (the node's, its
  default-visualization query, widget queries, the text of a dataflow error) is
  keyed in one place, `useVisualizationId` in `project.ts`, which
  `useVisualizationData` and `useLatestVisualizationData` both use
  (`keyedConfiguration`): it asks for data only once its frame is sampled, and
  its configuration carries a `sampleKey` (`GraphDb.frameSampleKey`,
  `lambda:selectedAt`, where `selectedAt` is the revision at which the frame's
  call was selected). The key is part of the configuration's identity, so a step
  gets a new slot and the data in a slot is the shown call's. **Reading a
  value:** never read `computedValueRegistry` for an expression that may be in a
  frame's body. Use `GraphDb.getExpressionInfo` (values),
  `GraphDb.getDataflowErrorMessage` (the text of a dataflow error: the graph
  store asks the project to fetch it for the body expressions that failed in the
  sampled call) and `GraphDb.sampledBodyInfos` (to list them). The registry is
  read directly only by `GraphDb` itself, by the project's own `dataflowErrors`
  (for the expressions it reports), by the one-shot query frame choice (body
  expressions are excluded: there is no frame to run in) and by
  `stackItemToMethodName` (entered nodes are top-level). **Showing or reading a
  visualization's data:** `useLatestVisualizationData` keeps the data,
  `pending`, while the same is asked with other arguments. It is for showing it
  only (the visualization panel). Everything else asks `useVisualizationData`,
  which has none until its own question is answered: a widget query must tell
  its answer from the one before, also when the two are equal (#1099).
- **Frame geometry** (`frameLayout.ts`, decided with the owner): the open node
  **spans the frame**. `GraphNode` gives the node the frame's width (its left,
  top and right edges are the frame's; the frame's top corners have the node's
  radius, `--node-border-radius`). The node's natural width is measured from its
  widget tree (`nodeDomSize`), never from the node, so the stretched width
  cannot feed the minimum frame width back: the frame is at least the natural
  width, its body nodes and the bottom row. The node's row holds the function
  argument as `WidgetFunctionFrame` draws it open: the argument's name (drawn by
  `WidgetArgumentName` around it), then the lambda's parameters as
  `FrameInputChip`s in the flow (`data-input-index`); the arguments before and
  after are the ordinary widgets; the collapse arrow (`frame-toggle`) is the
  widget's own button after the chips (closed, it is at the right end of the
  argument's pill), and the step summary is not drawn. `GraphNode` reads where
  each chip is (left from the node's, width) off the DOM when the row changes
  and reports it (also when what is written before the lambda changes,
  `frameRowBefore`: the lambda is moved behind its named arguments when it is
  given a second line) (`graph.setFrameInputPlace`, ordinary watcher, post
  flush; a node without an open frame reads nothing). The edges into the body
  start at a chip's bottom centre (`frames.sourceRects`). The body nodes start
  `BODY_TOP_GAP` under the row (the chips' stems and buttons and a 7 px
  clearance above the first node's arrow; the same however many parameters),
  stacked in code order. The `return` chip and the call picker (`FrameStepper`,
  or the `not run` / `not found` / `calls not reported` labels, with the failed
  chip left of it) are one flex row (`.dock` in `GraphFrame.vue`) docked on the
  frame's bottom edge: `return`'s bottom edge is the frame's, its right edge
  `FRAME_RETURN_INSET` from the frame's right edge (`FRAME_CORNER_RADIUS`, so it
  is clear of the rounded corner's curve, plus the gap between the node's left
  edge and its icon: 20; the same with the corners square), the picker
  immediately left of it, centred on it, plain text in a muted colour of the
  host's group colour (`--frame-text-color`) with no background. Offsets of
  parts docked on an edge are from the padding edge, inside the border
  (`FRAME_BORDER_WIDTH`). The frame is resized as a visualization is, with no
  grip: `GraphFrame` puts `ResizeHandles` (right, bottom and so the bottom-right
  corner; never left, the host's edge) in `frame-resize-handles`, a box over the
  frame's border box. They are the visualization's handles at its total width
  (6px), but all inside the outline (`--resize-handle-outside: 0`): just outside
  the bottom edge is the host's output port line and band (the edges layer,
  which is _under_ the frame layer), which a press must still find. The wrapper
  is first in the frame with `z-index: 0` and the dock has `z-index: 1`, so
  `return`, the picker and the parameters' buttons are over the handles; body
  nodes and the host are in the node layer above; while an edge is dragged
  (`graph.mouseEditedEdge`) the handles are `display: none`. The corner's handle
  follows the rounded corner (`--resize-handle-radius` is the node's radius; the
  inset makes the ring lie inside it), and fills the square corner when a
  visualization is attached. A drag goes through `useFrameResize`
  (`frameResize.ts`): a draft size (`graph.setFrameDraftSize`, so the frame and
  what it pushes follow the pointer), saved as the `frameSize` metadata on
  release (`graph.setNodeFrameSize`, one held undo step), never below the
  content-fit size (`layout.contentSize`), nothing saved when it equals it or
  the press never moved; a side that is not dragged is saved as it is saved then
  (another client may have changed it); a double-click on an edge clears it. Do
  not put `.stop` on a `pointerdown.capture` handler of an element that also has
  `usePointer`: it stops the target's own bubble-phase listener. There is no
  output port inside the frame: the port is the band on the bottom edge of the
  box. The host's own visualization is **attached under the frame**, the bottom
  part of the same box (`layout.hostVisualization`: directly under the frame's
  bottom edge, at its width, left-aligned; `layout.outline` is the two). The
  layout takes its size from the metadata (`visualizationSize`, `layoutFrame`'s
  `hostVisualization`) and widens the frame to it (it is part of `contentSize`,
  so resizing cannot make the frame narrower and saves no size equal to it).
  `GraphNode` passes `GraphVisualization` the frame's width (`attachedWidth`)
  and `panelTop` (the frame's bottom): the panel continues the frame's outline
  (its own border, no top border; the frame's bottom corners are square,
  `.attached`, and its bottom border is the divider), and its right edge is the
  frame's continued: its right handle (and corner) emit `resizingFrameWidth` /
  `resizeFrameWidth`, which `GraphNode` feeds to its own `useFrameResize`, so
  either right edge sets the common width; it has no left handle, its bottom
  handle sets its height, and its saved width is never written while open (so
  closing the frame gives it back). The frame's bottom handle is the divider,
  setting the frame's height. Under the box the host's message
  (`hostMessageTop`, `HOST_MESSAGE_GAP` = `NODE_MESSAGE_GAP`; 24px tall, its
  room kept whether it is shown in full or as an icon, so hovering moves
  nothing), as under a closed node's visualization. `layout.bottom` is the
  bottom of the box, or of the message when there is one. Closed, both are drawn
  as before directly under the node. The frame layer is under the nodes, so the
  node covers the frame's border and tint where they meet.
- **One box**: a host with an open frame is one object made of its node, its
  frame, its visualization and its message. `frames.frameExtent` is the extent
  of the node, the frame and the message's room **without the visualization**
  (laid out with none), wherever the host is (`frameSize` is the same, but
  `undefined` for a host with no place yet), and `nodeBox` adds the
  visualization's height and takes the wider of the two, which is exactly the
  drawn box (the frame widens to the visualization), so the layout sees the
  visualization of a host with an open frame appear, change or go like any
  other. `GraphNode` reports the whole box as the node's rectangle
  (`graph.nodeRects`, so `visibleArea`): selection, dragging, snapping, fit to
  view, placement, the MCP areas and tidy up use it.
- **Frame size and layout**: the frame is as big as its measured parts: the body
  nodes with their visualizations (`nodeBareSizes`), the node's natural row
  (`nodeBareSizes` of the host, chips included) and the messages of the body
  nodes (an error or a panic hangs under its node: `GraphNode` reports
  `nodeHasMessage` and `nodeMessageWidths`; the layout reserves the fixed
  message height under the node and the measured width beside it, so the frame
  contains it and the `return` chip is below it), with estimates
  (`DEFAULT_BODY_NODE_SIZE`, `chipWidth`) until each is measured. The nodes
  around it follow from the frame's present size, whatever changed it
  (`nodePlaces.ts`, which leaves out the size of a resize that is not saved yet,
  `FrameChange.withoutDrafts`): a frame that grows pushes at once, one that a
  measurement shows to be smaller lets go after 500 ms, and nothing is written.
  A frame that is not measured keeps the size it had.
- **A body node's method call** is also read from the `functionSchema` of the
  value the engine reported (a partially applied function). The view that hides
  a body node's value keeps that, as it keeps the type and `methodCall`, so the
  widgets do not change with the step.
- **The host's message** (an error, a panic or a warning, shown in full or as an
  icon) hangs under the frame's box (above, **Frame geometry**); `GraphNode`
  reports it in `graph.nodeHasMessage`. A message appearing or going changes the
  frame's extent (`frameSize`) and is laid out like any other growth or shrink;
  it never moves the frame. `NODE_MESSAGE_GAP` and `NODE_MESSAGE_HEIGHT` repeat
  what `GraphNodeMessage.vue` and `.afterNode` draw.
- **A failed-calls chip** (`FrameFailedChip.vue`, `1 failed`, `2 failed`) sits
  left of the stepper when the accepted sample has `failedCalls > 0`. Display
  only.
- **What the engine reports for a parameter** (seen with a real engine): an
  expression update for the parameter's id, with its type for the sampled call
  (`item: Float`, then `Integer`), never a value; expression updates carry no
  values for any expression. So an input chip cannot show a value without the
  engine sending a display text for it, or a visualization attached to the id.
- **The mock engine is strict about selections**: `setCallSamples` before the
  context exists is refused (`mockCallSampleRefused`; a set sent before the
  first push is kept, and answered once the stack is pushed), as is an invalid
  set (code 2008), as a real engine may. The sync task creates the context,
  pushes the stack, then selects calls, and does so again for a context made
  anew (`clearMockExecutionContexts`). It answers each set with one
  `callSamples` message: the status comes from `setMockCallSampleTotal` or
  `setMockCallSampleStatus`, the body's values from `mockFrameBodyValues`
  (`expressionUpdates.ts`). The initialization reply lists `callSamples` unless
  `setMockCallSamplesFeatureMissing` was set before the page loaded.
  `setMockOpenFrames` opens frames at load (the mock reads no metadata from the
  file).

## Arguments in rows

A node, and any call written directly as an argument in it, can show its
arguments one to a line ("Arguments in rows": the arrow after the call, the
node's menu, `Mod+Alt+E`), and a list its items. The design is
`docs/superpowers/specs/2026-12-30-argument-rows-and-list-editing-design.md`.

- **State.** The node's `argumentRows` metadata, and the `ArgumentRows` widget
  metadata on a nested call; both are saved in the file. `inRows`
  (`$/providers/openedProjects/graph/argumentRows.ts`) is the one rule for what
  is drawn in rows: only inside a call that is in rows itself, never while a
  function frame hangs from the node (the saved state stays). Ask
  `graph.isInRows(nodeId)`, not the metadata; for the size and the place of a
  node ask `graph.drawsInRows(nodeId)`, since an open node keeps its state while
  something that is no call is written in it. Change it with `setArgumentRows`,
  `toggleArgumentRows` or `setCallRows`, which make room in the same undo step.
  `displayMode` ("Expand Component") is something else.
- **Rows.** `WidgetFunction` lays a call out as a grid; the call on one line and
  in rows is the same elements (`display: contents` wrappers), so that toggling
  keeps the widgets of the values and what is being typed in them. The arrow is
  drawn anew, and an argument that shows only on a selected node comes with the
  rows. The styles are in `base.css`, scoped to stop at the row's name.
  `providers/argumentRow.ts` tells the widgets inside which row they are on, and
  measures every row of a node with one observer (`useRowsLayout`): `entryY` is
  the middle of the row's first line, in scene px from the node's top. A
  drop-down opens under the row's value (`useRowAnchor`).
- **Edges.** An edge into a row comes down beside the node and in from the left
  (`GraphEdge/rowLayout.ts`), to the row and not to the port. `assignLanes`
  gives the highest connected row the lane nearest the node, four at most; the
  rows after that share the last. The inner arrows (`RowInputArrows.vue`) are
  what a pointer finds there. An edge dragged onto a row previews in its lane,
  but only connected rows make room for lanes: the drop target must not move. In
  a frame the lanes widen the line's place (`frameLayout.ts`, `laneWidth`,
  `makeRoomForLanes`): the lines beside it are drawn further right too, and the
  saved places stay.
- **Size.** An open node ignores its saved height. `graph.nodeBareSizes` has the
  measured size and `graph.nodeMeasuredInRows` how the node was drawn then: a
  size is only that of the rows once the two agree.
- **Making room** is as for anything open (see "Nodes make room"): the rows are
  the node's open size, and its first line, as wide as the node was on one line,
  its bare size (`useRowSizes` in `graph.ts`). `changingRows` is the edit. Rows
  that come back by an undo have their last size until they are measured. A node
  in a frame changes the size of its frame instead.
- **Lists** (`WidgetVector`). A list is in rows by the same rule (`inRows`,
  `holderOf`), but one of two items or more is open without a saved choice, and
  an empty one never is. A list that is the whole node opens with the node's own
  state. On one line it draws `ITEMS_ON_ONE_LINE` items, in rows
  `MAX_ITEM_ROWS`, and then `HiddenItems.vue` (`… +9`), a button that opens
  `ListPopup.vue` at the first of the others; nothing is created for those. Ask
  `itemsDrawn` how many of a list are drawn: **never all but one**. Where a list
  has no place for rows, its arrow opens the pop-up too, which has the same
  `ListRows.vue`. What is added, pasted or dropped where it is not drawn opens
  the pop-up at it (`showAdded`).
- **A node made wider.** The right edge of a node can be dragged where that
  shows more (`lineRoom.canShowMore`: a list on its line that is cut, or a long
  text, which is cut in a collapsed component only), and where it was before.
  The width is saved as `position.w`, beside the height and under the same rules
  (`setNodeWidth`, one undo step for a drag, kept in copies); dragged to the
  width of its line or less, it is removed. A node is as wide as it needs where
  that is more, and an open visualization may make it wider. In rows, and with a
  function frame open, the width does not apply, and stays saved. An older
  version of the IDE opens the file, and drops the width when it saves it.
  - `providers/lineRoom.ts` decides how many items each list draws: it adds and
    takes away items and measures the node, all before the browser paints. The
    first list on the line gets the room first. What only selecting the node
    adds to its line takes no item away.
  - It also decides how much of each long text shows (`addText`, used by
    `WidgetText`). A text before the lists gets the room first; one after a
    list, or in an item of one, gets what the lists leave. A text knows its full
    width, so nothing is tried out: what the texts are drawn wider is taken off
    what is measured.
  - On such a node the handle and the remove button of an item are drawn over
    the separators beside it, while the pointer or the focus is on it
    (`DraggableList`'s `handlesOver`): they would take a third of the width.
  - For the layout the added width is open on the node, and its line (`bare`) is
    what it would be without (`graph.nodeFittedWidths`), or what is beside it
    would be pushed down instead of right.
- **Edges into items that are not drawn** end at the count: ask
  `graph.getDrawnPort(port)` (`hiddenItems.ts`) for where an edge is drawn, and
  keep the port itself for what it connects. What is drawn in a pop-up
  (`injectListPopup`) is no port and has no `data-port`: the same expression can
  be drawn in the node too.
- **A closed nested call saves `{ open: false }`**, it does not remove the key:
  `Y.UndoManager` may not bring a removed key back once another write to it was
  undone and dropped.

## Visualizations

Each visualization in `components/visualizations/` is compiled as a **custom
element** (see `customElement` matcher in `app/gui/vite.config.ts`). That means
they run in the Shadow DOM and must not rely on global Tailwind classes bleeding
in. Tags start with `enso-`. The JSON visualization is a lazy tree whose pages
Enso sends on demand (`components/visualizations/JSONVisualization/CLAUDE.md`).

A visualization's toolbar items that do not fit its row go into a menu
(`GraphEditor/GraphVisualization/ToolbarOverflowMenu.vue`), which draws each
kind of `ToolbarItem` itself: a new kind needs its row there too.

## Reactivity rules

Follow Vue 3 conventions: prefer `ref` over `reactive` for primitives, and use
`shallowRef` when storing large external objects (Yjs docs, CodeMirror
`EditorState`) that have their own reactivity or where deep proxying would be
wasteful.

**Never watch the AST, or anything derived from it, with `flush: 'sync'`.** The
module's AST is reactive through its Yjs maps (`util/ast/reactive.ts`), so a
synchronous watcher (or a sync `cachedGetter`) runs _inside_ Yjs's integration
of an update, field by field, and sees the tree half-updated. A throw from it —
a computed it reads is not caught by Vue there — escapes into Yjs and stops the
integration: the rest of the update is lost and the module keeps nodes pointing
at children that are not there (real-engine run 4, R1: a synchronous watcher of
a node's message, which reads the graph database, hence the AST; the hazard is
pinned in `reactive.test.ts`). Sample DOM sizes synchronously if you must (the
scale at resize time), but read the graph in an ordinary watcher
(`GraphNode/messageWidth.ts`). The same goes for `immediate` watchers in a
component's `setup`: whatever their sources read must be declared above them, or
a node that mounts in an unusual state (a message shown on hover) reads a
`const` before initialisation.
