# Function frames: editing inside a frame

Delivery step 4 of `2026-12-10-function-frames-design.md`. Steps 1 to 3 are
merged: a node whose argument is a lambda opens in place into a frame, the
lambda's body lines are shown as nodes, and a call picker chooses which call's
values they show. Those body nodes are read-only. This step makes them editable.

The owner approved the mock-ups of the five states described under "What the
user sees" on 2026-12-13.

## The rule

**Editing inside a frame is editing.** A body node is selected, dragged, edited,
connected, deleted, copied and created with the same gestures, the same
component browser and the same code paths as a node on the main graph. The
closest existing case is the graph of an entered function, and where this
document has to choose, it chooses what an entered function does.

Only four things are specific to a frame, because a frame has them and the main
graph does not:

1. creating the lambda in the first place;
2. `return`, which stands where an entered function has its output node;
3. the frame's edge: what may cross it;
4. the frame's size, which now follows where its nodes are.

No gesture exists only inside a frame.

## What the user sees

### Moving nodes

Body nodes drag and keep their position, like any node. The frame is the larger
of the size its content needs and the size the user gave it by its edges, so
dragging a node right or down makes the frame grow, and other nodes are pushed
aside as for any frame growth. A node cannot be dragged out through the frame's
left or top edge or into the node's row: the drag stops there. Dragging a node
across the frame's edge to move it in or out of the function is not part of this
step (cut and paste does that).

A body node that grows pushes the lines below it, as a node on the graph pushes
its neighbours: resizing it, opening its visualization or a message appearing
under it draws the lines it reaches lower, and they come back when it shrinks.
Only growth pushes: a line dropped onto another simply overlaps it, as on the
graph. A line being dragged is never moved by this, and pushes nothing until it
is dropped (see "Positions").

A frame that has never been edited looks as it does today: lines stacked top to
bottom in code order.

### Selecting

A click selects a body node. A rubber band that starts inside a frame selects
that frame's body nodes only; one that starts outside selects outside nodes
only, and the host node counts as outside. A selection therefore never mixes the
two, and every action on a selection (delete, drag, copy, colour) has one
meaning. Clicking the frame's empty area clears the selection, as clicking the
canvas does. A selected line that changes block while it is selected
(re-indented into or out of a lambda by another client or in the code editor,
keeping its id) would make a mixed selection: the selection keeps the nodes of
its first node's scope and drops the rest.

### Editing a node

Widgets, the code of a node (double-click / the edit action), its comment, its
colour and its visualization work as on the main graph. Deleting a body node
removes its line and blanks its uses with `_`, as on the main graph.

### Adding a node

The same gestures as on the main graph: the `+` under a selected node (and the
`+` hanging straight down from a parameter chip, shown while the pointer is over
the chip or its port band: a click is a drop of the chip's edge at the button, a
drag draws the chip's edge; and the arrow stub under the pointer on the chip's
port band, dragged as a component's), Enter, double-clicking or dragging out of
an output port, and dropping an edge on empty space. When the gesture starts
from a body node or a parameter chip, or the pointer is inside the frame and
nothing is selected, the normal component browser opens inside the frame and the
new line is written into the function. The browser offers what is in scope
there: the parameters, the body's own values, and outside values.

Where the line goes follows one rule: **adding a component never changes what
the function returns** (the owner's decision after hand-testing step 4; it
replaces the first rule, under which a node made from the result became the
result). Only an explicit action changes it: a value dropped on `return`, an
edit of the code, the returned line deleted.

- Started from the node that feeds `return`, a line with no name: the line is
  given a name where it stands, the new line goes after it, and the function
  then ends with that bare name, so it returns the same value. From
  `scaled.round`:

  ```
  item->
      scaled = item * rate
      rounded = scaled.round
      sum1 = rounded + 2
      rounded
  ```

  The returned node stays the same node (its id, place, metadata and
  visualization); it only gains a name, and `return` is fed by it through the
  bare name. The new line has a name of its own, like any other line.

- Started from a value the function returns by its name (`rounded` above, or the
  parameter of `item-> item`): the line goes before that last line.
- Started from anything else, or from nothing: the line is inserted before the
  returned line, and `return` is unchanged. In a function that returns nothing
  (its last line is an assignment) it goes at the end.

A one-line lambda (`item-> item * rate`) is rewritten to block form the first
time it needs a second line.

After review round 1 of #1005:

- The result is continued only by a node made from it. A node whose code does
  not read the returned value goes before the returned line, whatever it was
  started from, and the returned line is given no name.
- Where the line goes is decided against the function as it is when the line is
  written, not as it was when the gesture started. If the returned line is no
  longer the one the gesture started from (another edit changed it while the
  component browser was open, or an earlier creation of the same gesture has
  continued it already), the new line goes before the result. If the name chosen
  for the returned line has been taken meanwhile, a free one is used.
- When the lambda moves to the end of its call, a named argument written in
  parentheses keeps its value whole: `(on_problems = choose 0)` becomes
  `on_problems=(choose 0)`. An edit that would not read back as the same call
  with the same lines is refused with the message, as is a one-line body that is
  continued on the next line.
- A new line is indented as the lines beside it.
- A line with no name (the returned line) has no output port and no "add
  component" button of its own, as on the main graph; it is continued with Enter
  while selected.

After review round 2 of #1005:

- A node made from a value reads it by a name, and is written only where that
  name means the value. If the value is gone when the node is written (the
  returned line was replaced while the browser was open), or its name now means
  something else there (another edit took the name, or a line that binds it
  again stands above the new one), nothing is written and a message says so.
  This replaces "the new line goes before the result" above for a node whose
  code reads its source, and holds on the main graph too. A returned line that
  is still there with no name, though no longer returned, is given the name
  where it stands. A node whose code does not read its source is not concerned.
- "Reads" means a free occurrence of the name: in `item -> item + 1`, typed from
  the `item` chip, nothing reads the chip's `item`, and the result is not
  replaced by the function. When a taken name is replaced, only those
  occurrences are rewritten, by a name the draft does not write itself.
- A new line of a function is given no name that is written anywhere in the
  method, bound or read: a name the function reads from outside the method (a
  value of the module) would be shadowed by a line named so. The same set of
  names decides whether a name chosen earlier is taken; another method's own
  names are not in it.
- A function given by position is moved behind the named arguments after it only
  when the call's information (the method the engine reports, and its
  parameters) shows that none of them is named as the parameter the function
  fills: `wrap (x-> x + 1) f=10` and `wrap f=10 x-> x + 1` are different calls
  when `wrap`'s parameter is `f`. While the call is not known, the move is
  refused with a message.
- A one-line function that returns its parameter and is continued on its line
  (`x->x` becoming `x-> x + 1`) is written one space after the arrow, and read
  back as a block is: written against the arrow, the code is `(x->x) + 1`.
- Nodes pasted together into a frame are moved down, clear of the frame's lines,
  as one group: pasted side by side, they stay side by side. Only nodes asked
  for the same place are put one below the other.
- An edge whose end is lifted in a frame and dropped on the canvas outside it
  keeps its connection: no node can be made there from a value of the frame.
- A component browser open while the connection is restarted comes back with its
  edge and its type filter. Its draft is dropped, with a message, when its frame
  is gone or closed, when the frame holds another function, or when the value it
  was made from is gone or renamed. (External ids are kept over a restart only
  for nodes with saved metadata, so the function is the same when it has the id
  it had or reads as the same code, and the value is found by its id or else by
  its name.)

After real-engine run 2 and review round 3 of #1005:

- A line with no name that is changed in the code editor is a new line to the
  graph (its expression has a new id). A node whose browser was opened from the
  returned line before such a change is not written: the value it was made from
  is no longer there, and a message says so. (The old line stays in the module,
  still naming the block as its parent; a line is looked up among the block's
  own lines.) Any exception inside the edit that creates nodes writes nothing,
  is logged, and is told to the user as a refusal.
- A second press on the output port an edge was started from (a double click, or
  two clicks further apart) makes a node from the port, placed as with Enter and
  the "add component" button: below its source, in a frame down the column. It
  is no drop of the edge at the pointer. This holds on the main graph too. The
  press must be on the port: after the graph is panned or zoomed, a press where
  the port was on the screen is an ordinary drop of the edge.
- An edge whose end was lifted to ask for a node is disconnected, at commit or
  cancel, only while it is still the connection it was at the drop: its port has
  the same code and reads the same value. A port given another value while the
  browser was open keeps it (the node is still created). Deleting the node,
  closing the frame or leaving the method forgets the lifted edge.
- Pasted nodes read each other whatever order they were selected in: every
  pasted node is given its name first, then each expression is rewritten once,
  and the lines are written so that each stands below the pasted lines it reads.
- What a call calls is read only from what the engine reported for it. For a
  call the engine has said nothing of (it has not run, or its receiver failed)
  the move is refused, and the message says what to do: run the component first,
  or move the function to the end of the call by hand. Nothing is guessed: a
  function of the module of that name may be shadowed by a local (`wrap = f-> f`
  over a module-level `wrap callback = …`), and a method of that name may be
  another type's. (Both readings were built after real-engine run 2 and removed
  after run 3: the reading by name never applied on a real engine, and both
  could name the wrong parameter.) What the engine reported stays known while
  the call's expression is the same one, so an error typed elsewhere in the file
  does not stop the move. The widgets and the frame match a call's arguments to
  its parameters through one function.
- A function given by name is not moved behind a later argument of its own name
  (`wrap f=(x-> x + 1) f=10`): the two would change places in the call chain.
  Behind arguments of other names it moves freely and needs nothing known of the
  call.
- An edge whose end is lifted and dropped on empty space (of its frame, or of
  the graph) is not disconnected at the drop. It is hidden while the browser is
  open, and disconnected in the edit that creates the node: one undo step, and a
  creation that is refused leaves the connection. A browser that is cancelled
  disconnects it, as the drop used to. This holds on the main graph too.
- Pasted nodes read each other by the names they were copied with, each renamed
  once: `x = 1` and `x1 = x + 1` pasted where `x` is taken become `x1 = 1` and
  `x2 = x1 + 1`. This was wrong on the main graph too.
- Nodes pasted together go down until every one of them is clear of every line
  of the frame. Pasted with a line of a frame selected and the pointer outside
  that frame, they are placed from where a node made from that line would go,
  keeping their arrangement, as at the pointer.
- A draft carried over a restart finds its source again by what it was: a
  parameter by its place in the function (if it still has the name), a line by
  its name and the code of its expression, when exactly one line of the block
  has both. A name alone is not enough: a line of the function may bind its
  parameter's name, and a name may be given to another line during the restart.
  Code is compared token by token, with text literals as written: spacing
  between tokens is not part of it, spacing inside a text is. After a restart an
  edge whose end was lifted to open the browser stays connected.

After the owner's hand test of step 4:

- A new component never changes what the function returns (see the rule at the
  top of this section). This replaces "continues the result" wherever the notes
  above use it. A node made from the returned line names that line (a name
  chosen when the browser opens, replaced by a free one if it was taken
  meanwhile), goes after it, and the function returns the line by its name. A
  one-line function becomes a block for it, under the same rules and refusals as
  for any first line: `item-> item * rate` becomes `scaled = item * rate`, the
  new line, then `scaled`; `item-> item`, given a line from the `item` chip,
  becomes the new line and then `item`. Several components created together
  follow the same rule, whichever of them reads the returned value. One undo
  removes the whole creation: the new lines, the name and the added last line.
- The rest is unchanged: the target is still a request decided when the gesture
  starts and read again when the lines are written; lines that read their source
  are written only where the name means it, and refused when it is gone. A
  second creation from the same returned line in one tick reads the line by the
  name the first gave it and goes before the returned name.

Not built: a node is placed with an estimated width (300 px). A node that turns
out wider can overlap a neighbour on the same row once measured. In a frame this
needs a node put at the pointer left of another on its row (a node made from a
line goes down the column, not beside it); the main graph has the same limit.
Checking again at the measured size means waiting for the size after the edit
that created the node, and then saving a new place in a second edit. That edit
joins the creation's undo step only when it comes within the undo manager's half
second, and it must not run for a node that was undone, deleted or moved by the
user meanwhile. It is a change to both the frame and the main graph and needs
its own ticket.

### Choosing what the function returns

`return` is a drop target. Dropping a body node's output, or a parameter chip's
edge, on it makes that value the function's result. The node that was the result
stays in the function as an unused line, exactly as an unused node stays on the
main graph. `return` stays docked at the bottom right.

In code, the last line becomes the bare name of the chosen value. A last line
that is a bare name is not drawn as a node: it is drawn as the edge from that
value into `return`. So:

```
item->
    scaled = item * rate
    rounded = scaled.round
    scaled
```

shows two nodes, with `scaled` wired to `return` and `rounded` unused. A last
line that is any other expression is a node whose output feeds `return`, as
today.

If the function has no result (its last line is an assignment, after a deletion,
or a local function's definition: both return `Nothing`), `return` shows as
unconnected, even when an expression comes before that line, and the host
reports whatever the engine reports for that code. Deleting every line leaves
the function returning its first parameter, the state "Creating a function"
starts from. "Every line" means the body has no code left at all: a line drawn
as no node, such as a local function's definition (`scale n = n * 2`), stays,
and then only the selected lines go. The parameter returned is the first one the
body can name, written as its name: its pattern is a plain name (`item`, a
suspended `~item` returns `item`, `(item : Integer)` returns `item`), not a
wildcard nor a pattern such as `Just item` or a constructor (`Just`, `État`: any
type or constructor identifier), and no later parameter binds that name again
(in `x-> x->` it is the second `x`; in `acc-> (Just acc)->` neither). With none,
the function returns `Nothing`.

### Creating a function

An empty argument whose type is a function, or a function or `Nothing`, shows a
`+` in the node's row, where the parameter chips will be. Pressing it writes a
lambda that returns its first parameter (`item-> item`, or `acc-> item-> acc`),
using the parameter names from the library's named function type (step 1) and
`x`, `y` when there are none, and opens the frame, in one undo step. The
parameter is wired straight to `return`, so the function passes values through
until nodes are added.

Creating the lambda when a function-taking method is picked in the component
browser is left for later.

### Edges across the frame's edge

- **Outside value into a body node: allowed.** It is a capture and valid code.
  The edge crosses the frame's border. The host line is moved after the source's
  line if it is before it, which is the normal reordering applied to the host.
- **Body value or parameter out to an outside node: refused.** The value exists
  once per call. While such an edge is being dragged, outside ports do not
  accept it, in the way any port that cannot take a connection behaves.
- **Between two frames: refused**, for the same reason.
- **Within a frame:** as on the main graph, with lines reordered inside the body
  when the source is defined after the target.

Disconnecting writes `_`, as on the main graph.

### Copy and paste

Copying body nodes and pasting inside a frame (the pointer is in it, or a body
node is selected) writes the lines into that function. Pasting on the main graph
writes them there. Names that are not in scope at the destination are left as
they are and show as unresolved, as for any pasted code. This is how a step is
moved into or out of a function.

### What stays as it is

- The node's row, the parameter chips, the call picker, the resizing edges, the
  hidden crossing edges and the host's connection from the bottom border of its
  box (the frame's, or that of the visualisation attached under it).
- Every edit inside the function is an edit of the host's code, so the engine
  runs the host again and answers the selected call again: one run per edit, as
  for an edit to any node. The selected call does not change.
- A body node cannot hold a frame of its own (no nesting yet), cannot be entered
  by double-click, and is left out of "collapse into a function". Tidy up treats
  the node and its frame as one box and does not move body nodes.
- The MCP graph tools keep reporting and editing the host, not body lines.
- Displacement and the placement of new nodes are as before. Opening or growing
  a frame pushes its neighbours aside as it does today. Dragging the host of an
  open frame over other nodes, or dropping or creating a node on an open frame's
  area, leaves them overlapping the frame: such a node is drawn above the
  frame's body nodes and takes their clicks until it is moved. A rule that keeps
  an open frame's area clear is kept on the branch `feat/frame-keep-clear` for a
  later PR with its own design.

## Design

File names are under `app/gui/src/`: the graph store in
`providers/openedProjects/graph/`, components in
`project-view/components/GraphEditor/`.

### A node's block

Today the store has one block of lines, the current method's body, and
`insertNodeStatements`, `pickInCodeOrder`, `ensureCorrectNodeOrder`,
`deleteNodes` and `nodeDependents` assume it. Body lines are already in the same
`nodeIdToNode` map as ordinary nodes, marked with `frameHost`.

Add one concept: **the block a node's line is in**. It is either the method's
body or the body of the lambda of one open frame. A function `blockOf(nodeId)`
in the graph database answers it, and the five functions above take the block
from the nodes they are given instead of assuming the method body:

- **Insertion** (`createNodes` → `insertNodeStatements`) takes a target block.
  For a frame it first makes the lambda's body a block if it is a single
  expression, then applies the placement rule under "Adding a node".
- **Code order and reordering** work within a block. For an edge from outside
  into a body node, the node that is ordered is the host. A reorder that would
  change what the code means is refused, with nothing changed and a message, as
  a cycle is: when any name of the method would refer to another binding (a line
  moved below a line of its block that binds a name it reads), or the block
  would return another line's value (another line would become its last
  expression). This holds for a method's body too.
- **Dependents** include body-to-body uses within a frame (today they are
  deliberately mapped to the host).
- **Deletion** removes the line from its own block. The result of emptying a
  body (no statement left in the lambda's block) is the pass-through lambda.

`generateLocallyUniqueIdent` already covers every binding in the method, lambdas
included, so new names do not clash.

### Read-only becomes the exception

A body node is not read-only, and there is no read-only flag: `nodeReadonly.ts`
is deleted, and widget, code, comment, colour, visualization, move, delete and
connect go through the same paths as on the main graph. What a body node does
not offer is switched off per action, where that action is:

- **Entering** the node: `GraphNode.vue` (double-click; `component.enterNode`
  unavailable) and the global enter action in `GraphEditor.vue`.
- **The node menu** (`NOT_IN_FRAME` in `GraphNode.vue`): no enter, create node,
  collapse or tidy up.
- **Tidy up** by the keyboard shortcut: `useGraphTidy.ts` does nothing when a
  frame line is selected (`buildTidyModel` also never lays out a frame line).
- **Collapsing**: the menu above; `collapsing.ts` counts a frame line as its
  host.
- **The record toggle**: `GraphNode.vue`.
- **A frame of a body line** (nested frames): `setNodeFrame` and
  `setNodeFrameSize` in the store ignore a body node.
- **Placement and displacement**: the automatic placement and the displacement
  never see a body node; its frame lays it out.
- **The MCP tools** see only the host (`mcp/*Tools.ts`).

### Positions

A body line has ordinary node metadata, keyed by its root expression like any
node; step 3 already reads its visualization and colour and only ignores its
position.

- The stored position of a body node is **relative to its frame's content
  origin** (the top-left of the area below the node's row). Moving the host then
  rewrites nothing, and two clients cannot disagree about a frame they see at
  different places. In memory, `node.position` stays absolute so that every
  consumer of positions (edges, selection, snapping, placement) is unchanged;
  `frames.ts` converts in both directions.
- A body node with no stored position is placed by the present automatic stack,
  below the nodes that have one. Nothing is written until the user moves a node,
  creates one, or sets a line's height, colour or display mode: the file keeps a
  node's metadata only with its position, so that first write saves the frame's
  places with it. A saved place is where the line belongs when nothing has
  grown, and growth is always draw-only: each unplaced line is saved at its
  place in the stack laid out at bare sizes (no visualization, no message, the
  height the user gave the line), from which the make-room pass draws it where
  it is drawn now, so the save moves nothing and a pushed line comes back when
  the line that grew shrinks.
- A saved place in a frame is marked as one (`inFrame: true` beside `x` and `y`,
  and `"inFrame": true` in the file's `position`, after `vector`); a scene
  position has no marker, so a main-graph file keeps its bytes. Every reader
  goes by the marker, not by where the line is now: a position whose marker does
  not match the node's block is no position for it. So a line that changes block
  keeping its id (re-indented into or out of a lambda, with its frame open or
  closed, before or after a save and reload) counts as unplaced in its new
  block, and nothing is written merely because it moved: a line that enters a
  frame is stacked (its first metadata write saves the stacked place, marked,
  over the old one), and a line that leaves one is placed by the normal
  placement of new nodes. A line that goes back to the block its unmarked scene
  position was saved in (out of a lambda it entered without being given a place)
  is drawn at that position again.
- `layoutFrame` takes the nodes' places as input instead of deciding them, and
  the content-fit size is their bounding box plus the present paddings and the
  bottom row. A relative position is never less than zero in either direction.
- New nodes are placed by the existing placement code (below their source, or at
  the pointer), in the frame's coordinates, with the frame as its bounds (after
  real-engine run 1): a new or pasted node never covers a line, is never left of
  the column the stacked lines stand in, and keeps the stack's gap (40) from the
  lines above and below it. Where the place below the source is taken, the node
  goes down the column to the next free place, not to the right as on the graph:
  to the right is the room above `return`, where every edge into `return` would
  run behind it. Nodes pasted together are moved into the column as one. The
  frame's content-fit height leaves room under its lowest line for that line's
  "add component" button, above the bottom row.
- A line's **saved place** is where the user put it; where it is **drawn** may
  be lower, as a displaced node is drawn away from its home
  (`2026-11-13-node-displacement-design.md`). `layoutFrame` draws a placed line
  `B` below a placed line `A` when `B`'s saved top is at least the base node
  height (32 px, `BODY_ROW_HEIGHT`) below `A`'s, their boxes share some width,
  and `A`'s box as drawn (node, visualization and message, as `boxSize` measures
  it) reaches `B` with the gap `B` had below `A`'s row, capped at 40 px (the
  stack's gap between lines). `B` is then drawn just that gap below `A`'s box,
  and a line drawn lower pushes in turn; the lines are visited from the top.
  Nothing is written: when `A` shrinks, `B` is drawn at its saved place again.
  The frame's content size, the stack of unplaced lines, the edges and the
  `return` edge all follow the drawn places, and a frame grown by a push pushes
  the nodes around it as any frame growth does.
  - **Why the row decides.** The layout knows only places and current sizes. A
    line put _onto_ `A`'s row (its top within `A`'s first 32 px) is a drop on
    `A` and overlaps it, as a node dropped on a node does on the graph; a line
    put below `A`'s row was placed below `A`, so whatever of `A` reaches it
    later (a resized height beyond the base, a visualization, a message) is
    growth. A line dropped onto `A`'s visualization or message, below its row,
    is drawn below them: that part of `A` is growth by this rule.
  - **Dragging.** A dragged line neither pushes nor is pushed until it is
    dropped: it stays under the pointer, and the other lines do not move while
    it travels over them. The lines it was pushing are drawn at their saved
    places from the start of the drag, and are pushed again at the drop if the
    dropped line still reaches them.
  - **What a drag saves.** A drag starts from where the line is _drawn_: a line
    drawn below its saved place (pushed) is taken from there, so it does not
    jump under the pointer. While it moves, nothing of the frame is saved: the
    dragged lines and the frame's lines with no saved place have draft places
    (`useFrames`), which the layout uses instead of the saved ones (a line with
    no place has its place in the stack, which the drop will save, and is drawn
    as a placed line is). At the drop, a line that ended away from where it
    started is saved where it was dropped (drawn place at the start plus the
    pointer's offset), with the places of the frame's unplaced lines, in one
    undo step. A drag with no net movement (a click) or a cancelled one writes
    nothing and leaves no undo step: every line keeps the saved place, or the
    absence of one, it had, and a pushed line is drawn pushed again.
  - Lines with no saved place are stacked as before, below the placed lines, at
    their bare sizes; the make-room pass draws the stack, so a line's growth
    pushes the stacked lines below it by the same rule (40 px below it, as the
    stack's gap).

### `return`

`return` stays a drawn part of the frame, not a graph node: it has no code of
its own to edit and it must stay docked. It gains a port so that it can be an
edge target. The frame's description (`functionFrame.ts`) says what feeds it:
the last line's node, or, when the last line is a bare name, the node or
parameter that name belongs to and no node for that line. A drop on `return`
rewrites the last line as described under "Choosing what the function returns".
The edge into `return` can be dragged off like any edge; that is the same as
dropping another value on it, and dropping it on nothing leaves it as it was.

### Scope

Connecting has no scope check today; step 3 prevents wrong edges only by
refusing body nodes altogether. Add the check where a drop is validated
(`GraphEdges.vue`, `isPortEnabled`): the source's block must be the target's
block or enclose it. The target's block is that of the port: a port of the host
inside its open body, in a line drawn as no node (a local function's
definition), is in the frame. A parameter's edges start at the name it binds
(`item` in `~item` or `(~item : Integer)`). The component browser's lookup of
the source's type (`getIdentDefiningNode`) gains the body-bound names, whose
values and types already come from the call sample through `getExpressionInfo`.

### Creating the lambda

A widget for an argument whose type is a function and whose value is missing
draws the `+` (`WidgetFunctionCreate.vue`). The suggestion database gives the
parameter names of a named function type. The edit that writes the lambda also
sets `frame: { open }`, so one undo removes both (`graph.createNodeFrame`).

- **Where the `+` is.** Only where the function would be the node's frame: an
  argument of a prefix application of the node's outermost call, on a node that
  has no frame yet and is not itself a line of a frame. The missing operand of
  an operator (`inc >>`) has none: no frame is read off an operator. A function
  type is a declared type with an arrow outside every bracket. An optional
  function, which the standard library declares as a union with `Nothing`
  (`Vector.sort`'s `on : ((item : Any) -> Any)|Nothing`), is one too: the
  `Nothing` member is left out. Any other union with a function member
  (`Filter_Condition | (Any -> Boolean)`) and a bare `Function` are not, and
  such an argument is drawn as any unset argument. An optional argument is
  hidden until it is set unless the method's front matter shows it
  (`arguments:`), so its `+` is seen only where it is shown.
- **The parameters** are those of the function type, and of its result when that
  is itself a function type
  (`(first : Integer) -> ((second : Integer) -> Integer)` gives
  `first-> second-> first`). An arrow inside a parameter's own type adds none. A
  parameter's label is its name when it is an identifier the parser accepts as a
  variable (`_item`, `élément`).
- **The argument's name is quiet** beside the `+`: a required function argument
  is not drawn as a missing value. It is still a port: a function from another
  node can be connected to it.
- **Names.** A parameter whose name the method already binds where the function
  is written (a line's name, a parameter of the method, a function defined in
  it, which is no node) takes the first free number (`item1`), as does a second
  parameter of the same name: the new function shadows nothing. The parameters
  of other nodes' functions are not in scope and do not count, so two `map`s
  both get `item`.
- **Its place in the call** is where the widget update of any argument puts a
  value: positional when the arguments before it are set, by name otherwise
  (`prices.fold function=accumulator-> item-> accumulator`). When an argument
  already follows it, the lambda is put in parentheses
  (`prices.map (item-> item) on_problems=..Ignore`), since an unparenthesised
  lambda takes everything after its arrow. The same is done when an argument is
  set after a function that has none, the new one or one the user wrote
  (`insertPrefixArgument`): the function stays the node's function argument, and
  its frame stays as it is, open or closed.
- **The frame's state follows the line.** An edit of the text can make another
  expression the line's root, one reused from an earlier state of the line. The
  text sync gives the new root the outgoing root's `frame`, `frameCall` and
  `frameSize`, clearing what the outgoing root does not have, and the line's id;
  an outgoing root that stays in the tree gets a new id.

### Protocol and engine

No change. An edit inside the lambda changes the lambda's own text, so the
engine's stored sample is not current and the next run answers the selection
again (#992). New body expressions get values through the same `callSamples`
message.

## Delivery

Three pull requests, each with mock-up-matching screenshots and a run in the
real IDE against the real engine that counts runs per edit:

1. **Edit what is there.** Blocks in the store; body nodes selectable, movable
   (stored positions, frame grows), editable, deletable; edges within a frame
   and from outside; the scope check; copy.
2. **Add and return.** Node creation inside a frame with the component browser,
   one-line to block form, the `return` drop target and the bare-name last line,
   paste.
3. **Create a function.** The `+` on an empty function argument.

## Testing

- **Unit:** `blockOf`; insertion placement (from the returned node, from
  another, from nothing; one-line to block); reordering within a body and of the
  host; deletion including the last line and the whole body; the `return`
  rewrite in each starting shape; relative positions in both directions; the
  scope check.
- **Playwright (mock language server):** each state in "What the user sees",
  asserting the module's code after the gesture and what is visibly drawn, and
  undo/redo of each; that the same gestures outside a frame are unchanged.
- **Real IDE:** `map`, `fold` and `map_with_index`; values of new nodes for the
  selected call; one run per edit; an edit that makes the lambda fail; restart
  with moved nodes.

## Confirmed while planning

- A lambda whose block ends in an assignment compiles with an "unused variable"
  warning and returns `Nothing` (run on the engine, 2026-12-13). `return` then
  shows no edge into it and needs no error of its own.
- Still to confirm in the first PR: comments on body lines go through the normal
  path once insertion knows the block.

The plan is `docs/superpowers/plans/2026-12-13-function-frames-editing.md`.

## Out of scope

- Dragging a node across the frame's edge.
- Nested frames, entering a method from a body node, collapsing body nodes.
- Creating the lambda from the component browser.
- A tidy-up of the nodes inside a frame.
- Body lines in the MCP graph tools.
