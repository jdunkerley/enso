# Pushed nodes are derived: a node's saved position is its home

Date: 2026-12-30. Status: design, third version, after three reviews. Replaces
the saved state and the write path of `2026-11-13-node-displacement-design.md`
("today" below).

## Decisions

1. **The document holds homes only.** A node's saved `position` is the place
   where the user put it. Where it is drawn is its home plus a push.
2. **Each client computes the push** from the homes and the present sizes, and
   never writes it. `displaced` and every derived write of a position go.
3. **The push has no memory.** The same document and sizes give the same
   picture, whatever happened before.
4. **A contact can only take a push away or make its gap smaller.** So nothing
   that is saved, whatever it says, can make a loop or throw a node away.
5. **A drop is worked out once, when it ends.** It may give a new home to nodes
   that the user did not touch, by one rule (Settling). Such a node keeps its
   earlier home too, and goes back when it can.
6. **`Node.position` in memory stays the drawn position**, as it is for the
   lines in a frame. Readers do not change. Writers do.

## Why

`Y.UndoManager` does not restore a value that an untracked write has replaced. A
push written after its cause (a frame measured later, a widget growing) is such
a write. That is #1003. #1020 tried to repair around these writes, and a redo
could still leave a frame on a node. With no push in the document, undo, redo
and other clients have nothing to lose. Lines inside a frame already work this
way.

## The function

`derivePushes(nodes)`: pure, no Vue, no store. For each node it takes the home,
the bare box, the box with what is open on it (visualization, frame, message
under a frame, later rows and a height set by hand), whether it is fixed (an
input node), and its contacts. It returns the drawn places.

**Direction.** For a possible pusher P and a node N, from the homes, the first
that holds:

1. N starts at or below P's bare bottom edge: **down**.
2. N starts at or right of P's bare right edge: **right**.
3. N starts at least one row (32 px) below P's top: **down**.
4. Otherwise: no push.

**When.** P must be open, or itself pushed on that axis. The two must be in line
at home: their boxes, with what is open on them, share a column for down, or a
row for right. P does not push N right while N pushes P down.

**How far.** Until N is clear of P's drawn box by the gap: the smallest of 32
px, the distance between their bare boxes at home (never below 0), and the gap
of N's contact with P. On each axis the largest push wins.

**No loops.** A push down always goes to a strictly lower home, and a push right
to one strictly further right. Contacts cannot change a direction. So each axis
is one pass in the order of the homes: down first, then right.

A node with no home or no usable size neither pushes nor is pushed, and nothing
settles against it. Lines in a frame are not in the input: `layoutFrame` stays
their only writer.

## The position value

```ts
position: { x, y, h?, contacts?: { id, gap }[], earlier?: { x, y } }
```

All of it is **one value** under one key, so undo and two clients always give a
place together with what belongs to it. Places and gaps are whole pixels, gaps
rounded down.

**A contact** of N with P says where the user put N relative to something open:
`gap` is 0 to 32, or `null` for "does not push me".

- Contacts are made only by a drop (below).
- They go when N is moved, when P is moved, and when P is opened from closed.
- In every edit of the layout, a contact also goes if the node it names is gone,
  or is closed and at home.
- Exception to the last two: N lies on P's bare box. Then the contact stays.
- Undo brings contacts back with the edit that removed them. An id that changes
  (a line really replaced; most code edits keep it) loses them, and N may then
  be pushed.

A plain "does not push me", without a gap, was tried: when the open node later
grew, a node was newly covered in 13.2% of cases, against 2.7% with the gap and
19.5% today.

## Drops, settling and going back

`placeNodes(moves)` takes drawn places for any number of nodes at once. A drop
where nothing moved writes nothing. Otherwise, in one edit:

1. **Place.** Each moved node's home is the place where it was put. Its contacts
   and its earlier home go, and so do the contacts that name it. It counts as
   **placed**.
2. **Contacts.** Compute the picture. Where a placed node is really pushed, it
   gets a contact with that pusher: the distance to it as drawn, or `null` if
   that is negative. Otherwise, where a moved node pushes one that it did not
   push before the edit, in either direction, that one gets `null`: a pusher
   moved by hand pushes nothing new, as today. (For a pair that is both, the
   first rule counts.) Repeat until no push is left to answer.
3. **Settle.** Look at each node that is not placed and whose **drawn** place
   this edit changed. It settles if it would now
   - lie on a node that it was clear of before, or
   - be on the other side of a placed node that pushed it before.

   Only a placed node, or one whose drawn place this edit did not change, can be
   in the way. The one that was drawn highest settles first: its home becomes
   the place where it was drawn before the edit, or, if that is not free, 32 px
   below what is there. Its contacts go, its old home is kept as `earlier`
   (unless it has one), and it now counts as placed. Back to 2, until none is
   left.

4. **Go back.** Each node that had an `earlier` home before this edit, from the
   top: if, with that home, it would be drawn exactly there, on nothing, past
   nothing, and no other node would come to lie on another, it takes it, and
   `earlier` goes.

Every round makes a contact smaller, or places one more node for good, or uses
up an `earlier`. So it ends.

A node that did not move is never settled, also not when something is dropped on
it. Overlaps that are already there are not repaired.

**Closing or removing a pusher** runs 3 and 4 in the same edit. That replaces
today's "home taken".

**An example.** A column of closed nodes at y 0, 70, 140, 210, 280. A is opened:
B to E are drawn at 214, 278, 342, 406. B is moved 6 px to the right: C, D and E
settle where they are seen. A is closed: they stay, since B is still at 214,
where C and D would have to pass it. B is put back at 70: C, D and E go back to
140, 210 and 280.

**During a drag** nothing is written. The dragged nodes are drawn at the pointer
as drafts, as a frame's lines are today, and everything else stands still.
Cancelling, or dropping at the start, leaves no trace. The drop is worked out
from the **latest committed graph**, without the drafts. A dragged node that was
deleted meanwhile, or whose saved position was changed by someone else, is left
out of the move.

## Measured

A scratch prototype next to today's `relayout`, on random columns (nodes about
70 px apart, one in ten twice as high, 5 to 40 nodes, 1 to 4 open). It is a
model, not the store, and random columns are not real projects.

**Drops,** 4,000 of each kind; v2 1,500. "Passes" means that an untouched node
changes sides with another one. "Largest jump" is the 95th percentile, over the
drops, of the largest move of an untouched node. A cell is this version / today.

| Dropped                     | An untouched node lands on another | Any new overlap | An untouched node moves | Passes: v2 / v3 / today | Largest jump, px: v2 / v3 / today |
| --------------------------- | ---------------------------------- | --------------- | ----------------------- | ----------------------- | --------------------------------- |
| Closed, pushed; up to 60 px | 0 / 0.2%                           | 24.8 / 24.6%    | 35 / 69%                | 29 / 0.4 / 0.7%         | 1003 / 64 / 57                    |
| Open, pushed; up to 60 px   | 0.1 / 0.3%                         | 27.5 / 26.9%    | 36 / 84%                | 49 / 2.5 / 2.0%         | 950 / 290 / 212                   |
| Any open; up to 60 px       | 0 / 0.3%                           | 20.6 / 20.9%    | 70 / 90%                | 30 / 2.5 / 2.8%         | 892 / 319 / 189                   |
| Closed, far                 | 0 / 0.1%                           | 24.4 / 24.4%    | 37 / 38%                | 4.4 / 3.0 / 7.0%        | 96 / 71 / 180                     |
| Open, far                   | 0.1 / 0.6%                         | 27.8 / 28.2%    | 89 / 90%                | 71 / 68 / 70%           | 707 / 468 / 677                   |
| Three at once, up to 60 px  | 0.1 / 1.3%                         | 35.2 / 36.2%    | 46 / 72%                | 40 / 2.5 / 2.1%         | 1255 / 219 / 87                   |
| Three at once, far          | 0.1 / 4.5%                         | 40.4 / 42.9%    | 72 / 73%                | 40 / 35 / 42%           | 745 / 478 / 650                   |

**Whole sessions,** 300 graphs, 40 steps each, at most two nodes open, small
moves / any moves. At the end everything is closed.

|                                                            | v3 without going back | v3           | Today        |
| ---------------------------------------------------------- | --------------------- | ------------ | ------------ |
| Drops where an untouched node moves                        | 8.9 / 8.6%            | 9.7 / 9.9%   | 19.8 / 11.3% |
| Drops where one passes another                             | 0.2 / 1.8%            | 0.3 / 2.1%   | 0.4 / 4.3%   |
| Untouched nodes back at their first place                  | 74 / 81%              | **77 / 88%** | 70 / 83%     |
| Lowest node, px (579 at the start)                         | 914 / 1066            | 912 / 1049   | 903 / 1066   |
| Overlapping pairs                                          | 1.71 / 0.95           | 1.68 / 0.92  | 1.58 / 0.97  |
| A column of 10 comes back when the nudged node is put back | 0%                    | **100%**     | 100%         |

**The targets:**

| Target                                                      | Result                                                                                                |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1. A dropped node is drawn where it was dropped             | Met: always, also in 18,000 edits in long runs                                                        |
| 2. No more new overlaps than today                          | Met for untouched nodes. With the user's own overlaps, two rows of seven are 0.2 and 0.6 points above |
| 3. An untouched node moves no more often than today         | Met in every row                                                                                      |
| 4. No loops, whatever is saved                              | Met, by the rule, and in 20,000 random graphs with invalid contacts                                   |
| 5. Undo and redo exact; a drag out and back changes nothing | Met: 14,400 steps on a real `Y.UndoManager`, none wrong; the drag by rule                             |
| 6. No other home changes                                    | Met: moved, settled and returning nodes only                                                          |
| 7. No untouched node passes another more often than today   | **Not quite:** two rows of seven are above, by 0.5 and 0.4 points                                     |
| Largest jump (reported, not a target)                       | **Longer than today** in small moves, most of all of open and of several nodes; shorter in far moves  |

**The picture after opening,** 2,000 layouts for each row:

| Open | Same as today | Today depends on the order of opening | An open node over another: design / today |
| ---- | ------------- | ------------------------------------- | ----------------------------------------- |
| 1    | 100%          | 0%                                    | 0 / 0%                                    |
| 2    | 93.6%         | 11.8%                                 | 1.7 / 4.7%                                |
| 3    | 87.3%         | 24.3%                                 | 2.6 / 8.7%                                |
| 4    | 78.0%         | 36.3%                                 | 4.8 / 12.2%                               |

What is left in the last column: an open node that is itself pushed right can
cover one that was not in line at home. Accepted.

**Cost,** 500 nodes: the function takes 1.5 ms with 10 open and 6 ms with 100 in
dense columns. A drop that compares only the nodes whose place changed took 1.2
ms (median, 10 open) in the reviewer's prototype; comparing all pairs took 200
ms in this one.

## What the user will see differently

1. **Several open nodes** give another picture than today in 6, 13 and 22% of
   layouts with two, three and four open. It no longer depends on the order of
   opening, and has fewer overlaps.
2. **Undo and redo** always restore the picture. (A size that changed meanwhile
   counts.)
3. **A node dropped on or beside something open** moves less often when that
   grows (28%, today 66%), and always comes back when it shrinks.
4. **After a small move of a pushed node** its followers stay where they are
   seen (in half of such moves some node settles). They go back once that lands
   on nothing and passes nothing; today they go back when the pusher closes, and
   step aside if they must.
5. **A pusher moved past a node's home** lets it go home (#1000), unless it
   would land on something.
6. **At a threshold** a push can turn from right to down: when something open is
   widened, or a pusher moved by a few pixels. A 20 px handle drag moves a node
   by more than 60 px in 1.4% of cases, today 0.7%.
7. **Typing in an open node** until its row reaches the node beside it ends the
   push to the right, and that node is then drawn under the visualization. Today
   it stays clear. Nothing repairs it until one of the two is moved or closed.
   How often is not measured.
8. **A node pasted or created with its visualization open** makes room. Today it
   does not.
9. **A pusher that goes away** through the code editor, a version restore or
   another client lets go of its nodes. Today they stay pushed.
10. **On another client,** a dragged node moves when it is dropped, not on the
    way.

8 and 10 are defaults of this design, not questions.

## Two clients

- **Sizes.** Each client uses its own. A pixel of difference is normally a pixel
  in the picture, but at a threshold the two can draw a node in two different
  places. Neither writes.
- **Edits at the same moment.** For each node the last `position` wins as a
  whole. With two random edits merged, two nodes that neither user touched
  overlapped in 0.5%, and the node dropped last was drawn elsewhere in 13%,
  since the other edit opened or moved something next to it. The picture is
  always a valid one. An overlap stays until a user moves something.
- **A contact is written with the whole position.** So one client's drop beside
  N can beat another client's move of N at the same moment, and N goes back.
  That is the price of one value. It needs a test, and is as rare as two edits
  of one node.

## The first picture

The function needs sizes, and they are known only after drawing. So the last
bare size and open size of each open or pushed node are saved with
`cachedAppearance`: derived data, off the undo stack, read only until the node
is measured. The saved view and the first fit wait until every node has a size,
measured or cached. With no cache, nodes jump once when the sizes arrive. A
frame's size is computed without its host's place (today `layoutOf` takes both).

## Files

**New files:** the position value as above. A contact that names its own node or
none, or has a gap outside 0 to 32, is dropped on load.

**Old projects keep their picture.** Homes alone gave the same picture in 87% of
layouts with three nodes opened, and in 40% after nodes were moved close to open
ones as well. So the client **solves for the saved picture**: start with
`displaced.home` where the position is within 1 px of `displaced.at`, else with
the position. While a node is not drawn at its saved place, the highest such
node first: weaken the contacts that push it too far; if that is not enough,
take the saved place as its home, with the old one as `earlier`.

|                                                       | Opened only  | Opened and moved |
| ----------------------------------------------------- | ------------ | ---------------- |
| Same first picture                                    | 100%         | 100%             |
| Pushed nodes home again after closing: design / today | 99.9 / 99.7% | 78.1 / 78.2%     |
| Newly covered when something grows: design / today    | 2.3 / 2.0%   | 4.5 / 1.2%       |

**When it is written:** with the user's first edit of the layout in that method,
in the same undo step. Nothing is written by a measurement.

- A position written by the new version carries a mark, `home: true`, in the
  file too, as places in a frame carry `inFrame`. A method is old while one of
  its placed nodes has no mark.
- For an old method the client solves once, when every node is measured, and
  keeps the result in memory. Until then it draws the saved positions.
- The first layout edit writes the solved values of all its nodes, marked, and
  then does its own work. Undoing it brings the old values back, and the result
  in memory still fits them.
- The server does not convert. It keeps `displaced` in the document and writes
  it back as it is, so a method that was never shown or edited keeps its old
  values through every save.
- Restoring an old version simply gives an old method again.

This is in proportion: one more pure function, one check at the first edit, and
`displaced` stays in the file format as something only read by the solver.

**An older IDE opening a new file** draws every node at its home, under what is
open. Nothing is lost. Accepted: there are no older builds in use.

## What reads and writes positions

**Read the drawn place, unchanged:** edges, ports, selection, fit all, the
component browser, scroll bars, MCP reads. (There is no minimap.)

**Change:**

- **Dragging, arrow keys:** drafts, then one `placeNodes`. An outside move is
  noticed by the saved value, since a draft hides `node.position`, which
  `nodesDragging.ts` compares now. The drop is a step of its own, with the
  boundaries before and after that `holdStep` gives now.
- **Align, spacing, tidy up, MCP `move_nodes` and `arrange_nodes`:** one
  `placeNodes` with every node given, moved or not. The store derives again
  before the call returns, so that MCP counts what really moved.
- **Making nodes** (browser, paste, upload, MCP add): the new nodes are placed
  nodes of the creating edit, with the estimated size used today. Paste, a place
  under the pointer and a fixed place can lie on other nodes on purpose; these
  do not move for a closed one.
- **Automatic placement** (`local:autoLayout`, off the undo stack) writes the
  new node's own position only, never another node's.
- **Left visualization handle:** not a drop. It changes the size and the
  horizontal home by the same amount, once per gesture. The vertical home and
  the contacts stay, so a push is never taken for a place.
- **Clipboard:** copies drawn places. Contacts and earlier homes are removed on
  copying and on pasting.
- **Collapse:** in its one edit, the call and the new output are placed, and the
  nodes in the function take their drawn places as homes, with nothing else.

## The alternative: write every push with its cause

Keep positions in the document, and write each push in the transaction of its
cause.

**For it:** readers and files are unchanged, there is no first-picture cache,
there are no threshold jumps, and today's pictures stay. For a size that is
known at the action it is right.

**Against it:** a frame is measured after it opens, a widget grows when the
engine answers, a message appears. These need an undo step held open, which
swallows what the user does meanwhile, or an untracked write, which is the
defect. Two clients that measure differently write in turn. Each new source of
size (#879, #1029) needs the same care.

**Recommended: derive.**

## Steps

1. **The pure parts:** `derivePushes`, `placeNodes` on plain data, the solver,
   with their tests. Not used yet.
2. **One write path:** every move goes through one store function, with today's
   displacement behind it; drags become drafts; `nodeBox` and the frame's size
   are separated from positions; sizes are cached. Visible: difference 10. Fixes
   the partial Align of #742.
3. **The switch:** the meaning of `position`, the derivation in the store, the
   solver, the old code removed. Closes #1003 and #1000.
4. **The height set by hand** is saved and part of the open size. Closes #1029.
5. **Argument rows (#879)** give their box as an open size. The "Making room"
   part of that design is then to be shortened.

#1020 is not merged. Its random test and store cases go into step 3.

## The tickets

- **#1003:** closed by step 3.
- **#1000:** the main item closed by step 3. Pasting a group onto a frame, and
  names in `case`, need tickets of their own.
- **#742:** partial Align, drag end in two transactions: step 2. Collapse,
  paste, redundant write, the two slips in `relayout`: step 3. The left handle
  at zero width, and a window blur during a visualization's handle drag, stay
  open.
- **#1029:** closed by step 4.

## For the plan

- **Tests, pure:** the seven targets and the largest jump, with fixed seeds,
  against today's function until step 3; every layout named in the reviews;
  group drops; widths one pixel either side of each threshold; fractions;
  invalid contacts; the solver on random old states; a cost budget of 5 ms for
  the function and 10 ms for a drop (500 nodes, 10 open).
- **Tests, store:** every sequence of up to four actions in four layouts, then
  undo all and redo all, comparing homes and pictures after each step and after
  the 500 ms and 1 s timers, with zero failures; #1020's random sequences
  without their exceptions; cancelled drags; a drag that meets a delete, a move
  and an open from elsewhere; the first edit of an old method, undone and
  redone.
- **Tests, two synced stores:** move against move, close, delete, and a
  contact-only write against a move; sizes one pixel apart; one of them undoing.
- **No derived writes:** a write of `position` outside an undo step fails the
  test, except the first placing of a new node.
- **Files:** save, reload, session replacement, a method that is never shown.
  `carryOver.ts` takes the new value; both cache sanitizers (GUI and `edits.ts`)
  learn the sizes.
- **Playwright:** the specs of today's design and the frame specs;
  `frameUndoReopen` becomes an ordinary test.
- **Graph database:** the value is read wherever positions are now (new nodes,
  removed metadata, a replaced root, a line moving between method and frame).
  "Not placed" stays `Infinity`.
- **No synchronous watcher on the AST** for the derivation before `placeNodes`
  returns: call it after the transaction.
- **The stale-frame timer** (`staleFrameMetadata.ts`) still clears `frame` off
  the undo stack. Undo can bring a function back with its frame closed. It
  cannot harm a position. Excepted by name in the tests.
- **Contacts made in a middle round** are saved as they are at the end; the rule
  for every edit removes those without a reason.

## Questions for the owner

1. **Undo and redo will always restore the layout exactly. In return, some
   crowded graphs, with several things open close together, are arranged
   differently from today. Is that all right?** Recommended: yes. With one thing
   open nothing changes.
2. **When you nudge a node that is pushed down, the nodes below it stay where
   you see them, even after you close what pushed them. They go back when their
   old places are free again, for example when you put the node back. Is that
   all right?** (The example above shows it.) Recommended: yes. If they went
   back at once, they would jump over the node you moved.

Old projects open with the picture they were saved with, so they are not a
question.
