# Function Frames: Editing Inside a Frame — Implementation Plan (delivery step 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** The nodes inside an open function frame are edited exactly like nodes
on the main graph: selected, moved, changed, connected, deleted, copied and
created with the same gestures and code paths.

**Architecture:** GUI only; no protocol or engine change. Three work packages,
one PR each, each building on the one before. E1 teaches the graph store that a
node's line is in a _block_ (the method body, or the body of one open frame's
lambda) and removes the read-only guards of step 3 for what already exists. E2
adds node creation inside a frame and makes `return` a drop target. E3 adds the
`+` that creates a lambda in an empty function argument.

**Tech Stack:** TypeScript and Vue (`corepack pnpm`), Vitest, Playwright with
the mock language server.

**Spec:** `docs/superpowers/specs/2026-12-13-function-frames-editing-design.md`
(the rule, the five approved states, the design). Read it first; this plan does
not repeat it.

## Global Constraints

- **The rule decides every doubt:** if something works on the main graph, it
  works the same way in a frame through the same function, not a copy. A new
  code path that exists only for body nodes needs a reason written next to it.
  The only frame-specific behaviour is: creating the lambda, `return`, the scope
  check at the frame's edge, and the frame's size.
- The approved mock-up is the look. Any visible difference from it is reported
  with a screenshot before the PR is called ready, not explained afterwards.
- Never watch the AST or anything derived from it with `flush: 'sync'`
  (`app/gui/src/project-view/CLAUDE.md`).
- A Playwright test asserts what a user can see and the module's code after the
  gesture. It does not assert hidden path points or test ids of elements that
  are not visible.
- Lint, typecheck and unit tests are run from clean caches before a PR is called
  green (delete `*.tsbuildinfo` and `.eslintcache`).
- Every PR attaches before and after images through the orphan `pr-screenshots`
  branch.
- Every PR is run in the real IDE against the real engine before the owner is
  asked to merge. Only `dist/ide/win-unpacked/Enso.exe` is run, with
  `ENSO_TEST_USER_DATA_DIR` set to a scratch folder. Never run an installer and
  never touch the owner's installed Enso, projects or user data. The run counts
  engine runs per edit (expected: one `executionComplete` per code edit, none
  for a move, a selection or a colour change).
- Use `corepack pnpm`. Never `git stash`. Never `gh pr merge --delete-branch` on
  a branch checked out in a worktree.
- These are feature PRs: get them green and stop. The owner merges. Each takes a
  `CHANGELOG.md` entry under `#### Enso IDE`.
- Commit trailer: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Where things are

Paths are under `app/gui/src/`. Line numbers are from `develop` at 6131f631f5
and will drift; find the code by name.

- Graph store: `providers/openedProjects/graph/` — `graph.ts`,
  `graphDatabase.ts`, `frames.ts`, `frameLayout.ts`, `frameRelayout.ts`,
  `functionFrame.ts`, `staleFrameMetadata.ts`.
- `project-view/providers/nodeReadonly.ts` — the read-only flag.
- `project-view/composables/nodeCreation.ts` — `createNodes`,
  `insertNodeStatements`.
- `project-view/components/GraphEditor/` — `GraphNode.vue`, `GraphEdges.vue`,
  `GraphEdge.vue`, `GraphFrame.vue`, `FrameInputChip.vue`, `FrameStepper.vue`,
  `widgets/WidgetFunctionFrame.vue`, `ComponentWidgetTree.vue`, `collapsing.ts`,
  `graphClipboard.ts`; `GraphEditor.vue` one level up.
- `project-view/components/ComponentBrowser/input.ts`.

The read-only guards added in step 3, all keyed on `frameHost != null` /
`isFrameBodyNode`:

| Place                                                                                                                                            | Blocks today                                               | Step 4                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------------- |
| `GraphNode.vue` provide `readonly`, capture-phase blocking of editing events, blur on focus                                                      | all widget and code editing                                | E1: remove                                    |
| `GraphNode.vue` drag, click-select, deselect on pointerdown                                                                                      | moving and selecting                                       | E1: remove                                    |
| `GraphNode.vue` double-click enter, record toggle                                                                                                | entering, recording                                        | keep                                          |
| `GraphNode.vue` menu limited to the visualization toggle; resize handles hidden; pop-out drag                                                    | menus, resizing                                            | E1: normal menu minus enter, collapse, record |
| `GraphNode.vue` `createNodes`; `GraphEditor.vue` `createNodesFromSource`                                                                         | creating from a body node                                  | E2: remove                                    |
| `ComponentWidgetTree.vue` refuses `changesCode` updates and selection                                                                            | widget edits                                               | E1: remove                                    |
| `GraphNodeComment.vue`, `GraphNodeMessage.vue` read the flag                                                                                     | comment editing                                            | E1: remove (confirm the comment path)         |
| `GraphEditor.vue` body nodes invalid for selection                                                                                               | every selection action                                     | E1: replace with the one-scope rule           |
| `GraphEdges.vue` edge drag, disconnect, connect, output ports hidden; `GraphEdge.vue` unclickable                                                | all edge editing                                           | E1: remove; add the scope check               |
| `graph.ts` `deleteNodes`, `setNodeContent`, `setEditedNode`, `isPortEnabled`, `updatePortValue`                                                  | code edits                                                 | E1: remove                                    |
| `graph.ts` `setNodePosition`, `setNodeHeight`, `setNodeDisplayMode`, `overrideNodeColor`, `setNodeCachedAppearances`                             | metadata edits                                             | E1: remove                                    |
| `graph.ts` `setNodeFrame`, `setNodeFrameSize` on a body node                                                                                     | nested frames                                              | keep                                          |
| `nodesDragging.ts` snap targets; `useGraphTidy.ts`; `collapsing.ts`; `nodeAppearanceCache.ts`; `mcp/*Tools.ts`; `visualizationData.ts` one-shots | snapping, tidy, collapse, cache, MCP, one-shot evaluations | E1: snapping within a frame; the rest keep    |

## Fixed interfaces

```ts
// graphDatabase.ts
/** The block a node's line is in. */
export type NodeBlock = { kind: 'method' } | { kind: 'frame'; host: NodeId }
// GraphDb
blockOf(id: NodeId): NodeBlock
/** True when a value defined in `source` may be used in `target`. */
export function inScope(source: NodeBlock, target: NodeBlock): boolean
// method -> anything: true; frame h -> frame h: true; everything else: false
```

```ts
// functionFrame.ts — what feeds `return`
export type FrameResult =
  | { kind: "node"; id: NodeId } // the last line is an expression: its node
  | { kind: "name"; binding: AstId } // the last line is a bare name: no node for it
  | { kind: "none" }; // the last line is an assignment: the function returns Nothing
```

Node metadata is unchanged in shape. `position` on a body node is **relative to
the frame's content origin** (top-left of the area under the node's row), never
negative. In memory `node.position` is absolute.

Confirmed on the engine (2026-12-13): a lambda whose block ends in an assignment
compiles with an "unused variable" warning and returns `Nothing`. `none`
therefore draws `return` with no edge into it and needs no error of its own.

## E1: Edit what is there (branch `feat/frame-editing-1`)

**Result:** with a frame open, body nodes can be selected, moved (the frame
grows), edited through widgets and the code editor, recoloured, deleted and
copied; edges can be made and removed inside the frame and from outside into it;
a body value cannot be connected outside.

### Task 1.1: `blockOf` and `inScope`

- [ ] Unit tests in `graph/__tests__/`: a method-level node, a body node of an
      open frame, two frames; `inScope` truth table.
- [ ] Implement in `graphDatabase.ts` from the existing `frameHost` field.

### Task 1.2: Order, dependents and deletion per block

- [ ] Tests first, each with the module code before and after:
  - `pickInCodeOrder` returns body ids in body order (today it drops them).
  - `ensureCorrectNodeOrder` reorders two lines inside a body; for an outside
    source and a body target it moves the **host** after the source; it never
    moves a line between blocks.
  - `nodeDependents` reports body-to-body uses within a frame and still maps a
    body use of an outside value to the host for outside callers that need it
    (find each caller and decide which it needs; say so in the PR).
  - `deleteNodes` removes a body line from the lambda's block and blanks its
    uses; deleting the last expression leaves `FrameResult` `none`; deleting
    every line rewrites the lambda to return its first parameter; a block of one
    remaining line is left as a block.
- [ ] Implement, taking the block from `blockOf` in each function. Remove the
      body refusals in `deleteNodes`, `setNodeContent`, `setEditedNode`,
      `isPortEnabled`, `updatePortValue`.

### Task 1.3: Stored positions

- [ ] Tests: `frameLayout` with given places returns a content size equal to
      their bounding box plus the present paddings and bottom row; nodes without
      a place are stacked below those with one; conversion relative ↔ absolute
      when the host moves; a negative relative position is clamped to zero.
- [ ] `layoutFrame` takes places as input (`FrameLayoutBodyNode` gains an
      optional position). `frames.ts` converts stored relative positions to
      absolute `node.position` and back. Remove the position guards in
      `graphDatabase.ts` (`updateNodeStructure`, `updateMetadata`) and in
      `setNodePosition`.
- [ ] Nothing is written to metadata for a frame the user has not edited: assert
      it in a test (open, close, no metadata change besides `frame`).
- [ ] Correct the stale sentence about `layoutFrame` in
      `project-view/CLAUDE.md`.

### Task 1.4: Selection, drag and node actions

- [ ] Playwright tests first (`functionFrame.spec.ts` or a new
      `frameEditing.spec.ts`): click selects a body node; rubber band from
      inside selects only that frame's nodes, from outside only outside nodes;
      click on empty frame area clears; Delete after a click in the frame never
      deletes the host (the step-3 regression test stays); drag a body node, the
      frame grows and neighbours are displaced; the drag stops at the top and
      left edges; undo and redo of a move; the position survives reload.
- [ ] `GraphEditor.vue`: replace "body nodes are invalid for selection" with the
      one-scope rule, built on `blockOf` of the brush's starting point. Keep
      `pointHit` for the host.
- [ ] `GraphNode.vue`: remove the read-only plumbing listed for E1 in the table;
      keep enter and record off; menu as on a normal node minus enter, collapse
      and record. `nodesDragging.ts`: snap to nodes of the same block.
- [ ] `nodeReadonly.ts` stays, with its doc comment rewritten: it is now false
      for body nodes.

### Task 1.5: Widgets, code editing, colour, comments

- [ ] Playwright: change a literal through its widget; edit a body node's code;
      recolour; add a comment. Each asserts the module's code or metadata, and
      that a body node outside the frame's scope is untouched.
- [ ] Remove the guards in `ComponentWidgetTree.vue`, `GraphNodeComment.vue`,
      `GraphNodeMessage.vue` and the metadata setters in `graph.ts`.

### Task 1.6: Edges and the scope check

- [ ] Playwright: connect chip → body port; body → body (with a reorder);
      outside → body (host moved after the source when needed); disconnect
      writes `_`; dragging a body output over an outside port shows it as not
      accepting and a drop changes no code; the same between two frames.
- [ ] `GraphEdges.vue` / `isPortEnabled`: remove the body refusals, add
      `inScope(blockOf(source), blockOf(target))`. Output ports of body nodes
      are shown. `GraphEdge.vue`: frame edges clickable.

### Task 1.7: Copy

- [ ] Copy of selected body nodes puts their lines on the clipboard
      (`graphClipboard.ts`). Paste is E2; until then paste goes to the main
      graph as today. Test both.

### Task 1.8: Verify and open the PR

- [ ] Clean-cache lint, typecheck, unit tests; the frame Playwright specs run
      several times, with the pass rate compared with `develop`.
- [ ] Screenshots: move (before/after), selection, a refused edge, an outside
      edge into the body.
- [ ] Real-engine run: `map`, `fold`, `map_with_index`; edit a literal in a body
      and see the selected call's value change; one run per code edit, none per
      move; delete and undo; restart with moved nodes.
- [ ] PR description lists every guard from the table and what became of it.

## E2: Add and return (branch `feat/frame-editing-2`, from E1)

**Result:** nodes are created inside a frame with the normal component browser;
`return` is a drop target; paste works inside a frame.

### Task 2.1: Insertion into a block

- [ ] Unit tests on code: into a block-form body before the returned line; from
      the returned node (it gains a binding, the new line is last); into a
      one-line lambda (rewritten to block form, indentation correct, the host
      line's trailing arguments such as `on_problems` preserved); into a body
      whose `FrameResult` is `name` or `none`.
- [ ] `insertNodeStatements` / `createNodes` take a target `NodeBlock`
      (defaulting to the method, so every existing caller is unchanged).

### Task 2.2: Creation gestures

- [ ] Playwright: `+` under a selected body node; Enter; drag from a body output
      to empty frame space; from a parameter chip; Enter with nothing selected
      and the pointer inside the frame. Each: the browser opens inside the
      frame, the new node appears there with a stored position, the code is as
      Task 2.1 says, one undo removes it.
- [ ] The target block is decided once, where the browser is opened
      (`createWithComponentBrowser`), from the source port's block or the
      pointer. Remove the creation guards. `ComponentBrowser/input.ts` /
      `getIdentDefiningNode`: resolve body-bound names so the browser filters by
      the source's type (from the call sample).

### Task 2.3: `return`

- [ ] Unit tests for `FrameResult` in each shape and for the rewrite when a
      value is dropped on `return`: from `node` (the old last line gains a
      binding and stays), from `name`, from `none`; dropping the value that is
      already the result changes nothing.
- [ ] `functionFrame.ts` computes `FrameResult`; a bare-name last line is not a
      body node. `frames.ts` `outputEdges` draws from the binding's node or
      chip. `GraphFrame.vue`: `return` gains a port and accepts a drop from the
      frame's own block only; with `none` it has no edge.
- [ ] Playwright: the mock-up's state 3 (drop on `return`; the old result stays
      as an unused node); drag the edge off `return` onto another node; `none`
      after deleting the result.

### Task 2.4: Paste

- [ ] Paste with the pointer in a frame or a body node selected writes into that
      block through `createNodes`; elsewhere unchanged. Tests for both and for
      cut from a frame and paste outside.

### Task 2.5: Verify and open the PR

- [ ] As Task 1.8. Real-engine run adds: a new node shows the selected call's
      value after one run; stepping calls after adding nodes; a new node that
      fails for one call.

## E3: Create a function (branch `feat/frame-editing-3`, from E2)

**Result:** an empty function argument shows `+`; pressing it writes the
pass-through lambda and opens the frame.

### Task 3.1: The widget

- [ ] Unit tests: the lambda text for one and two parameters with names from the
      named function type, and `x`, `y` without names; the argument's position
      in the call (positional and named).
- [ ] A widget (beside `WidgetFunctionFrame.vue`) that matches an argument whose
      declared type is a function type and whose value is missing, drawn as the
      quiet argument name and `+`. The edit writes the lambda and sets
      `frame: { open }` in one transaction.
- [ ] Playwright: the mock-up's state 4; one undo removes lambda and frame; the
      widget does not appear for non-function arguments or when a value is
      present; `staleFrameMetadata` does not clear the new frame.

### Task 3.2: Verify and open the PR

- [ ] As Task 1.8. Real-engine run: create a function on `map` and on `fold`,
      then add a node to it.

## After the three PRs

- Update the main spec's "Known limits" and its step list; close or update the
  #988 items this changes.
- Not planned here: dragging a node across the frame's edge, nested frames,
  creating the lambda from the component browser, tidy-up inside a frame, body
  lines in the MCP tools.
