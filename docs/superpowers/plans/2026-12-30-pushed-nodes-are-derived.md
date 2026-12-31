# Pushed nodes are derived: build plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task.

**Goal:** A node's saved position is its home. The push is computed on each
client and never written, so undo, redo and other clients cannot lose a move
(#1003).

**Spec:** `docs/superpowers/specs/2026-12-30-pushed-nodes-are-derived-design.md`
(#1051). Read it first. It has the rules in full; this plan does not repeat
them. Where the two differ, the spec wins: say so in the report.

**Order:** one PR for each step. Until step 9c a single user sees one change
only: the partial Align of step 7, which is a fix. Another client also sees a
dragged node only at its drop (step 6). Step 9c switches the behaviour.

| Step | What                                               | Needs           | Closes                                                    |
| ---- | -------------------------------------------------- | --------------- | --------------------------------------------------------- |
| 1    | `derivePushes` (#1067)                             | –               | –                                                         |
| 2    | `layoutEdit` on plain data                         | 1               | –                                                         |
| 3    | The solver for old projects                        | 1, 2            | –                                                         |
| 4    | The position value and the files                   | –               | –                                                         |
| 5    | A position that an undo removes                    | –               | –                                                         |
| 6    | A drag is a draft                                  | –               | –                                                         |
| 7    | One way to move a node                             | 6               | partial Align, drag end (#742)                            |
| 8    | Sizes: apart from places, and their format         | –               | –                                                         |
| 9a   | The store's side, behind an option that is off     | 1 to 8          | –                                                         |
| 9b   | Sizes written, and the first view, with the option | 9a              | –                                                         |
| 9c   | **The option on (feature)**                        | 9b, #879 step 1 | #1003, #1000 (main item), most of #742, one item of #1011 |
| 10   | The old code and the option go                     | 9c              | –                                                         |
| 11   | The height set by hand                             | 9c              | #1029                                                     |

## Global constraints

- `frameLayout.ts` stays the only writer of the absolute position of a line in a
  frame. The derivation becomes the only writer of `Node.position` for the nodes
  of the method.
- Never watch the AST, or anything derived from it, with `flush: 'sync'`.
- No write of a `position` outside an undo step, except the first placing of a
  new node (`local:autoLayout`).
- The pure files import no Vue, no store and no AST.
- Homes, earlier homes and gaps are whole pixels; gaps are rounded down.
- Test files are not typechecked anywhere (#982), and `tsconfig.app.vitest.json`
  cannot do it as it is (1,420 errors, most of them files missing from its
  list). So no `as any` or `as never` on the plain data of these steps.
- Update `app/gui/src/project-view/CLAUDE.md` ("Nodes make room", "Function
  frames") in the step that makes it wrong.
- **Budget** for 500 nodes with 10 open: 5 ms for the function, 10 ms for a
  drop, as a bench next to `streamLayout.bench.ts`. A unit test allows five
  times that, so that a busy machine does not fail it.

---

## Step 1: `derivePushes`

**Files:** new `app/gui/src/project-view/components/GraphEditor/nodePushes.ts`
and its test and bench.

`derivePushes(nodes)` takes `PushNode`s: `id`, `home`, `bare` (the size of the
row alone), `size` (with what is open on it), `open`, `fixed?`,
`contacts?: { id, gap: number | null }[]`. It returns `places` (id to point) and
`pushes`, the ones that really push: `{ by, of, dir, need }`.

`Point` moves here from `nodeDisplacement.ts`, which imports it until step 10.

**Tests, failing first:**

- The four direction rules, one pixel either side of each threshold, also for a
  node taller than a row.
- "In line at home"; the gap (32, less at home, less by contact, `null`); two
  pushers; a chain; P does not push N right while N pushes P down; fixed,
  unplaced and unmeasured nodes.
- One open node gives the picture of `relayout` (5,000 random columns, fixed
  seeds).
- The order of the input changes nothing.
- 20,000 random graphs with any contacts, invalid ones included: every place is
  finite, and none is above or left of its home.
- The nodes that can push are picked out first: the bench is within the budget.
  **Measured in #1067:** about 1 ms with 10 open, and 24 to 34 ms with 100 open
  in dense columns. That is outside the budget's case; step 9c looks at it again
  in the app.

**What could go wrong:** the random columns must be those of the spec (about 70
px apart, one in ten twice as high). Keep the generator in
`__tests__/randomColumns.ts`, for steps 2, 3 and 9.

## Step 2: `layoutEdit` on plain data

**Files:** new `GraphEditor/layoutEdit.ts` with test and bench.

One function for one edit, whatever it does:
`layoutEdit(before, after, placed)`.

- `before` and `after` are the nodes of the graph on each side of the edit, as
  `PushNode`s with `earlier?`. A removed node is only in `before`, a new one
  only in `after`; what is opened, resized or closed differs in `size` and
  `open`.
- `placed` maps the moved and the new nodes to the places where they were put.
- It returns what the edit changes, by node: home, contacts and earlier home.
  (`layoutEdit` is on the branch `feat/layout-edit`, on top of step 1.) The map
  is empty when nothing changes.

Nodes settle and go back when something was placed, closed or removed; an edit
that only opens or enlarges settles nothing. The `null` contact for what a moved
pusher newly reaches is only for nodes that are in `before`: a new node with
something open makes room.

The two directions are treated apart when settling looks at who pushes whom: the
pushes of both together can form a cycle (A pushes B down, B pushes C right, C
pushes A down is possible), those of one direction cannot.

Two calls for one edit cannot express a collapse (`collapseNodes.ts` removes
nodes and places the call and the output) or a paste of open nodes: the second
would start from a graph that never was.

**Tests, failing first.** Named cases. Nodes are 100 x 32 unless given, "open"
is 200 x 182 in all unless given, and a place is `x, y` or, in a column at x 0,
only `y`:

| Case                                                                                              | Result                                                     |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Column 0, 70, 140, 210, 280. Open A, B 6 px right                                                 | C, D, E stay at 278, 342, 406                              |
| Then close A                                                                                      | Nothing moves                                              |
| Then B back to 70                                                                                 | C, D, E at 140, 210, 280                                   |
| Column 0, 74, 150, 226. Open A, B up 20                                                           | B 194, C 278, D 342                                        |
| A 0, N 100, X aside. Open N, X to 150, close N, open A                                            | N 214, X 264: no overlap                                   |
| A 0,0, B 0,70, C 0,140, 150 wide, open 300 x 182. Open A and C, B to 6,214, close A, B to 200,150 | B stays at 200,150                                         |
| A 0,0 open 300 x 182, N 200,0, both 150 wide. A right by 49, or by 51                             | N at 350, or at 383: never below                           |
| P 0 open, N dropped at 192, P grows by 40, P moved to 0,300                                       | P at 300, N back at 192: no loop                           |
| Column 0, 70, 140. Open A, move A to 400 (#1000)                                                  | B at 70, C at 140                                          |
| The same, A moved to 100                                                                          | B 314, C 378: still pushed                                 |
| A 0 open, B 70 open, N 400. Collapse A into a call placed aside, B stays                          | B at 70; N only as far as B pushes it                      |
| Paste a node with its visualization open over a column                                            | The column makes room; the pasted node is where it was put |
| Drop at the present place                                                                         | Empty result                                               |

Then, with fixed seeds, 4,000 drops of each of the seven kinds in the spec,
against `relayout` with a move by hand:

| Must hold                                                                     | Limit                       |
| ----------------------------------------------------------------------------- | --------------------------- |
| A dropped node is drawn elsewhere                                             | 0                           |
| An untouched node lands on another; moves; passes another                     | Not above today, in any row |
| Any new overlap                                                               | At most 1 point above today |
| Largest jump, 95th percentile: closed pushed / open pushed / any open / three | 70 / 210 / 170 / 130 px     |
| A home changes that is not moved, settled or returning                        | 0                           |
| A column of 10 comes back when the nudged node is put back                    | 100%                        |
| Close everything after 40 steps: untouched nodes at their first place         | Not below today             |

**What could go wrong:** the full run is too long for the unit suite. Run 400 of
each there, with one point of slack on the rates and 25% on the jumps, and 4,000
with `RUNS=4000` at the limits above; report the long run in the PR. Comparing
all pairs took 200 ms per drop: compare only nodes whose place changed.

## Step 3: the solver for old projects

**Files:** new `GraphEditor/savedPicture.ts` and its test.

`solveSavedPicture(nodes)`: each node also has its `saved` place and whether it
is `marked`. It returns the homes, contacts and earlier homes for which
`derivePushes` draws every node where it was saved.

Homes of marked nodes are never changed. It returns `undefined` when it does not
end within its limit of rounds.

**Tests, failing first:** random old states made with `relayout` (three opened;
and six steps, half of them moves): the same picture in 100%; pushed nodes home
again after closing, at most 1 point below today; a half-converted method; the
loop of `nodeDisplacement.test.ts:238` as an old file.

A node that is not measured keeps its saved place as its home and takes no part.

**What could go wrong:** no solution. Then the saved places of the nodes that
are **not marked** become their homes and every push on them gets a `null`
contact: the picture is right, and nothing returns. Marked nodes keep their
homes here too. Assert that this never happens in the random run.

## Step 4: the position value and the files

Nothing writes the new parts yet.

**Files:** `app/ydoc-shared/src/ast/tree.ts` (`NodePositionMetadata`,
`normalizePosition`, `positionEquals`), `app/ydoc-server/src/edits.ts` (both
conversions and the comparison) and `fileFormat.ts`,
`app/gui/src/providers/openedProjects/module/carryOver.ts`, `graphClipboard.ts`
(strip on copy and on paste).

- `home?: true`, `contacts?`, `earlier?` in the position value. In the file they
  go beside `vector`, new keys last; y is negated in `earlier` as in `vector`. A
  bad part drops that part only.
- A contact with a gap outside 0 to 32 is dropped on load. One that names no
  node is kept: the loader sees one node at a time (`edits.ts`), `derivePushes`
  ignores it, and the next layout edit removes it.
- The ids in contacts are external ids, as in `displaced.by`:
  `languageServerSession.ts` (where the file's metadata is applied) and the
  carry-over must treat them alike.
- `displaced` is read and written as today.

**Tests, failing first:** a round trip of each part and of all together; two
values that differ in one part only are not equal, and that alone is saved; a
file without them keeps its bytes; copy and paste without them; a replaced
session with them.

**What could go wrong:** any code that builds a position as `{ x, y, h }` loses
the parts without an error. Search for every object literal with `x` and `y`
that is set as `position`, and send them through `normalizePosition`.

## Step 5: a position that an undo removes

When two clients write the same node's position at the same moment and one
undoes, the key can disappear: `Y.UndoManager` deletes this client's value and
does not restore the older one past the other's (326 of 1,500 runs of a model).

**Files:** `graphDatabase.ts` and `graph.ts`. No write. The client keeps the
last known place of each placed node in memory. A node that is still in the
graph and loses its position through an undo or redo is drawn there, not handed
to the automatic placement, and the next layout edit of the client that undid
writes the place with its own changes. Other clients do not write it.

It must **not** be written back at once. That is an untracked write of a
position, and brings #1003 back: the undo manager skips a step without effect
and goes on to the next.

**Tests, failing first:**

- Two concurrent moves with the local one winning, an unrelated edit, undo
  twice, redo once: the redo brings back the move or nothing, and never the
  unrelated edit as well.
- 1,500 seeded runs of two documents that exchange updates late: every placed
  node has a place after each undo and redo, and nothing is written by it.
- An undo that removes a node's creation removes the node.

**What could go wrong:** the project is saved and closed before the next layout
edit. The file has no position then, and the node is placed as a new one.
Accepted; it needs two people moving one node at the same moment.

## Step 6: a drag is a draft

**Files:** `GraphEditor/nodesDragging.ts`,
`providers/openedProjects/graph/graph.ts` (`startNodesDrag`,
`dragNodePositions`, `endNodesDrag`).

- While dragging, nodes of the method are drawn at a draft, as a frame's lines
  are now. Nothing is written until the drop, which is one edit with an undo
  boundary before and after it.
- An outside move is noticed by the **saved** value. A node moved by someone
  else, or deleted, leaves the drag.
- The draft of a host with an open frame moves its frame with it.
- **Today's displacement goes on reading the saved places** of the dragged nodes
  until the drop, for frames and for argument rows. It reads `node.position` now
  (`graph.ts`, the `nodes` of `createDisplacement`), and would save a draft that
  a cancel does not take back.

**Visible:** only for another client, which sees the move at the drop.

**Tests, failing first:** a drag and its cancel write nothing, and leave no undo
step; a drop is one step, also after a pause of a second; a delete, a move and
an open from elsewhere during a drag; a pushed node dragged while a frame grows,
then cancelled: its saved place, its home and the picture are as before; the
frame and the edges follow the pointer. Playwright: the dragging, aligning and
frame specs.

**What could go wrong:** everything that reads the node database during a drag
must see the draft: edges, snap lines, selection, the edge of the frame.
`Node.position` stays the drawn place, so set it from the draft, in one place.

## Step 7: one way to move a node

**Files:** `graph.ts`, `selectionAlignment.ts`, `tidy/useGraphTidy.ts`,
`mcp/layoutHandlers.ts`, `collapseNodes.ts`, `composables/nodeCreation.ts`,
`mcp/nodeCreation.ts`, `GraphVisualization.vue` and `GraphNodes.vue` (the left
handle).

- One store function for one layout edit, with the shape of `layoutEdit`: what
  is opened, closed, removed and placed, and the caller's edit. Today's
  displacement works behind it, **once per edit**: a second layout in the same
  edit reads the graph from before it and writes an old place back.
  `setNodePosition` and `writeNodePositions` stop being exported. Frame lines
  still go to `setBodyNodePlaces`.
- The displacement leaves the `displaced` of the given nodes out of its input
  (the stray push of #742).
- The left handle gives size and horizontal move in one call, and never a
  vertical place.

**Tests, failing first:** the partial Align of #742; each caller makes one call
and one undo step; a collapse where a node is pushed by a collapsed node and by
one that stays. A test that searches the sources for other writes of `position`.

**What could go wrong:** nodes are created before they are in the graph
database. The function must take nodes that exist only in the edit, with an
estimated size.

## Step 8: sizes, apart from places, and their format

**Files:** `displacement.ts` (`nodeBox` moves to `nodeBox.ts`), `frames.ts`,
`tree.ts`, `edits.ts`, `fileFormat.ts`, `cachedAppearance.ts` (the sanitizers
and the comparison).

- A **new** function in `frames.ts` gives the extent of a host's frame without
  the host's place. `frameSize` stays as it is: it is `undefined` for a host
  that is not placed on purpose, so that the frame is laid out once it is.
- `cachedAppearance` can hold the last bare size and open size, in whole pixels.
  **Nothing writes them before step 9b,** so no file changes for something that
  nothing reads.

**Tests, failing first:** the extent is the same wherever the host is, and for a
host without a place; the sizes survive a round trip, and a malformed size drops
only itself; a file without them keeps its bytes.

## Step 9a: the store's side, behind an option

`createGraphStore` gets an option, off in the app. With it on, `position` is the
home. Nobody sees this step, and it does not need #879. The new values (`home`,
contacts, `earlier`) are written only with the option on.

**Files:** `graph.ts`, `graphDatabase.ts` (`Node.home`, contacts, earlier home),
`frames.ts`, `mcp/layoutTools.ts`, `mcp/editSession.ts`, new
`providers/openedProjects/graph/nodePlaces.ts`.

- **When it derives.** A layout function derives before it returns. Everything
  else (undo and redo, other clients, measurements, nodes added or removed when
  the graph is read again) is a normal watcher that runs before drawing. Never
  inside Yjs's integration.
- **Sizes.** A user's action, an undo and a redo use the new size at once. Only
  a shrink that comes from a **measurement** waits 500 ms. Nothing is written
  from a measurement.
- **Old methods:** as in the spec ("Files"). A user who edits before everything
  is measured does not wait.
- **MCP** waits for the measurement **before** the edit session holds its undo
  step (`editSession.ts`), and checks again when its turn comes. This goes for
  every tool that can be the first layout edit: move, arrange, add, remove,
  collapse, visualization.

**Tests, failing first,** all with the option on:

- The cases of `frameUndoReopen.test.ts`, with those added by #1020 (tall, wide
  and visualization bodies; a host removed; a half-typed function), and
  `frameUndoRandom.test.ts` without its exceptions.
- Every test that expects a pushed place in the metadata gets a twin that
  expects the home there and the place in `Node.position`:
  `frameVisualizationLayout`, `frameGrowth`, `frameHostMessage`,
  `frameMeasuredLayout`, `displacement`. The old ones stay with the option off
  until step 10.
- Two synced stores: move against move, close, delete, and a contact-only write
  against a move; sizes one pixel apart; undo on one side.
- A frame created with `+`, saved before it is measured, pushes after a reload
  (#1011).
- Old files: the picture before and after the first edit, its undo and redo; a
  first edit before the measurement; a method never shown keeps `displaced`; a
  method converted by another client; an old version restored.
- A pushed node copied, collapsed and carried over a new session. MCP reports
  the drawn places and counts what moved. A change of one size derives once.

**The exhaustive run.** Layouts: a column under the frame's host; two columns; a
host beside a node; two hosts one above the other. Each has a host A with a
frame, a node B with a visualization, and a neighbour N. Actions:

|     | Action                                                    | When   |
| --- | --------------------------------------------------------- | ------ |
| 1   | Open or close A's frame, and measure it                   | Always |
| 2   | The same, with the next action **before** the measurement | Always |
| 3   | Show or hide B's visualization                            | Always |
| 4   | Move N by a little                                        | Always |
| 5   | Drop N on the open frame                                  | A open |
| 6   | Move A by 40 px                                           | Always |
| 7   | Resize the frame                                          | A open |
| 8   | The body grows when it is measured                        | A open |
| 9   | Drag N away and cancel                                    | Always |

That is 2,856 valid sequences of one to four actions for each layout, 11,424 in
all. After each sequence: undo all, redo all. After **every** action, undo and
redo: homes are those of the first time, pictures too (with the sizes of now, if
the body grew since), no undo step is without effect, no frame lies on a node
that was clear of it, and nothing wrote a position outside a step. The clock is
Vitest's fake one, moved past 500 ms and 1 s at the end of the actions, of the
undos and of the redos. **Zero failures.**

From #1020's random test (about 30 ms for a sequence of twelve steps, three
times that on a busy machine) the whole run should take 6 to 20 minutes; the
limit is an hour. It runs with `EXHAUSTIVE=1`; the unit suite has the 192
sequences of up to two actions. Run it in full in 9a, 9c, 10 and 11, and give
the counts in the PR.

**What could go wrong:** _a feedback loop,_ since a frame's layout reads its
host's drawn place and the derivation reads the frame's size: use the extent of
step 8. _Two models in one store:_ the option is read in one place, where the
store chooses its layout functions, not in each of them.

## Step 9b: sizes written, and the first view

With the option on: the sizes of open and pushed nodes are written to
`cachedAppearance`, the first picture uses them, and the saved view and the
first fit wait until every node has a size.

**Files:** `composables/nodeAppearanceCache.ts`, `stores/persisted.ts`, the
initial view, `nodePlaces.ts`.

- A client writes a size only when its **own** value changed since it last
  computed it (the rule of `appearanceToWrite`).
- A size is removed by the client whose node stops being open or pushed.

**Tests, failing first:** two clients whose sizes differ by 5 px do not write in
turn; a pending node still gets its size; the first view with a full, a partial
and no cache; the number of writes in a session of opening and closing, stated
in the PR.

## Step 9c: the option on

**It is a feature:** a changelog entry, before and after pictures, a council
review, and the owner's yes on a build before it is merged. It needs the first
step of #879 (see "Argument rows").

**Files:** the option's default, the argument rows' sizes in `nodePlaces.ts`,
`CLAUDE.md`, `CHANGELOG.md`, and the specs. `frameUndoReopen.test.ts`
(`test.fails`) and `frameUndoReopen.spec.ts` (`test.fixme`) become ordinary
tests.

**Tests:** the exhaustive run again; the store tests of the argument rows with
the option on; Playwright: `graphNodeVisualization`, `tableVisualisation`,
`undoRedo`, align, spacing, tidy and all frame specs; a saved project with an
open frame opens without a jump.

**Acceptance:** the table of step 2 on the store; the budget measured in the app
with 500 nodes; no long task while a node is dragged that is not there on
`develop`.

**What could go wrong:** _old projects._ The first edit changes the metadata of
many nodes at once: one undo step, and one large diff of the file. The changelog
entry says so.

**The way back.** There is no automatic one, and the PR says so. The build
before 9c reads and keeps the new values (step 4), but takes a home for a place:
in every method whose layout was edited since, nodes that were pushed lie under
what is open. Closing it shows them, and no code and no node is lost. Going
forward again gives the right picture, also for nodes that were moved in between
(they have no mark, and are solved). Anyone who wants the old arrangement back
needs a version of the project saved before.

**The build for the owner,** what to try, and what to expect. First save a
version of the projects used.

1. Open a visualization in a column, then close it. _Everything returns._
2. Open a function's frame, drop a node on it, close the frame, open it again,
   then undo step by step (#1003). _The node goes back to where it was before
   the drop. Redo brings it all again._
3. Open a visualization and nudge the pushed node under it. Close the
   visualization. Put the node back in its old place. _The nodes below stay,
   stay again, and then the column closes up._
4. Open three things close together, in another order than usual. _The
   arrangement may differ from today's, and is the same in any order. Is it
   acceptable?_
5. Drop a node right beside an open frame, then make the frame bigger and
   smaller by its edge. _The node moves aside and comes back._
6. Drag an open node past its neighbours, slowly. _Nothing else moves until you
   let go._
7. Open an older project that has something open. Move one node, then undo. _It
   looks as you left it, before and after._
8. Save, close and reopen a project with an open frame. _Nothing jumps._
9. Tidy up, Align, and paste a few nodes near something open. _The nodes given
   are where they were put; nothing lands on another._
10. Paste a node that has its visualization open into a column. _The column
    makes room. Today it does not._
11. With a visualization open, type in that node until its row reaches the node
    beside it. _That node goes under the visualization. This is expected. Does
    it disturb you?_
12. Delete the line of an open node in the code editor. _The nodes it pushed go
    home. Today they stay._
13. Put a node in rows with neighbours beside and below it, then back on one
    line. _They move aside and come back._

## Step 10: the old code and the option go

**Files, removed:** `nodeDisplacement.ts`, `displacement.ts`,
`frameRelayout.ts`, the relayout of the argument rows, the option, and their
tests. `displaced` stays in `tree.ts`, `edits.ts` and `fileFormat.ts`, read only
by the solver, with a comment that says so.

- Every case of `displacement.test.ts`, `nodeDisplacement.test.ts` and
  `frameMeasuredLayout.test.ts` is either taken over, or named in the PR with
  the reason why it no longer applies.
- The tests that compared with today's function get today's numbers as fixed
  limits.
- The exhaustive run once more.
- The 2026-11-13 design gets a line that points to the new one.

## Step 11: the height set by hand

**Files:** `edits.ts`, `fileFormat.ts` (save `h`, as an optional key beside
`vector`), `nodePlaces.ts` (the height is part of the open size), `graph.ts`
(`setNodeHeight` is a layout edit), `GraphNode.vue` (it sends the height with
every movement of the handle: hold one undo step from press to release).

**Tests, failing first:** the height after a reload; a node made taller pushes
the ones below, they return, and it is one undo step; a file without a height
keeps its bytes; the exhaustive run, with a drag of the height handle as a tenth
action. **Visible,** so: a changelog entry and pictures.

---

## Argument rows (#879)

Its first step is on `feat/argument-rows`, not merged. It changes `graph.ts`,
`displacement.ts`, `frames.ts`, `frameLayout.ts`, `graphDatabase.ts`, `tree.ts`,
`edits.ts`, `fileFormat.ts` and `carryOver.ts`, and adds `rowsRelayout.ts`,
which holds the undo step open until the rows are measured and lays later
changes out off the undo stack.

- **Steps 1 to 3** need nothing from it. **Steps 4 to 9b** touch the same files:
  whichever merges second rebases, mostly in `graph.ts`.
- **Step 9c waits for it.** Otherwise the rows would have to make room in two
  ways at once. In 9c the measured box of a node in rows is its open size, and
  `rowsRelayout.ts` is no longer called.
- **Its bare size** is the first row: 32 px high, and as wide as the node was
  last measured on one line, else as wide as it is now. Otherwise opening the
  rows would turn a push from right to down.
- **So a node in rows has two sizes.** The first line is its bare size, for the
  direction of a push. The whole box is for what hangs below it. The store gives
  only one of them today (`bareSizeOf` in `graph.ts`).
- **What the store needs for it:** a hook in `LayoutRules` for the opening and
  closing of rows (now `changingRows`), so that an old method is converted and a
  smaller size counts at once; `bare` as a size that an edit can change
  (`PlacesChange`, `editIn`); and an `isMeasured` that knows how the node was
  measured, in rows or on one line, so that a size of the other kind is not
  taken for the present one.
- **Kept from it:** selecting a node must not change the size it is laid out
  for. That filter on the size moves to `nodePlaces.ts`.
- **To tell its author now:** the held step and the marks after an undo will go,
  so nothing else should be built on them.

## What is reused from #1020

- The harness: the app's undo manager in `frameStoreHarness.ts`, and
  `undoManager.onRestored`, which tells the store of an undo or redo (steps 5
  and 9a).
- The tests: `frameUndoRandom.test.ts`, and the cases added to
  `frameUndoReopen.test.ts` (test and spec).
- Not reused: `frameLaidOut`, `frameOpeningSteps.ts`, `continueStep`,
  `discardable`, and its changes to `frameRelayout.ts`. #1020 is closed when
  step 9c is merged.

## The tickets

| Ticket                         | Closed by                                                                                                        | Stays open                                                                |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| #1003, with both skipped tests | Step 9c                                                                                                          | –                                                                         |
| #1000                          | Step 9c (a pusher moved past the home)                                                                           | Pasting a group onto a frame; names in `case`: new tickets                |
| #742                           | Step 7: partial Align, drag end. Step 9c: collapse, paste, redundant write, both slips in `relayout`, most tests | Left handle at zero width; a window blur in a visualization's handle drag |
| #1029                          | Step 11                                                                                                          | –                                                                         |
| #1011                          | Step 9c: a frame saved before it is measured                                                                     | A frame closed by one client while the other wraps its call               |
| #982                           | Nothing                                                                                                          | All of it. The new tests must not add to its time-outs                    |

## Order of work

Steps 2, 4, 5, 6 and 8 can start at once, side by side. The first point to stop
and look is after step 2: if the limits of its table do not hold in real code,
the design is wrong somewhere, and nothing visible has been touched yet. The
second is the exhaustive run in step 9a: any failure is a reason not to merge,
not a limit to write down.
