# Function frames: `map`, `fold` and other function arguments on the graph

Status: design for review. Agreed with the owner on 2026-12-10, section by
section, from a mock-up shown in the conversation (closed node, open `map`,
`map_with_index`, `fold`, and a failing call).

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
 [ prices . map  v ]             |             result (the host node)
 +-------------------------------|-----+
 |  < call 2 of 3 >              |     |
 |  (item) 8     (+ index)       |     |
 |      \                        |     |
 |       [ item * rate ] <-------+     |       gross    9.6
 |              |                      |
 |       [ gross . round ]             |       rounded  10
 |              |                      |
 +--------------o----------------------+       output
                |
         [ result . sum ]                      total    49
```

- The frame **is** the lambda. Its parameters are the frame's inputs, each line
  of its body is a node, and the last line feeds the output port.
- `rate` is defined outside and connects straight in. That is an ordinary
  capture.
- Each node inside runs once per item, so the frame has a **stepper** that picks
  one call of the body. Every node inside shows its value for that call.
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
`Date_Range`, `Dictionary`, `File_By_Line` and `Column`: the 23 `_with_index`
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

- A new request on the execution context: for this lambda expression, sample
  call N. One selection per open frame. A closed frame has none and costs
  nothing.
- The selection is separate from the enter-node stack, so it works at any depth
  and for several frames at once.
- Changing it invalidates the node that holds the lambda and re-runs from there.
  Upstream nodes come from the cache as usual.

### During the run

- The engine counts entries into each selected lambda, in execution order.
- Expressions in the lambda's body report values only during call N. Other calls
  report nothing. This also replaces today's update per expression per call with
  one.
- A visualisation attached to a body node evaluates once, on call N.
- Nothing is stored for calls that are not selected.

### Reported back

- One update per selected lambda after the run: total calls, failed calls, the
  number of the first failed call, and the call actually sampled.
- A call has failed if it returns an error value or panics.
- If N is beyond the total (the input shrank), the engine samples the last call
  and says so; the IDE adjusts the stepper.
- Zero calls is a valid answer: an empty input, or a database column whose
  function is not run per row. The frame shows that state, not stale values.

### Nesting

An inner selected lambda is counted only inside the outer lambda's selected
call, starting from 1 each time. "Call 2 of the inner" always means within the
outer call on show.

### Caching

Expressions inside a lambda body are never answered from the value cache. This
gets its own test before anything is built on it.

### Limits accepted for now

- A lambda called from more than one place is counted across all of them, in
  order.
- Stepping to another call re-runs the whole loop. Recording a window of calls
  per run is a later optimisation.

## Part 3: the frame

### Structure

- A frame belongs to its host node and hangs below it. Lambda parameters are
  input chips, each body line is a full node (widgets, visualisation, hover),
  and the last line feeds the output port.
- Open or closed, the sampled call number, and body node positions are node
  metadata.
- Opening pushes neighbouring nodes aside with the existing displacement
  behaviour (`2026-11-13-node-displacement-design.md`); closing lets them
  return.
- A frame can contain a node that has its own frame, under the same rules.

### Connections

- Outside to inside is allowed: a capture.
- Inside to outside is not: a body value exists only per call. The only way out
  is the output port.
- Dragging the output port's connection to another body node makes that node the
  last line.

### Editing

- Adding a node inside opens the component browser scoped to the frame, offering
  the inputs and outer values.
- Choosing a function-taking method such as `map` in the component browser
  creates the lambda with the library's parameter names and opens the frame.
- A one-line lambda opens as a single node. Adding a second node rewrites it to
  block form.
- Dragging nodes across the frame edge is left out at first. Moving a step in or
  out is cut and paste.

### Frame controls

- The stepper, with typed entry.
- `+ index`, where a partner method exists.
- The failed-calls chip, which jumps to the first failure.
- Distinct states for running (body nodes pending) and for zero calls.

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
