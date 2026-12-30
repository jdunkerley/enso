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

**Order:** eleven steps, one PR each. Steps 1 to 8 do not change what a single
user sees. Step 9 switches the behaviour. Step 10 removes the old code. Step 11
adds the height set by hand.

| Step | What                                 | Needs               | Closes                                                    |
| ---- | ------------------------------------ | ------------------- | --------------------------------------------------------- |
| 1    | `derivePushes`                       | –                   | –                                                         |
| 2    | `placeNodes` on plain data           | 1                   | –                                                         |
| 3    | The solver for old projects          | 1, 2                | –                                                         |
| 4    | The position value and the files     | –                   | –                                                         |
| 5    | Undo never removes a position        | –                   | –                                                         |
| 6    | A drag is a draft                    | –                   | –                                                         |
| 7    | One way to move a node               | 6                   | partial Align, drag end (#742)                            |
| 8    | Sizes: apart from places, and cached | 7                   | –                                                         |
| 9    | **The switch (feature)**             | 1 to 8, #879 step 1 | #1003, #1000 (main item), most of #742, one item of #1011 |
| 10   | The old code goes                    | 9                   | –                                                         |
| 11   | The height set by hand               | 9                   | #1029                                                     |

## Global constraints

- `frameLayout.ts` stays the only writer of the absolute position of a line in a
  frame. The derivation becomes the only writer of `Node.position` for the nodes
  of the method.
- Never watch the AST, or anything derived from it, with `flush: 'sync'`.
- No write of a `position` outside an undo step, except the first placing of a
  new node (`local:autoLayout`) and the value put back after an undo (step 5).
- The pure files import no Vue, no store and no AST.
- Homes, earlier homes and gaps are whole pixels; gaps are rounded down.
- New test files are also checked with
  `vue-tsc --noEmit -p tsconfig.app.vitest.json`; no new errors in them (that
  config is not in CI, #982).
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

**What could go wrong:** the random columns must be those of the spec (about 70
px apart, one in ten twice as high). Keep the generator in
`__tests__/randomColumns.ts`, for steps 2, 3 and 9.

## Step 2: `placeNodes` on plain data

**Files:** new `GraphEditor/nodePlacing.ts` with test and bench.

- `placeNodes(before, moves)`: a drop, a tidy, a paste.
- `afterChange(before, after)`: nodes were opened, resized, closed or removed.

Nodes are `PushNode`s with `earlier?`. Both return a map of what the edit
changes, by node: home, contacts and earlier home.

The map is empty when nothing changes. Opening and resizing settle nothing;
closing and removing do.

**Tests, failing first.** Named cases. Nodes are 100 x 32 unless given, "open"
is 200 x 182 in all unless given, and a place is `x, y` or, in a column at x 0,
only `y`:

| Case                                                                                              | Result                           |
| ------------------------------------------------------------------------------------------------- | -------------------------------- |
| Column 0, 70, 140, 210, 280. Open A, B 6 px right                                                 | C, D, E stay at 278, 342, 406    |
| Then close A                                                                                      | Nothing moves                    |
| Then B back to 70                                                                                 | C, D, E at 140, 210, 280         |
| Column 0, 74, 150, 226. Open A, B up 20                                                           | B 194, C 278, D 342              |
| A 0, N 100, X aside. Open N, X to 150, close N, open A                                            | N 214, X 264: no overlap         |
| A 0,0, B 0,70, C 0,140, 150 wide, open 300 x 182. Open A and C, B to 6,214, close A, B to 200,150 | B stays at 200,150               |
| A 0,0 open 300 x 182, N 200,0, both 150 wide. A right by 49, or by 51                             | N at 350, or at 383: never below |
| P 0 open, N dropped at 192, P grows by 40, P moved to 0,300                                       | P at 300, N back at 192: no loop |
| Drop at the present place                                                                         | Empty result                     |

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

**What could go wrong:** no solution. Then the saved places become the homes and
every push on them gets a `null` contact: the picture is right, and nothing
returns. Assert that this never happens in the random run.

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
- A contact that names its own node or no node, or has a gap outside 0 to 32, is
  dropped on load.
- `displaced` is read and written as today.

**Tests, failing first:** a round trip of each part and of all together; two
values that differ in one part only are not equal, and that alone is saved; a
file without them keeps its bytes; copy and paste without them; a replaced
session with them.

**What could go wrong:** any code that builds a position as `{ x, y, h }` loses
the parts without an error. Search for every object literal with `x` and `y`
that is set as `position`, and send them through `normalizePosition`.

## Step 5: undo never removes a position

Today, when two clients write the same node's position at the same moment and
one undoes, the key can disappear: `Y.UndoManager` deletes this client's value
and does not restore the older one past the other's (326 of 1,500 runs of a
model).

**Files:** `app/gui/src/providers/openedProjects/module/module.ts`: after an
undo or redo, a node that is still in the module, had a position before, and has
none now, gets that value back, off the undo stack. `undoManager.onRestored`
from #1020 is the hook.

**Tests, failing first:** two documents that exchange updates late, 1,500 seeded
runs: no position missing after any undo or redo; the other client's value is
not replaced more often than without this. A node whose position the undo
removes on purpose (its first placing) stays without one.

**What could go wrong:** the last sentence. A step that gave the node its first
position must be told from the defect: put back only when the undone step also
held an older value.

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

**Visible:** only for another client, which sees the move at the drop.

**Tests, failing first:** a drag and its cancel write nothing, and leave no undo
step; a drop is one step, also after a pause of a second; a delete, a move and
an open from elsewhere during a drag; the frame and the edges follow the
pointer. Playwright: the dragging, aligning and frame specs.

**What could go wrong:** everything that reads the node database during a drag
must see the draft: edges, snap lines, selection, the edge of the frame.
`Node.position` stays the drawn place, so set it from the draft, in one place.

## Step 7: one way to move a node

**Files:** `graph.ts`, `selectionAlignment.ts`, `tidy/useGraphTidy.ts`,
`mcp/layoutHandlers.ts`, `collapseNodes.ts`, `composables/nodeCreation.ts`,
`mcp/nodeCreation.ts`, `GraphVisualization.vue` (the left handle).

- One store function, `placeNodes(moves, edit?)`, behind which today's
  displacement still works. `setNodePosition` and `writeNodePositions` stop
  being exported. Frame lines still go to `setBodyNodePlaces`.
- The displacement leaves the `displaced` of the given nodes out of its input
  (the stray push of #742).
- The left handle gives size and horizontal move in one call, and never a
  vertical place.

**Tests, failing first:** the partial Align of #742; each caller makes one call
and one undo step. A test that searches the sources for other writes of
`position`.

**What could go wrong:** nodes are created before they are in the graph
database. `placeNodes` must take nodes that exist only in the edit, with an
estimated size.

## Step 8: sizes, apart from places, and cached

**Files:** `displacement.ts` (`nodeBox` moves to `nodeBox.ts`), `frames.ts` (the
extent of a frame without its host's position), `cachedAppearance.ts` and
`composables/nodeAppearanceCache.ts`, `edits.ts`, `fileFormat.ts`, `tree.ts`.

- `cachedAppearance` gains the last bare size and open size, for nodes that are
  open or pushed, in whole pixels, written only when they differ by more than a
  pixel.
- Nothing reads them yet.

**Tests, failing first:** the extent of a frame is the same wherever its host
is; the sizes survive a save, and a malformed size drops only itself; two
clients with sizes one pixel apart do not write in turn.

**What could go wrong:** the cache skips pending nodes and lines of a frame; a
host must still get its size. More writes of metadata: count them in a session
of opening and closing, and state the number.

## Step 9: the switch

**It is a feature.** It needs a changelog entry, before and after pictures, a
council review, and the owner's yes on a build (below) before it is merged.
Before it starts, #879's first step must be merged (see "Argument rows").

**Files:** `graph.ts`, `graphDatabase.ts` (`Node.home`, contacts, earlier home),
`frames.ts`, new `providers/openedProjects/graph/nodePlaces.ts` (the store's
side), `stores/persisted.ts` and the initial view (wait for sizes),
`mcp/layoutTools.ts`, `CLAUDE.md`, `CHANGELOG.md`.

- `position` is read as the home. `nodePlaces.ts` feeds `derivePushes` and is
  the only writer of `Node.position` for the method's nodes. It derives again
  after each layout edit, before the call returns.
- Opening, closing, resizing and removing go through `afterChange`, moves
  through `placeNodes`, in the caller's edit.
- A frame that shrinks delays its **size** by 500 ms, on this client. No layout
  is written from a measurement.
- Old methods: solve when every node is measured, keep in memory, check against
  the present input, and write with the first layout edit (spec, "Files"). MCP
  waits for the measurement within its deadline.
- The first picture uses the cached sizes.
- `displacement.ts`, `frameRelayout.ts` and the relayout of the argument rows
  are no longer called.

**Tests, failing first:**

- `frameUndoReopen.test.ts` (`test.fails`) and `frameUndoReopen.spec.ts`
  (`test.fixme`) become ordinary tests.
- From #1020: `frameUndoRandom.test.ts` with its generator, without the
  exceptions for growth after a later step, and the cases of
  `frameUndoReopen.test.ts` (tall, wide and visualization bodies; a host
  removed; a half-typed function).
- **Exhaustive:** every sequence of up to four actions in four layouts, then
  undo all and redo all, homes and pictures compared after each step and again
  after the 500 ms and 1 s timers. **Zero failures.** It is too long for the
  unit suite: run up to two actions there, and all of it with `EXHAUSTIVE=1`
  before the merge; report the counts.
- No write of `position` outside an undo step, in both. A pushed node copied,
  collapsed and carried over a new session.
- Two synced stores: move against move, close, delete, and a contact-only write
  against a move; sizes one pixel apart; undo on one side.
- A frame created with `+`, saved before it is measured, pushes after a reload
  (#1011).
- Old files: the picture before and after the first edit, its undo and redo; a
  method never shown keeps `displaced`; a method converted by another client;
  restoring an old version.
- MCP: `move_nodes` and `arrange_nodes` report the drawn places and count what
  moved.
- Playwright: `graphNodeVisualization`, `tableVisualisation`, `undoRedo`, align,
  spacing, tidy and all frame specs; a saved project with an open frame opens
  without a jump.

**Acceptance:** the table of step 2 on the store; the exhaustive run; the budget
measured in the app with 500 nodes; no long task while a node is dragged that is
not there on `develop`.

**What could go wrong:**

- _A feedback loop:_ a frame's layout reads its host's drawn place, and the
  derivation reads the frame's size. Step 8 makes the size independent of the
  place; a test asserts that one change of size derives once.
- _A half-updated tree:_ the derivation runs inside Yjs's integration. Run it
  after the transaction, from the store.
- _Old projects:_ the first edit changes many nodes' metadata at once. It is one
  undo step, and the diff of the file is large once. Say so in the changelog
  entry.

**The build for the owner,** and what to try:

1. Open a visualization in a column, then close it. Everything returns.
2. Open a function's frame, drop a node on it, close the frame, open it again,
   then undo step by step (#1003). The node returns to where it was before the
   drop. Redo it all.
3. Open a visualization and nudge the pushed node under it a little. The nodes
   below stay. Close the visualization, put the node back in its old place: the
   column closes up.
4. Open three things close together, in a different order than usual. Does the
   arrangement look acceptable?
5. Drop a node right beside an open frame, then make the frame bigger and
   smaller by its edge.
6. Drag an open node past its neighbours, slowly. Nothing moves until you let
   go.
7. Open one of your older projects that has something open. It should look as
   you left it. Move one node, then undo.
8. Save, close and reopen a project with an open frame. Nothing should jump.
9. Tidy up, Align, and paste a few nodes near something open.
10. Put a node in rows with neighbours beside and below it, then back on one
    line.

If it must be taken back after the merge: files saved by it show nodes at their
homes in the older code. Keep the build of the commit before it, and say so in
the PR.

## Step 10: the old code goes

**Files, removed:** `nodeDisplacement.ts`, `displacement.ts`,
`frameRelayout.ts`, the relayout of the argument rows, and their tests.
`displaced` stays in `tree.ts`, `edits.ts` and `fileFormat.ts`, read only by the
solver, with a comment that says so.

- Every case of `displacement.test.ts`, `nodeDisplacement.test.ts` and
  `frameMeasuredLayout.test.ts` is either taken over, or named in the PR with
  the reason why it no longer applies.
- The tests that compared with today's function get today's numbers as fixed
  limits.
- The 2026-11-13 design gets a line that points to the new one.

## Step 11: the height set by hand

**Files:** `edits.ts`, `fileFormat.ts` (save `h`, as an optional key beside
`vector`), `nodePlaces.ts` (the height is part of the open size), `graph.ts`
(`setNodeHeight` is a layout edit).

**Tests, failing first:** the height after a reload; a node made taller pushes
the ones below, they return, and it is one undo step; a file without a height
keeps its bytes. **Visible,** so: a changelog entry and pictures.

---

## Argument rows (#879)

Its first step is on `feat/argument-rows`, not merged. It changes `graph.ts`,
`displacement.ts`, `frames.ts`, `frameLayout.ts`, `graphDatabase.ts`, `tree.ts`,
`edits.ts`, `fileFormat.ts` and `carryOver.ts`, and adds `rowsRelayout.ts`,
which holds the undo step open until the rows are measured and lays later
changes out off the undo stack.

- **Steps 1 to 3** need nothing from it. **Steps 4 to 8** touch the same files:
  whichever merges second rebases, mostly in `graph.ts`.
- **Step 9 waits for it.** Otherwise the rows would have to make room in two
  ways at once. In step 9 the measured box of a node in rows is its open size,
  and `rowsRelayout.ts` is no longer called.
- **Its bare size** is the first row: 32 px high, and as wide as the node was
  last measured on one line, else as wide as it is now. Otherwise opening the
  rows would turn a push from right to down.
- **Kept from it:** selecting a node must not change the size it is laid out
  for. That filter on the size moves to `nodePlaces.ts`.
- **To tell its author now:** the held step and the marks after an undo will go,
  so nothing else should be built on them.

## What is reused from #1020

- The harness: the app's undo manager in `frameStoreHarness.ts`, and
  `undoManager.onRestored`.
- The tests: `frameUndoRandom.test.ts`, and the cases added to
  `frameUndoReopen.test.ts` (test and spec).
- Not reused: `frameLaidOut`, `frameOpeningSteps.ts`, `continueStep`,
  `discardable`, and its changes to `frameRelayout.ts`. #1020 is closed when
  step 9 is merged.

## The tickets

| Ticket                         | Closed by                                                                                                       | Stays open                                                                |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| #1003, with both skipped tests | Step 9                                                                                                          | –                                                                         |
| #1000                          | Step 9 (a pusher moved past the home)                                                                           | Pasting a group onto a frame; names in `case`: new tickets                |
| #742                           | Step 7: partial Align, drag end. Step 9: collapse, paste, redundant write, both slips in `relayout`, most tests | Left handle at zero width; a window blur in a visualization's handle drag |
| #1029                          | Step 11                                                                                                         | –                                                                         |
| #1011                          | Step 9: a frame saved before it is measured                                                                     | A frame closed by one client while the other wraps its call               |
| #982                           | Nothing                                                                                                         | All of it. The new tests must not add to its time-outs                    |

## Order of work

Steps 1, 4, 5 and 6 can start at once, side by side. The first point to stop and
look is after step 2: if the limits of its table do not hold in real code, the
design is wrong somewhere, and nothing visible has been touched yet. The second
is the exhaustive run in step 9: any failure is a reason not to merge, not a
limit to write down.
