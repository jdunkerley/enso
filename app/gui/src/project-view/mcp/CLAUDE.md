# project-view/mcp/

The window side of the MCP project tools: those that read the open project,
those that edit it, and the two that navigate the editor. External agent apps
call the IDE's MCP server in Electron main; main forwards a project tool call to
the window over IPC, `$/mcp/toolDispatcher.ts` (mounted by `App.vue`) routes it
to the handler registered for the tool, and replies.

**A tool needs both halves.** Its name, description and argument schema are in
`app/electron-client/src/mcp/projectTools.ts`; its handler is here. Add or
rename one on both sides, and keep the description in step with what the handler
returns (`app/electron-client/src/mcp/guides/overview.md` describes the tools
too).

**File map.** Three layers, one module per tool group in each:

- `useProjectMcpTools.ts` is the assembler: it builds the edit session and the
  `ProjectToolContext` (`projectToolContext.ts`, which also has `McpEditorDeps`,
  what only the editor has, and the helpers several groups share: `graphDeps`,
  `invalidArgument`, `isStringArray`, `isLive`, `sizeOf`, `nextFrame`), merges
  the groups' handlers and registers them. A new tool's handler goes in its
  group's module, not here.
- `<group>Handlers.ts` narrow the arguments, build the group's deps from the
  context at call time and call the tool: `readHandlers.ts` (`get_graph`,
  `get_node`, `search_components`, `get_component_docs`, `evaluate_expression`,
  `get_problems`), `editHandlers.ts` (`add_nodes`, `edit_node`, `remove_nodes`,
  `set_node_comment`, `set_visualization`; its `editDeps` is also what the
  visualization handlers show a visualization through), `structureHandlers.ts`
  (`collapse_nodes`, `add_function`), `layoutHandlers.ts` (`move_nodes`,
  `arrange_nodes`), `viewHandlers.ts` (`select_nodes`, `open_method`,
  `prepare_graph_image`), `historyHandlers.ts` (`undo`, `redo`, `save_version`,
  `refresh`), `documentationHandlers.ts` (`get_documentation`,
  `set_documentation`, `store_image`) and `visualizationHandlers.ts`
  (`list_visualizations`, `get_visualization_data`, `prepare_visualization`).
- `refusals.ts` wraps every registered handler (`markingRefusals`, in
  `useProjectMcpTools.ts`): a failure whose text is, or contains, one of the
  house rules' answers (Live mode, the Write rule, the undo floor, versions not
  kept) gets `refused: true`, which main's activity record shows as "Refused"
  instead of "Error"; the agent receives the same text. A new rule's answer goes
  in `RULE_REFUSALS`. The dispatcher marks `NO_PROJECT_ERROR` itself.
- `<group>Tools.ts` (`graphTools.ts`, `editTools.ts`, …) are the pure functions
  over deps that the handlers call, tested without Vue.

- **The project on screen answers.** Every open project's `GraphEditor.vue`
  stays mounted (the tabs in `MiddlePanel.vue` are under `<KeepAlive>`), so each
  registers its own handlers, with its project's id (which the app tools'
  `open_project` waits on). `useProjectMcpTools.ts` registers them on setup,
  puts them first on `onActivated`, and removes them on `onDeactivated` and on
  scope dispose. The dispatcher answers with the most recently registered or
  activated set, falling back to the next most recent when one is removed. While
  the dashboard (or any page that is not a project) is showing, no set is
  registered and the dispatcher answers `NO_PROJECT_ERROR`: a hidden project
  never answers. It narrows the arguments, which arrive as `unknown` (main has
  validated them already), and builds the dependencies from the current
  project's stores **at call time**: a handler never keeps a store or a snapshot
  of the graph between calls.
- `graphTools.ts` (`get_graph`, `get_node`) and `evaluate.ts`
  (`evaluate_expression`) are pure functions over `GraphToolDeps`, which is what
  makes them testable with `GraphDb.Mock()`. Results are JSON text
  (`JSON.stringify(value, null, 1)`).
- `get_graph { layout: true }` adds each node's `position` (`node.position`,
  rounded; absent when not finite, i.e. never placed) and `area`
  (`graph.visibleArea`, the room it takes with its visualization; absent for a
  node not drawn yet), and `view` `{ x, y, width, height, scale }`: the
  navigator's `viewport` and the zoom it is drawn at now
  (`McpEditorDeps.viewportScale`, the navigator's animated `scale`, not
  `targetScale`, so the two belong to the same moment during a zoom).
- Value previews are `<name>.to_display_text` (5 s) for each node with a value
  in `get_graph`, at most `GRAPH_PREVIEW_CHARS` (2,000) characters each, and
  `<name>.to_text` (10 s) in `get_node`, at most `NODE_PREVIEW_CHARS` (20,000).
  A longer text is cut and ends with `…`; a failed preview is left out. Previews
  do not interrupt the execution context on timeout; `evaluate_expression` does
  (25 s budget). Its error text is made by `evaluationErrors.ts`
  (`formatLsError`, `translateEngineError`).
- **Nothing else limits the evaluations**: `queuedExecuteExpressionRaw` starts
  each one at once, and main does not cap a tool's result. So `get_graph` runs
  at most `GRAPH_PREVIEW_CONCURRENCY` (8) previews at a time and starts none
  after `GRAPH_PREVIEW_DEADLINE_MS` (15 s from the first); the value nodes it
  did not start are counted in the result's `previews_skipped` (present only
  when non-zero). It also starts none once the previews collected reach
  `GRAPH_PREVIEW_TOTAL_CHARS` (40,000 characters); those nodes count in
  `previews_skipped` too. The clock is `GraphToolDeps.now`, injected in tests.
- `get_graph` caps its other texts as well: the method's `source` at
  `GRAPH_SOURCE_CHARS` (50,000), and each node's `code`, `comment` and panic
  `message` at `GRAPH_NODE_TEXT_CHARS` (2,000). `get_node` gives one node in
  full (its preview and error at 20,000). A preview evaluation that rejects or
  throws leaves its node without a preview; the tool still answers.
- Every text that comes from an evaluation is bounded, through the one
  `truncate` helper in `graphTools.ts`: `get_node`'s `error` to 20,000
  characters; `evaluate_expression`'s result to `EVALUATE_RESULT_CHARS` (20,000)
  followed by a line `… [truncated: <N> characters in total. …]`, and its error
  text to `EVALUATE_ERROR_CHARS` (2,000) with `…`.
- `evaluate_expression` is refused while the project is in Live mode
  (`LIVE_MODE_ERROR`), before anything is evaluated: an evaluation runs in the
  execution context's environment, and in Live an expression's writes are real.
  `readHandlers.ts` reads the mode (and the context's environment) at call time.
  The `get_graph` and `get_node` previews still run in Live: they are fixed
  expressions (`to_display_text`, `to_text`, `catch_primitive`).
- Expressions on a node run at the node's statement (`outerAst.externalId`),
  where its own binding is in scope; without a node, in the method body. A node
  id is the right-hand side's id, where the node's own name is still
  uninitialized (wiki: Infrastructure-Ydoc, "Scope semantics of
  `nodeExternalId`").
- `catalogueTools.ts` (`search_components`, `get_component_docs`) searches the
  suggestion database as the Component Browser does (`Filtering`,
  `makeComponentLists`, the module's imported libraries): methods only; without
  `self_type` the static ones, with it the methods of that type (its `SelfArg`
  built as `ComponentBrowser/input.ts` builds it for a source node). Names are
  printed with the project's `Main` module elided (`ProjectPath.normalized`, not
  `printProjectPath`, whose pattern also cuts a `Main_…` module's name); a name
  or `self_type` is looked up as given, then in the project's `Main` module, so
  both the printed and the full form resolve. Until the database has loaded,
  both answer an error. Summaries are cut at 500 characters, documentation at
  20,000.
- No tool here changes the execution environment, settings or secrets, runs
  Write, or deletes a project or file. The edits reach the project's file as the
  user's do: within a few seconds while the project is open (4–7 s in the
  packaged spec).

## Write stays the user's (`writeGuard.ts`)

The GUI's per-node Write is a code prefix (`util/ast/node.ts`:
`Standard.Base.Runtime.with_enabled_context Standard.Base.Runtime.Context.Output <| …`),
so code an agent supplies could switch the output context on by itself. One
check, `writeRefusal`, refuses such code everywhere an agent's code enters: a
node statement (`parseNodeStatement`, `add_nodes`), a node expression
(`parseNodeExpression`, `edit_node`), a function definition
(`parseFunctionDefinition`, `add_function`), an import line (`parseImportLines`,
`add_nodes`) and an evaluated expression (`evaluate_expression`, parsed with
`Ast.parseBlock`).

**`write_operation`.** A component that writes takes it, and `False` lets it
write while writing is disabled, so it is refused too
(`WRITE_OPERATION_REFUSED_ERROR`): the named argument unless it is `True`, and a
positional argument that stands where `write_operation` does and may be a
Boolean. `writeOperationPositions.json` says where that is, by function name;
`tools/ci/check-write-operation.mjs --write` regenerates it from the library.
Like the rest it is not a boundary: a method taken as a value
(`d = file.delete`) and applied later is not seen.

**What it is.** A list of names matched over the AST. It walks the whole tree
(`Ast.visitRecursive`, as `hasSyntaxError` does) and refuses:

- an `Ident` token in `OUTPUT_ENABLING_IDENTIFIERS` (`WRITE_REFUSED_ERROR`):
  `with_enabled_context` (the module function in
  `distribution/lib/Standard/Base/0.0.0-dev/src/Runtime.enso`, which the Write
  prefix calls), `with_enabled` (the method `Context.with_enabled`) and
  `with_write_operation` (what a component's `write_operation` runs through).
  All call `Context_Helpers.with_context` in a `private` module. The disabling
  functions are allowed;
- an `Ident` token in `REFLECTION_IDENTIFIERS` (`REFLECTION_REFUSED_ERROR`):
  `meta`. `Meta.meta` of an unresolved symbol (`.x`) gives a `Meta.Unresolved`,
  whose `rename` makes a method symbol from any Text (`src/Meta.enso`); the
  `Symbol` constructor is private, so `Meta.meta` is the only way to get one.
  `rename` is not refused (`Column.rename` shares the name), nor is the rest of
  `Meta` (`Meta.type_of`, `Meta.is_a`, …), which only inspects values;
- an `Ident` token in `EVAL_IDENTIFIERS` (`EVAL_REFUSED_ERROR`): `eval`.
  `Debug.eval expression:Text` (`src/Runtime/Debug.enso:45`, a builtin) compiles
  and runs Text as Enso code in the caller's frame, so the enabling names can
  sit inside a Text. It is the only public function in `Standard.Base` that
  does; `Debug.breakpoint` (`:22`) opens the engine's REPL on the user's
  terminal and is allowed;
- an `Ident` token in `NAME_LOOKUP_IDENTIFIERS` (`NAME_LOOKUP_REFUSED_ERROR`):
  `get_member` and `invoke`. `Polyglot.get_member object name:Text` and
  `Polyglot.invoke target name:Text args` (`src/Polyglot.enso:68`, `:114`) look
  a member up by Text through interop, and Enso atoms and types answer with
  their methods (`readMember` / `invokeMember` in `engine/runtime`'s `Atom.java`
  and `Type.java`). `get_member` gives the method with `self` applied, and
  calling it keeps the action lazy; `invoke` evaluates its arguments first, so
  it did not write in the probe, but it is the same lookup. The rest of
  `Polyglot` stays allowed;
- an `@Builtin_Method` annotation (`BUILTIN_REFUSED_ERROR`): the parser's
  `AnnotatedBuiltin` reaches the GUI's AST as a `Generic` node whose children
  are an `AnnotationOperator` token and the `Ident` token `Builtin_Method`; the
  check matches that pair, so a Text mentioning it passes, as does `@Tail_Call`.

It matches plain and qualified names, a method after a dot, an argument, a
lambda, an operator section, a text interpolation, and an import (also under an
alias). Text and comments are not identifiers.

**What it is not.** It refuses the routes that are known: the two enabling
functions, binding a runtime builtin, reflection with `Meta.meta`, evaluating
text with `Debug.eval`, and looking a method up by a name in text with
`Polyglot.get_member` / `invoke`. Three of those were found only by review after
the first version, and a fourth while fixing the third; each really wrote a file
in the packaged app, and `Debug.eval` took one public call. It is **not a
security boundary**:

- it is a list, so other routes may exist;
- Java and other polyglot code are not covered at all. The engine's context
  allows all access (`ContextFactory.java`, `allowAllAccess(true)`), so a
  `foreign python` or `foreign js` function, or `Java.lookup_class`, can write a
  file directly without the output context;
- the user's own Write-enabled functions and nodes can be driven by an agent's
  edits: a node that calls a function of the project which enables output, or an
  edit upstream of a node the user switched Write on for (it re-runs with the
  change; `remove_nodes` also rewrites such a node's use of a removed one);
- a real guarantee needs engine-side enforcement (an execution-level lock on the
  output context), which is not built.

**History of the list.** It began with the two enabling names. The final review
of the edit tools found two routes past them, both of which wrote their file in
the packaged app: a method name built by reflection
(`(Meta.meta .x).rename ("with_" + "enabled") . value Context.Output …`) and a
function bound to the runtime's builtin
(`go c e ~a = @Builtin_Method "Runtime.with_context_builtin"`, then
`Main.go Context.Output True …`). A re-review found a third, text evaluated as
code
(`Standard.Base.Runtime.Debug.eval ("Standard.Base.Runtime.with_" + "enabled_context Standard.Base.Runtime.Context.Output <| 'x'.write p")`),
and its fix a fourth,
`(Polyglot.get_member Context.Output ("with_" + "enabled")) ("x".write p)`; both
wrote their file through `evaluate_expression` and `add_nodes`. All four are now
refused. A new route found later is added the same way, with a test in
`__tests__/writeGuard.test.ts`.

**A node the user turned Write on for** (`prefixes.enableRecording`,
`writeOnNodeError`):

- `edit_node` refuses it, at validation and again at its turn: `setNodeContent`
  replaces only the `innerExpr` inside the user's prefix, so the agent's
  expression would run with output;
- `collapse_nodes` refuses it, at validation and again at its turn: collapsing
  moves the whole statement, prefix included, into the new function, and the
  call node left in the method shows no Write and runs it again at once;
- `remove_nodes` deletes the whole statement, prefix and all;
- `set_node_comment` changes only the statement's documentation and
  `set_visualization` only the node's metadata; the prefix stays as it was.

The user's switch is never changed by a tool.

**The Write prefix** (#855). `prefixes.enableRecording` is
`Standard.Base.Runtime.with_enabled_context Standard.Base.Runtime.Context.Output <| __`,
the two-argument form the engine's `with_enabled_context context ~action`
accepts. It used to carry a third argument (the mode name, `"design"`), which
failed with "Method `<|` of type Text could not be found". A project saved with
that old form still opens: `util/ast/node.ts` has a second pattern,
`enableRecordingLegacy`, folded into the node's `prefixes.enableRecording`, so
the node shows Write on, the guards above still apply, and toggling Write in
`GraphNode.vue` replaces it with the current form (on) or removes it (off). The
UI's one-off Write button is separate:
`nodeExecution.recomputeOnce(id, 'Live')`. Other code that enables output
(`Context.Output.with_enabled <| …`) is not a prefix; the history rule and
`refresh` check for it in the whole module.

## Edit, structure and view tools

- `editTools.ts` (`add_nodes`, `edit_node`, `remove_nodes`, `set_node_comment`,
  `set_visualization`), `structureTools.ts` (`collapse_nodes`, `add_function`),
  `layoutTools.ts` (`move_nodes`, `arrange_nodes`) and `viewTools.ts`
  (`select_nodes`, `open_method`, and the handler `prepare_graph_image`) are
  pure functions over their deps, like the read tools. Each validates its
  arguments before anything changes; the edits then run through the editor's one
  `EditSession`.
- **Edits never move the view or the selection.** Only `select_nodes` and
  `open_method` change the selection; they, `prepare_visualization` and
  `prepare_graph_image` move the view (see below). `select_nodes` and
  `open_method` work in Live. `select_nodes` sets the selection and then calls
  `panToSelected`, as the editor does after creating a node; `[]` clears it.
  `open_method` enters with `stackNavigator.enterNode` when
  `graph.nodeCanBeEntered`, or leaves with `exitNode` (the editor's watcher
  clears the selection), releases an open edit step (the user's context
  changed), waits for the next graph update (at most `OPEN_METHOD_WAIT_MS`, 5 s)
  and answers `{ method }`. `get_graph` lists the selected ids in `selection`.
- **`add_nodes` creates its nodes itself** (`nodeCreation.ts`,
  `createMcpNodes`), not through `useNodeCreation`, which renames a given
  binding (`c` becomes `c1`), reports ids only after `graph.doAfterUpdate`, and
  selects and pans. `createMcpNodes` places every node first (`placeNewNodes`:
  the first below `after_node`, else below the method's last node in code order,
  each next below the one before, all through `usePlacement().place`, so they
  overlap neither each other nor the nodes on screen; with no node at all, the
  middle of the view). Then, in **one `module.edit`**, it adds the missing
  import lines (`addImportLines`), builds each `Ast.Assignment.new` (a binding
  as given; a bare expression named as the Component Browser names one, with
  `inferPrefixFromAst` and `generateLocallyUniqueIdent`), sets each position in
  its metadata, runs `addDetectedImports` per node and inserts them with
  `insertNodeStatements`. An Err anywhere commits nothing. The new rects go into
  `graph.nodeRects` after the commit, as `useNodeCreation` does, so that the
  next placement avoids them before they render.
- Where the other edits go: `edit_node` → `graph.setNodeContent` (which returns
  the edit's `Result`); `remove_nodes` → `graph.deleteNodes` (the nodes using a
  removed one are disconnected, as when the user deletes); `set_node_comment` →
  the statement's `mutableDocumentationText()` in one `module.edit`;
  `set_visualization` → `graph.setNodeVisualization` with one
  `VisualizationUpdate` `{ visible, identifier?, width?, height? }` (one layout
  setter call; a key left out is not in the object, since the setter merges with
  `Object.assign`), its answer's `size` read after the edit; `collapse_nodes` →
  the editor's collapse with the same `CollapseDeps` as "Group components",
  without its rename; `add_function` → one `module.edit` of the top-level block.
- `GraphNodeComment.vue` reads the comment through `useYText`, so a comment
  written to the `Y.Text` from elsewhere (this tool, an undo) shows on a node
  that had none. Before, only a node already showing one updated.

## Looking at a visualization (`visualizationTools.ts`)

The MCP tool `list_visualizations` names the visualizations a node offers; its
handler is `listVisualizations` here. The MCP tool `get_visualization`
(`visualizationTool.ts` in `app/electron-client/src/mcp/`; its `CLAUDE.md`,
"Looking at a visualization") is served by two window handlers that are **not
MCP tools** (they are in no tool list, and an agent cannot call them):
`get_visualization_data` for `format: 'data'` and `prepare_visualization` for
`format: 'image'`. **Only Electron main produces images**:
`prepare_visualization` readies the visualization and answers where it is; main
captures that rectangle with `webContents.capturePage`.

- **The registry** (`visualizationRegistry.ts`): the mounted visualizations by
  project id, then node id. `GraphVisualization.vue` writes itself in while it
  shows a node's visualization (not a Ctrl-hover preview, nor the Component
  Browser's) and removes itself when that ends; an entry only reads its
  component's state when asked (`panel`, `status`, `name`, `data`,
  `fullscreen`), so nothing is a snapshot. A replaced component removes only its
  own entry.
- **`list_visualizations`** (an MCP tool, unlike the two handlers) answers
  `{ node_id, shown, visualization, available, size }`: whether the node's
  visualization is switched on, the name of the one mounted (null when none is),
  and `available`, the names the node's type offers in the toolbar dropdown's
  order. `available` comes from `McpEditorDeps.visualizationsFor`, which
  `GraphEditor.vue` supplies from the store it provides
  (`provideVisualizationStore`) and the node's type info
  (`db.getExpressionInfo(node.innerExpr.externalId)?.typeInfo`, as
  `GraphNode.vue` reads it): the store's `byType`, the same source as
  `allVisualizations` in `GraphVisualization/visualizationData.ts`. It shows,
  moves and edits nothing, so it works in Live.
- **`size`** (`drawnVisualizationSize`), in every answer of the three:
  `{ width, height, default_width, default_height }`, the visualization as
  `GraphVisualization` draws it (`visualizationSize` of the stored size and
  `graph.nodeBareSizes`' width: the node's width or 200, and 150 high, by
  default; never below 200 wide or 32 high), rounded, and whether each is the
  default (stored as null or absent). A hidden node's is what it would be.
  `set_visualization`'s `width` and `height` (`VISUALIZATION_SIZE_MIN` 100 to
  `VISUALIZATION_SIZE_MAX` 2,000, or null) are checked before the session runs.
- **Both handlers** find the node in the method on screen. A `visualization`
  name the node does not offer is refused before anything changes ("The node has
  no visualization `X`. Available: …"). When the visualization is hidden, or a
  name other than the one on screen is given, they show it as
  `set_visualization` does: through the edit session, so refused in Live mode
  and part of the caller's undo step (`shown: true` when it was hidden).
  `changed` means this call changed the node's stored visualization choice: the
  name is compared with the one mounted, or, when none is (a hidden node), with
  the node's stored identifier (`storedName`, `vis.identifier.name`); no stored
  identifier and a name given counts as changed. A node the user is editing
  (`graph.editedNodeInfo`, whose panel is unmounted) is answered at once with
  `EDITED_NODE_ERROR`, before any edit. An error that comes after the call
  showed or switched it (failed view, still loading, not on screen, data not
  JSON) ends with a sentence saying so (`afterEdit`). If the node's type no
  longer offers the name when the edit runs, `show` refuses rather than showing
  it unswitched. Visible and identifier go in **one** `setNodeVisualization`
  call, as choosing it in the toolbar writes the node's metadata, and it stays
  switched. `visualizationHandlers.ts` turns the name into an identifier: of two
  visualizations of the same name from different modules, the first in the
  dropdown's order. They then wait for the entry to stop loading **and**, when a
  name was given, to have that name (the old view can stay mounted and `ready`
  for a few frames after a switch), at most `VISUALIZATION_WAIT_MS` (15 s, and
  no later than 2 s before the call's `deadline`), else answer "The
  visualization is still loading …". A view showing an error answers "The
  visualization failed: …". Every result carries `changed` and `available`.
- `get_visualization_data` answers the data the view was given, text that is
  JSON as its value, at most `VISUALIZATION_DATA_CHARS` (20,000) characters,
  then `truncated: true` and the start of the text.
- `prepare_visualization` moves the view (`moved: true`, without animation) when
  the panel is not wholly in the graph viewport or the zoom is below 100%, waits
  for the view to stop moving, then for the panel to be **quiet**
  (`panelQuiet.ts`: a `MutationObserver` on the panel and on the open shadow
  roots inside it, the visualization host's included, since an observer does not
  cross a shadow boundary, and those of nodes added while it waits; resolved
  after `PANEL_QUIET_MS` (250 ms) without a mutation, at most
  `PANEL_QUIET_CAP_MS` (3 s) or the time left before the call's deadline, at
  once when the panel is not in the DOM), then for two frames with the view
  still, and answers the panel's rectangle in CSS pixels, cut to the graph
  viewport (a full-screen visualization is not cut). A docked panel drawn over
  the graph viewport is not detected. With `prepare_graph_image` it is one of
  the handlers besides `select_nodes` and `open_method` that move the view; in
  Live it works only for the visualization already on screen.
- Main captures until two captures in a row are the same (150 ms apart, at
  most 10) and caps the picture at 1,200 pixels on its longer side. Status
  `ready` plus two frames alone gave stale pictures with the GPU off: see
  "Looking at a visualization" in `app/electron-client/src/mcp/CLAUDE.md`.

## Layout and the graph picture (`layoutTools.ts`, `viewTools.ts`)

A position is module metadata, so `move_nodes` and `arrange_nodes` are edits
like the others: through the edit session (refused in Live, part of the caller's
undo step, `checkAtTurn` first), and each makes **one** `graph.setNodePositions`
call with every node in it (its doc comment in
`providers/openedProjects/graph/graph.ts` says why: the node database the layout
reads is updated only when the transaction commits).

- **`move_nodes { moves }`** refuses before any edit 0 or more than
  `MOVE_NODES_MAX` (200) moves, a coordinate that is not finite or beyond
  `MOVE_COORDINATE_LIMIT` (±1,000,000), an unknown node or the same node twice.
  It calls `setNodePositions` even when every node is already there, because
  that also releases the nodes they were pushing, and answers
  `{ moved: [{ id, position }], settled: true }`, the positions read back.
- **`arrange_nodes { action, node_ids? }`** runs the user's own commands, not
  the menu's wrapped actions (which check the panel's focus and read the
  selection): `tidy` → `McpEditorDeps.tidy` (`useGraphTidy(graph).tidy`, a lazy
  closure in `GraphEditor.vue` because `graphTidy` is defined later in setup),
  with `node_ids` when two or more, else the whole graph; the Align and Spacing
  actions → `createSelectionAlignmentHandlers(graph)` with the nodes of
  `node_ids` (at least two; `ARRANGE_NODES_MAX` 500). Neither the view nor the
  selection changes. `arranged` counts the nodes of the method whose position
  differs, compared **inside the edit**, after its commit (the node database
  follows the module synchronously), so a move someone else makes while the
  session waits is not counted. A node pushed aside that returns counts too.
- **A call that changes nothing answers at once.** Each closure runs its change
  in `LayoutToolDeps.moduleChanged` (`moduleChangedBy` in `projectEvents.ts`:
  did a transaction on the module's document change or delete anything) and
  returns `unchanged`, which it passes the session as
  `EditRunOptions.unchanged`. True: the session answers `settled: true` without
  waiting for a graph update, which would never come (before, such a call waited
  out `GRAPH_UPDATE_WAIT_MS`: 2,027 ms measured). A position-only check would be
  wrong: `setNodePositions` also clears `displaced` and releases pushed nodes
  when the moved node stays. `set_documentation` passes `unchanged` too. For
  these the version save and the step's hold still happen first (the edit is
  what finds out): an empty step records nothing.
- **A call known to change nothing before it runs saves no version either**
  (#856). `EditRunOptions.noop` is asked at a stepped run's turn, after the
  refusals (Live still refuses) and **before** the version save and the hold: Ok
  answers at once with `settled: true` (no edit, no version, no step), Err
  refuses, undefined runs the edit. `set_documentation` (the text equals the
  current) and `edit_node` (the code equals the node's) use it. `move_nodes` and
  `arrange_nodes` cannot (see above: only running the edit tells), so they still
  save a version.
- **`prepare_graph_image`** (the window half of main's `get_graph_image`; not an
  MCP tool) frames every node of the method, or the nodes of `node_ids` (1 to
  `GRAPH_IMAGE_NODES_MAX`, 500; `[]` is `NO_NODE_IDS_ERROR`, an unknown one
  refuses, a repeated one counts once). **The clear area**:
  `McpEditorDeps.clearViewRect` is the viewport less the overlays drawn over it
  (`clearArea`): the `TopBar` (absolute, at the top, inside the viewport), the
  `SceneScroller`'s scroll bar tracks (right and bottom edges; transparent until
  the scene is scrollable, but always laid out) and, while the dock is closed,
  `BottomPanel`'s buttons (`bottomDockButtons`, absolute at the bottom left of
  the editor, so over the viewport). Each takes its whole edge. **Framing**
  (`graphImageFrame`): the drawn areas' bounding rectangle (and the rectangle of
  each framed host's open function frame, `frameArea`: a frame may reach below
  the lowest node) with `GRAPH_IMAGE_MARGIN` (40) around it, at the largest zoom
  at which it fits the clear area, clamped to 0.1–1, and shifted by the offset
  between the clear area's centre and the viewport's, because
  `McpEditorDeps.frameScene` (`panAndZoomTo(rect, scale, scale, true)`) centres
  in the whole viewport. So no framed node sits under the top bar at any scale
  that fits. It then waits while the view moves and for two still frames (giving
  up 2 s before the call's deadline), and answers `{ rect, scale, nodes }`: the
  client rectangle of the nodes and their margin as now drawn (`viewport` and
  `viewRect` convert scene to client), cut to the clear area (at 10% a graph too
  large to fit is cut), for main to capture; the zoom; and the nodes framed (a
  node not drawn yet is skipped). An empty method is `EMPTY_METHOD_ERROR`; none
  drawn, "The nodes are not drawn yet". It edits nothing, so it works in Live,
  and leaves the view where it framed it.

## Documentation and images (`documentationTools.ts`, `imageTools.ts`)

The documentation is the Markdown the documentation panel shows for the method
on screen (`OpenedProjectDocumentationEditor.vue` reads
`FunctionDef.mutableDocumentationMarkdown()`): `main`'s, the workflow's, at the
top level, and a function of the project's after `open_method`.

- **`get_documentation`** (an MCP tool) answers `{ method, text, truncated }`,
  the text cut at `DOCUMENTATION_CHARS` (50,000). It changes nothing and works
  in Live; with no method on screen, `NO_METHOD_ERROR`.
- **`set_documentation`** (an MCP tool) replaces the **whole** text: in one
  `module.edit`, through the edit session (refused in Live, part of the caller's
  undo step, a version saved first, `checkAtTurn` before anything changes), it
  deletes the method's Markdown and inserts `text` (`""` leaves it empty). The
  current text is read again **at the edit's turn**, inside the run: an equal
  text makes no module edit and answers `unchanged: true`, and, being inside the
  session, is refused in Live like any other call. It answers
  `{ method, characters, settled: true }`: documentation changes nothing the
  engine computes, so it passes no affected ids. No find-and-replace: an agent
  reads the text and sends it all back.
- **`store_image`** is a window handler, **not an MCP tool**: main's `add_image`
  (`app/electron-client/src/mcp/imageTool.ts`, which reads and checks the file
  or captures the visualization) calls it with
  `{ data, name? | node_id?, project_id? }`, the bytes as base64. `project_id`
  comes with a picture: `prepare_visualization` adds the id of its project to
  its answer (`withProjectId`), and `store_image` refuses with
  `PROJECT_CHANGED_ERROR` when another project is on screen by then, so a
  picture of one project's node never lands in another's `images` folder. It is
  in no tool list and an agent cannot call it. It checks again what main checked
  (one file name of letters, digits, spaces, `.`, `_`, `-`, not a Windows device
  name, with an image extension; valid base64 of at most
  `STORED_IMAGE_MAX_BYTES`, 10 MB) and writes through the documentation editor's
  upload functions (`useProjectFiles`: `ensureDirExists` for the `images`
  folder, `pickUniqueName`, which compares names case-insensitively, so
  `Chart.png` gets `Chart_1.png` beside `chart.png`, and `writeFileBinary`), so
  nothing is ever overwritten. Without a name, a picture is named after the
  node's binding (`<name>.png`, `visualization.png` when it has none). Calls run
  one at a time (`serialized`), so two cannot pick the same free name, and none
  creates the folder or writes with less than `STORE_DEADLINE_MARGIN_MS` (5 s)
  left before the call's deadline, so a file never lands after main has answered
  that the call timed out. It answers `{ path, markdown, bytes }`: the URL the
  editor's upload writes (`/images/<name>`, each segment `encodeURI`d),
  `![<alt>](<path>)` with the editor's alternative text (the name without its
  extension, `[` and `]` as `_`), and the size. Storing a file is not a module
  edit: nothing joins the undo stack, and it works in Live.

## The edit session (`editSession.ts`)

One per mounted graph editor, built in `useProjectMcpTools`: `releaseStep()` on
`onDeactivated`, `dispose()` on scope dispose (a later edit answers
`PROJECT_CLOSED_ERROR`). It runs the edits one at a time and refuses them in
Live (`LIVE_EDIT_ERROR`, read at the call's turn and again after the version
save). Before a caller's first edit of a step it saves a version
(`Before changes by <caller>`; the edit is refused when that fails) and holds an
undo step, which the same caller's further edits join. Just before the edit is
applied it starts two watches, one for the node database's next update and one
for the engine's reports; after the edit it awaits the first, then the second
(see "When an edit has settled" below). A refused or failed edit cancels both.

**The unstepped path and the agents' own history.** `runUnstepped` is `run`
without an undo step or a saved version: the same queue, refusals (disposed, off
screen, Live, deadline; one shared `refusal`) and graph and settle waits, but it
releases the held step at its turn, holds none and leaves the own-history state
alone. `undo` and `redo` use it, and `refresh`. The session knows which undo
steps are the agents' from the module's undo depth (`undoManager.undoDepth` /
`redoDepth`, the `Y.UndoManager`'s stack lengths, via
`EditSessionDeps.historyDepth`): `ownFloor` is the undo depth below which steps
are not the agents' to undo, set to the depth at the start of the step
(`stepBase`, read after the hold) by the first changed (not `unchanged`) edit;
`ownRedoFloor` is the redo depth when the session's first `undo` since the last
edit ran. Both are cleared by any foreign edit, the user's Ctrl+Z included, and
`ownRedoFloor` by any changed edit of the session's. The listener also fires for
the `Y.UndoManager`'s own transactions, so the session's `undo` and `redo` run
with `inEdit` true and do not reset anything. The rule they keep is in "History"
below.

**A hidden editor never edits.** Removing the handlers on `onDeactivated` stops
new calls, but not the ones already in the session: one queued behind a running
edit (which can take 20 s), or one awaiting the version save. So the session
checks `isActive` (true from setup and each `onActivated` until `onDeactivated`)
at a run's turn and again after the version save, beside the `disposed` checks.
An inactive session answers `NOT_ON_SCREEN_ERROR` ("The project is no longer on
screen."), takes no hold and does not call `edit`. A run already past both
checks, which is editing or waiting to settle, finishes normally; deactivation
then releases its step.

**An edit is never applied after its caller was told it timed out.** Main's
timer for a call starts when it sends it (60 s for an edit); time in the queue
and the version save count against it. So each tool passes `run` the call's
`deadline` (from the dispatcher, `$/mcp/CLAUDE.md`), and the session refuses
with `TIMED_OUT_BEFORE_RUN_ERROR` ("The call timed out before it ran. Nothing
was changed; try again.") when less than `EDIT_MIN_REMAINING_MS` (25 s: the 2 s
graph wait, a full 20 s settle, a margin) is left at the run's turn or after the
version save. The save is raced against that budget (`raceDeadline`, through the
injected `setTimeout`): if it has not returned in time the run is refused (the
save may still finish; that is harmless). The settle wait is capped at the time
left minus `EDIT_ANSWER_MARGIN_MS` (3 s). The clock is `now` (`Date.now`). A run
without a deadline (tests) has no limit.

**An edit lands in the method it was validated against.** `after_node` and node
ids are resolved when the call arrives, but the edit runs at its turn, after
`open_method` or the user may have changed the method or removed a node. Every
edit and structure tool records the method on screen (`methodOnScreen`) when it
validates and calls `checkAtTurn` first thing inside its edit, before any
change: a different method refuses with `METHOD_CHANGED_ERROR` ("The method on
screen changed before this edit ran. Nothing was changed; call get_graph and try
again."), a node id no longer in the method with the unknown-id error (otherwise
`deleteNodes` skipped it silently and `remove_nodes` still listed it as
removed). `add_function` checks the method only.

Constants:

- `EDIT_STEP_IDLE_MS` (10 s): a step ends after that long without an edit by its
  caller, measured from the end of a run.
- `EDIT_SETTLE_MS` (20 s): how long an edit waits for the engine to report on
  the expressions it affects (less when the deadline is nearer);
  `settled: false` after it.
- `EDIT_MIN_REMAINING_MS` (25 s) and `EDIT_ANSWER_MARGIN_MS` (3 s): see the
  deadline above.
- `GRAPH_UPDATE_WAIT_MS` (2 s, `editSession.ts`): a safety net. In the packaged
  app every edit tool's change (comment and visualization included) updated the
  node database within a few milliseconds, so no tool skips the wait. When it
  fires, the result may describe the graph from before the edit (`add_nodes`
  then says some new nodes are missing).

Where each dependency comes from (`useProjectMcpTools.ts`, all read at call time
from `useCurrentProject()`):

- `holdUndoStep` → `module.undoManager.holdStep()`, with `undoStackBoundary()`
  before the hold and after the release. Holds overlap (`undoHold.ts`) and a
  drag's own hold keeps the capture open, so without the boundaries a node drag
  started while the agent's step is held joins that step (the drag test in
  `mcpEdit.spec.ts` fails without them).
- `onForeignEdit` → `onUserModuleTransaction` (`projectEvents.ts`): the module
  doc's `beforeTransaction` (`module.onBeforeEdit`), subscribed again when the
  module's doc is replaced. It fires before the change is applied, and so before
  the undo manager records it (in `afterTransaction`): releasing there puts the
  user's change in a step of its own. The session ignores what fires while its
  own `edit` runs. `transaction.local` cannot be used: a module store edit
  arrives through `Y.applyUpdate`, which is never local. The filter is the undo
  manager's own (`isUserTransaction`):
  - **Ends the step**: every transaction the undo manager records. That is the
    `local:userAction*` origins (typing in a node or widget, the Component
    Browser, deleting, pasting, connecting, the code, documentation and comment
    editors, a node drag (its drop: nothing is written before it), a
    visualization toggle or resize, Tidy up, Align), origin `null`, and undo and
    redo (origin the `Y.UndoManager`).
  - **Does not**: updates from the ydoc server (origin its provider: another
    client, the engine, a file changed on disk), the IDE's derived writes
    (`local:autoLayout`, `local:derivedMetadata` (the node appearance cache),
    `local:autoImport`), and anything that is not a module transaction:
    selecting, panning, opening the Component Browser. `deselectAll` calls
    `undoStackBoundary()`, which splits the undo stack but leaves the session
    holding; the agent's next changed edit then starts a new undo item, and the
    depth rule ("History" below) seals the step: a background click while an
    agent works costs the agents the `undo` of that step (the user's Ctrl+Z
    still has it).
  - The window between an async edit's `await` and its commit
    (`graph.deleteNodes` awaits the port updates) counts as the session's own;
    the depth rule catches what it can of a user's history change there.
  - When the module's doc is replaced (`module().ast` changes), the listener is
    called as well as re-subscribed: the new doc has a new undo stack, so the
    session releases its step and clears both floors.
- `historyDepth`, `undo`, `redo` → `undoManager.undoDepth` / `redoDepth`,
  `undoManager.undoAbove(floor)` / `redoAbove(floor)` (`module.ts`).
- `enablesOutput` → `writeRefusal` of `module.ast.root()` (`editorModuleRoot`),
  true also when it cannot be read; `refresh`'s `moduleRoot` is the same.
- `saveVersion` → `localVersioning.saveIfEnabled(projectStore.assetId, …)`.
- `layout` → `layoutReadiness(graph)` (`projectEvents.ts`), which reads
  `graph.isLayoutReady`: a method saved by an older version must be measured
  before its layout is edited. A tool that can change the layout passes
  `editsLayout: true` to `run`, which then waits, before the version save and
  the hold (it ends a step that is held already) and again after the save, for
  at most 10 s.
- `watchGraphUpdate` → `watchGraphUpdate(graph)` (`projectEvents.ts`): it queues
  a `graph.doAfterUpdate` callback when it is made, so an update that runs
  during the edit counts. **Why before the edit**: `graph.ts` runs the update
  (and then the queued callbacks) in a Vue effect, which a synchronous module
  change schedules for a microtask that runs before the code after
  `await edit()`. Queued only after the edit, the callback waited for the next
  update, which came about 0.8 s later or never, so `edit_node`,
  `set_node_comment`, `add_function` and `remove_nodes` each waited out the 2 s.
  `doAfterUpdate` cannot unqueue: a timed-out or cancelled watch's callback
  stays queued until the next update and does nothing then. (`open_method` still
  uses `afterGraphUpdate`: nothing it does is awaited before it queues.)
- `watchExecution` → `watchExecution(executionContext)` (`projectEvents.ts`).

## History, versions, problems and refresh (`historyTools.ts`, `versionTools.ts`, `problemTools.ts`, `refreshTool.ts`)

Pure functions over deps, wired in `historyHandlers.ts` (`get_problems` in
`readHandlers.ts`); unit tests beside the others.

- **`undo` / `redo`**: `session.undo` / `session.redo`, which answer
  `{ undone | redone: true, can_undo, can_redo }` with **no `settled`**: they do
  not wait for the engine (the session's graph wait still runs), so the values
  may still be computing. `undo` takes back the top step above `ownFloor`, made
  by any connected agent; a step is a caller's run of edits (a step split by
  `deselectAll`'s `undoStackBoundary()` is sealed by the depth rule below, so
  the tools' "one `undo` may take back only part of it" is now a caution, not a
  case known to happen). `redo` re-applies only steps above `ownRedoFloor`.
  - **The rule.** An agent must never cause a write of a node's output that the
    user did not click for. Code that enables output is what writes, so
    `EditSessionDeps.enablesOutput()` (true when `writeRefusal` of the module's
    root is not undefined, and when the root cannot be read; `editorModuleRoot`
    in `useProjectMcpTools.ts`) is read at every stepped run's turn, just before
    the edit, and again after it. A changed edit with either true **seals** the
    step (`sealPending`). The step is **not** released: the caller's later edits
    join it and save no further version, so a project whose main module
    legitimately has such code costs one version and one Ctrl+Z step per run of
    edits, not one per edit. While a sealed step is held, `can_undo` and
    `can_redo` are false; when it is released for any reason (`releaseStep`: the
    idle timer, a foreign edit, another caller, `runUnstepped`, so `undo` and
    `redo` themselves, deactivation, `dispose`), `ownFloor` becomes the undo
    depth read after the release and there is nothing to redo. A foreign edit
    releases first (applying the seal) and then clears the floors, so the
    foreign reset wins. `undo` and `redo` release the step before their checks,
    so they see the applied seal. They are refused while `enablesOutput()` is
    true (`UNDO_OUTPUT_ERROR`, `REDO_OUTPUT_ERROR`: ask the user to use Ctrl+Z
    or Ctrl+Y). One that leaves it true is put back at once in the same
    synchronous run, bounded to the one step it added, and sealed even if
    putting it back throws (`reverse`, `try … finally`). It is a last resort:
    the undo and the step put back are two transactions that reach the engine
    separately, so the engine may have seen the state between them. Its answers
    (`HISTORY_REVERSED_ERROR`, `HISTORY_NOT_REVERSED_ERROR`) therefore never say
    "Nothing was changed" and tell the agent to tell the user; the pre-checks
    and the depth rule must keep it unreachable. This is the only mechanism:
    there is no per-tool "seals" option.
  - **The depth rule.** While `inEdit` is true the foreign-edit listener ignores
    everything (the session's own transactions reach it too), so a user's
    history change during an async edit's `await` used to go unseen: a Ctrl+Y
    put the user's step back above the floor; a user edit followed by a
    background click (`undoStackBoundary()`) left a user item in the step and
    the agent's next change in an item above it; a Ctrl+Z took a step from under
    the floor. A held step is exactly one undo item (the session's edits merge
    into it: `holdUndoStep` lifts the capture timeout, and the agents' edits are
    one tracked origin), so after every changed stepped edit the session reads
    `historyDepth().undo` and seals when it is not `stepBase + 1`. Each of those
    three changes the depth, so each seals (the three cases in
    `__tests__/editSessionUndoManager.test.ts`, with a real `Y.UndoManager`,
    beside one checking that an ordinary step of several async agent edits is
    one item and is not sealed; `mcpHistory.spec.ts` checks it against the real
    module store). The rule errs towards sealing: a background click between two
    agent edits splits the step too, and seals it.
  - **The invariant.** Every step above `ownFloor` was made by session runs,
    from a module without code that enables output, by edits that cannot add any
    (`writeGuard` refuses it in everything an agent supplies). Undoing one can
    only put back code that was in such a module. Any transaction the undo
    manager records that the session did not make resets the floors.
  - **Untracked changes.** An update from the server (the file changed on disk,
    another client) and the derived writes (`local:autoLayout`, …) do not reset
    the floors and are not on the stack. One can make an agent's step change
    nothing, and `Y.UndoManager.undo()` (and `redo()`) then keeps popping into
    the step below (`popStackItem` in yjs's `UndoManager.js`), which may be the
    user's. So the session calls `undoManager.undoAbove(floor)` /
    `redoAbove(floor)` (`undoHold.ts`), which take the steps below the floor off
    the stack for the call and put them back; the module store reads its
    `canUndo` / `canRedo` status again afterwards, because the manager's events
    fired with the shorter stack and none fires when nothing changed. An undo
    that changed nothing answers `NOTHING_LEFT_TO_UNDO_ERROR` (the steps above
    the floor were dropped; nothing was changed), and redo
    `NOTHING_LEFT_TO_REDO_ERROR`. Such a change can also bring code that enables
    output into the module: the pre-check refuses then.
  - **Not covered (the residuals).**
    - A user edit that lands while an async edit is awaiting
      (`graph.deleteNodes` awaits the port updates), with no boundary after it
      in the same edit, merges into the session's item without changing the
      depth, so the depth rule cannot see it: it joins the agents' step. Undoing
      it can only put back code that was in the module before the edit, and a
      module that had code enabling output before or after the edit seals the
      step.
    - A user's Ctrl+Z during the `await` that takes back the held step's own
      item (from an earlier edit of the run) before the edit's change leaves the
      depth at `stepBase + 1` again. Harmless: the edit's change clears the redo
      stack, and the new item holds only that change.
    - A user's history change during the waits after the edit (graph update,
      settle) is an ordinary foreign edit (`inEdit` is false) and resets the
      floors; only the edit's own `await` window is covered by the depth rule.
    - The session's own check covers only the module in the editor
      (`Main.enso`). The handlers for `undo`, `redo` and `refresh` also check
      every other module of the project (every `.enso` under `src/`, subfolders
      included) before they queue, through `otherModules.ts`
      (`enablesOutputInOtherModules`: lists and reads the files, parses them,
      applies `writeRefusal`; a module that cannot be listed or read refuses
      too). **Library code is not checked**: libraries the project imports,
      library functions that enable output themselves, and `foreign` code. The
      files are read when the call arrives, so a user's edit to another module
      between the check and the run is not seen.
  - **Redo floor, why.** In every sequence found, the redo stack is empty at the
    session's first `undo`: the edit that set the floor was a tracked
    transaction, which clears the redo stack (`afterTransactionHandler`), and
    any tracked transaction after it is foreign and resets the floors. The bound
    costs nothing and keeps `redo` within its own steps if that ever changes; a
    no-op redo step does make one `redo()` pop on into the step below (checked
    in `__tests__/editSessionUndoManager.test.ts`).
  - Tests: `__tests__/editSession.test.ts` (a counter fake: the floors, the
    deferred seal, the refusals, the reversal) and
    `__tests__/editSessionUndoManager.test.ts` (a real `Y.UndoManager`: the
    review's two cases, where a plain `undo()` reaches the user's step and the
    session's does not, and the depth rule). The packaged spec
    (`app/electron-client/tests/mcp.spec.ts`, third test) runs it against code
    that really writes.
- **`save_version`**: `localVersioning` through the session's deps; never turns
  versioning on, no node changes, works in Live.
- **`get_problems`**: reads `db.getExpressionInfo` per node, the dataflow error
  texts (`graphDb.getDataflowErrorMessage`, waited for at most
  `PROBLEM_TEXT_WAIT_MS`) and `projectStore.diagnostics`. Checked against the
  packaged app's real diagnostics: a compile error's `location` lines are
  **0-based** (a diagnostic at `location.start.line` 10 is line 11 of
  `Main.enso`; the tool adds 1), its `path` is
  `{ rootId, segments: ['src', 'Main.enso'] }` (`isThisModule` takes exactly
  that path, not any last segment `Main.enso`), and it carries the
  `expressionId` of the node, so the line comes from that expression's span when
  the module still has it and from `location` otherwise. The same compile error
  also makes its node a `panic` (`Compile error: …`), so it is listed twice, as
  a node and as a diagnostic. A dataflow error's text
  (`bad = Error.throw "boom"`) arrives within the wait, without the ` (at …`
  part; the node using it has the same message, so only the first has
  `origin: true`.
- **`refresh`**: `runUnstepped` with `executionContext.recompute('all')` (no
  second argument: never `'Live'`, never per-expression configs, never
  `recomputeOnce`). Refused in Live, and at the run's turn when
  `writeRefusal(moduleRoot)` refuses: the code of the module in the editor
  (`Main.enso`), read live, so it is never behind the node database. A node with
  the GUI's Write prefix anywhere in it is refused by that alone (the prefix is
  a call of `Standard.Base.Runtime.with_enabled_context`, whose identifier the
  check matches), so there is no separate per-node check. The project's other
  modules are checked by the handler first (`otherModules.ts`, as for `undo`).
  Not checked: library code, library functions that enable output themselves,
  `foreign` code. **What `settled` waits for**: each **component** node of the
  method on screen (`node.type === 'component'`) must report `Pending` and then
  a value, as `changed` ids (the rule for an edited node, see "When an edit has
  settled"). Checked in the packaged app: `recompute('all')` does report
  `Pending` and then a value for every computed node, one whose value does not
  change included (`refresh` of an ordinary project answers `settled: true` in
  about 1 s). The first version also waited for the input and output nodes;
  inside a function with an argument that never settled (`settled: false` after
  the full 20 s), so they are left out (the engine sends nothing reliable for a
  function's argument or for the bare name its output returns). The rule is not
  "the first `executionComplete`": that arrives for every evaluation, see the
  two wrong designs below. A refresh changes no node, so it passes
  `awaitsGraphUpdate: false` and does not wait for a graph update that never
  comes (it cost the full 2 s).

## When an edit has settled

`settled: true` means the engine has reported results for the nodes the edit
changed, so the types and errors in the result are current. Each tool passes
`run` the expression ids its edit affects
(`affected: (value) => AffectedExpressions`, from the edit's value, since new
ids are known only when it returns), split by whether they existed before the
edit:

- `added`: `add_nodes`'s new nodes, `collapse_nodes`'s new call node;
- `changed`: `edit_node`'s node (none when the new text is the code the node
  already has: nothing changes and the engine reports nothing, so the call would
  otherwise wait the full 20 s), and `remove_nodes`' users of a removed node
  (from `db.nodeDependents`, the usages `deleteNodes` disconnects, read before
  the deletion; an output that only names a removed node goes with it, so it is
  not waited for);
- none for `add_function`, `set_node_comment`, `set_documentation`,
  `set_visualization`, `move_nodes` and `arrange_nodes`: they change nothing the
  engine computes, and settle at once (`settled: true` in their results too, so
  every edit result has the field).

An edit that changes nothing at all (`EditRunOptions.unchanged` true for its
value) does not even wait for the graph update: see "Layout and the graph
picture".

The watch listens from the moment it is made (just before the edit) but counts
only what arrives after `editApplied()`: a report from before belongs to an
earlier run. The run is settled when:

- it affects nothing; or
- every `added` id's latest report since the edit is not `Pending` (a value, a
  dataflow error or a panic), and every `changed` id has had a `Pending` since
  the edit followed by a report that is not `Pending`; or
- an `executionFailed` arrives after the edit returned;
- otherwise `settled: false` at `EDIT_SETTLE_MS`.

**Why a `Pending` for a node that existed before.** `edit_node(X)` then at once
`edit_node(Y)` on X's user: Y is still being computed for X's change when the
second edit lands, and that run's value for Y can arrive after the second edit
was applied, describing the code before it. The engine reports a node it
computes again as `Pending` and then its result; the `Pending` after the edit
shows the engine has taken this edit up. In the packaged app it did so every
time: for an edited node (also with the same type and a `Value` payload,
`fold 0` to `fold 10`), for a node and its user edited back to back, and for the
user of a removed node (`base + 1` becoming `_ + 1`). A new node's id cannot
carry a stale report, so any non-`Pending` report after the edit counts; no
report ever came for any id before `editApplied()` (each edit applies within one
task, and the engine's messages are separate tasks). An edit to the text a node
already has changes nothing and the engine sends nothing at all, which is why
`edit_node` passes no id then.

A node's id is the external id of its root expression, and the engine's updates
are keyed by exactly that (`computedValueRegistry.processUpdates`); the packaged
spec's trace showed each affected id reported, the collapse's call node
included.

`executionFailed` and `executionComplete` both come only from the engine's
`ExecuteJob`, once per program run: `executionFailed` when the run itself fails
(an exception, a module that does not compile), never for a node's own error or
panic, which is an expression update. A run started before the edit (one an
evaluation triggered) can fail after it, so a failure counts only after the edit
returned; even then it may belong to that earlier run. That is the remaining
imprecision, and it only applies when the whole program fails.

**Two designs that were wrong; do not bring them back:**

- **Listening only after the graph update.** A small edit's execution ended
  0.2–0.5 s after the edit, often before the graph wait resolved, so nearly
  every edit waited the full 20 s and answered `settled: false`. Both watches
  start before the edit.
- **Settling on `executionComplete`.** One follows every evaluation (each
  `get_node` or `get_graph` preview), so a stray one arrives while the engine is
  still computing the edit. Settling on it gave `add_nodes` results with
  `type: null`. A variant that required an update batch after the edit first
  still failed: `collapse_nodes` settled on a mostly-`Pending` batch followed by
  a stray completion, 0.7 s before the call node's value came, and the next
  `open_method` on the node failed. `executionComplete` plays no part now.

`useProjectMcpTools(editor)` takes what only `GraphEditor.vue` has
(`McpEditorDeps`: the selection, `panToSelected`, the stack navigator, the
viewport, the collapse action). `GraphEditor.vue` calls it below those
definitions: a `const` used before its line is a run-time TDZ error, not a type
error.

`integration-test/project-view/mcpEdit.spec.ts` drives the tools in the real
editor. `window.__mcpCall(tool, args, caller?)` (`mock/registerMocks.ts`)
delivers a call as main would. The mock never evaluates by itself, so while an
edit tool's call runs, the spec has the mock report a value for every node of
the method (`mockExpressionValues`: `Pending`, then a `Value`, two
`expressionUpdates` notifications, as the engine sends) and an
`executionComplete` (`mockExecutionComplete`), both in `mock/lsHandler.ts`.
`_mockExpressionUpdate` cannot stand in: it writes to the registry directly,
which the watch does not see. Against the real engine,
`app/electron-client/tests/mcp.spec.ts` builds a project through every edit and
view tool in the packaged app (the layout tools, a visualization made 600 × 400
and back, and a picture of the graph included), undoes one call with `Mod+Z`,
and checks that each code-running edit answers `settled: true` with current
types and states, in under 10 s (two `edit_node` calls back to back on a node
and its user, the second's type current in its own result; the same text again;
a removed node's user). It also checks that code wrapped in the Write prefix is
refused by `add_nodes`, `edit_node` and `evaluate_expression` and that the file
it names is never written, and it stores two images through `add_image` (both
found in the project's `images` folder on disk), sets the documentation to text
showing them and reads it back, also after closing and reopening the project.
`integration-test/project-view/mcpDocumentation.spec.ts` drives the
documentation tools and `store_image` against the mock; `mcpLayout.spec.ts`
drives `get_graph { layout: true }`, `move_nodes`, `arrange_nodes` and
`prepare_graph_image` (positions against the nodes on screen, the view and the
selection left alone, one undo step, Live), and `mcpVisualization.spec.ts` the
visualization tools, sizes included.
