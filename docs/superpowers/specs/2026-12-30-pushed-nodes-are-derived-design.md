# Pushed nodes are derived: a node's saved position is its home

Date: 2026-12-30. Status: design, second version, after two reviews. Replaces
the saved state and the write path of `2026-11-13-node-displacement-design.md`
("today" below).

## Decisions

1. **The document holds homes only.** A node's saved `position` is the place
   where the user put it. Where it is drawn is its home plus a push.
2. **Each client computes the push** from the homes and the present sizes, and
   never writes it. `displaced` and every derived write of a position go.
3. **The push has no memory.** The same homes, contacts and sizes give the same
   picture, whatever happened before.
4. **A contact can only take a push away or make its gap smaller.** So nothing
   that is saved, whatever it says, can make a loop or throw a node away.
5. **A drop is worked out once, when it ends,** from the state before the drag.
   It may give a new home to nodes that the user did not touch, by one rule only
   (Settling).
6. **`Node.position` in memory stays the drawn position**, as it is for the
   lines in a frame. Readers do not change. Writers do.

## Why

`Y.UndoManager` does not restore a value that an untracked write has replaced. A
push written after its cause (a frame measured later, a widget growing) is such
a write. That is #1003. #1020 tried to repair around these writes, and a redo
could still leave a frame on a node. With no push in the document, undo, redo
and other clients have nothing to lose.

Lines inside a frame already work this way: `layoutFrame` draws a line below its
saved place when one above it grows.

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
at home (columns for down, rows for right). P does not push N right while N
pushes P down: one of the two moves is enough.

**How far.** Until N is clear of P's drawn box by the gap: 32 px, or the
distance between them at home if that is smaller, or the gap of N's contact with
P if that is smaller. On each axis the largest push wins.

**No loops.** A push down always goes to a node with a strictly lower home, and
a push right to one strictly further right. Contacts cannot change a direction.
Each axis is therefore one pass in the order of the homes: down first, then
right. In 20,000 graphs with random contacts, invalid ones included, every place
was finite and none was above or left of its home.

A node with no home yet is left out. Lines in a frame are not in the input:
`layoutFrame` stays their only writer.

## Contacts

N can hold contacts: `{ id, gap }`, where `gap` is 0 to 32, or `null` for "does
not push me". They say where the user put N relative to something open.

- **Made** only by a drop, for a P that would push N away from where it is to be
  drawn: the distance to P as drawn, or `null` when N is not clear of P in P's
  direction.
- **They go** when N is moved, when P is moved, or when P is opened from closed
  (unless N lies on P's bare box). Reopened, P then pushes what is in its way,
  as today. Nothing else ends them: closing a part of P, a push on P that ends,
  or P being deleted leaves them alone. They do nothing while P is closed and at
  home, or gone, and are right again when an undo brings P back.
- **An id that changes** (a line really replaced; most code edits keep it)
  leaves a contact that names nobody. N may then be pushed.
- **They are saved inside the `position` value,** not under a key of their own.
  Undo and two clients then always give a place together with its own contacts.
- They do not pile up: 3.7 per graph on average over 18,000 random edits.

A contact with a gap costs one number more than a plain "does not push me", and
is worth it: when the open node later grew, some node was newly covered in 3.3%
of cases, against 13.2% without the gap and 19.9% today.

## Drops, and settling

`placeNodes(moves)` takes drawn places for any number of nodes at once. A drop
where nothing moved writes nothing. Otherwise, in one edit:

1. Each moved node's home is the place where it was put. Its contacts go, and so
   do the contacts that name it.
2. Compute the picture. Wherever a **placed** node is pushed, give it a contact
   with that pusher. Where a moved node pushes one that it did not push before,
   give that one a `null` contact: a pusher moved by hand pushes nothing new, as
   today. Repeat until neither happens.
3. **Settling.** If a node that nobody moved would now lie on a node that it was
   clear of before the edit, it takes the place where it was drawn before the
   edit as its home. If that place is not free either, it goes below what is
   there, 32 px clear. It now counts as placed. Go back to 2, the highest node
   first, until there is none.

Each round of settling places one more node for good, so it ends (at most 20
rounds in the runs below).

**Closing or removing a pusher** runs step 3 too, in the same edit. That is
today's "home taken": a node that would return onto something put there
meanwhile steps clear. If that something is moved away first, the node still
finds its home.

**During a drag** nothing is written. The dragged nodes are drawn at the pointer
as drafts, as a frame's lines are today, and everything else stands still.
Cancelling, or dropping at the start, leaves no trace and no undo step.

**Homes and gaps are whole pixels,** as in the file, so a reload cannot change a
direction.

## Measured

A scratch prototype of the function and of `placeNodes`, next to today's
`relayout`, on random columns (nodes about 70 px apart, one in ten twice as
high, 5 to 40 nodes, 1 to 4 open). It is a model, not the store, and random
columns are not real projects.

**Drops,** 2,000 of each kind. Each cell is design / today.

| Dropped                     | Drawn elsewhere | An untouched node lands on another | Any new overlap | An untouched node moves | Homes of others changed |
| --------------------------- | --------------- | ---------------------------------- | --------------- | ----------------------- | ----------------------- |
| Closed, pushed; up to 60 px | 0 / 0           | 0 / 0.1%                           | 25.3 / 24.9%    | 57.9 / 68.8%            | 50%                     |
| Open, pushed; up to 60 px   | 0 / 0           | 0 / 0.2%                           | 26.9 / 26.6%    | 64.5 / 83.5%            | 72%                     |
| Any open; up to 60 px       | 0 / 0           | 0 / 0.3%                           | 21.2 / 21.4%    | 82.8 / 89.9%            | 39%                     |
| Closed, far                 | 0 / 0           | 0 / 0.1%                           | 24.6 / 24.6%    | 38.9 / 39.2%            | 3%                      |
| Open, far                   | 0 / 0           | 0 / 0.5%                           | 27.0 / 27.1%    | 90.0 / 90.5%            | 14%                     |
| Three at once, up to 60 px  | 0 / 0           | 0 / 1.2%                           | 34.8 / 35.6%    | 65.7 / 72.3%            | 58%                     |
| Three at once, far          | 0 / 0           | 0 / 5.5%                           | 39.4 / 42.5%    | 72.7 / 73.0%            | 18%                     |

"Any new overlap" is nearly all the user's own: the node was dropped on another
one. In the first row the design is 0.4 points above today (8 drops in 2,000),
with no untouched node in any of them.

**After a drop on or near something open,** 2,000 cases:

|                                                                        | Design | Today        |
| ---------------------------------------------------------------------- | ------ | ------------ |
| The dropped node moves when everything closes                          | 0%     | not measured |
| All other nodes are back at their old places when everything is closed | 52.6%  | 48.7%        |
| Two untouched nodes overlap when everything is closed                  | 0.1%   | 0.9%         |
| The dropped node moves when the open one grows                         | 26.9%  | 65.8%        |
| Growing and shrinking back changes the picture                         | 0%     | 56.0%        |

**The picture after opening,** 2,000 layouts for each row:

| Open | Same as today | Nodes in the same place | Today depends on the order of opening | An open node over another: design / today |
| ---- | ------------- | ----------------------- | ------------------------------------- | ----------------------------------------- |
| 1    | 100%          | 100%                    | 0%                                    | 0 / 0%                                    |
| 2    | 93.2%         | 98.0%                   | 12.1%                                 | 1.9 / 5.3%                                |
| 3    | 86.9%         | 96.5%                   | 24.8%                                 | 2.7 / 8.7%                                |
| 4    | 78.3%         | 93.8%                   | 36.5%                                 | 4.5 / 12.3%                               |

**The targets of the review:**

| Target                                                       | Result                                                                                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| A dropped node is drawn where it was dropped                 | Met: always, also in 18,000 edits in long runs                                                                                 |
| No two nodes overlap that were clear before, more than today | Met where an untouched node moved. Counting the user's own overlaps too, one row of seven is 0.4 points above today            |
| An untouched node moves no more often than today             | Met                                                                                                                            |
| No loops, whatever is saved                                  | Met, by the rule and in 20,000 random graphs                                                                                   |
| Undo and redo exact; a drag out and back changes nothing     | Met: 600 sequences on a real `Y.UndoManager`, every step compared, also when sizes changed between the steps; the drag by rule |
| No other home changes                                        | Met: moved nodes and settled ones only                                                                                         |

**What it does not do well:**

- **Settling is common.** Half of the small moves of a pushed node in a column
  give a follower a new home. Without it, that follower lands on the moved node
  (34% in the review). It keeps its place on screen, and no longer returns when
  the pusher closes. Today it returns, and then often steps aside from the moved
  node anyway, which is why the line "all other nodes are back" is no worse.
- **After 60 random edits** a graph has 3.8 overlapping pairs, today 3.2. The
  cause was not looked into.
- **An open node that is itself pushed right can cover a node that was not in
  line at home.** This is what is left in the last column above. Accepted: a
  test for "never" would be wrong.

**Cost** for 500 nodes in dense columns, prototype code: 2.4 ms with 10 open,
8.9 ms with 100. A drop took 100 ms and 580 ms, since it compares all pairs in
each round. That has to come down by comparing neighbours only. Budget: 5 ms for
the function and 30 ms for a drop, with 10 open.

## What the user will see differently

1. **Several open nodes** give another picture than today in 7, 13 and 22% of
   layouts with two, three and four open. It no longer depends on the order of
   opening, and has fewer overlaps.
2. **Undo and redo** restore the picture. (A size that changed meanwhile
   counts.)
3. **A node dropped on or beside something open** stays put more often when that
   grows (moves in 27%, today 66%), and always comes back when it shrinks.
4. **Moving a pushed node** makes nodes that would land on it stay where they
   are seen, for good (50% of small moves; table above).
5. **A pusher moved past a node's home** lets it go home (#1000), unless it
   would land on something.
6. **Widening something open** can push a node down that today goes right, and a
   node can jump at a threshold: by more than 60 px in 1.4% of 20 px handle
   drags, today 0.7%. A pusher moved up or down by a few pixels can turn a push
   from right to down in the same way, once, at the drop.
7. **Typing in an open node** until its row reaches the node beside it ends the
   push to the right, and that node goes back under the visualization. Today it
   stays. How often is not measured. The next drop or close settles it.
8. **A node pasted or created with its visualization open** makes room. Always;
   today never.
9. **A pusher that goes away** through the code editor, a version restore or
   another client lets go of its nodes. Always; today never.
10. **On another client,** a dragged node moves when it is dropped, not on the
    way.
11. **An old project** can look different at the first opening: see Files.

## Two clients

- **Sizes.** Each client uses its own. A pixel of difference is normally a pixel
  in the picture, but at a threshold (does N start right of P's bare edge?) the
  two can draw a node in two different places. Neither writes anything.
- **Edits at the same moment.** For each node the last `position` wins, with its
  contacts. Two random edits at once, merged: two nodes that neither user
  touched overlapped in 1.6% (2.0% with contacts under a key of their own), and
  the node dropped last was drawn elsewhere in 12.7%, since the other edit
  opened or moved something next to it. The result is always a valid picture,
  and the next drop settles it. Accepted.
- **Undo after another client's edit** of the same node leaves that node's
  position alone, as Yjs does for any key.

## The first picture

The function needs sizes, and they are known only after drawing. So the last
bare size and open size of each node that is open or pushed is saved with
`cachedAppearance`: derived data, off the undo stack, read only until the node
is measured. Its two sanitizers (GUI and `edits.ts`) learn the new fields. A
session replacement hands the sizes over in memory.

- Until every node has a size, measured or cached, the pushes are computed with
  what there is, and the saved view and the first fit wait.
- With no cache, or an old one, nodes jump once when the sizes arrive. An old
  project has none at its first opening.
- A frame's size is computed without its host's place (today `layoutOf` takes
  both), so the derivation does not feed itself.

## Files

- **New:** `position` is the home. Contacts are an optional key beside it in the
  file, and part of the position value in the document. A contact that names its
  own node, names no node, or has a gap outside 0 to 32 is dropped on load.
- **Old,** on load: if the position is within 1 px of `displaced.at`, the home
  is `displaced.home`; otherwise the position is the home. `displaced` is
  dropped, `by` included: its directions are what could make a loop
  (`nodeDisplacement.test.ts:238`). A second load finds nothing to convert.
  Restoring an old version converts it again, which is right.
- **How often an old project changes:** with three nodes opened and nothing
  moved since, 87% of layouts look the same (4% of the nodes move). After six
  random steps, half of them moves close to open nodes, 41% (17% of the nodes).
  Converting to contacts as well gives 96% and 53 to 57%, but nodes are then
  covered when something grows in 6 to 12% (0.1% without). Not worth it.
- **An older IDE opening a new file** draws every node at its home, under what
  is open. Nothing is lost. Accepted: there are no older builds in use.

## What reads and writes positions

**Read the drawn place, unchanged:** edges, ports, selection, fit all, the
component browser, scroll bars, MCP reads. (There is no minimap.)

**Change:**

- **Dragging, arrow keys:** drafts, then one `placeNodes`. The held undo step of
  a node drag goes, and with it the split at a window blur.
- **Align, spacing, tidy up, MCP `move_nodes` and `arrange_nodes`:** one
  `placeNodes` with every node given, moved or not. The store derives again
  before the call returns, so that MCP counts what really moved. (No synchronous
  watcher on the AST.)
- **Making nodes** (browser, paste, upload, MCP add): obstacles are the drawn
  nodes. The new node gets its home and its contacts in the creating edit, with
  the estimated size used today. Others are not settled: the place was chosen
  free.
- **Automatic placement** (`local:autoLayout`, off the undo stack) writes the
  new node's own position only, never another node's.
- **Left visualization handle:** size and home in one edit.
- **Clipboard:** copies drawn places; contacts are removed on copying and again
  on pasting. Pasted open nodes push the others pasted with them, like any.
- **Collapse:** in its one edit, the call and the new output are placed, and the
  nodes in the function take their drawn places as homes, without contacts.
- **Graph database:** homes and contacts are read wherever positions are now
  (new nodes, removed metadata, a replaced root, a line moving between method
  and frame). "Not placed" stays `Infinity`.
- **`nodeBox`** moves out of `displacement.ts`: frames use it.
- **The stale-frame timer** (`staleFrameMetadata.ts`) still clears `frame` off
  the undo stack a second after a function is gone. Undo can then bring the
  function back with its frame closed. That cannot harm a position any more. It
  is left as it is, and excepted by name in the tests.

## The alternative: write every push with its cause

Keep positions in the document, and write each push in the transaction of its
cause.

**For it:** readers and files are unchanged, the first picture needs no cache,
no threshold jumps, and today's pictures stay. For a size that is known at the
action it is right.

**Against it:** a frame is measured after it opens, a widget grows when the
engine answers, a message appears. These need an undo step held open, which
swallows what the user does meanwhile, or an untracked write, which is the
defect. Size, place and marker are separate values that undo restores one by
one. Two clients that measure differently write in turn. Each new source of size
(#879, #1029) needs the same care.

**Recommended: derive.** It meets the targets, and what it costs is listed
above.

## Steps

1. **The pure parts:** `derivePushes`, `placeNodes` as a function on plain data,
   settling, the reading of old files, with their tests. Not used yet.
2. **One write path:** every move goes through one store function, with today's
   displacement behind it; drags become drafts; `nodeBox` and the frame's size
   are separated from positions; sizes are cached. Visible: difference 10. Fixes
   the partial Align of #742.
3. **The switch:** the meaning of `position`, the derivation in the store, the
   file conversion turned on, the old code removed. Closes #1003 and #1000.
4. **The height set by hand** is saved and part of the open size. Closes #1029.
5. **Argument rows (#879)** give their box as an open size. The "Making room"
   part of that design is then to be shortened.

#1020 is not merged. Its random test and store cases go into step 3.

## Tests

- **Pure:** the six targets as properties with fixed seeds, compared with
  today's function until step 3; every layout of the two reviews by name; group
  drops, left and right handles, widths one pixel either side of each threshold,
  fractions, invalid contacts; the cost budget.
- **Store:** every sequence of up to four actions in four layouts, then undo all
  and redo all, comparing homes and pictures after **each** step, and again
  after the 500 ms and 1 s timers. Goal: zero failures. Random sequences from
  #1020 without their exceptions. Cancelled and abandoned drags.
  `frameUndoReopen.test.ts` becomes an ordinary test.
- **No derived writes:** any write of `position` outside an undo step fails,
  except the first placing of a new node.
- **Two synced stores:** move against move, close and delete, with undo on one
  side; sizes one pixel apart.
- **Files:** old projects through load, save, reload, session replacement and
  the restoring of an old version.
- **Playwright:** the specs named in today's design and the frame specs;
  reopening a saved project shows no jump.

## The tickets

- **#1003:** closed by step 3.
- **#1000:** the main item closed by step 3. Pasting a group onto a frame, and
  names in `case`, are not covered and need tickets of their own.
- **#742:** partial Align, drag end in two transactions: step 2. Collapse,
  paste, redundant write, the two slips in `relayout`: step 3. The left handle
  at zero width, and a window blur during a **visualization's** handle drag,
  stay open.
- **#1029:** closed by step 4.

## Questions for the owner

1. **Is a picture that never depends on history worth** differences 1, 6 and 7?
   Recommended: yes. It is what makes undo exact.
2. **Difference 4:** when a pushed node is moved, may its followers stay where
   they are seen, and not return later? Recommended: yes. The other way is that
   they land on it.
3. **Difference 11:** may old projects look different once? Recommended: yes.
4. **Difference 8:** should a pasted node with an open visualization make room?
   Recommended: yes.
5. **Difference 10:** may another client see a dragged node only when it is
   dropped? Recommended: yes.
