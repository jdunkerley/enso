# Argument rows and list editing

Tickets: #879 (a node's arguments laid out one per row) and #880 (editing longer
vectors). One design, because one idea serves both: **an arrow opens a call or a
list into rows**.

Status: approved by the owner on 2026-12-30, from mock-ups and then this text.
Binding from the mock-ups: the solid block, edges arriving from the left, and
`… +9` after three items on a closed node. "Confirmed in review" lists what the
mock-ups did not show.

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
  `Mod+Alt+E`, does the same for every selected node. If any of them is closed,
  all open; otherwise all close.
- The state is saved with the project, per node, and undo covers it. A node
  never opens or closes by itself.

### An open node

- One solid block in the node's colour, with the node's 16 px corner radius. The
  first row is the node's row as today: icon, function name, then the arrow at
  the right end.
- One row per shown argument, in the order the closed node has them: name, then
  value. Names share a column as wide as the longest. Rows are 24 px high with a
  4 px gap. The value is the same widget as on the closed node.
- The ＋ that adds a hidden argument has a row of its own at the end, while the
  node is selected.
- A text or table editor makes its row as tall as it needs. A height the user
  gave the node by dragging its bottom edge applies on one line only: in rows
  the node fits its content, has no resize handle, and gets that height back on
  closing.
- Values stay code. No widget swaps its code for a formatted value.
- The top-left corner does not move when the node opens, so the edge into the
  icon stays put. The nodes below are pushed aside, and come back when it
  closes, by the existing displacement rules.

### Calls and lists inside an open node

- **A list** of two or more items opens with the node: `[ … ]`, its arrow and a
  quiet "12 items", then one row per item.
- **A nested call** stays on one line, with its own arrow at its end. Opening it
  puts its arguments in rows beneath its name, indented behind a thin line, with
  its own ＋.
- Opening or closing one of these is saved on its own, and survives closing and
  reopening the node.
- An operator chain stays on one line at any depth, and so does anything in it.
- A list that is the whole node (`[1, 2, 3]`) opens in the same way.

### A long list on one line

- A vector literal of more than three items shows its first three, then a count:
  `['order_id', 'customer_id', 'region' … +9]`. This applies wherever a list is
  on one line: on a closed node, or in a nested call that is not opened.
- This is the one place where a node does not show all of its code. The owner
  accepted it on 2026-12-30. The items shown are always the real first three.
- Its arrow always shows, since it is the way to what is hidden. On a closed
  node it opens a **pop-up** below the list, without opening the node. In an
  open node it opens the list in place.
- Only vector literals are cut. A variable or `0.up_to 10` is one value, and is
  shown as today.

### The list rows

The pop-up and the open node show the same rows:

- a handle to drag, the item's number, the item's own widget and a remove
  button;
- "Add item", which does what the list's ＋ does today, including opening the
  column picker where the argument has one;
- "Paste".

The pop-up shows eight rows and scrolls. It closes on Escape or a click outside,
and each edit in it applies at once. A long list draws its first 200 rows, then
a "Show 200 more" row.

### Pasting many values

Pressing "Paste", or `Mod+V` while a list row or the pop-up has the focus but no
text field does, adds the clipboard's values after the last item:

1. If the whole text is an Enso vector, its items are added as they are.
2. Otherwise it is split into lines and tabs, or at commas when it is a single
   line without tabs. Blank entries are dropped and spaces around values
   trimmed.
3. If the list's item type is a number type and every value is a number, they
   are written as numbers. If the item type takes text, they are written as text
   literals, escaped as needed. Otherwise nothing is added, and a message says
   that the values do not fit the list.

One paste is one undo step. Duplicates are kept.

### Edges into rows

- The main input still arrives at the icon from above. So does an edge to
  anything in the node's first row, and every edge to a closed node.
- An edge to a row arrives **from the left**: down beside the node, then into
  the row. Inside the node's left margin a short line and arrow in the node's
  text colour point at the row, as in the mock-up.
- Each connected row has its own lane beside the node, 14 px apart. The lowest
  row takes the outermost lane, so lanes do not cross each other. From the
  fourth lane on, edges share the outermost.
- An edge whose source is already left of the lanes goes straight down (or up)
  to the row's height and turns in once.
- Two connected arguments on one line, as in an unopened nested call, both
  arrive at that line. Hovering either edge or port highlights the pair.
- An edge to an item hidden by `… +9` ends at the count. To connect something to
  one particular hidden item, open the list in the node: rows in the pop-up take
  no edges.
- Dragging an edge onto a row, disconnecting by clicking near its end, and
  popping out an argument work as they do today.

### With a function frame

A frame hangs from the node's single row, with its parameter chips on the row's
bottom edge, so an open frame and argument rows do not fit together. While a
frame is open its node is shown on one line and its arguments' arrow is hidden.
Closing the frame brings the rows back. In an open node, a function argument's
row keeps the frame's own arrow.

## How it is built

### State

- **Node:** a new `NodeMetadataFields` key, `argumentRows?: true`. It cannot be
  the existing `displayMode`: that one collapses text and table editors, and
  defaults to `expanded`. The two are independent.
- **Nested call or list:** widget metadata on its own expression
  (`setWidgetMetadata('ArgumentRows', { open })`), as the table editor keeps its
  column widths. It is written only when it differs from the default (a list
  open, a call closed). If the expression gets a new id, it falls back to the
  default.
- The pop-up's state is local to the client and not saved.
- Two clients: the last write wins, as for the other node metadata.

### Layout

`WidgetApplication` renders one level per argument, each inside the next. In row
mode the call (`WidgetFunction`) is a two-column CSS grid and the levels between
are `display: contents`, so names line up without measuring and the widget tree,
its ports and its edits do not change. `widgetTree` gains the node's row mode,
and each call and list provides its own open state to what is inside it.

The node's size is still measured from its content. Displacement, the
visualization below the node, the output port and selection all read the node's
rectangle, and need no rule of their own.

### Edges

- A port in a row reports its rectangle as now, plus a flag saying that its line
  is not the node's first row.
- Lanes are assigned per node by a pure function, from the connected rows and
  their heights to a lane number each.
- `GraphEdge/layout.ts` gains a pure function for an edge that arrives from the
  left: source rectangle, node rectangle, row height and lane in, junction
  points out, drawn by the existing corner code. Clicking, clipping and the
  dragged edge use its result as they use the present one.
- A hidden list item's port resolves to the count's rectangle.

### Lists

The rows are one component used by `WidgetVector` in both places, over
`DraggableList` with `axis="y"`, which the function signature editor already
uses. The edits are the existing ones (`push`, `splice`, `move`), so they merge
between clients. Splitting pasted text into items is a pure function in
`WidgetVector/`.

## Delivery

Each step is a PR of its own, with screenshots, and waits for the owner's test.

1. **Rows for a node and its nested calls, with edges from the left.** The
   largest step. Lists stay on one line. Closes #879.
2. **Lists:** rows in an open node, `… +9`, the pop-up.
3. **Paste.** Closes #880.

## Testing

- **Unit:** lane assignment; the left-arriving path for sources above, left,
  right and below; opening rules and defaults; splitting pasted text (quotes,
  commas, tabs, Windows line ends, numbers, an Enso vector).
- **Integration (Playwright, mocked engine):** geometry asserted, not class
  names: names aligned, row heights, the top-left corner fixed, edge ends on
  their row and lanes apart. Also open and close by arrow, menu and shortcut;
  undo; reload; displacement and return; a frame opened on an open node;
  dragging, removing, adding and pasting items; keyboard use and axe.
- **Real engine:** one run before each review. Opening or closing anything must
  start no engine run, and one paste must start one.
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
