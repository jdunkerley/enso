# Function Frames Implementation Plan (delivery steps 1–3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

> **Status (2026-12-12): complete.** WP1 is #976, WP2 is #984 and #985 (engine
> call samples, reworked from #978 as described in
> `docs/superpowers/plans/2026-12-11-call-samples-snapshot.md`), WP3 is #977.
> The real-engine checks of WP4 were run against #977 and are reported in its
> comments. **The call-sampling interfaces in "Fixed interfaces" below were
> superseded** by that plan and by the wiki page
> [Language-Server-Protocol-Language-Server](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#executioncontextsetcallsamples):
> `setCallSample` and `callSampleUpdate` do not exist; the protocol is
> `setCallSamples` and `callSamples`. This plan is kept as written, as the
> record of the first design.

**Goal:** A lambda written as an argument (`prices.map item-> ...`) can be
opened into a read-only frame of nodes on the canvas that shows each body node's
value for one chosen call.

**Architecture:** Three work packages, one PR each. WP1 makes the compiler
accept named parameters in function types and adds them to the standard library.
WP2 makes the engine sample one call of a chosen lambda and report call counts
over a new protocol request and notification. WP3 draws the frame in the GUI
against that protocol. WP1 and WP2 are independent of the GUI; WP3 is written
against the protocol fixed below and a mock language server, then checked
against a real engine in WP4.

**Tech Stack:** Scala and Java (engine, `sbt`), Enso (standard library),
TypeScript and Vue (GUI, `corepack pnpm`), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-10-function-frames-design.md`.
Delivery steps 4–6 of the spec (editing in the frame, `+ index` and the failure
jump, picking the call from a visualisation) get their own plan once WP3's
structure exists.

## Global Constraints

- The code form is an inline lambda on the call. No new syntax beyond named
  parameters in function types.
- A sampled call is a **call number** (1-based), never an item index.
- The chosen call number and the open state are node metadata. They never change
  the code.
- Names in function types are descriptive. They must not add or change any
  runtime check.
- No generics: `(item : a) -> b` with flowing type variables is out of scope.
- Use `corepack pnpm`, never bare `pnpm` or `npm`.
- Every UI PR attaches before and after images through the orphan
  `pr-screenshots` branch (`pr-<N>/<file>.png`), never on the feature branch.
- Never `git stash` (the stash list is shared with the owner's work in
  progress). Never `gh pr merge --delete-branch` on a branch checked out in a
  worktree.
- These are feature PRs: get them green and stop. The owner merges.
- Commit trailer: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Fixed interfaces

> **Superseded for call sampling.** "Named function types" below was implemented
> by #976. "Call sampling: runtime API", "Call sampling: JSON-RPC" were replaced
> by `docs/superpowers/plans/2026-12-11-call-samples-snapshot.md` (section 1)
> and the wiki page named at the top. "Node metadata" is also changed: the call
> number is now its own field, `frameCall`, outside the undo stack (the spec,
> Part 3). The work packages are complete: #976, #984 and #985, #977.

Every work package uses exactly these names.

### Named function types (WP1 produces, WP3 and later consume)

A parameter of a function type may be written `(name : Type)`:

```
(item : Any) -> Any
(index : Integer) -> (item : Any) -> Any
(accumulator : Any) -> (item : Any) -> Any
```

The argument's type text in the suggestion database (`reprType`) keeps that form
verbatim, for example `(index : Integer) -> (item : Any) -> Any`.

### Call sampling: runtime API (`Runtime.scala`, object `Api`)

```scala
/** Selects which call of a lambda is sampled; `call = None` clears it. */
final case class SetCallSampleRequest(
  contextId: ContextId,
  expressionId: ExpressionId,
  call: Option[Int]
) extends ApiRequest

final case class SetCallSampleResponse(contextId: ContextId) extends ApiResponse

final case class CallSample(
  expressionId: ExpressionId,
  totalCalls: Int,
  failedCalls: Int,
  firstFailedCall: Option[Int],
  sampledCall: Option[Int]
)

final case class CallSampleUpdate(
  contextId: ContextId,
  samples: Vector[CallSample]
) extends ApiNotification
```

- `expressionId` is the id of the lambda expression. For a curried chain
  (`index-> item-> body`) it is the outermost lambda's id.
- A **call** is one execution of the lambda's body.
- `call` is 1-based. `sampledCall` is `min(call, totalCalls)`, or `None` when
  `totalCalls` is 0.
- A call has failed when the body returns a dataflow error or a panic leaves it.

### Call sampling: JSON-RPC (language server and GUI)

Request `executionContext/setCallSample`:

```typescript
interface SetCallSampleParams {
  contextId: ContextId;
  expressionId: ExpressionId;
  /** 1-based call number; null clears the selection. */
  call: number | null;
}
// result: null. Requires the same capability as `executionContext/recompute`.
```

Notification `executionContext/callSampleUpdate`:

```typescript
interface CallSample {
  expressionId: ExpressionId;
  totalCalls: number;
  failedCalls: number;
  firstFailedCall?: number;
  sampledCall?: number;
}
interface CallSampleUpdateParams {
  contextId: ContextId;
  samples: CallSample[];
}
```

Sent after each execution that ran at least one selected lambda's host
expression, before `executionContext/executionComplete`.

### Node metadata (WP3)

`NodeMetadataFields` in `app/ydoc-shared/src/ast/tree.ts` gains:

```typescript
/** A function frame hanging below this node. */
frame?: { open: boolean; call: number } | undefined
```

One frame per node in this plan: the first lambda-literal argument of the node's
outermost call.

---

## WP1: Named function types (branch `feat/named-function-types`)

Verified on 2026-12-10 with the built engine: `(item : Any) -> Any` parses, and
the compiler then fails with ``The name `item` could not be found`` for a method
argument ascription and for a signature line.

### Task 1.1: The compiler accepts a named parameter in a function type

**Files:**

- Modify: the type-resolution passes under `engine/runtime-compiler/src/main/`
  (start from where the error text `could not be found` is produced,
  `data/BindingsMap.scala`, and the passes that turn `->` in a type into a
  function type: search for `TypeFunctions`, `TypeNames`, `TypeSignatures`).
- Test: a new `NamedFunctionTypesTest` beside the existing compiler tests in
  `engine/runtime-integration-tests/src/test/` (follow the nearest test that
  compiles and runs a module from a string, for example the ones using
  `InterpreterTest` or `ContextUtils`).

**Interfaces:**

- Produces: the named form listed under "Fixed interfaces".

- [ ] **Step 1: Write the failing test.** It compiles and runs this module and
      expects `4`, `3`, `[2, 4]` on standard output:

```
from Standard.Base import all

type My
    Value v

    apply self (function : (item : Any) -> Any) = function self.v

    apply2 self (function : (index : Integer) -> (item : Any) -> Any) = function 0 self.v

my_map : Vector -> ((item : Any) -> Any) -> Vector
my_map vec function = vec.map function

main =
    IO.println ((My.Value 3).apply x-> x+1)
    IO.println ((My.Value 3).apply2 i-> x-> x+i)
    IO.println (my_map [1, 2] (x-> x*2))
```

- [ ] **Step 2: Run it and confirm it fails** with
      ``The name `item` could not     be found``.
- [ ] **Step 3: Implement.** In a type expression, a parenthesised `name : Type`
      used as a parameter of `->` resolves as `Type`; `name` is kept only for
      display. A lowercase name there must not be looked up as a binding.
      Anywhere else a type ascription keeps its current meaning.
- [ ] **Step 4: Add negative and behaviour tests.**
  - `apply self (function : (item : Missing_Type) -> Any)` still reports that
    `Missing_Type` cannot be found.
  - Passing a non-function to `apply` fails exactly as it does for
    `(function : Any -> Any)`: write the same call against both signatures and
    assert the same error.
- [ ] **Step 5: Run the test class and the existing type-signature tests**
      (`sbt "runtime-integration-tests/testOnly *NamedFunctionTypesTest *TypeSignaturesTest"`)
      and confirm they pass.
- [ ] **Step 6: Commit.**

### Task 1.2: The names reach the suggestion database

**Files:**

- Modify: `engine/runtime-suggestions/src/main/` (the builder that renders an
  argument's type as text, `SuggestionBuilder`).
- Test: the existing `SuggestionBuilderTest`.

- [ ] **Step 1: Write failing tests** in `SuggestionBuilderTest`: for
      `foo self (function : (index : Integer) -> (item : Any) -> Any) = ...` and
      for the same types given on a signature line
      (`foo : ((index : Integer) ->     (item : Any) -> Any) -> Any`), the
      argument `function` has
      `reprType == "(index : Integer) -> (item : Any) -> Any"`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement** so the rendered text keeps the names. Unnamed
      function types render exactly as before.
- [ ] **Step 4: Run `SuggestionBuilderTest`** and confirm the whole class
      passes.
- [ ] **Step 5: Check the consumers of the type text.**
      `git grep -n reprType     app/ docs-site/ tools/` and read each use that
      parses the text. Run `corepack pnpm --filter enso-gui run test:unit` and
      the docs-site catalogue generator's tests. Fix any consumer that
      mis-parses a named parameter, with a unit test beside it.
- [ ] **Step 6: Commit.**

### Task 1.3: Name the parameters in the standard library

**Files:**

- Modify under `distribution/lib/Standard/`:
  `Base/0.0.0-dev/src/Data/Vector.enso`, `Data/Array.enso`, `Data/Range.enso`,
  `Data/Time/Date_Range.enso`, `Data/Dictionary.enso`,
  `System/File_By_Line.enso`, `Table/0.0.0-dev/src/Column.enso`.

Rules:

- Change **only type text**. Where a method has a signature line
  (`map : (Any -> Any) -> ...`), put the names there. Where it has an inline
  ascription (`Column.map self (function : Any -> Any) ...`), edit that. Do not
  add an ascription to an argument that has none: that would add a runtime
  check.
- Names: the element is `item`; the position is `index`; a fold's running value
  is `accumulator`; a dictionary's function parameters are `key` and `value`.
- Cover every method whose argument is a function called once per element:
  `map`, `map_with_index`, `flat_map`, `filter`, `filter_with_index`,
  `partition`, `partition_with_index`, `each`, `each_with_index`, `fold`,
  `fold_with_index`, `running_fold`, `reduce`, `any`, `all`, `find`,
  `index_of`/`last_index_of` where they take a predicate, `count`, and the same
  on the other types. `git grep -n "_with_index" distribution/lib/Standard`
  lists the 23 index variants.

- [ ] **Step 1: Edit the signatures** by the rules above.
- [ ] **Step 2: Build the distribution** (`sbt buildEngineDistribution`) and
      confirm the libraries compile.
- [ ] **Step 3: Run the affected library tests** from `test/` (the working
      directory must be `test`; see the root `CLAUDE.md`): `Base_Tests` with the
      filters `Vector`, `Range`, `Dictionary`, `Array`, and `Table_Tests` with
      `Column`. Confirm tests actually ran (a filter that matches nothing still
      prints `0 tests failed`).
- [ ] **Step 4: Add the changelog entry** under `# Next Release`,
      `#### Enso Language & Runtime`: named parameters in function types.
- [ ] **Step 5: Run `sbt "scalafmtCheckAll; javafmtCheckAll"`**, commit, push,
      open the PR.

---

## WP2: Engine call sampling (branch `feat/call-sampling`)

What exists (read on 2026-12-10, not run):

- `IdExecutionInstrument.bind` (`engine/runtime-instrument-id-execution/`)
  instruments every identified expression in the entered function's source
  range, including the bodies of lambdas written inline.
- `ExecutionCallbacks.updateCachedResult`
  (`engine/runtime-instrument-common/.../service/ExecutionCallbacks.java`) runs
  on every execution of such an expression; `RuntimeCacheImpl.offer` overwrites
  by expression id, so the last call wins.
- `RuntimeCacheImpl.findCachedResult`, called from the instrument's `onEnter`,
  can return a cached value instead of executing.
- `ProgramExecutionSupport.scala` sends `ExpressionUpdates` from the callbacks.
- Commands live in
  `engine/runtime-instrument-common/src/main/scala/org/enso/interpreter/instrument/command/`
  (`RecomputeContextCmd.scala` is the nearest model) and are registered in
  `CommandFactoryImpl.scala`.
- Language-server handlers live in
  `engine/language-server/src/main/scala/org/enso/languageserver/requesthandler/executioncontext/`
  (`RecomputeHandler.scala` is the model); the JSON-RPC methods are declared in
  `runtime/ExecutionApi.scala`.
- Runtime tests:
  `engine/runtime-integration-tests/src/test/scala/org/enso/interpreter/test/instrument/`
  (`RuntimeRecomputeTest.scala` is the model).

All test programs below use this module unless stated, with every expression
given an id through the test metadata helper (`Metadata` in the same test
folder):

```
from Standard.Base import all

main =
    prices = [12.5, 8, 20]
    rate = 2
    result = prices.map item->
        gross = item * rate
        gross + 1
    result
```

Ids needed: `idLambda` (the `item-> ...` lambda), `idGross` (`item * rate`),
`idLast` (`gross + 1`), `idResult` (the `prices.map ...` expression).

### Task 2.1: The cache hazard test

**Files:**

- Create:
  `engine/runtime-integration-tests/src/test/scala/org/enso/interpreter/test/instrument/RuntimeCallSampleTest.scala`

- [ ] **Step 1: Write a test** that pushes `main`, waits for completion,
      attaches a visualisation to `idGross` (which makes its value strongly
      cached), then edits `rate = 2` to `rate = 3` and waits again. Assert the
      final `result` is `[38.5, 25, 61]`: every call computed its own `gross`.
- [ ] **Step 2: Run it.** If it fails (all three elements equal), the hazard is
      real: make `findCachedResult` never answer for an expression that lies
      inside a lambda body, and re-run until it passes. If it passes, keep the
      test and note in the PR that the hazard did not reproduce.
- [ ] **Step 3: Commit.**

### Task 2.2: API messages and the command

**Files:**

- Modify:
  `engine/polyglot-api/src/main/scala/org/enso/polyglot/runtime/Runtime.scala`
  (add the four case classes from "Fixed interfaces" and register them wherever
  `RecomputeContextRequest`/`RecomputeContextResponse` are registered for
  serialisation).
- Create:
  `engine/runtime-instrument-common/src/main/scala/org/enso/interpreter/instrument/command/SetCallSampleCmd.scala`
- Modify: `CommandFactoryImpl.scala`, and the per-context state that holds the
  stack and visualisations (add `callSamples: Map[ExpressionId, Int]`).

- [ ] **Step 1: Write failing tests** in `RuntimeCallSampleTest`:
  - `SetCallSampleRequest` for an unknown context returns
    `ContextNotExistError`.
  - For a known context it returns `SetCallSampleResponse`.
- [ ] **Step 2: Run and confirm they fail** (the message does not exist).
- [ ] **Step 3: Implement** the messages and `SetCallSampleCmd`: store or clear
      the selection, reply, invalidate the cached value of the expression that
      contains the lambda, and schedule execution the way `RecomputeContextCmd`
      does.
- [ ] **Step 4: Run and confirm they pass. Commit.**

### Task 2.3: Count calls and report only the sampled one

**Files:**

- Modify: `ExecutionCallbacks.java`, the id-execution instrument
  (`IdExecutionInstrument.java` and its event node), and
  `ProgramExecutionSupport.scala` (send `CallSampleUpdate` before
  `ExecutionComplete`).

- [ ] **Step 1: Write failing tests** in `RuntimeCallSampleTest`, each setting a
      selection on `idLambda` and then waiting for completion:
  - **`map`, call 2:** exactly one update for `idGross` with value `16` and one
    for `idLast` with value `17`; `CallSampleUpdate` holds
    `CallSample(idLambda, totalCalls = 3, failedCalls = 0, firstFailedCall = None, sampledCall = Some(2))`.
  - **Changing the call:** then `SetCallSampleRequest(…, Some(3))` produces
    `idGross = 40`, `idLast = 41`, `sampledCall = Some(3)`, and no update for
    `prices` or `rate` (they come from the cache).
  - **Beyond the total:** `Some(10)` gives the values of call 3 and
    `sampledCall = Some(3)`.
  - **Zero calls:** with `prices = []`, `totalCalls = 0`, `sampledCall = None`,
    and no update for `idGross`.
  - **Clearing:** `None` restores today's behaviour and no `CallSampleUpdate` is
    sent.
  - **`map_with_index`:** `prices.map_with_index index-> item-> item * index`,
    call 3 reports `40`.
  - **`fold`:** `prices.fold 0 accumulator-> item-> accumulator + item`, call 3
    reports `40.5`, `totalCalls = 3`.
  - **A failing call:** `prices = [12.5, 'n/a', 20]` with the body `item * rate`
    wrapped so the error is a dataflow error
    (`Panic.catch Any (item * rate) c-> Error.throw c.payload`):
    `failedCalls = 1`, `firstFailedCall = Some(2)`.
  - **A panic:** the same input without the wrapper:
    `firstFailedCall = Some(2)`, `totalCalls = 2`.
- [ ] **Step 2: Run and confirm they fail.**
- [ ] **Step 3: Implement.** Count each execution of a selected lambda's body in
      execution order. While a selection exists for a lambda, expressions inside
      its body report (value update, cache offer, one-shot visualisations) only
      during the selected call. Detect the end of the run to clamp when the
      selection is beyond the total: record the last call's values as a
      candidate and report them if the selected call never arrives. Store
      nothing for other calls.
- [ ] **Step 4: Run the class until it passes**, then the neighbouring classes
      (`RuntimeServerTest`, `RuntimeRecomputeTest`, `RuntimeVisualizationsTest`,
      `RuntimeInstrumentTest`) to confirm nothing regressed.
- [ ] **Step 5: Commit.**

### Task 2.4: Nested selections

- [ ] **Step 1: Write a failing test:**

```
main =
    rows = [[1, 2], [10, 20, 30]]
    result = rows.map row->
        row.map cell->
            cell * 2
    result
```

      With the outer lambda at call 2 and the inner at call 3, the update for
      `cell * 2` is `60`, and the inner `CallSample` has `totalCalls = 3`. With
      the outer at call 1 and the inner still at 3, the inner sample is clamped:
      `sampledCall = Some(2)`, value `4`.

- [ ] **Step 2: Implement:** an inner selected lambda is counted only inside the
      outer lambda's selected call, restarting from 1.
- [ ] **Step 3: Run the class. Commit.**

### Task 2.5: Language server JSON-RPC

**Files:**

- Create:
  `engine/language-server/src/main/scala/org/enso/languageserver/requesthandler/executioncontext/SetCallSampleHandler.scala`
- Modify: `runtime/ExecutionApi.scala` (declare `executionContext/setCallSample`
  and the `executionContext/callSampleUpdate` notification), the context
  registry and its protocol objects that route `RecomputeContextRequest` (follow
  every place `Recompute` appears), and the JSON-RPC method registration.
- Test: beside the existing recompute protocol test (search
  `executionContext/recompute` under `engine/language-server/src/test/`).
- Docs: the wiki page `Language-Server` protocol section (clone
  `https://github.com/jdunkerley/enso.wiki.git` into a scratch directory; add
  both messages next to `executionContext/recompute`; push; mention it in the PR
  body).

- [ ] **Step 1: Write failing protocol tests:** the request with a valid
      capability returns `null` and forwards `Api.SetCallSampleRequest`; without
      the capability it is refused like recompute; an `Api.CallSampleUpdate`
      from the runtime is delivered as `executionContext/callSampleUpdate` with
      the JSON shape in "Fixed interfaces" (absent options omitted).
- [ ] **Step 2: Implement, run, confirm they pass.**
- [ ] **Step 3: Run `sbt "scalafmtCheckAll; javafmtCheckAll"`**, commit, push,
      open the PR with the `CI: No changelog needed` label (nothing is visible
      until WP3).

---

## WP3: Read-only frame (branch `feat/function-frames-readonly`)

What exists (read on 2026-12-10):

- `app/gui/src/providers/openedProjects/graph/graphDatabase.ts` (`updateNodes`)
  builds nodes only from the top-level statements of one function. A lambda is
  part of its node's expression; its lines are not nodes.
- `app/gui/src/providers/openedProjects/project/executionContext.ts` wraps the
  language-server context (`push`, `recompute`, visualisations).
- `app/ydoc-shared/src/languageServer.ts` declares the JSON-RPC requests;
  notification types are beside it.
- `app/gui/integration-test/mock/lsHandler.ts` is the mock language server the
  Playwright suite runs against.
- Node displacement on expansion: see
  `docs/superpowers/specs/2026-11-13-node-displacement-design.md`.

Before starting, read `app/gui/CLAUDE.md` and load the `typescript-guidelines`
skill.

### Task 3.1: Protocol types and execution-context state

**Files:**

- Modify: `app/ydoc-shared/src/languageServer.ts` and its types file
  (`setCallSample(contextId, expressionId, call)` and the
  `executionContext/callSampleUpdate` notification), `executionContext.ts`.
- Test: the existing unit tests beside `executionContext.ts`.

**Interfaces:**

- Produces, on the execution context object:

```typescript
/** Select the sampled call of a lambda; null clears it. Re-sent when the context is recreated. */
setCallSample(lambdaId: ExternalId, call: number | null): void
/** Latest counts per lambda, from `executionContext/callSampleUpdate`. */
readonly callSamples: ReadonlyMap<ExternalId, CallSample>
```

- [ ] **Step 1: Write failing unit tests:** `setCallSample` sends the request; a
      `callSampleUpdate` notification for this context fills `callSamples`; one
      for another context is ignored; after the context is recreated the
      selections are sent again.
- [ ] **Step 2: Implement, run, commit.**

### Task 3.2: The frame model

**Files:**

- Create: `app/gui/src/providers/openedProjects/graph/functionFrame.ts`
- Modify: `app/ydoc-shared/src/ast/tree.ts` (`frame` in `NodeMetadataFields` and
  `nodeMetadataKeys`).
- Test:
  `app/gui/src/providers/openedProjects/graph/__tests__/functionFrame.test.ts`

**Interfaces:**

- Produces:

```typescript
export interface FrameInput {
  /** The parameter's pattern AST. */
  pattern: Ast.Ast;
  name: string;
}
export interface FrameBodyNode {
  /** The expression of this line (the right-hand side for an assignment). */
  expression: Ast.Expression;
  /** The bound name, when the line is an assignment. */
  binding: string | undefined;
  externalId: ExternalId;
}
export interface FunctionFrame {
  /** The outermost lambda of the chain; its external id is the sampling id. */
  lambda: Ast.Function;
  lambdaId: ExternalId;
  inputs: FrameInput[];
  body: FrameBodyNode[];
  /** The last body line: the frame's output. */
  output: FrameBodyNode | undefined;
}
/** The frame of a node's expression: the first lambda-literal argument of its outermost call. */
export function functionFrameOf(
  nodeExpression: Ast.Expression,
): FunctionFrame | undefined;
/** Text for the closed node: `item -> 2 steps`; undefined for a one-line lambda (shown as code). */
export function frameSummary(frame: FunctionFrame): string | undefined;
```

- [ ] **Step 1: Write failing tests** parsing each of these and checking the
      result:
  - `prices.map item->\n    gross = item * rate\n    gross.round` gives inputs
    `[item]`, two body nodes (`gross` bound, the last unbound), output the last,
    summary `item -> 2 steps`.
  - `prices.map_with_index index-> item-> index * item` gives inputs
    `[index, item]`, one body node, `lambdaId` of the outer lambda, summary
    `undefined`.
  - `prices.fold 0 accumulator-> item->\n    accumulator + item` gives inputs
    `[accumulator, item]`.
  - `prices.map transform`, `prices.map (_ * 2)` and `prices.map .length` give
    `undefined`.
  - `prices.sum` gives `undefined`.
- [ ] **Step 2: Implement, run, commit.**

### Task 3.3: Body nodes in the graph database

**Files:**

- Modify: `graphDatabase.ts` and the node type it stores.
- Test: the existing graph database unit tests.

- [ ] **Step 1: Write failing tests:** for a function whose body contains the
      block-lambda `map` above with `frame: { open: true, call: 1 }` in the host
      node's metadata:
  - the database holds a node for each body line, marked with the host node's id
    (`frameHost`);
  - the host node exposes its `FunctionFrame`;
  - connections exist from the `item` input to `gross`'s expression, from
    `gross` to the last line, and from the outer `rate` node to the body node
    that uses it;
  - with `open: false` (or no `frame` metadata) there are no body nodes and the
    connection from `rate` ends at the host node, as today.
- [ ] **Step 2: Implement.** Body nodes are real database nodes so that values,
      hover and visualisations work unchanged; they carry `frameHost` and a
      position relative to the frame's origin (auto-stacked top to bottom when
      they have none).
- [ ] **Step 3: Run the graph unit tests, commit.**

### Task 3.4: Drawing the frame

**Files:**

- Create: `app/gui/src/project-view/components/GraphEditor/GraphFrame.vue`
  (frame border, input chips, output port, stepper slot) and `FrameStepper.vue`.
- Modify: the graph editor's node layer to draw a frame under an open host node,
  the function-argument widget to draw the closed summary and the open and close
  arrow, and the edge layer for the input-chip and output-port ends.
- Test: component tests beside them; Playwright spec
  `app/gui/integration-test/project-view/functionFrame.spec.ts`; mock support in
  `lsHandler.ts` for `executionContext/setCallSample` (reply `null`, then send a
  `callSampleUpdate` built from a fixture).

Behaviour:

- The arrow on the function argument toggles `frame.open` in the host node's
  metadata (creating `{ open: true, call: 1 }` the first time).
- Opening pushes neighbouring nodes aside with the existing displacement
  behaviour; closing lets them return.
- The frame is read-only in this plan: body nodes cannot be edited, dragged,
  deleted or connected, and the component browser cannot be opened inside it.
  Hover and visualisations work.
- Opening sends `setCallSample(lambdaId, frame.call)`; closing sends
  `setCallSample(lambdaId, null)`.
- The stepper shows `call <sampledCall> of <totalCalls>`, with previous, next
  and a typed number; a change writes `frame.call` and sends `setCallSample`. It
  is disabled at the ends. When the engine clamps (`sampledCall` differs from
  `frame.call`), `frame.call` is updated to match.
- `totalCalls` of 0 shows `not run` in place of the stepper and body nodes show
  no values.
- While the context is executing, body nodes show the normal pending state.

- [ ] **Step 1: Write the Playwright spec** against the mock: open the frame,
      see two body nodes and the `item` chip; the stepper reads `call 1 of 3`;
      next sends `setCallSample` with `call: 2`; close removes the body nodes.
      Do not add `toHaveScreenshot` assertions unless the baselines are
      generated on Linux (WSL).
- [ ] **Step 2: Implement** until the spec and the component tests pass.
- [ ] **Step 3: Run** `corepack pnpm --filter enso-gui run test:unit`, the
      typecheck and lint for the GUI, and the new spec three times.
- [ ] **Step 4: Screenshots.** Capture the closed node, the open frame and the
      zero-calls state from the Playwright run; commit them to the
      `pr-screenshots` branch under `pr-<N>/` and embed them in the PR body.
- [ ] **Step 5: Add the changelog entry** under `#### Enso IDE`, commit, push,
      open the PR.

---

## WP4: Check against a real engine

After WP1–WP3 are green:

- [ ] Create `test/function-frames-integration` from `develop` and merge the
      three branches into it.
- [ ] Build an installer with
      `corepack pnpm --filter build-scripts run ide-local` (Windows; see
      `tools/build-scripts/CLAUDE.md`).
- [ ] Run the unpacked app with `ENSO_TEST_USER_DATA_DIR` set to a scratch
      folder, on a project holding the `prices.map` example, a `map_with_index`,
      a `fold` and a nested map. Open each frame and step through the calls.
      Record what works and what does not, with screenshots, as a comment on the
      WP3 PR.
- [ ] Fix what the run finds on the branch that owns it, and repeat.
