# Pushed nodes are derived: a node's saved position is its home

Date: 2026-12-30. Status: design, for review. Replaces the saved state and the
write path of `2026-11-13-node-displacement-design.md` ("today" below). The rule
for who moves where stays, as far as it can.

## Decisions

1. **The document holds homes only.** A node's saved `position` is the place
   where the user put it. Where it is drawn is its home plus a push.
2. **The push is computed by each client** from the homes and the present sizes,
   and never written: not to the document, not to the file, not off the undo
   stack. `displaced`, `frameRelayout.ts` and every derived write of a position
   go.
3. **The push has no memory.** The same homes, sizes and contacts give the same
   picture, whatever happened before.
4. **What the user did by hand is saved where it matters.** A node put on or
   close to something open keeps its place, through a small saved field,
   `contacts`, written in the same edit as the move.
5. **`Node.position` in memory stays the drawn position**, as it is for the
   lines in a frame. Readers do not change. Writers do.

This removes the cause of #1003 instead of ordering the writes better: undo,
redo and other clients cannot lose or swallow a push that is not in the
document.

## Why now

`Y.UndoManager` does not restore a value that an untracked write has replaced. A
push written after its cause (a frame measured later, a widget growing) is such
a write. #1020 tried to keep the writes and repair around them. It was better
than `develop` in the council's exhaustive test (undo-all wrong in 428 of 18,720
sequences, against 948), but a redo could still leave a frame on a node (31
against 0): the restored size and the restored positions are separate keys, and
an untracked push replaces only one. Argument rows (#879) would add a third
source of late sizes.

Lines inside a frame already work the new way: their saved places are homes, and
`layoutFrame` draws them lower when a line above grows. Nothing in the reports
on #1003 is about them.

## The function

`derivePushes(nodes) → offset for each node`. Pure, no Vue, no store.

**Input, for each node:** its home; its bare box; its extent (what is open on
it: visualization, frame, message under a frame, later rows and a height set by
hand), if any; whether it is fixed; its contacts.

**Contact of a pair.** For a possible pusher P and a node N, from the homes:

- N's top is at least one row (32 px) below P's top: P pushes N **down**.
- Otherwise, N starts at or right of P's bare right edge: P pushes N **right**.
- Otherwise they overlap, or N is above or left: no push.
- The gap is 32 px, or the distance between the two at home if that is smaller.
- A saved contact of N that names P replaces all of this.

**When it applies.** As today, whether P is in line with N is judged with both
at home (their columns overlap for down, their rows for right). How far P
reaches is read from where P is drawn.

**The offsets.** A node with no extent and no offset pushes nothing. Otherwise:

- `dy(N)` = the largest `P.home.y + dy(P) + height(P) + gap - N.home.y` over the
  nodes that push N down, or 0.
- `dx(N)` = the same to the right.

So a push down depends only on pushes down of nodes with a higher home, and a
push right only on pushes right of nodes further left. Each axis is one pass
over the nodes in order of their homes. There is no work list, no cap and no
cycle, and the result cannot depend on the order in which things were opened.

- **Several pushers:** the largest push on each axis wins, as today. When one
  closes, the node comes back as far as the others allow.
- **Chains:** a pushed node pushes on with its own box, as today.
- **Overlapping at home (`under` today):** no push between the two, by the rule
  above. Nodes that overlapped before are drawn overlapping again.
- **Input nodes:** fixed. They are never pushed, but push when open, as today.
- **No home yet, or not measured:** neither pushes nor is pushed.
- **Lines in a frame:** not in this input. `layoutFrame` stays their only
  writer. Their frame is part of their host's extent.

**A prototype, not committed,** compared this with today's `relayout` on 5,000
random layouts of 12 nodes for each row:

| Opened, one after another | Same picture as today  | Today's own result depends on the order of opening |
| ------------------------- | ---------------------- | -------------------------------------------------- |
| 1                         | 100%                   | 0%                                                 |
| 2                         | 90.0% (98.0% of nodes) | 12.2%                                              |
| 3                         | 77.3% (95.1% of nodes) | 26.5%                                              |

Fewer layouts end with an open node over another one: 0.8% against 3.0% for two,
2.4% against 6.1% for three.

**Cost** in the same prototype, 500 nodes, on the development machine: 0.3 ms
with 10 nodes open, 0.9 ms with 100, 2.0 ms with all 500. It runs only when a
home, a size or a contact changes, at most once per flush. During a drag that is
once per frame.

## Contacts: what a move by hand saves

```ts
contacts?: { id: ExternalId; dir: 'down' | 'right' | 'none'; gap: number }[]
```

Without this, a node dropped on an open frame would jump clear of it, since the
function would push it from its new home.

**One store function, `placeNodes(moves)`, makes every move.** It takes drawn
places. In one edit, for each moved node N:

1. N's home becomes the place where it was put. Its old contacts go.
2. For each open or pushed node P that would push N from there, N gets a contact
   as things stand on screen: down or right with the present distance (at most
   32), or `none` where N lies on P.
3. If a moved node P is itself open or pushed, the nodes that it newly reaches
   get a contact with it in the same way: today a moved pusher pushes nothing
   new either. Those that it pushed before and still reaches stay pushed.
4. **Home taken.** If N now covers the home of a node that is pushed away, that
   home moves clear of N, in the direction of the push, and that node keeps the
   place it is drawn at (by a contact, if the gap changes). Today this is found
   only on the way back.

With these contacts the push on N is zero at the drop (the gap is never more
than the distance), so N is drawn exactly where it was dropped. It is at home
there, so it also stays when P closes.

**Closing P removes the contacts that name it**, in the same edit, unless P is
itself still pushed (it then still pushes with its own box). Reopened, P pushes
what is in its way, as today. A contact naming a node that is gone is ignored,
and dropped at the next write.

A press that moves nothing writes nothing: the node is still pushed.

The prototype checked this too: in 20,000 random layouts of 12 nodes with three
open, a closed node dropped anywhere was drawn exactly there, and stayed there
when any one of the three closed. A drop saved half a contact on average.
Dropping an open node, and rules 3 and 4, were not tried; step 2 has to prove
them.

## Who reads and writes positions

The derivation is one watcher in the graph store, next to the one in
`frames.ts`. It is the only writer of `Node.position` for the nodes of the
method; `Node.home` is new.

| Part                                                                                                                     | Change                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edges, ports, selection, fit all, saved view, component browser, scroll bars, MCP reads                                  | None: they read the drawn position, `nodeRects` or `visibleArea`. (There is no minimap.)                                                                                                    |
| Dragging, arrow keys                                                                                                     | Start from the drawn place. Each step goes through `placeNodes`, as each step is written today. On this client the pushes by and on the dragged nodes stand still until the drop, as today. |
| Align, spacing, tidy up, MCP `move_nodes` and `arrange_nodes`                                                            | Read drawn, write with `placeNodes`. Every node given gets a new home, moved or not, as today.                                                                                              |
| Placing new nodes, upload, automatic placement                                                                           | Obstacles are the drawn nodes, as today. The place is written with `placeNodes`, so a node made beside an open frame does not slide.                                                        |
| Left visualization handle                                                                                                | Writes width and home in one edit, through `placeNodes`.                                                                                                                                    |
| Copy                                                                                                                     | Copies the drawn place, as `withDrawnPosition` does for a frame's lines. Contacts are not copied.                                                                                           |
| Collapse                                                                                                                 | The new node is put with `placeNodes`. The nodes in the new function take their drawn places as homes, with no contacts.                                                                    |
| Lines in a frame                                                                                                         | None.                                                                                                                                                                                       |
| `displacement.ts`, `frameRelayout.ts`, `releasePushedBy`, the `displaced` field, `mutableNodeMetadata` writes in layouts | Removed.                                                                                                                                                                                    |

**Sizes** are what the function is fed, and are local. `frames.frameSize` and
`nodeBareSizes` stay. A frame that shrinks still waits 500 ms before the nodes
come back, but now that delays an input on this client; it is not a write.

**Opening a project.** Today the pushed places are in the file, so the first
picture is right. Now a frame's size is known only once it is measured. The last
extent is saved in `cachedAppearance`, which is already derived data of this
kind (saved, off the undo stack, read only until the real value is known), so
the first picture is the last one.

## What the user will see differently

1. Two or more open nodes that affect the same node can push it another way than
   today: then the picture no longer depends on the order of opening.
2. Undo and redo of anything restore the picture exactly. (Sizes that changed
   meanwhile, such as a widget with more text, still count.)
3. A pusher dragged past a node's home lets it go home (#1000).
4. While a visualization is open and the node itself is wider than it, typing in
   the node moves the nodes to its right. Today they move at the next action.
   With nothing open, typing still moves nothing.
5. A node pasted or created with its visualization open makes room. Today it
   does not.
6. A pusher that goes away through the code editor, a version restore or another
   client lets go of its nodes. Today they stay pushed.
7. A node placed on something open, which then shrinks and grows again, is
   covered again. Today it is pushed at the second growth.
8. On another client, a node dragged by someone else pushes and releases as it
   passes. Today that happens at the drop.
9. In an old project, a node that was put on or within 32 px of something open
   is pushed clear once, at the first opening (see Files).

## Two clients

Both have the same homes and contacts. If they measure a size differently (by a
font or a zoom, typically by a pixel), they draw a pushed node that much apart,
and write nothing. Today each writes its own answer. When one of them drops a
node, the home is the place on that screen. Two moves of one node at once: the
last one wins, as for any metadata.

## Files

- **New files:** `position` is the home and `contacts` is a new optional key,
  handled wherever `displaced` is now (`tree.ts`, `edits.ts`, `fileFormat.ts`,
  `carryOver.ts`).
- **Old files,** on load, in `applyNodeMetadataFromFile`: if the position is
  within 1 px of `displaced.at`, the home is `displaced.home` and `by` becomes
  the contacts; otherwise the position is the home. `displaced` and `under` are
  dropped. The server cannot measure, so it cannot tell which other nodes were
  put close to something open: difference 9.
- **An older IDE opening a new file** shows every node at its home, so nodes lie
  under what is open. Nothing is lost, and closing shows them. If it saves, the
  contacts go. Accepted: there are no older builds in use.

## The alternative: write every push with its cause

Keep positions in the document, but write each push in the same transaction as
what caused it.

**For it:** readers, files and older builds are unchanged; the first picture
needs no cache; it is a smaller change to look at; it is what #879 now plans
("the step is held open until the rows are measured").

**Against it:**

- Many causes have no transaction. A frame is measured after it opens, a widget
  grows when the engine answers, an error message appears. Each needs a held or
  reopened undo step, or an untracked write, which is the defect.
- A step held open swallows what the user does meanwhile. A step reopened must
  still be the last one. That is what #1020 did, and where it failed.
- The size, the position and the marker are separate keys. Undo restores each on
  its own, and another client can replace one of them.
- Two clients that measure differently write in turn.
- Every new source of size (#879, #1029) needs the same care again.

It would be right if sizes were known at the action. They are not, and they are
known on each client whenever it draws. **Recommended: derive.** The honest cost
is one larger change to the store, the nine differences above, and a saved
`contacts` field that has to be explained.

## Steps

Each is a PR that works on its own.

1. **The function and its tests.** Not used yet.
2. **One way to move a node.** `placeNodes` and `Node.home`, with today's
   displacement behind them. The only visible change is the fix for the partial
   Align of #742.
3. **The switch.** Derive, contacts, reading old files, the cached extent;
   remove `displaced`, `displacement.ts`, `frameRelayout.ts` and
   `nodeDisplacement.ts`. Closes #1003 and #1000. This is the large one: the two
   models cannot run side by side, since they disagree on what `position` means.
4. **The height set by hand** is saved in the file and is part of the extent.
   Closes #1029.
5. **Argument rows (#879)** give their measured box as an extent. The "Making
   room" part of that design (its own relayout, the held step) is not needed;
   its text is to be changed when this is agreed.

#1020 is not merged. Its random test and store cases are taken over in step 3.

## Tests

- **The function:** the result is the same for any order of the input; closing
  everything gives the homes; nothing pushed is above or left of its home; one
  open node gives today's picture (the old function is kept as the reference
  until step 3); 500 nodes within a time limit.
- **`placeNodes`:** over random graphs, a node dropped anywhere is drawn there,
  and is still there when each pusher closes. This is the property that
  `contacts` exists for.
- **The store, exhaustive:** every sequence of up to four actions in four
  layouts, then undo all and redo all (18,720 sequences). **Goal: zero
  failures**, for exact homes, exact pictures, no undo step without effect, and
  no frame on a node that was clear of it.
- **The store, random:** `frameUndoRandom.test.ts` from #1020, without its
  exceptions for growth after a later step.
- **No derived writes:** in both, every write of `position`, `contacts` or
  `frame` outside an undo step fails the test, except the first placing of a
  node that has no position.
- **Two stores on two synced documents** with sizes 1 px apart: no write follows
  a write.
- **Files:** an old file with `displaced` draws the same picture; a round trip.
- **Playwright:** the specs named in today's design and the frame specs; opening
  a project with an open frame shows no jump.

## The tickets

| Ticket | Item                                                                                        | Result                                                                   |
| ------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| #1003  | Undo loses a move                                                                           | Closed by step 3: no push is in the document                             |
| #1000  | Pushed after its pusher moved past                                                          | Closed by step 3: contacts are read from the homes                       |
| #1000  | Pasting onto a frame; names in `case`                                                       | Not covered: the frame's placement, and scopes. New tickets              |
| #742   | Partial align leaves a stray push                                                           | Closed by step 2                                                         |
| #742   | Collapse and stale `displaced`; paste; redundant write on load; the two slips in `relayout` | Closed by step 3: the code and the field are gone                        |
| #742   | Drag end in two transactions                                                                | Closed by step 2                                                         |
| #742   | Window blur in a handle drag                                                                | The pushes no longer matter; the resize itself is still two steps. Stays |
| #742   | Left handle at zero width                                                                   | Not covered. Stays                                                       |
| #1029  | Height not saved; does not push                                                             | Closed by step 4                                                         |

## Questions for the owner

1. **Difference 9:** accept that in old projects such nodes move once? The other
   way is a one-time write after the first measurement. Recommended: accept.
2. **Difference 5:** should a pasted node with an open visualization make room?
   Recommended: yes.
