# Function frames: `map`, `fold` and other function arguments on the graph

Status: design for review. Agreed with the owner on 2026-12-10, section by
section, from a mock-up shown in the conversation (closed node, open `map`,
`map_with_index`, `fold`, and a failing call).

**Status (2026-12-12): delivery steps 1–3 are merged; steps 4–6 are not built.**
The merged work is #976 (named parameters in function types), #984 (the block
lambda's id), #985 (the engine's call samples) and #977 (the read-only frame).
This document was written before the build and has been brought in line with it:
Part 2 describes the protocol as built, Part 3 the frame as the owner approved
it, and "Known limits" lists what is open. The exact protocol shapes are in the
wiki page
[Language-Server-Protocol-Language-Server](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#executioncontextsetcallsamples).
The plans are `docs/superpowers/plans/2026-12-10-function-frames.md` and, for
call sampling, `docs/superpowers/plans/2026-12-11-call-samples-snapshot.md`.

## Why

`Vector.map`, `map_with_index`, `fold`, `filter`, `each` and `Column.map` take a
function. On the graph that function is code typed into the node:
`prices.map item-> item * rate`. The user cannot build it from components,
cannot see inside it, and cannot see what one item turns into.

The owner also intends to replace the frontend at some point (its licence is
AGPL-3.0), so as much of this as possible lives in the code form, the standard
library, the engine and its protocol. The GUI part is drawing and code edits.

## What the user sees

A lambda written in place as an argument can be opened into a **frame**: a
region of the canvas that hangs below its node and shows the lambda's body as
nodes.

```
prices = [12.5, 8, 20]
rate = 1.2
result = prices.map item->
    gross = item * rate
    gross.round
```

```
 [ [12.5, 8, 20] ]            [ 1.2 ]          prices, rate
        |                        |
 [ map  function (item)        v ]             result (the host node, as wide as its frame)
 +--|-----|----------------------+
 |     |                         |
 |     |    [ item * rate ] <----+              gross    9.6
 |            |                    |
 |     [ gross . round ]            |              rounded  10
 |            |                     |
 +-o--------------- < call 2 of 3 > [return]
  |
 [ result . sum ]                                total    49
```

- The frame **is** the lambda. Its parameters are the frame's inputs, each line
  of its body is a node, and the last line feeds the output port.
- `rate` is defined outside and connects straight in. That is an ordinary
  capture.
- Each node inside runs once per item, so the frame has a **stepper**, docked on
  its bottom edge left of `return`, that picks one call of the body. Every node
  inside shows its value for that call.
- Closed, the host node is one node as today. A block lambda shows its
  parameters and a step count (`item -> 2 steps`) with an arrow to open it. A
  one-line lambda stays as code on the node, with the same arrow.

Nothing here is specific to `map`. Any argument that takes a function opens the
same way.

### The sampled call is a call number, not an item number

The stepper selects **the Nth call of the body**. For `map` that is item N. For
`fold`, call N arrives with the accumulator as it stood after calls 1 to N−1, so
`fold` needs no special case:

```
total = prices.fold 0 accumulator-> item->
    accumulator + item
```

Call 3 shows `accumulator` 20.5, `item` 20, result 40.5.

### Index variants

A frame shows a ghost input `+ index` when the method has an index partner.
Clicking it rewrites the call:

```
result = prices.map item-> ...
result = prices.map_with_index index-> item-> ...
```

The host node shows the real method name, so the node always matches the code.
Removing an unused `index` input reverses the rewrite.

### Failing calls

The frame shows how many calls failed (`1 failed`). Clicking that moves the
stepper to the first failing call, and the failing node shows the error for that
call as any node does today.

## Decisions

| Question                        | Decision                                           |
| ------------------------------- | -------------------------------------------------- |
| Where the body is edited        | In place, in a frame on the same canvas            |
| Code form                       | An inline lambda on the call; no new syntax        |
| Values inside the frame         | One sampled call, chosen by the user               |
| How values reach the frame      | The engine samples call N during the normal run    |
| Type system                     | Named parameters in function types; no generics    |
| Typed vectors (`Vector Text`)   | Out of scope; runtime types are used inside frames |
| Where the chosen call is stored | Node metadata, default 1; never in the code        |

Two alternatives for delivering values were rejected:

- **Entering the lambda as a stack frame.** A context reports values for one
  frame at a time, so outer and body values could not be shown together without
  a second context per frame. The sampled call would also run twice, repeating
  any side effect in the body.
- **Evaluating the body from the GUI** against `input.at N`. No engine change,
  but the logic would sit in the frontend that is to be replaced, would need to
  know each method's semantics, and could not do `fold`.

## Part 1: code form and library signatures

### What becomes a frame

- An argument whose declared type is a function and whose value is a lambda
  literal, single-line or block.
- Several parameters are the usual curried form: `index-> item-> ...`.
- Arguments that are not a lambda literal stay as code on the node: a named
  function (`.map transform`), a section (`.map (_ * 2)`), a method reference
  (`.map .length`). Converting those into a frame is out of scope.
- The code does not change to support the frame. Positions of body nodes are
  node metadata, as for any node.

### Named function types

```
map self (function : (item : Any) -> Any) ...
map_with_index self (function : (index : Integer) -> (item : Any) -> Any) ...
fold self init (function : (accumulator : Any) -> (item : Any) -> Any)
```

- The names are descriptive. Nothing checks that a lambda uses them.
- The IDE uses them to name the parameters of a lambda it creates, adding a
  suffix when the name is already bound in scope.
- An argument's type reaches the IDE as text (`reprType` in the suggestion
  database), so the names travel with no protocol change.
- **Open point, to test first:** this form is used nowhere in the library today
  and it is not confirmed that the compiler accepts it in a signature. If it
  does not, the fix is a compiler change, not an annotation beside the argument.

### Pairing a method with its index variant

By convention, with no annotation: `X_with_index` on the same type, whose
function type has the same named parameters as `X` plus one named `index`.
Matching is by name, not position: `fold_with_index` takes `accumulator`,
`index`, `item`.

### Library work

Add the names to every function-taking method on `Vector`, `Array`, `Range`,
`Date_Range`, `Dictionary`, `File_By_Line` and `Column`: the 14 `_with_index`
methods, their partners, and `filter`, `each`, `fold` and similar.

## Part 2: engine and protocol

Findings this rests on (from reading the code on 2026-12-10; nothing was run):

- Expressions inside an inline lambda are already instrumented: the instrument
  covers the entered function's source range, and a lambda written in it falls
  inside (`IdExecutionInstrument.bind`).
- Values are keyed by expression id only (`RuntimeCacheImpl.offer`), so each
  call overwrites the last and every call sends an update.
- `findCachedResult` can answer an expression from the cache instead of
  executing it. For an id inside a loop body that would give every call the same
  value.
- `Vector.map`, `fold` and `each` are Enso code (`Array_Like_Helpers.enso`), so
  the body is called through ordinary Enso call sites.

### Selecting a call

As built, the client sends the whole set of selections in one request,
`executionContext/setCallSamples { contextId, revision, selections }`. Each
selection is `{ expressionId, call }`: the lambda's own id (for a curried chain
the outermost lambda's id) and the call to sample, from 1. The set replaces the
previous one in full and `[]` clears it. `revision` is a number the client
picks; the server echoes it and does not interpret it. A closed frame has no
selection and costs nothing.

- The selections are a parameter of the context, separate from the enter-node
  stack. They stay while the stack changes and while the code is edited.
- Adding a selection or changing its call runs the context; removing one runs
  nothing. Upstream nodes come from the cache as usual.
- Sets apply in the order they arrive. The server does not retry; a client whose
  request fails sends the whole set again.
- An invalid set (a call below 1, or a lambda selected twice) is refused whole
  with error 2008 (`InvalidCallSampleError`).
- Support is announced by the feature flag `callSamples` in the result of
  `session/initProtocolConnection`. An older server answers the request with
  `-32601`.

### During the run

- A sampling binding only observes. It counts entries into each selected lambda,
  in execution order, and records the values of the body during call N. It never
  reads or writes the value cache, never runs a tail call in place and never
  changes the execution environment or the control flow.
- The sampled values are described after the program has finished, not during
  the call.
- Nothing is stored for calls that are not selected. With no selection no
  sampling binding is attached; the one thing every run shares is a check on
  each cache write, which keeps a run that has been overtaken from writing back
  a value a newer run invalidated.

### Reported back

One notification,
`executionContext/callSamples { contextId, revision, samples }`, after every run
that reaches its end and before its `executionComplete` or `executionFailed`. It
has one entry per selection. Each entry has:

- `status`: `sampled`, `notReached`, `notEvaluated` or `notFound`;
- `snapshot`: a number that changes only when the entry's contents are new, so a
  client can skip an entry it already has;
- `totalCalls`, `failedCalls` and `firstFailedCall`: a call has failed if it
  returns an error value or panics;
- when `sampled`, `values` (the item shape of `expressionUpdates`) and
  `unavailable` (each other body expression, with `notExecuted` or `tailCall`).

A run that is interrupted (`executionContext/interrupt`) or aborted by a later
request sends no `callSamples`; the client sends `executionContext/recompute` to
get an answer. A run that fails before it reaches the shown function answers
every selection `notEvaluated`. Zero calls is a valid answer (`notReached` with
`totalCalls: 0`): an empty input, or a database column whose function is not run
per row. The frame shows that state, not stale values.

### Where the built protocol differs from the first design

- **The engine does not clamp.** A call beyond the last gets `notReached` with
  the count. The client moves the selection (the first design had the engine
  sample the last call and say so).
- **Sampled values travel in the sample**, not in `expressionUpdates`. For an id
  the entry lists, the entry wins over a late `expressionUpdates`.
- **Per-node execution environments do not apply to body nodes.**
- **A one-shot (`InFrame`) evaluation of a body expression is refused**, with
  `VisualizationEvaluationFailed`. Visualizations of body expressions are served
  from the stored sample.
- **Stepping re-runs the host.** A selection or a step runs the lambda's hosts
  again, with whatever effects they have, as any recompute does. A selection
  never changes what one evaluation of the program computes, its stack or its
  warnings.

### Nesting

An inner selected lambda is counted only inside the outer lambda's selected
call, starting from 1 each time. "Call 2 of the inner" always means within the
outer call on show. The engine does this and tests it; no GUI uses nested
selections yet (#989).

### Caching

Expressions inside a lambda body are never answered from the value cache: the
sampling binding does not touch it. This has its own test.

### Limits accepted for now

- A lambda called from more than one place is counted across all of them, in
  order.
- Stepping to another call re-runs the whole loop. Recording a window of calls
  per run is a later optimisation.

## Part 3: the frame

### Structure

This is the frame as built in step 3 and approved by the owner.

- A frame belongs to its host node, and **the open node spans the frame**: the
  node's left, top and right edges are the frame's, and the frame's top corners
  take the node's radius. The frame is at least as wide as the node's natural
  content (measured apart from its stretched width, so the two cannot feed back
  into each other), its body nodes and the bottom row. Closed, the node is
  exactly as it was.
- **The node's row** reads left to right in argument order: icon and method
  name, the node's own arguments before the function argument (`fold`'s `0`),
  the function argument (its name as a quiet label, then the lambda's parameters
  as the dark chips, then the collapse arrow, pointing up), and the arguments
  after it (`map`'s `on_problems`). Closed, the arrow points right and is at the
  right end of the argument's pill. The step summary is not shown while open. A
  long row makes the frame wider; it does not wrap.
- **The parameter chips are the body's inputs**: the edges into the body start
  at the bottom centre of a chip, which is on the bottom of the node's row. Each
  is one smooth curve (an S, no stem and no corner) that leaves the chip
  straight down and arrives at the port it feeds straight down, under the
  ordinary arrow; a target directly below is a straight line, and only a target
  above the row close to the chip's column (a line moved up there) is routed as
  an ordinary edge. Each body line is a node (widgets, visualisation, hover),
  stacked below the row with a gap for those edges and the chips' `+` buttons
  (below). Body nodes are edited as any node (see "Connections and editing").
- **Each parameter chip is an output port, as a component's is**, a little
  smaller. An "add component" button (the component's `+`: the same colours,
  hover colour and appear animation, radius 8 instead of 10) hangs straight down
  from the chip on a short straight stem, under the centre of the chip's left
  round end, as a component's hangs under the component's left end: 24 px from
  the bottom of the node's row to the button (a component's stem is 55 px). The
  left end keeps it clear of the edges, which leave the chip's bottom centre,
  and two chips' buttons are each under their own chip. It shows while the
  pointer is over the chip, its port band, the stem or the button, whether or
  not the parameter is used. Along the chip's bottom edge is a port band, as a
  component's (from 6 px above the chip's bottom edge to 12 px below the row):
  the pointer there shows a short downward arrow stub under the pointer, the
  suggested edge a component's port draws, thinner and with a smaller head.
  Pressing and dragging from it (or from the chip, or off the `+`) draws an edge
  from the parameter, which starts at the chip as its edges do. A click on the
  `+` opens the component browser in the frame with the parameter as the source
  (as dropping an edge from the chip on the frame at the button does); a click
  on the chip only clears the selection. Not for `return`, not while an edge is
  dragged or the browser is open.
- **`return` and the call picker are docked on the frame's bottom edge.**
  `return` is at the right end, its bottom edge on the frame's bottom border (a
  flat bottom, rounded top corners), clear of the frame's rounded bottom-right
  corner: its right edge is the corner's radius (16 px) and then as far again as
  the node's icon is from the node's left edge (20 px in all) from the frame's
  right edge, so that no part of it pokes out of the curve. It stays there when
  the corners are square (a visualisation attached). The call picker
  (`‹ call 2 of 3 ›`, or `not run` / `not found` / `calls not reported`) is
  quiet text immediately left of it, centred on it, and the failed-calls chip
  left of that. The edge from what the function returns ends in the top of
  `return`: from the last body line's node, or, when the last line is the bare
  name of a line or a parameter, from that line's node or that parameter's chip
  (the name itself is no node). A function whose last line is an assignment
  returns nothing and has no such edge. Nothing inside the frame is linked to
  the frame's output.
- There is no port dot. The host's edge starts on the frame's bottom border,
  under the node's icon at the bottom left, and hovering the bottom shows the
  node-style port band and the `+` button; `return` and the picker are at the
  opposite end and nothing links them to it.
- **The frame is resized by its edges, as a visualisation panel is.** There is
  no grip: the right edge, the bottom edge and the bottom-right corner are
  invisible handles with the resize cursor (the visualisation's handles,
  `ResizeHandles`), and the left edge has none (it is the host's). The frame is
  the larger of its content-fit size and the size the user gave it; dragging an
  edge sets that size (the right edge the width, the bottom edge the height, the
  corner both; never below the content-fit size), one drag is one undo step with
  the nodes it pushes, and a double-click on an edge clears it. The handles are
  as wide as the visualisation's (6 px) but lie wholly inside the outline,
  because just outside the bottom edge is the host's output port, which a press
  must still find; `return`, the call picker and the body nodes are over them,
  and while an edge is being drawn they are not there at all. With a larger
  frame the row spans the new width, `return` and the picker stay docked bottom
  right, and other nodes are displaced as for any frame growth.
- Edges of other nodes that cross an open frame are hidden inside it.
- **The host's visualisation is the bottom part of the frame's box.** It is
  attached directly under the frame's bottom edge, at the frame's width and
  left-aligned with it: the frame's bottom corners are square and its bottom
  border is the line between the two, and the outline runs on around the
  visualisation, whose bottom corners are rounded. A visualisation wider than
  the frame (its minimum, or a width the user gave it on the closed node) widens
  the frame. While the frame is open the box has one right edge: the
  visualisation's right handle, like the frame's, sets the width of both (it has
  no left handle; its bottom handle still sets its height), the frame's bottom
  edge, the line between the two, sets the frame's height, and the
  visualisation's saved width is never changed by being shown at the frame's
  width, so closing the frame gives it back. `return` and the call picker stay
  on the frame's bottom edge, above the visualisation. The host's output port,
  its edges and its `+` leave from the bottom of the whole box, and its error
  message hangs under the box, as under a closed node's visualisation. The node,
  its frame, its visualisation and its message count as one box for
  displacement, tidy up and selection.
- The open state is node metadata, `frame: { open }`, and is undoable. The size
  the user gave the frame is node metadata too, `frameSize: { width, height }`,
  undoable like the open flag. The sampled call number is `frameCall`, and is
  not on the undo stack. All three go when the node has held no lambda for a
  second. A body node has ordinary node metadata; its place is saved relative to
  the frame, and a frame no one edited is stacked top to bottom in code order
  (`2026-12-13-function-frames-editing-design.md`, "Positions").
- Opening pushes neighbouring nodes aside with the existing displacement
  behaviour (`2026-11-13-node-displacement-design.md`); closing lets them
  return.
- A frame cannot contain a node that has its own frame yet (#977: body nodes
  host no frames). Nesting is a later step.

### Connections and editing

Step 4; designed in `2026-12-13-function-frames-editing-design.md`. In short:
editing inside a frame is ordinary editing; an outside value may feed a body
node and a body value may not leave; `return` is a drop target; an empty
function argument shows a `+` that creates the lambda. Built: editing what is
there (#997: select, move, edit, connect, delete, copy), and adding (nodes
created in a frame with the component browser, a one-line lambda rewritten to
block form, `return` as a drop target, paste into a frame), and the `+` on an
empty function argument, which writes a function that returns its first
parameter and opens its frame.

### Frame controls

Built: the call picker with typed entry, the failed-calls chip (display only)
and distinct states for pending (body nodes dimmed), `not run` (zero calls, or
the lambda was not evaluated), `not found` and `calls not reported` (an engine
without the `callSamples` feature). Not built (step 5): `+ index`, and the
failed-calls chip jumping to the first failure.

## Delivery order

1. Named function types and the library signatures.
2. Engine call sampling and protocol.
3. Read-only frame: open it, see the body as nodes, step through calls.
4. Editing inside the frame.
5. `+ index` and the failed-calls jump.
6. Picking the call from the input's visualisation (click a row, "use as
   sample"). The stepper stays the single source of truth; the click only sets
   its number.

Steps 1 and 2 do not depend on the current frontend and carry over to a
replacement.

## Known limits

As of the merge of #977 and #985. Each is a follow-up or an accepted limit; the
issue number is where it is tracked. #988 (GUI) and #989 (engine) hold the
reviewers' follow-ups.

Engine (#985, #989):

- A call that ends in a tail call counts as not failed even if the continuation
  fails.
- A body expression that made a tail call is `unavailable: tailCall`; its value
  is not observed.
- Each re-entry of a self-tail-calling lambda's root counts as one call.
- A closure that a sampled outer lambda returns, and that a library helper calls
  before the identified host returns, is counted inside the sampled call (#989:
  closing it needs a hook in the interpreter's tail-call loop).
- An edit sent with `execute: false` invalidates no cache, so a later attach can
  replay an entry computed from the old code (#989).
- Nested selections have unit and integration tests but no GUI and no real-IDE
  run (#989).
- Only the lambdas of the entered function (the top of the stack) are sampled;
  others are `notFound`.
- A suspended body value forced after its call is `notExecuted`, not attributed
  to the call that made it.
- A lambda reached only through a value (`fs = [f]`, then `fs.first 1`) is not
  seen as a call site when the engine decides what to replay.
- A call in tail position of an entered function runs twice per run on
  `develop`, with or without a selection (#986).
- Stepping during a non-cancellable run can drop the scheduled run (#987).
- A deferred visualization attach whose set-up needs the compilation lock is
  told "no value" without its set-up error on that attempt (#989).

Frame (#977, #988):

- Input chips show a type but no value: the engine sends only a type for a
  parameter (#988).
- `calls not reported` is context-wide and replaces the call picker in every
  open frame, including frames with valid answers (#988).
- Paging a Table past the first page, and expanding a nested JSON branch, are
  refused for a body node (#988).
- The type label in the visualization toolbar is clipped inside a frame (#988).
- A body edit that stops the lambda compiling shows `call 2 of 1` (#988).
- The `+` button shows only while the pointer is near the frame's bottom edge;
  the frame has no hover area of its own (#988).
- Reopening a project with a frame open re-runs the loop (#988).
- Each client's frame follows the other's stepping, because the selected call is
  node metadata; two-client behaviour is untested (#988).
- Frame metadata follows the node, not the lambda: an edit that replaces one
  lambda with another in one valid step keeps the frame open on the same call
  (no issue).
- Nested frames are unsupported (no issue; step 4 and later).

## Testing

- **Engine:** runtime instrument tests for `map`, `map_with_index`, `fold`,
  nested frames, a failing call, N beyond the total, zero calls, and a re-run
  with cached upstream nodes.
- **Library:** the signatures compile and the names reach the suggestion
  database.
- **GUI unit tests:** deriving body nodes from a lambda, and each code rewrite
  (index on and off, one-line to block, changing the output).
- **Playwright:** open, close, step and the failure jump, with before and after
  screenshots on each UI PR.

## Out of scope

- Generic types that flow through `map` (`Vector Text`, `(item : a) -> b`).
- Turning a named function, section or method reference into a frame.
- Dragging nodes across the frame edge.
- Showing every call's values at once.
- Recording more than one call per run.
