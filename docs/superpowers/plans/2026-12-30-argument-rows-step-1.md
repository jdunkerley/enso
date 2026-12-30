# Argument Rows, Step 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** A node, and any nested call in it, can open its arguments into rows,
with edges to rows arriving from the left (#879).

**Architecture:** A saved flag on the node and overrides on nested calls decide
what is in rows. The existing widget tree draws them, with a grid container per
call. Each row publishes its identity and entry height, from which a pure
function picks a lane and another draws the edge. A relayout module modelled on
`frameRelayout.ts` makes room when an open node changes size.

**Tech Stack:** Vue 3, TypeScript, Yjs, Vitest, Playwright (mocked engine).

**Spec:**
`docs/superpowers/specs/2026-12-30-argument-rows-and-list-editing-design.md`.
Read it first. Where this plan and the spec differ, the spec wins; say so in the
report.

## Global Constraints

- Step 1 only. Lists stay on one line, uncut, with no pop-up and no paste.
- Rows are 24 px high with a 4 px gap. The first row is the 32 px node row. The
  open node's corner radius is 16 px.
- Lanes are 14 px apart, at most four; the fifth connected row and those below
  it share the fourth lane.
- The menu label is "Arguments in rows". The shortcut is `Mod+Alt+E`,
  rebindable.
- `displayMode` ("Expand Component") is something else. Do not reuse or rename
  it.
- Values stay code: no widget swaps its code for a formatted value.
- Selecting a node never changes the size an open node is laid out with.
- A closed node looks and behaves exactly as on `develop`.
- `frameLayout.ts` stays the only writer of a frame body node's absolute
  position.
- Tests assert geometry, state and text. They do not assert class names and do
  not wait fixed times.
- New UI has test ids, accessible names, and passes the existing axe checks.

## File Structure

| File (`app/gui/src/` unless noted)                                              | Responsibility                                      |
| ------------------------------------------------------------------------------- | --------------------------------------------------- |
| `app/ydoc-shared/src/ast/tree.ts`                                               | the `argumentRows` node key; `deleteWidgetMetadata` |
| `app/ydoc-server/src/fileFormat.ts`, `edits.ts`                                 | saving and loading the key                          |
| `providers/openedProjects/module/carryOver.ts`                                  | carrying it over a session change                   |
| `providers/openedProjects/graph/graphDatabase.ts`                               | `Node.argumentRows`                                 |
| `providers/openedProjects/graph/argumentRows.ts` (new)                          | pure: what is in rows, lane assignment              |
| `providers/openedProjects/graph/rowsRelayout.ts` (new)                          | making room when an open node changes size          |
| `providers/openedProjects/graph/displacement.ts`, `graph.ts`                    | the size change, actions, row and lane lookups      |
| `project-view/providers/argumentRow.ts` (new)                                   | what a row tells the ports inside it                |
| `project-view/components/GraphEditor/widgets/WidgetFunction.vue` and neighbours | drawing rows                                        |
| `project-view/components/GraphEditor/GraphEdge/rowLayout.ts` (new)              | pure: the path of an edge into a row                |
| `project-view/components/GraphEditor/GraphEdge.vue`                             | choosing that path                                  |

---

### Task 1: Saved state

**Files:**

- Modify: `app/ydoc-shared/src/ast/tree.ts` (`NodeMetadataFields`,
  `nodeMetadataKeys`, next to `setWidgetMetadata`),
  `app/ydoc-server/src/fileFormat.ts`, `app/ydoc-server/src/edits.ts`,
  `app/gui/src/providers/openedProjects/module/carryOver.ts`,
  `app/gui/src/providers/openedProjects/graph/graphDatabase.ts`
- Create: `app/gui/src/providers/openedProjects/graph/argumentRows.ts`
- Test: the existing `__tests__` beside each of these files; new
  `graph/__tests__/argumentRows.test.ts`

**Interfaces:**

- Produces: `NodeMetadataFields.argumentRows?: true`;
  `Node.argumentRows: boolean`;
  `MutableAst.deleteWidgetMetadata(widgetKey: string): void`;
  `ARGUMENT_ROWS_KEY = 'ArgumentRows'`; `savedCallOpen(ast: Ast.Ast): boolean`;
  `inRows(call: RowContext): boolean`.

- [ ] **Step 1: Write failing tests**

```ts
// graph/__tests__/argumentRows.test.ts
import { expect, test } from "vitest";
import { inRows } from "../argumentRows";

const base = {
  nodeOpen: true,
  frameOpen: false,
  parentInRows: true,
  saved: undefined,
  depth: 0,
  inOperatorChain: false,
};

test.each([
  ["the outermost call follows the node", base, true],
  ["a closed node has no rows", { ...base, nodeOpen: false }, false],
  [
    "a node with an open frame is on one line",
    { ...base, frameOpen: true },
    false,
  ],
  ["a nested call is closed by default", { ...base, depth: 1 }, false],
  [
    "a nested call opened by the user",
    { ...base, depth: 1, saved: true },
    true,
  ],
  [
    "but not while its parent is on one line",
    { ...base, depth: 2, saved: true, parentInRows: false },
    false,
  ],
  [
    "nor in an operator chain",
    { ...base, depth: 1, saved: true, inOperatorChain: true },
    false,
  ],
])("%s", (_name, context, expected) => {
  expect(inRows(context)).toBe(expected);
});
```

Extend the existing node metadata tests of `edits.ts` and `fileFormat.ts` with:
a node with `argumentRows: true` round-trips; a node without it writes no
`argumentRows` key (existing files keep their bytes); `argumentRows: "yes"`
drops only that field. Extend the carry-over test so the key is carried. Add a
graph database test: setting the key sets `Node.argumentRows`, and undoing the
**first** write clears it.

- [ ] **Step 2: Run them, expect failures**
      (`corepack pnpm --filter enso-gui exec vitest run argumentRows`, and the
      same for `ydoc-server`)

- [ ] **Step 3: Implement**

```ts
// tree.ts, in NodeMetadataFields (last, and `argumentRows: null` last in nodeMetadataKeys)
/** The node's arguments are laid out one per row. Absent: on one line. Not `displayMode`. */
argumentRows?: true | undefined

// tree.ts, after setWidgetMetadata
/** Remove the widget's metadata, so that it has its default state again. */
deleteWidgetMetadata(widgetKey: string) {
  this.fields.get('metadata').get('widget').delete(widgetKey)
}

// fileFormat.ts, last in nodeMetadata
argumentRows: z.literal(true).optional().catch(() => undefined),

// edits.ts: last key of nodeMetadataToFile
argumentRows: metadata.get('argumentRows'),
// edits.ts: applyNodeMetadataFromFile
if (metadata.get('argumentRows') !== meta.argumentRows)
  metadata.set('argumentRows', meta.argumentRows)

// graph/argumentRows.ts
import type { Ast } from '@/util/ast'

/** The key of the widget metadata holding whether a nested call is in rows. */
export const ARGUMENT_ROWS_KEY = 'ArgumentRows'

export interface RowContext {
  /** The node's saved state. */
  nodeOpen: boolean
  /** Whether a function frame hangs from the node: it is then drawn on one line. */
  frameOpen: boolean
  /** Whether the call this one is an argument of is in rows. Unused at depth 0. */
  parentInRows: boolean
  /** The call's own saved choice, if it is not the default. */
  saved: boolean | undefined
  /** 0 for the node's outermost call. */
  depth: number
  inOperatorChain: boolean
}

/** Whether a call's arguments are drawn in rows. The saved choices are kept when they do not show. */
export function inRows(context: RowContext): boolean {
  const { nodeOpen, frameOpen, parentInRows, saved, depth, inOperatorChain } = context
  if (!nodeOpen || frameOpen || inOperatorChain) return false
  return depth === 0 || (parentInRows && saved === true)
}

/** Whether the user opened this nested call. Anything malformed is the default: closed. */
export function savedCallOpen(ast: Ast.Ast): boolean {
  const state = ast.widgetMetadata(ARGUMENT_ROWS_KEY)
  return typeof state === 'object' && state != null && 'open' in state && state.open === true
}
```

In `graphDatabase.ts` handle the key in both places `displayMode` is handled
(`argumentRows: nodeMeta.get('argumentRows') === true`), and add it to the
default node. Add it to the type and the list in `carryOver.ts`.

- [ ] **Step 4: Run the tests, expect passes. Step 5: Commit**
      (`Argument rows: saved state`)

---

### Task 2: Drawing rows

**Files:**

- Create: `app/gui/src/project-view/providers/argumentRow.ts`
- Modify: `WidgetFunction.vue`, `WidgetApplication.vue`,
  `WidgetTopLevelArgument.vue`, `WidgetArgumentName.vue`,
  `WidgetFunction/ParameterMenu.vue`, `WidgetPort.vue`, `ResizableWidget.vue`,
  `GraphNode.vue`, `project-view/providers/widgetTree.ts`, `assets/base.css`,
  `providers/openedProjects/graph/graph.ts` (`PortViewInstance` and its reader)
- Test: new `app/gui/integration-test/project-view/argumentRows.spec.ts`,
  helpers in `locate.ts` / `actions.ts`

**Interfaces:**

- Consumes: `inRows`, `savedCallOpen`, `Node.argumentRows`.
- Produces:

```ts
// project-view/providers/argumentRow.ts
/** One visual line of an open node. The node's first line has none. */
export interface ArgumentRow {
  /** The port id of the argument the line belongs to: unique within the node. */
  readonly id: PortId;
  /** The middle of the line, in scene px from the node's top. */
  readonly entryY: number | undefined;
}
export const [provideArgumentRow, injectArgumentRow] = createContextStore(
  "Argument row",
  (row: ArgumentRow) => row,
);

// graph.ts
/** The line a drawn port is on; `undefined` on the node's first line or a closed node. */
function getPortRow(id: PortId): ArgumentRow | undefined;
```

`PortViewInstance` gains `row: Ref<ArgumentRow | undefined>`. A port takes the
**innermost** row provided around it. A nested call in rows provides a row for
each of its arguments; its name stays on the row that holds it.

- [ ] **Step 1: Write failing integration tests.** With the mocked `Data.read`
      and `aggregate` calls the existing specs use, and the state set through
      the project's metadata (there is no toggle yet):
  - every shown argument is on its own line, in the closed node's order; names
    share a left edge and values share a left edge (±1 px);
  - rows are 24 px high and 28 px apart; the first is 32 px; the node's top-left
    corner is where it was closed;
  - a nested call on one line stays on one line; opened, its arguments are lines
    indented under its name;
  - an operator chain stays on one line;
  - drop-downs open under their value; a text editor makes its line taller and
    pushes later lines down;
  - selecting the node changes neither its height nor any line's position; an
    argument marked `selected` in front matter has its line either way;
    the ＋ is always there;
  - a node with a saved height ignores it in rows and has it again when closed;
  - each port's rectangle matches the element drawn, also after a line above it
    grows.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement,** following "Layout" in the spec. The rules that
      matter:
  - `WidgetFunction` gets an element of its own at the outermost level in row
    mode:
    `display: grid; grid-template-columns: max-content max-content; row-gap: 4px`.
    On one line the template is unchanged.
  - Only `WidgetApplication` levels become `display: contents`. `WidgetPort`,
    `WidgetTopLevelArgument` and `WidgetArgumentName` keep their boxes and take
    the two columns with `grid-template-columns: subgrid`.
  - `WidgetArgumentName`: arrow, name and query note in column one; kind chip
    and value in column two. A connected argument without a value still has its
    line.
  - Bypass `SizeTransition` in row mode; do not animate widths.
  - A row measures `entryY` from the middle of its first line's box, relative to
    the node's root, in scene px (as `relativePortSceneRect` does).
  - Remeasure ports and rows from one `ResizeObserver` on the grid, not one per
    row.
  - `GraphNode` applies neither the inline height nor `nodeHeightOverridden` in
    row mode, and hides the bottom resize handle.
- [ ] **Step 4: Run the new spec, `widgets.spec.ts`, `argumentAccess.spec.ts`
      and the frame specs. Expect passes. Step 5: Commit**
      (`Argument rows: layout`)

---

### Task 3: Opening and closing

**Files:**

- Modify: `graph.ts`, `GraphNode.vue`, `project-view/providers/action.ts`,
  `$/configurations/graphInputBindings.ts`, `GraphEditor/selectionActions.ts`,
  `WidgetFunction.vue`
- Test: `argumentRows.spec.ts`; unit tests beside `graph.ts` and
  `graphInputBindings.ts`

**Interfaces:**

- Consumes: Tasks 1 and 2.
- Produces:
  `graph.setArgumentRows(nodeIds: Iterable<NodeId>, open: boolean): void`;
  `graph.setCallRows(nodeId: NodeId, call: AstId, open: boolean): void`;
  `graph.canOpenRows(nodeId: NodeId): boolean`; action
  `component.toggleArgumentRows`; binding `components.toggleArgumentRows`
  (`['Mod+Alt+E']`).

- [ ] **Step 1: Write failing tests:** the arrow, the menu item and the shortcut
      each open and close; mixed selections open all, a second press closes all;
      ineligible nodes and nodes with an open frame are left alone; one undo
      reverses one action over several nodes; the state survives a reload;
      closing a nested call removes its metadata key; a frame body line with no
      saved place keeps its place when opened.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement.** Use `setNodeMetadata` for each node (it saves body
      places), all in one `module.batchEdits`:

```ts
function setArgumentRows(nodeIds: Iterable<NodeId>, open: boolean) {
  module.batchEdits(() => {
    for (const id of nodeIds) {
      if (!canOpenRows(id)) continue;
      setNodeMetadata(
        id,
        (metadata) => (metadata.get("argumentRows") === true) !== open,
        (metadata) => metadata.set("argumentRows", open ? true : undefined),
      );
    }
  });
}
```

`canOpenRows` is true when the outermost call shows at least one prefix argument
and no frame hangs from the node. The arrow is the frame's arrow (reuse its icon
and style): after the ＋ at the right end, `aria-expanded`,
`data-testid="toggle-argument-rows"`; drawn on a closed node only while
`tree.showDetails`, and always when open. A nested call in an open node has its
own at its end.

- [ ] **Step 4: Run, expect passes. Step 5: Commit**
      (`Argument rows: arrow, menu and shortcut`)

---

### Task 4: Edges from the left

**Files:**

- Create: `GraphEdge/rowLayout.ts`, `GraphEdge/__tests__/rowLayout.test.ts`
- Modify: `argumentRows.ts`, `graph.ts`, `GraphEdge.vue`, `GraphEdges.vue`,
  `WidgetFunction.vue` (the inner arrow)
- Test: `argumentRows.test.ts`, `argumentRows.spec.ts`

**Interfaces:**

- Consumes: `graph.getPortRow`.
- Produces: `assignLanes(rows: Iterable<ArgumentRow>): Map<PortId, number>`;
  `rowJunctionPoints(inputs: RowEdgeInputs): JunctionPoints`;
  `graph.rowLane(nodeId: NodeId, row: PortId): number | undefined`; constants
  `LANE_GAP = 14`, `FIRST_LANE = 20`, `MAX_LANES = 4`.

- [ ] **Step 1: Write failing tests**

```ts
// GraphEdge/__tests__/rowLayout.test.ts
import { Vec2 } from "@/util/data/vec2";
import { expect, test } from "vitest";
import { rowJunctionPoints } from "../rowLayout";

const sourceSize = new Vec2(200, 32);
const points = (targetOffset: Vec2, railX: number) =>
  rowJunctionPoints({ sourceSize, targetOffset, railX }).points;

test("from the right: sideways to the rail, down it, then into the row", () => {
  expect(points(new Vec2(-300, 200), -320)).toEqual([
    new Vec2(0, 0),
    new Vec2(-320, 100),
    new Vec2(-300, 200),
  ]);
});
test("from directly above the rail: straight down it", () => {
  expect(points(new Vec2(-30, 200), -50)).toEqual([
    new Vec2(-50, 0),
    new Vec2(-50, 100),
    new Vec2(-30, 200),
  ]);
});
test("from left of the rail: down from the source, then one turn", () => {
  expect(points(new Vec2(400, 200), 380)).toEqual([
    new Vec2(84, 0),
    new Vec2(84, 100),
    new Vec2(400, 200),
  ]);
});
test("from below: up the rail", () => {
  expect(points(new Vec2(-300, -200), -320)[1]).toEqual(new Vec2(-320, -100));
});
```

```ts
// argumentRows.test.ts
test("lanes: the highest row is nearest the node, and the fifth shares the fourth", () => {
  const rows = [5, 3, 1, 4, 2].map((n) => ({
    id: `r${n}` as PortId,
    entryY: n * 28,
  }));
  const lanes = assignLanes(rows);
  expect([1, 2, 3, 4, 5].map((n) => lanes.get(`r${n}` as PortId))).toEqual([
    0, 1, 2, 3, 3,
  ]);
});
```

- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement**

```ts
// GraphEdge/rowLayout.ts
import type { JunctionPoints } from "@/components/GraphEditor/GraphEdge/layout";
import { Vec2 } from "@/util/data/vec2";
import theme from "@/util/theme";

export interface RowEdgeInputs {
  sourceSize: Vec2;
  /** The row's entry point on the node's left border, from the source's origin. */
  targetOffset: Vec2;
  /** The lane's x, from the source's origin. */
  railX: number;
}

/**
 * The junctions of an edge that arrives at a row from the left. `pathElements` draws the first
 * pair sideways then vertically, and the second vertically then sideways, so the middle point's x is
 * the vertical run and its y is only where the two pairs meet.
 */
export function rowJunctionPoints({
  sourceSize,
  targetOffset,
  railX,
}: RowEdgeInputs): JunctionPoints {
  const half = sourceSize.x / 2;
  const clearOfCorner = Math.max(half - theme.node.corner_radius, 0);
  const midY = targetOffset.y / 2;
  // Left of the rail already: straight down (or up) from the source's right end.
  // Over the rail: straight down it. Right of it: out of the source's side, from behind it.
  const x = railX > clearOfCorner ? clearOfCorner : railX;
  const startX = railX < -clearOfCorner ? 0 : x;
  return {
    points: [new Vec2(startX, 0), new Vec2(x, midY), targetOffset],
    maxRadius: theme.edge.radius,
    startsInPort: false,
  };
}
```

```ts
// graph/argumentRows.ts
export const MAX_LANES = 4;
export const FIRST_LANE = 20;
export const LANE_GAP = 14;

/** The lane of each connected row: 0 is nearest the node. */
export function assignLanes(rows: Iterable<ArgumentRow>): Map<PortId, number> {
  const byHeight = [...rows]
    .filter((row) => row.entryY != null)
    .sort((a, b) => a.entryY! - b.entryY!);
  return new Map(
    byHeight.map((row, index) => [row.id, Math.min(index, MAX_LANES - 1)]),
  );
}
```

In `GraphEdge.vue`, when `graph.getPortRow(targetExpr)` is defined: the target
is the node's left border at `entryY`; the source origin is
`source.bottom - min(half height, corner radius)`; the junctions come from
`rowJunctionPoints`; `chipCurve` and `returnTargetPos` do not apply; there is no
arrow marker. Lanes count each distinct row with a connected port, plus the row
under a dragged edge. The row draws the short inner line and arrow in the node's
text colour, outside the port, and hands a press on them to the edge drawn last,
as pressing within its last 10 px does.

- [ ] **Step 4: Integration tests:** an edge ends at its row's height on the
      node's left border; two rows' lanes are 14 px apart; two ports on one line
      share a lane; the first line and closed nodes keep edges from above;
      dragging an edge over a row draws it as it is once dropped; pressing near
      the end, or on the inner arrow, disconnects; a list's connected items all
      arrive at the list's row.
- [ ] **Step 5: Run everything in the task, plus the existing edge specs. Expect
      passes. Step 6: Commit** (`Argument rows: edges from the left`)

---

### Task 5: Making room

**Files:**

- Create: `graph/rowsRelayout.ts`, `graph/__tests__/rowsRelayout.test.ts`
- Modify: `displacement.ts` (`NodeChange.bare`), `graph.ts`
- Test: also `graph/__tests__/argumentRowsUndo.test.ts`, modelled on
  `frameUndoReopen.test.ts`

**Interfaces:**

- Consumes: `module.undoManager.holdStep(): () => void`,
  `nodeState.nodeBareSizes`, `layOut`.
- Produces:

```ts
export interface RowsRelayoutDeps {
  /** Nodes drawn in rows, not in a frame, with their measured size (`undefined`: not measured yet). */
  openNodes(): Iterable<[NodeId, Vec2 | undefined]>;
  /** Lay out for these sizes; `derived` keeps it off the undo stack. */
  layOut(sizes: ReadonlyMap<NodeId, Vec2>, derived: boolean): void;
  holdStep(): () => void;
}
export function useRowsRelayout(deps: RowsRelayoutDeps): {
  /** The size the graph was last laid out with, for a node in rows. */
  laidOutSize(id: NodeId): Vec2 | undefined;
  /** Call before a local action that changes these nodes' rows, with their present sizes. */
  begin(sizes: ReadonlyMap<NodeId, Vec2>): void;
  /** The next sizes are where the graph already stands: after undo, redo, a load or a remote change. */
  adopt(ids?: Iterable<NodeId>): void;
};
```

- [ ] **Step 1: Write failing unit tests:** opening lays out from the old size
      to the new inside the held step; closing lays out from the open size to
      the closed one, inside the step; a size change with no action lays out as
      derived; a node first seen in rows (load, remote) is adopted and moves
      nothing; after `adopt`, a changed size moves nothing; the held step is
      released when the size is measured, when the node disappears, and after
      500 ms whatever happens; a width change of less than 0.5 px does nothing;
      a change of width caused only by selection does nothing.

  And in `argumentRowsUndo.test.ts`: move a node below into place, open the node
  above (it is pushed), close, open again, then undo four times: every position
  is what it was, and no undo is swallowed (the shape of #1003).

- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement.** `NodeChange` gains `bare?: Vec2`. In `layoutNodes`
      the old box uses the laid-out size and the new box the changed one:

```ts
const bare = deps.bareSize(node.id); // graph.ts: rowsRelayout.laidOutSize(id) ?? measured
const newBare = update?.bare ?? bare;
const box = measured ? nodeBox(position, newBare!, vis, frame) : undefined;
```

`setArgumentRows` and `setCallRows` call `begin` first. Undo and redo call
`adopt()` before the sizes change (subscribe to the module's undo manager as
other code does; do not add a second manager). A remote or file change of
`argumentRows` or of the widget key calls `adopt` for that node. For the
selection rule, compare sizes measured in the same selection state: do not lay
out on a change that arrives together with `nodeDetailedView` changing and
leaves the rows as they were.

- [ ] **Step 4: Run these, every displacement and frame unit test, and
      `nodeDisplacement` specs. Expect passes. Step 5: Commit**
      (`Argument rows: make room`)

---

### Task 6: Function frames

**Files:**

- Modify: `graph/frames.ts`, `graph/frameLayout.ts`, `WidgetFunctionFrame.vue`
- Test: `frameLayout.test.ts`, `argumentRows.spec.ts`

**Interfaces:**

- Consumes: `rowLane`, `FIRST_LANE`, `LANE_GAP`.
- Produces: the body node input of `layoutFrame` gains `laneWidth: number` (0
  with no connected row, else `FIRST_LANE + LANE_GAP * (lanes used - 1) + 6`).

- [ ] **Step 1: Write failing tests:** a body node saved at `BODY_MIN_X` with
      one connected row is drawn at `x >= laneWidth` inside the frame, and its
      saved place is unchanged; with the rows closed it is drawn at its saved
      place; other body nodes do not move sideways; opening a frame on a node in
      rows shows it on one line, and closing the frame brings the rows back; an
      edge from a parameter chip to a row arrives from the left; a body node
      opening into rows grows the frame, and one undo restores the frame, the
      node and the neighbours.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement:** in `layoutFrame`, the drawn x of a body node is
      `Math.max(place.x, laneWidth)`. Dragging a body node saves the place the
      pointer gives, not the shifted one.
- [ ] **Step 4: Run all frame unit tests and specs. Expect passes. Step 5:
      Commit** (`Argument rows: function frames`)

---

### Task 7: Finish

**Files:**

- Modify: `GraphNode.vue` and `ComponentMenu.vue` (menu and name on the first
  row), `app/gui/src/project-view/CLAUDE.md`, `widgets/CLAUDE.md`,
  `CHANGELOG.md`
- Test: `argumentRows.spec.ts`

- [ ] **Step 1: Write failing tests:** the binding name's middle is the first
      row's middle; on a selected open node every connected row's edge end, the
      highest and the lowest included, is what `elementFromPoint` finds there or
      on its inner arrow; axe finds nothing new; the keyboard reaches the
      arrows.
- [ ] **Step 2: Implement.** The menu keeps its place relative to the first row.
      If a button covers an edge end, move the menu by the least that clears it.
      Take screenshots of the choice for the PR.
- [ ] **Step 3: Component browser:** editing an open node, then cancel, commit
      and undo, each leave rows, edges and positions right.
- [ ] **Step 4: Performance:** in one browser session, time opening a node with
      eight arguments and dragging a node with four connected rows, on this
      branch and on `develop` (dragging only). Put the numbers in the PR.
- [ ] **Step 5: Documentation:** a short section in `project-view/CLAUDE.md`
      (state, rows and entry points, lanes, making room, what adopts), and the
      `CHANGELOG.md` entry under `#### Enso IDE`: "Open a node's arguments into
      rows".
- [ ] **Step 6: Verify:** GUI unit tests, typecheck, lint, Prettier, and the
      whole Playwright suite once in WSL. Then a run with the real engine: open,
      close and nest; count program runs (opening or closing must cause none);
      save, reload and check the state.
- [ ] **Step 7: Open the PR** with before/after images: closed, selected, open,
      nested, edges, inside a frame. `Closes #879`. It is a feature: it waits
      for the owner's test.

## Self-review against the spec

| Spec section                      | Task                                    |
| --------------------------------- | --------------------------------------- |
| Opening a node                    | 3                                       |
| An open node                      | 2, 5, 7                                 |
| Calls inside an open node         | 1, 2, 3                                 |
| Edges into rows                   | 4, 7                                    |
| With a function frame             | 6                                       |
| State, layout, making room, edges | 1, 2, 5, 4                              |
| Lists, long lists, paste          | steps 2 and 3 of the delivery, not here |
