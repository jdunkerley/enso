# Argument rows and list editing

Tickets: #879 (a node's arguments laid out one per row) and #880 (editing longer
vectors). One design, because one idea serves both: **an arrow opens a call or a
list into rows**.

Status: approved by the owner on 2026-12-30, from mock-ups and then this text;
reviewed twice by GPT Astra against the code. Binding from the mock-ups: the
solid block, edges arriving from the left, and `… +9` after three items on a
closed node. "Confirmed in review" lists what the mock-ups did not show.

## Why

A node is one 32 px line
(`2026-11-19-single-line-nodes-and-operator-chains-design.md`, which left
multi-line nodes for later). A `join` with all its arguments set is about 1,500
px wide, and a `select_columns` with twelve names is no better. Neither can be
read or edited without panning.

## What the user sees

### Opening a node

- A node whose outermost call shows at least one prefix argument has an arrow at
  its right end, after the ＋: pointing right when closed, up when open. This is
  the function frame's arrow, with the same meaning.
- Closed, the arrow shows while the node is selected, as the ＋ does. Open, it
  always shows.
- The node's ☰ menu has "Arguments in rows", and a rebindable shortcut,
  `Mod+Alt+E`, does the same for the selected nodes that can open. If any of
  them is closed, all open; otherwise all close. Nodes with nothing to open, and
  nodes with an open function frame, are left alone.
- The state is saved with the project, per node, and undo covers it. A node
  never opens or closes by itself.

### An open node

- One solid block in the node's colour, with the node's 16 px corner radius. The
  first row is the node's row as today: icon, function name, then the arrow at
  the right end.
- One row per shown argument, in the order the closed node has them: name, then
  value. Names share a column as wide as the longest. Rows are 24 px high with a
  4 px gap. The value is the same widget as on the closed node.
- The ＋ that adds a hidden argument has a row of its own at the end, and it is
  there whether or not the node is selected: selecting a node must not change
  its height, which would push its neighbours. For the same reason the arguments
  a closed node shows only while selected (`selected` in the method's front
  matter) always have their row, and the handles and remove buttons of a list
  only fade in, with their space always kept. Width follows the same rule:
  whatever selection alone changes (a kind chip, for one) does not push
  neighbours.
- A text or table editor makes its row as tall as it needs. A height the user
  gave the node by dragging its bottom edge applies on one line only: in rows
  the node fits its content, has no resize handle, and gets that height back on
  closing.
- Values stay code. No widget swaps its code for a formatted value.
- The top-left corner does not move when the node opens, so the edge into the
  icon stays put. The nodes below are pushed aside, and come back when it
  closes, as they do for a visualization.
- The variable's name to the node's left lines up with the first row, not the
  middle of the block. The round menu hangs from the first row too, where it is
  on a one-line node.

### Calls and lists inside an open node

- **A list** of two or more items opens with the node: `[ … ]`, its arrow and a
  quiet "12 items", then one row per item.
- **A nested call** stays on one line, with its own arrow at its end. Opening it
  puts its arguments in rows beneath its name, indented behind a thin line, with
  its own ＋.
- Opening or closing one of these is saved on its own, and survives closing and
  reopening the node.
- An operator chain stays on one line at any depth, and so does anything in it.

Something can be in rows only if what holds it is in rows. That settles what a
list's arrow does:

| The list is…                                               | Its arrow                         |
| ---------------------------------------------------------- | --------------------------------- |
| the whole node (`[1, 2, 3]`)                               | opens the node into the item rows |
| an argument, or an item, whose call or list is in rows     | opens its rows in place           |
| on a closed node, or on one that a function frame hangs on | opens the pop-up                  |
| inside a nested call or list that is itself on one line    | opens the pop-up                  |
| anywhere inside an operator chain                          | opens the pop-up                  |

A saved choice is kept while something further out keeps it from showing.

### A long list on one line

- A vector literal of more than three items shows its first three, then a count:
  `['order_id', 'customer_id', 'region' … +9]`. This applies wherever a list is
  on one line: on a closed node, or in a nested call that is not opened.
- This is the one place where a node does not show all of its code. The owner
  accepted it on 2026-12-30. The items shown are always the real first three.
- Its arrow always shows, since it is the way to what is hidden.
- The count is a button: it opens the pop-up at the first item that is not
  shown, also where the arrow would open rows. (Added after the owner tried it,
  2027-01-01, as are the next two.)
- It is never `… +1`: when only one item would be left over, that one is shown.
  This goes for the rows and the pop-up too.
- The user can make the node wider by dragging its right edge. The line then
  shows as many items as fit. The width is kept with the node's height, and
  applies on one line only, as the height does.
- Only vector literals are cut. A variable or `0.up_to 10` is one value, and is
  shown as today.

### The list rows

The pop-up and the open node show the same rows:

- a handle to drag, the item's number, the item's own widget and a remove
  button;
- "Add item", which does what the list's ＋ does today, including opening the
  column picker where the argument has one; where the type says nothing and the
  items are all texts, or all numbers, it adds an empty text or a 0;
- "Paste".

The pop-up hangs below the list, shows eight rows and scrolls. It closes on
Escape or a click outside, and each edit in it applies at once. Escape first
gives up what is being edited, or closes the menu that is open, in it.

In an open node a list has at most 16 rows (200 until the owner tried it). A
longer one ends with a `… +N` row, which opens the pop-up at the first item
after them. "Add item" and "Paste" add after the last item of the list, and an
item dropped at the end of the rows goes after the last row; when that is not
drawn, the pop-up opens at it. The pop-up draws 200 at a time, with a "Show 200
more" row at its end and a "Show 200 before" row at its start: the page it is on
is local to it and not saved. So the size of a node never depends on how far
someone has paged. No widget is created for an item that is not drawn.

### Pasting many values

Pressing "Paste" adds the clipboard's values after the last item. So does
`Mod+V` while the list has the focus: the list takes it before the graph's own
paste, but a text field that has the focus keeps it.

1. If the whole text is a JSON array or an Enso vector, its items are added as
   they are; an exponent in JSON is written out (`1e3` is 1000), and refused
   beyond 400. One that cannot be read, or has an item missing, is refused. What
   is both is read as JSON, with its escapes: `["C:\temp"]` has a tab in it.
2. Otherwise it is split into lines and tabs, or at commas when it is a single
   line without tabs. Blank entries are dropped and spaces around values
   trimmed.
3. What the values become depends on what the list holds:

| The list holds                                                        | Pasted values are written as                                     |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| numbers only                                                          | numbers, if every value is one; otherwise refused                |
| text, or a union with text in it                                      | text literals, escaped as needed                                 |
| column names from a picker (`select_columns`), whatever the type says | text literals                                                    |
| an unknown type (a bare `[…]`)                                        | numbers, if all the values and all the items are; otherwise text |
| anything else (dates, aggregates, join conditions)                    | refused                                                          |

An item that is a connection (a name) does not count as one of "all the items":
what it is does not show in the code. A number with a leading zero (`007`) is a
code and no number: it is written as text, and refused by a list that holds
numbers only. A number with commas in it (`1,25`, `1,234,567`) could be one
number or more, and is refused where numbers are written; `1,2,3` and `1, 25`
are not. At most 10,000 values are taken at once.

Refused means that nothing is added and a message says why. One paste is one
edit and one undo step. Duplicates are kept.

### Edges into rows

- The main input still arrives at the icon from above. So does an edge to
  anything in the node's first row, and every edge to a closed node.
- An edge to a row arrives **from the left**: down beside the node, then into
  the row. Inside the node's left margin a short line and arrow in the node's
  text colour point at the row, as in the mock-up.
- Each connected row has its own lane beside the node, 14 px apart, up to four
  lanes. The highest row takes the lane nearest the node, the next row the one
  outside it. With more than four connected rows, the fifth and those below it
  share the fourth lane.
- Edges coming from above into different lanes do not cross at the node. Others
  can: an edge from below or from the left may cross a lane, as edges cross
  elsewhere in the graph.
- An edge whose source is already left of the lanes goes straight down (or up)
  to the row's height and turns in once.
- Two connected arguments on one line, as in an unopened nested call, both
  arrive at that line, by one lane. Where edges run on top of each other the
  pointer gets the one drawn last, and hovering a port highlights that port's
  own edge, so each can be told apart.
- An edge to anything inside an item that is not drawn ends at the count. An
  edge can be dropped only on an item whose own row or place in the node is
  drawn: rows in the pop-up take no edges. For most cut lists, opening the list
  in the node is the way to connect one particular item. A list inside an
  operator chain cannot open there, and items after the 16th are never drawn
  there; those are connected by editing the code.
- Dragging an edge onto a row, disconnecting by clicking near its end, and
  popping out an argument work as they do today. While an edge is dragged over a
  row with no edge yet, it is drawn in the lane it gets if dropped there. The
  node itself stays where it is until then: in a function frame it may move
  right once the edge is dropped, to make room for that lane.
- Every distinct edge end can be reached with the pointer while the node is
  selected and its menu shows. Where ends coincide, the edge drawn last has
  them, the arrow inside the node included. If the menu's buttons would cover
  the first rows' ends, the menu moves; where to is settled with a screenshot in
  the first step.

### With a function frame

**The node a frame hangs from.** A frame hangs from the node's single row, with
its parameter chips on the row's bottom edge, so an open frame and argument rows
do not fit together. While a frame is open its node is shown on one line and its
arguments' arrow is hidden. Closing the frame brings the rows back. In an open
node, a function argument's row keeps the frame's own arrow.

**Nodes inside a frame** can open into rows like any other. An edge into one of
their rows arrives from the left whatever it comes from, a parameter's chip
included. If the node is too close to the frame's left edge for its lanes, the
frame's layout draws it further right by what is missing. Its saved position
does not change, and it goes back when the lanes are gone.

## How it is built

### State

- **Node:** a new `NodeMetadataFields` key, `argumentRows?: true`. It cannot be
  the existing `displayMode`: that one collapses text and table editors, and
  defaults to `expanded`. The two are independent.
- **Nested call or list:** widget metadata on its own expression, under the key
  `ArgumentRows`, as the table editor keeps its column widths. It is stored once
  the user has opened or closed it, and kept when it is the default again
  (`{ open: false }` for a call): Yjs cannot always bring a removed key back, so
  undo would lose a step.
- Whether something is drawn in rows is computed from the saved choices and the
  table above; it is never saved itself.
- The pop-up's state is local to the client and not saved.
- Two clients: the last write wins, as for the other node metadata.

The new node key has to be handled everywhere a node key is: the exhaustive key
list in `ydoc-shared/src/ast/tree.ts`, writing and reading the file in
`ydoc-server/src/edits.ts` and its schema in `fileFormat.ts` (validated like the
frame's state), `module/carryOver.ts`, `graphDatabase.ts` (including the
replacements that send no notification), a frame's body line that has no saved
position yet, and undo of the first write. Copying a node keeps its own state;
nested calls and lists in the copy start from their defaults, since they are
parsed anew. An expression that gets a new id also falls back to its default.

### Layout

`WidgetApplication` renders one level per argument, each inside the next. In row
mode:

- The call gets a real container, a CSS grid with a column for names and one for
  values. `WidgetFunction` has no element of its own at the outermost level
  today and needs one.
- Only the wrappers that exist for structure, the application levels, become
  `display: contents`. Everything that is measured, positioned against or styled
  keeps its box: the row, `WidgetPort` (its rectangle, connected style and drag
  area), the top-level argument (the anchor for drop-downs) and the argument's
  name. Boxes that must share the columns use subgrid.
- `WidgetArgumentName` can draw an arrow, a name, a query note, a kind chip and
  a value, or no value when it is connected. The arrow, name and note go in the
  name column; the chip and value in the value column, whose row exists even
  when it is empty.
- `SizeTransition` animates widths and is bypassed. The stretch rules of
  `.widgetParent` and `.widgetExpanded` in `base.css` get row-mode versions.
- A saved node height is ignored: neither the inline height nor the
  `nodeHeightOverridden` class applies. The saved value is kept.
- A port can move without changing size when a row above it grows, so ports are
  measured again after any change to the rows.

`widgetTree` gains the node's row mode, and each call and list provides its own
state to what is inside it.

### Making room

> Replaced: since pushes are derived
> (`2026-12-30-pushed-nodes-are-derived-design.md`), rows are an open size like
> a visualization, and nothing is laid out by itself or held open. What follows
> is how the first version did it.

Displacement today reacts to a node's position, its visualization and its frame,
not to its content growing, so it needs a new path. It follows
`frameRelayout.ts`, which solves the same problem for frames:

- For each node in rows, remember the size it was last laid out with, and lay
  the graph out again when its measured size differs, whether it grew or shrank.
  This covers opening, closing, a nested call and added items.
- The layout caused by a user's action belongs to that action's undo step: the
  step is held open until the rows are measured. Undo then restores the state
  and the positions together, and must not be undone by a later relayout (the
  defect of #1003).
- A later change of size that no action caused, such as a widget loading its
  options, is laid out as derived state, off the undo stack.
- A node that was already open when the project was loaded, or that another
  client opened, takes its first measured size as laid out and moves nothing.
  The client that opened it writes the moves.
- Nodes on one line keep today's behaviour.

The visualization, the output port and selection already read the node's
measured size and need nothing new.

### Edges

A port's rectangle is not enough to route an edge: the rectangle of an open list
or call covers many rows, and several ports can be on one line.

- **Each visual row has an identity and an entry point**, the middle of its
  first line, measured apart from the port's rectangle. A port reports the row
  it is on. The node's first row is the one that takes edges from above.
- **Lanes** are assigned per node by a pure function, from the connected rows in
  order. The row under a dragged edge counts as connected while it is there.
- **One routing decision for every edge.** `GraphEdge.vue` asks first whether
  the target is in a row; if so the edge arrives from the left, ahead of the
  curve that leaves a frame's parameter chip and of the ordinary route. A
  connected and a dragged edge use the same function: source rectangle, node
  rectangle, entry point and lane in, junction points out, drawn by the existing
  corner code.
- **Two parts.** The edge's own path ends outside the node's left border, where
  it can be clicked, and has no arrowhead there. The short line and arrow inside
  the node belong to the row, are drawn by the node, and pass a press on to the
  edge. Edges stay behind nodes, and dragged edges in front, as now.
- Bounds and clipping follow the chosen route; the nesting in `edgeClip.ts` and
  `NestedClip.vue` does not change.
- **Items that are not drawn** have no widget and so no port. A drawing-only
  fallback maps every connected expression inside such an item to the count.
  Widgets in the pop-up do not register as ports, nor carry the `data-port`
  attribute that the hover tracking looks for.
- While a node is being edited in the component browser its edges are treated as
  today, and keep the last measured rows.

`frameLayout.ts` gets each body node's lane width, and stays the only writer of
body nodes' positions.

### Lists

The rows are one component used by `WidgetVector` in both places, over
`DraggableList` with `axis="y"`, which the function signature editor already
uses. Splitting and converting pasted text is a pure function in
`WidgetVector/`.

- The edits are the existing ones (`push`, `splice`, `move`). Each replaces the
  vector's whole list of items, so two clients changing one list at the same
  moment can lose one of the changes. That is so today and does not change here.
- A paste is a single `splice`.
- `WidgetMultiSelection` (the column picker) opens on a click in its wrapper and
  handles "Add". The rows' own controls must not open it by accident, and "Add
  item" must still open it, from the pop-up too.

## Delivery

Each step is a PR of its own, with screenshots, and waits for the owner's test.

1. **Rows for a node and its nested calls, with edges from the left.** The
   largest step: it includes making room, saving, nodes inside frames, and the
   menu and name of a selected node. Lists stay on one line, as today, uncut; a
   list's connected items all arrive at its row. Closes #879.
2. **Lists:** rows in an open node, `… +9`, the pop-up. "Paste" is not shown
   yet.
3. **Paste.** Closes #880.

## Testing

- **Unit:** lane assignment, including shared lanes and a dragged edge; the
  left-arriving path for sources above, left, right and below; what opens where
  (the table) and defaults; saving, carry-over and copying; making room, with
  undo (also of a body node that makes its frame grow), reload and a second
  client; splitting pasted text (quotes, commas, tabs, Windows line ends,
  numbers, an Enso vector).
- **Integration (Playwright, mocked engine):** geometry asserted, not class
  names: names aligned, row heights, the top-left corner fixed, edge ends on
  their row and lanes apart. Also open and close by arrow, menu and shortcut;
  undo; reload; displacement and return; a frame opened on an open node;
  dragging, removing, adding and pasting items, also in a list of hundreds;
  keyboard use and axe. Edges: from a parameter to a row, between body nodes,
  from outside a frame, and to a body node at the frame's left edge;
  disconnecting the lowest and the highest row of a selected node; an edge to a
  hidden item as the list goes from cut to pop-up to rows. Editing in the
  component browser: cancel, commit and undo.
- **Real engine:** one run before each review. Opening or closing anything must
  not run the program (widgets asking for their options as they appear is a
  different thing, and allowed), and one paste must run it once.
- **Performance:** opening a node with a 1,000-item list, and dragging a node
  with many connected rows, compared with `develop`.

## Not included

- Opening a node by itself above some width.
- Rows for operator chains, and for a method's own object (`self`) when it is
  written inline.
- Filtering or sorting the items of a list.
- Dropping an edge on a row in the pop-up.

## Confirmed in review

Not in the mock-ups; the owner agreed to all six on 2026-12-30.

1. The arrow on a closed node shows only while the node is selected, except on a
   cut list. The mock-up drew it always.
2. A node with an open function frame is shown on one line.
3. A node in rows cannot be resized by hand.
4. The shortcut `Mod+Alt+E` and the menu label "Arguments in rows". The menu's
   existing "Expand Component" is something else (it shows or hides text and
   table editors), so this must not be called "expand".
5. The mock-up's "Paste 4 lines" is just "Paste": the count is not known until
   the clipboard is read.
6. How pasted text is split: lines and tabs first, commas only for a single
   line.
