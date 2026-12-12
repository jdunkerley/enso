# Call samples as one snapshot per call: rework of #978 and #977

> **Status (2026-12-12): complete.** The engine side is #984 (E0, the
> block-lambda id) and #985; the GUI side is #977. Both are merged into
> `develop`. #978 is replaced by #985. Section 1.4 records the contract wording
> agreed during review.

> **For agentic workers:** this plan replaces Part 2's protocol details in
> `docs/superpowers/specs/2026-12-10-function-frames-design.md` and the "Fixed
> interfaces" of `docs/superpowers/plans/2026-12-10-function-frames.md` for call
> sampling. It follows a two-model council review of #978 (scores 5 and 4) and
> the owner's choice on 2026-12-11 to send the sampled call's values as one
> snapshot, outside the shared value cache. Decisions taken on the open
> questions in section 6: all five recommendations are adopted (1 no engine
> clamp, 2 no per-node environment in bodies, 3 `InFrame` fails in bodies, 4 new
> engine branch `feat/call-samples` and #977 reworked in place, 5 the
> block-lambda id change as its own PR).

Roots used below:

- **E** = `C:\Users\jdunk\.t3\worktrees\ide\t3-e58bf7c9-ae50d5db52853ab2`
  (engine, `feat/call-sampling` @ 07bffbc1a8)
- **G** = `C:\Users\jdunk\.t3\worktrees\ide\t3-9e5b3865-3f09f6a33a806608` (GUI,
  `feat/function-frames-readonly` @ a1815e8209)

## 0. The design in one paragraph

The client sends the **whole set** of selections as one parameter of the
context, with a revision number the client picks. The engine stores only two
things per context: those parameters, and one **stored sample per selected
lambda**. A stored sample holds the counts, a status and, when the call was
sampled, the guest values of that call's body. While the body runs, the
instrument does nothing but watch. It never reads or writes the value cache,
never runs a tail call, never changes the execution environment and never
redirects control flow. Body values never go through `expressionUpdates`. Each
run that reaches its end sends one `executionContext/callSamples` message with
one entry per selection, tagged with the run's revision. A sampled entry carries
the body values in the same shape as `expressionUpdates` items. Visualizations
of body expressions are evaluated from the stored sample. Hosts are invalidated
at the start of a run only when the stored sample does not answer the current
selection. That one comparison replaces the "unanswered", "resolved", "asks" and
"pruning" rules.

---

## 1. Protocol

### 1.1 JSON-RPC

**Request `executionContext/setCallSamples`** (replaces
`executionContext/setCallSample`; nothing has shipped, so there is no
compatibility shim)

```json
{
  "contextId": "<uuid>",
  "revision": 12,
  "selections": [
    { "expressionId": "<lambda uuid>", "call": 2 },
    { "expressionId": "<lambda uuid>", "call": 1 }
  ]
}
```

- The set replaces the previous set in full; `[]` clears everything. The engine
  applies requests in the order it receives them.
- `revision` is an integer (≥ 0) that the engine does not interpret; it only
  echoes it back. The client must not reuse a revision for a different set.
  Re-sending the same request (a retry) does no harm.
- `expressionId` is the lambda's own id; for a curried chain it is the outermost
  lambda's id (unchanged; see the id table in `wp2-report.md`, "How it works,
  updated").
- Result: `null`. Capability: the same as `executionContext/recompute`
  (`canModify`).
- Errors:
  - `2002 ContextNotFoundError`.
  - **`2008 InvalidCallSampleError`** when `call < 1` or an `expressionId`
    appears twice. The whole request is then rejected and the previous set stays
    in force. **The code moves from 2006:**
    `G\app\ydoc-shared\src\languageServer.ts` still has
    `VISUALIZATION_NOT_FOUND = 2006`, and `RemoteRpcErrorSchema` uses
    `z.nativeEnum(ErrorCode)`, so an unknown code does not parse. 2008 is unused
    on both sides.
  - `100 AccessDenied` when the client does not hold the context.

**Notification `executionContext/callSamples`** (replaces `callSampleUpdate`)

```json
{
  "contextId": "<uuid>",
  "revision": 12,
  "samples": [
    {
      "expressionId": "<L1>",
      "requestedCall": 2,
      "status": "sampled",
      "snapshot": 41,
      "totalCalls": 3,
      "failedCalls": 1,
      "firstFailedCall": 2,
      "values": [
        /* exactly the item shape of executionContext/expressionUpdates:
                     expressionId, type[], methodCall?, profilingInfo[], fromCache:false, payload */
      ],
      "unavailable": [
        { "expressionId": "<id>", "reason": "notExecuted" },
        { "expressionId": "<id>", "reason": "tailCall" }
      ]
    },
    {
      "expressionId": "<L2>",
      "requestedCall": 5,
      "status": "notReached",
      "snapshot": 42,
      "totalCalls": 3,
      "failedCalls": 0
    },
    {
      "expressionId": "<L3>",
      "requestedCall": 1,
      "status": "notEvaluated",
      "snapshot": 43,
      "totalCalls": 0,
      "failedCalls": 0
    },
    {
      "expressionId": "<L4>",
      "requestedCall": 1,
      "status": "notFound",
      "snapshot": 44,
      "totalCalls": 0,
      "failedCalls": 0
    }
  ]
}
```

- **When it is sent:** after every execution of the context that reaches its end
  (it completes, or a panic leaves the entered function), and only when the
  selection set is not empty. It holds one entry per selection, and it is sent
  before that execution's `executionComplete` / `executionFailed`.
  **Guarantee:** for a context with selections, every `executionComplete` is
  preceded by a `callSamples` message carrying that run's revision.
- An execution that is interrupted or aborted sends nothing. The run that
  follows answers.
- `revision` is the revision in force when the run **started**.
- `status`:
  - `sampled`: call `requestedCall` ran; `values` and `unavailable` are present.
  - `notReached`: the lambda ran `totalCalls < requestedCall` times (0 is
    allowed: an empty input). **The engine does not clamp.** It sends no values,
    and the client decides whether to select another call.
  - `notEvaluated`: the run did not evaluate the lambda expression. Its host ran
    without creating it (`if c then xs.map (...) else xs`), the host never ran,
    or an enclosing selected lambda's sampled call did not create it.
  - `notFound`: the function the context runs (the top of the stack) has no
    lambda with this id. The id is unknown, is not a lambda, or the lambda
    belongs to another function or was removed by an edit. The selection is
    **kept**: it is a parameter of the context.
- `snapshot`: a number the engine assigns per context, which changes only when
  the entry's contents are new. A run that took the host from the cache sends
  the stored entry again with the same `snapshot`, and clients may skip it.
- `values`: one item per identified expression of the lambda's own body that
  completed during the sampled call. Bodies of nested lambdas are excluded; they
  belong to those lambdas' own selections.
- `unavailable`: every other identified expression of the body, with a reason:
  - `notExecuted`: it did not complete in the sampled call (a branch not taken;
    a suspended value forced after the call; the call ended earlier).
  - `tailCall`: it left the body by a tail call that the engine's loop finished,
    so its value was not observed.
- So every body expression is in exactly one of `values` and `unavailable`.
  Nothing is signalled by leaving it out.
- `sampledCall` is **removed**: with no clamp, it always equals `requestedCall`
  when the status is `sampled`. `requestedCall` stays, as asked.
- There is no ordering promise between `callSamples` and the host's own
  `expressionUpdates` (the language server batches the latter). None is needed
  now, because body values travel inside `callSamples`.

**Capability detection.**

- `session/initProtocolConnection` result gains `features: ["callSamples"]`.
  This changes
  `InitProtocolConnection.Result(ensoVersion, currentEdition, contentRoots)` in
  `E\engine\language-server\src\main\scala\org\enso\languageserver\session\SessionApi.scala`.
  Old clients ignore the extra field. A client that finds no feature treats
  sampling as unsupported and never sends the request.
- Fallback for engines older than the feature list: JSON-RPC `-32601` on
  `setCallSamples` means unsupported (what #977 does today).

### 1.2 Runtime API (`E\engine\polyglot-api\src\main\scala\org\enso\polyglot\runtime\Runtime.scala`, object `Api`)

```scala
final case class CallSampleSelection(expressionId: ExpressionId, call: Int)

@named("setCallSamplesRequest")
final case class SetCallSamplesRequest(contextId: ContextId, revision: Long,
  selections: Vector[CallSampleSelection]) extends ApiRequest
@named("setCallSamplesResponse")
final case class SetCallSamplesResponse(contextId: ContextId) extends ApiResponse
@named("invalidCallSampleError")
final case class InvalidCallSampleError(contextId: ContextId,
  expressionId: ExpressionId, reason: String) extends Error

sealed trait CallSampleStatus
object CallSampleStatus {
  @named("callSampleSampled")      case class Sampled()      extends CallSampleStatus
  @named("callSampleNotReached")   case class NotReached()   extends CallSampleStatus
  @named("callSampleNotEvaluated") case class NotEvaluated() extends CallSampleStatus
  @named("callSampleNotFound")     case class NotFound()     extends CallSampleStatus
}
sealed trait UnavailableReason
object UnavailableReason {
  @named("notExecuted") case class NotExecuted() extends UnavailableReason
  @named("tailCall")    case class TailCall()    extends UnavailableReason
}
final case class UnavailableValue(expressionId: ExpressionId, reason: UnavailableReason)

final case class CallSample(
  expressionId: ExpressionId, requestedCall: Int, status: CallSampleStatus, snapshot: Long,
  totalCalls: Int, failedCalls: Int, firstFailedCall: Option[Int],
  values: Vector[ExpressionUpdate],        // non-empty only for Sampled
  unavailable: Vector[UnavailableValue])   // only for Sampled

@named("callSamplesUpdate")
final case class CallSamplesUpdate(contextId: ContextId, revision: Long,
  samples: Vector[CallSample]) extends ApiNotification
```

- Remove `SetCallSampleRequest/Response`, `CallSampleUpdate` and the old
  `InvalidCallSampleError(contextId, call)`.
- The `ExpressionUpdate` type is reused as is (lines 129–205), so the language
  server converts values with the code it already has.
- Gotcha from the report: run `polyglot-api/clean` after editing this file
  (jsoniter macro, `head of empty list`).

### 1.3 Client state machine (per lambda in the client's set)

| State               | Entered when                                                                                                    | Told by                  | Body nodes show                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `unsupported`       | no `callSamples` feature, or `-32601`                                                                           | init result / error      | values the engine sends by itself (none: bodies are not instrumented on develop)      |
| `pending(R, last?)` | client set or changed this lambda's call at revision R (including a re-send after the context is created again) | the client's own request | dimmed; type and method call from `last` if any; stepper total from `last.totalCalls` |
| `sampled`           | a message with `revision ≥ R` has an entry for it with `status: sampled`                                        | `callSamples`            | `values` / `unavailable`                                                              |
| `notReached(total)` | same, `status: notReached`                                                                                      | `callSamples`            | "call N not reached (K calls)"; the GUI may select K (policy below)                   |
| `notEvaluated`      | same, `status: notEvaluated`                                                                                    | `callSamples`            | "not run"                                                                             |
| `notFound`          | same, `status: notFound`                                                                                        | `callSamples`            | "lambda not found" (the frame normally closes or the metadata is stale)               |

Rules:

- An entry with `revision < R` for this lambda answers an older choice. It is
  ignored except to refresh `last`.
- A rejected request (other than `-32601`) leaves the lambda `pending`. The
  client sends the whole set again with backoff; it is idempotent.
- "Pending forever" cannot follow an `executionComplete`. It can only follow an
  interrupt or `executionFailed` without a sample, which the client already
  sees.
- Removing a lambda from the set has no answer: the client drops its state.

### 1.4 Contract wording agreed during review

Added 2026-12-12. Section 1 is the protocol as designed. The sentences below
were agreed in the council rounds on #985 and are in the wiki page
[Language-Server-Protocol-Language-Server](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#executioncontextsetcallsamples),
which is the authority on the exact shapes. The JSON shapes, names, statuses,
error code and feature flag of section 1 were not changed. Where the wiki has
the wording, it is quoted.

**When `callSamples` is sent, and when it is not**

- The guarantee has an exception: "a run interrupted by
  `executionContext/interrupt` or aborted by a later request: it sends no
  `callSamples` (or has already sent them, if the interrupt lands after), and
  the client sends `executionContext/recompute` to get an answer." A run
  interrupted that way still ends with `executionComplete`; the selection stays
  pending until the next run answers it. Nothing starts that run by itself.
- An interrupt can land after a run has sent its `callSamples` and before its
  `executionComplete`: "the entry stands, and the body visualization outcomes it
  had not delivered yet arrive with the next run that sends that entry."
- A run that "fails before it reaches that function (a failure in a frame lower
  on the stack, or an empty stack)" still sends `callSamples`, with every entry
  `notEvaluated`.

**Sets, order and revisions**

- "The server applies the requests in the order they arrive on the connection:
  it stamps each one on arrival, and a set that arrived before the one in force
  is dropped, whatever order the requests are then processed in." An older set
  received late is dropped.
- "It does not retry a request on its own: a client whose request fails sends
  the whole set again."
- When sets overlap, "the last set received wins: it is the one in force, and
  the runs that start with it echo its revision. A run that started with an
  earlier set still answers that set, with the earlier revision."
- "A set equal in content to the one in force updates the revision and runs
  nothing; the next run answers under the new revision (replaying the kept
  entries with their `snapshot` when the hosts are cached)."
- A selection that is added, or whose call changes, starts a run of the context
  (when its stack is not empty); removing selections starts none. The selections
  stay while the stack changes, while the code is edited, and when a run does
  not find their lambda.
- After an interrupt, an equal-content set alone runs nothing: the client sends
  `executionContext/recompute` or changes the set.
- `snapshot`: a run that takes every host of the lambda from the cache sends the
  stored entry again with the same number. "When only some hosts are cached, or
  the lambda is called from a line that is not a binding (the function's last
  line, `IO.println (xs.map f)`), the run evaluates them all again, so the
  counts are always whole."

**The lambda id**

- A selection names "the lambda expression's own id, the lambda that starts at
  its first parameter. For a curried chain (`index-> item-> body`) that is the
  outermost lambda's id." The table in the wiki: `item-> item * rate` for
  `prices.map item-> item * rate`; the lambda from `item->` to the body's end
  for a block body; the lambda inside the `()` for `prices.map (item-> ...)`;
  the outer `acc-> ...` for `prices.fold 0 (acc-> item-> acc + item)`; the outer
  `index-> ...` for `map_with_index`; the right side of the binding for
  `f = item-> ...` then `prices.map f`.
- #984 made a block lambda take the id of its own span.
- Error code 2008 (`InvalidCallSampleError`), not 2006: "when a call is below 1
  or a lambda is selected twice. The whole request is refused and the selections
  in force stay as they were." `sampledCall` is removed.

**What the sample says**

- `values` holds "one item per identified expression of the lambda's own body
  that completed in that call". "Every body expression that can have a value is
  in exactly one of the two (the names that bindings define are in neither). The
  bodies of lambdas written inside the lambda are not part of it."
- For an id listed in an entry's `values` or `unavailable`, "the entry is the
  authority on that id for the selected call, and it wins over
  `expressionUpdates`." Those are batched and may arrive after the `callSamples`
  or even after the `executionComplete` of the same run; "a client must not let
  such a late update overwrite what the entry says about a body expression."
- "The few body nodes the server observes as on any run (an `if` branch, a
  lambda bound to a name) still appear in `expressionUpdates` as without a
  selection."
- "What a selection changes: never what one evaluation of the program computes,
  its stack or its warnings. A selection or a step does run the lambda's hosts
  again (with whatever effects they have, as any recompute does), and the
  sampled values are described after the program has run (which can run a
  value's `to_display_text`)."
- How calls are counted: across every place that calls the lambda, in execution
  order. A selected lambda inside another selected lambda is counted only within
  the outer one's sampled call, including the tail call that may end it. Calls
  made by visualization code are not counted.

**Visualizations of body expressions**

- They are evaluated from the sampled call's value (no run), and only after the
  client has the entry answering the selection.
- When the entry has no value for the expression (`unavailable`, `notReached` or
  `notEvaluated`), the visualization stays attached and gets
  `VisualizationEvaluationFailed` with a message, at attach and each time a
  later entry has no value for it.
- Outcomes: "every visualization of a body expression that can be set up (also
  one attached while a run was going) receives exactly one outcome per entry and
  configuration, its value or `VisualizationEvaluationFailed`; a modify is a new
  configuration." A result for a replaced entry or configuration is dropped. One
  whose own set-up fails is answered as on an ordinary node.
- Only the run whose entries the server keeps evaluates body visualizations.
- "Visualization outcomes carry no revision, so a client uses a new
  visualization id for each selection and revision it attaches for, and may
  ignore outcomes for ids it has detached; within one revision a visualization
  id cannot tell two snapshots of an entry apart."
- After an interrupt the client sends `recompute` (or changes the set) to get an
  answer.
- An `InFrame` one-shot visualization of a body expression fails with
  `VisualizationEvaluationFailed`.

---

## 2. Engine design

### 2.1 State, owners, lifetimes

All of it lives in `ExecutionContextState`
(`E\engine\runtime-instrument-common\src\main\scala\org\enso\interpreter\instrument\ExecutionContextState.scala`),
behind `ExecutionContextManager`.

1. **`callSampleParams: CallSampleParams(revision: Long, selections: Map[ExpressionId, Int])`**
   - Written only by `SetCallSamplesCmd`.
   - Read once at the start of each run.
   - Lives as long as the context. It is not touched by push/pop, edits or runs.
2. **`callSampleStore: mutable.Map[ExpressionId, StoredSample]`**
   - `StoredSample(requestedCall, resolved: Boolean, status, snapshot, counts, updates: Vector[Api.ExpressionUpdate], unavailable, values: Map[ExpressionId, AnyRef], bodyIds: Set[ExpressionId])`.
   - `values` holds the guest values, kept only for visualizations.
   - Written by the end of a run (`ProgramExecutionSupport`).
   - Entries are removed or replaced:
     - by `SetCallSamplesCmd` for lambdas removed from the set or whose call
       changed;
     - by each run that reports the lambda (fresh entry) — `notFound` and
       `notEvaluated` entries carry no values;
     - all at once on push/pop (the function changes);
     - together with the context when it is destroyed.
   - This is the only engine-side owner of sampled values. Nothing goes into
     `RuntimeCache`.
3. **`callSampleSession: Option[SamplingSession]`** (performance task E6 only)
   - Handles of the bindings kept between runs for the current function and
     lambda set.
   - Closed when: the context is destroyed (`DestroyContextCmd` →
     `ExecutionContextManager.destroy`), the stack changes, the lambda set or
     ranges change, or a run finds a different `entryCallTarget` (recompiled).
   - Owned per context, so a second context has its own session and cannot
     dispose the first's (council finding O5).
4. A **per-run** `CallSampleRun` (Java, replaces `CallSampler`). It is created
   at the start of a top-frame run, discarded at its end, and never stored.

That makes 1 parameter entry plus 1 stored entry per selection, instead of about
5 pieces.

### 2.2 Commands

**`SetCallSamplesCmd`**
(`E\engine\runtime-instrument-common\src\main\scala\org\enso\interpreter\instrument\command\SetCallSamplesCmd.scala`,
registered in `CommandFactoryImpl.scala`, modelled on the current
`SetCallSampleCmd`):

- Validate the request. On error, reply and change nothing.
- Under the context read lock: store the parameters and drop the store entries
  whose lambda is gone or whose call changed.
- If some selection was **added or changed** and the stack is not empty:
  `abortJobs(contextId, "set call samples", false)`, then `EnsureCompiledJob` +
  `ExecuteJob`, as now.
- Removing selections schedules no run.
- No execution hook, no invalidation here; invalidation moves to the start of
  the run (next section), under the job's lock, which removes the race behind
  D5.

`PushContextCmd` / `PopContextCmd`: clear the store and close the session.
`DestroyContextCmd`: close the session.

### 2.3 One run (`job\ProgramExecutionSupport.scala`, `callStack == Nil` frame only)

**At the start, when `selections` is not empty:**

1. Resolve each selection against the entered function's module IR. Resolution
   happens lazily when the run enters the function (keep the branch's `Supplier`
   from D5 — Note [Selections Are Resolved When The Run Enters The Function] —
   because `PushContextCmd` does not wait for `EnsureCompiledJob`).
   - Reuse `findLambda`, `hostsOf` and the `Module.createSection` ranges (Note
     [Sampled Ranges Are In The Runtime's Coordinates]) from the branch.
   - Compute each selection's `parent`: the nearest enclosing selected lambda.
   - Compute `bodyIds`: identified IR expressions whose innermost lambda is this
     one.
   - Compute the unsampled nested ranges.
   - Compute `hostIds` = the ids
     `RecomputeContextCmd.invalidateDependent(lambdaId)` names (ancestors with
     ids plus dependents, so a lambda bound to a name `f = item-> …` used by
     `prices.map f` is covered).
2. **Invalidation rule (the only one):** for each resolved selection L, if
   `store(L)` is missing, or `store(L).requestedCall != call`, or
   `!store(L).resolved`:
   - run `CacheInvalidation` for `invalidateDependent(L)` on the top frame;
   - send pending updates (`RecomputeContextCmd.sendPendingUpdates`).
3. Pass a `CallSampleRun` to `ExecutionService.execute` (one extra nullable
   parameter). `null` when there are no selections, so the path without sampling
   is develop's.

**During the run** (instrument, 2.4): counts and recordings land in the
`CallSampleRun`. `ProgramExecutionSupport`'s callbacks call
`run.runUncounted(...)` around visualization evaluation (keeps Note
[Visualization Code Is Not Counted]).

**At the end** (normal completion, or a panic leaving the entered function;
never on `ThreadInterruptedException`), per selection:

- `notFound` → store a `notFound` entry (`resolved = false`).
- `calls ≥ requestedCall` → `sampled`.
  - Convert each record to `Api.ExpressionUpdate` with the payload code factored
    out of `sendExpressionUpdate` into a pure
    `toExpressionUpdate(value: ExpressionValue): Option[Api.ExpressionUpdate]`:
    panic message, dataflow trace, warnings preview, function schema, type,
    method call from the recorded `FunctionCall`, and execution time.
  - `unavailable = bodyIds − recorded`, with reason `tailCall` for ids whose
    node saw a `TailCallException`.
- `1 ≤ calls < requestedCall`, or created with 0 calls, and no host id answered
  from the cache → `notReached`.
- Not created and not called:
  - if some host id was answered from the cache **and** `store(L)` answers
    `(L, call)`, send the stored entry again (same `snapshot`);
  - otherwise `notEvaluated`.
- "Answered from the cache" = a host id in this run's cached-value callback, or
  a host call id in `methodCallsCache.getNotExecuted(...)`. Both are already
  computed in `executeProgram` (develop lines ~254–277). **No change to
  `ExecutionCallbacks`.**
- The same "answered from the cache" test is applied when the lambda was created
  but not called (the nested-visualization case D2): the stored entry is sent
  again.

Then: write the store; send
`Api.CallSamplesUpdate(contextId, revision, entries)`; evaluate the body
visualizations (2.5); then `ExecutionComplete`.

### 2.4 The instrument (`E\engine\runtime-instrument-id-execution\...\IdExecutionInstrument.java`, `IdExecutionService.java`)

The regular binding goes back to develop's code, with nothing added. A second
binding, **only for selected lambdas**, keeps the branch's proven filter:
`AvoidIdInstrumentationTag` nodes inside the selected ranges, root block found
by start index (Note [Counting The Calls Of A Sampled Lambda]), excluding
unsampled nested lambdas.

API, replacing all of the branch's additions to `IdExecutionService`:

```java
record SampledLambda(UUID id, int start, int length, int parentIndex /* -1 */, List<SourceRange> unsampled)
interface SampleListener {                         // implemented by CallSampleRun
  void onCreated(int lambda);                       // lambda's own expression evaluated
  void onSampledCallEnd(int lambda, boolean failed);
  void record(int lambda, UUID id, Object value, long nanos);   // only in the sampled call
  void recordFunctionCall(int lambda, UUID id, Object functionCall);
  void recordTailCall(int lambda, UUID id);
}
EventBinding<?> bindCallSamples(TruffleObject module, CallTarget entry, SampleListener l,
                                Object timer, List<SampledLambda> lambdas, Counters counters);
```

**Counting in compiled code.** `Counters` is a plain object of `int[]` arrays:
`total`, `failed`, `firstFailed`, `depth`, `sampledDepth`, `target`, `active`.
The nodes read and write these fields.

- `LambdaCallEventNode.onEnter`: if this is the owner thread and
  `entryDepth ≤ 1` (keep `EntryEventNode`, Note [The Entered Function's Calls
  Are Counted, Not Looked For]) and the parent is active (no parent, or the
  parent's sampled call is innermost):
  - `depth[i]++`, `n = ++total[i]`;
  - if `n == target[i]`: `sampledDepth[i] = depth[i]`, and reset the children's
    counters.
  - Only the start of the sampled call crosses a `@TruffleBoundary`.
- `onReturnValue` / `onReturnExceptional`: a call fails if it returns a
  `DataflowError` or a panic leaves it. A `TailCallException` leaving the body
  ends the call as not failed. **Nothing is ever run in place.** Then
  `depth[i]--`.
- Body `IdExecutionEventNode` (sampling mode):
  - returns at once unless `depth[i] == sampledDepth[i] && sampledDepth[i] > 0`
    — two field reads (Note [A Skipped Call Costs A Field Read] kept);
  - in the sampled call it times, records, records `FunctionCall`s for method
    pointers, and records a panic as the value **then rethrows it unchanged**;
  - on a `TailCallException` it records `tailCall` and lets it go on.
  - No `findCachedResult`, no `createUnwind`, no `setExecutionEnvironment`.
  - Ownership is "the innermost running call of _this node's_ lambda is the
    sampled one", so a value forced later or in another lambda's call is never
    filed under the wrong call (S4, CodeRabbit 4882146563).
- **Invariant, to be tested:** a selection never changes what the program
  computes, its stack, its warnings or its side effects.

**Tail calls, as a result.** Nothing runs in a probe, so the guest stack is
unchanged (S3: `Runtime.get_stack_trace`), warnings are handled by the engine's
own loop, and bug #979 (the loop drops `e.getWarnings()`) is neither touched nor
emulated. Documented limits:

- (a) a call that ends in a tail call counts as not failed even if the
  continuation fails;
- (b) the body expression that made the tail call is `unavailable: tailCall`;
- (c) each re-entry of a self-tail-calling lambda's root is one call (a call is
  one execution of the body);
- (d) a selected inner lambda tail-called by its outer lambda runs after the
  outer's call has ended, so it is not counted in it.

Only explicit `@Tail_Call` or the stack-depth profile produce these.

**Per-node execution environment:** not applied to body nodes, as on develop
(the sampling binding never calls `setExecutionEnvironment`). This removes S2
and the `resetExecutionEnvironmentOf` patch. **This needs the owner's ruling
(6.2).**

### 2.5 Visualizations of body expressions

- **Where the value lives:** `StoredSample.values`, owned by the context state,
  freed as in 2.1 (deselect or call change, a fresh run, push/pop, destroy).
- **Attach / modify** (`job\UpsertVisualizationJob.scala`, in
  `executeVisualization` before the cache lookup and in
  `deferVisualizationEvaluation`):
  - if some store entry's `values` holds the expression, call
    `ProgramExecutionSupport.executeAndSendVisualizationUpdate` with it at once;
    no run is scheduled;
  - else if the expression is in some store entry's `bodyIds`, or lies inside a
    lambda of the current selections (IR check), only register it: no flyby
    (`setExpressionFlyby`), no `Executable`;
  - otherwise develop's path.
- **Publishing:** after `CallSamplesUpdate` is sent, every visualization
  registered on a fresh entry's ids is evaluated from `values`. So are the
  not-yet-synced ones on an entry sent again (`syncState.isVisualizationSync`).
  `runUncounted` is not needed there, because the run has ended.
- **`InFrame` (one-shot) on a body expression:** reply
  `VisualizationEvaluationFailed` with "not available for an expression in a
  function frame" (explicit). The option of keeping the sampled call's
  `MaterializedFrame` is in 6.3.
- **Telling which call the data is for, with no new visualization field:** the
  engine evaluates a body visualization only against the stored entry, and drops
  that entry in `SetCallSamplesCmd` when the call changes. So **a slot created
  after the client has received the `callSamples` entry answering revision R
  carries data for R or later.** The client therefore attaches or re-creates
  body slots per answering revision (section 3).
  - Alternative: add `callSample: {lambdaId, call}` to the visualization request
    (`Api.VisualizationConfiguration`,
    `VisualizationBridgeServer.VisRequestPayload`). It is not chosen: it touches
    the bridge protocol for no gain.

### 2.6 Language server (`E\engine\language-server\...`)

- `SetCallSamplesHandler` (renamed from
  `requesthandler\executioncontext\SetCallSampleHandler.scala`),
  `runtime\handler\SetCallSamplesContextHandler.scala`, plus `ContextRegistry` /
  `ContextRegistryProtocol` routing and `AccessDenied` (kept from the branch,
  renamed).
- `ExecutionApi.scala`: `ExecutionContextSetCallSamples`,
  `ExecutionContextCallSamples`, `InvalidCallSampleError` at **2008**.
- `ContextEventsListener.scala`: factor `runExpressionUpdates`' mapping into
  `toProtocolExpressionUpdate` and reuse it for `values`. Drop the "flush
  expression updates before callSampleUpdate" branch (no ordering dependency
  now).
- `JsonConnectionController` / `JsonRpc` (both registrations, per the
  language-server CLAUDE.md).
- `InitProtocolConnection.Result.features`.
- Wiki page `Language-Server-Protocol-Language-Server.md`: replace both
  messages; add the 2008 error and the feature flag.

### 2.7 What is deleted from #978

- **`CallSampler.java` (803 lines)**, replaced by `CallSampleRun` (~200 lines).
  Gone:
  - `Mode` CANDIDATE/SKIPPED, `Sink`, the `Scope` tree, candidate stamps,
    `valuesOf`, `report(Runnable)`;
  - `runsTailCallInPlace`, `mayAnswerFromCache`, `onAnsweredFromCache`,
    `unanswered`, `computedHosts`, `Outbox`, `finish(BooleanSupplier)`;
  - Notes [A Run That Takes The Host From The Cache Reports Nothing] (becomes
    one rule in 2.3), [A Selection Is Answered Once], [A Candidate Call Records
    Its Values].
- **`IdExecutionService.java`:** `Info.isInSampledLambda`,
  `Callbacks.onLambdaEnter/onLambdaExit/isReporting/runsTailCallInPlace/candidateCall/setCandidateValues`,
  `CandidateValues`, `bindKept`, `bindSampledLambdas`, `disposeKeptBindings`,
  `BindingUse`.
- **`IdExecutionInstrument.java`:**
  - `runsInPlace`, `runTailCall`, the candidate recording (`recordingNodes`,
    `recordedCall`), `isTopFrame` on the sampling path,
    `resetExecutionEnvironmentOf`;
  - every tail-call branch in the sampled `onReturnExceptional`;
  - the global `kept` map, `KeptBinding`;
  - Notes [A Tail Call Leaving A Sampled Body], [A Panic Goes On Through A
    Sampled Body], [The Sampled Binding Outlives An Execution]. The last is
    rewritten for E6 as a session owned by the context.
- **`ExecutionCallbacks.java`:** all 261 changed lines revert to develop: the
  cache guards, `alwaysSend`, deferred metadata, the D4 `putCall` guard, Notes
  [No Cached Values In A Sampled Lambda] and [The Sampled Call's Values Are
  Kept].
- **`ExecutionContextManager.scala` / `ExecutionContextState.scala`:**
  - methods `setCallSample`, `removeCallSamples`, `markCallSamplesResolved`,
    `getResolvedCallSamples`, `markCallSamplesAnswered` (all three overloads),
    `getCallSampleAsks`, `getAskedCallSamples`, `withdrawCallSampleAsks`,
    `markCallSampleUnanswered`, `getUnansweredCallSamples`, `getCallSamples`;
  - the fields behind them.
- **Reverted to develop:** `RuntimeCache.retain` / `RuntimeCacheImpl` (kept
  values), the per-thread hold in `Endpoint.scala`, the `VisualizationHolder`
  addition, `UpsertVisualizationJob.markSampledBodyUnanswered`, and the
  `RecomputeContextCmd` visibility change (unless `invalidateDependent` is
  reused, which it is — keep only that).
- **`ProgramExecutionSupport.scala`:**
  - removed: `createCallSampler` pruning, Note [A Selection Ends With Its
    Lambda], `withdrawKeptAsks`, `sampledBodyIds`-as-invalidation;
  - kept: `findLambda`, `hostsOf`, the coordinates Note, the resolve-at-entry
    Note.
- **Tests:** `ExecutionContextManagerTest`'s 8 tests (they test the removed
  rules).

**Rough size.** The current diff adds about 6.5k lines: about 3.6k main code,
about 2.9k tests. The target is about 1.6–1.9k main code (instrument +350,
`CallSampleRun` 200, `ProgramExecutionSupport` +250, state/manager +80, command
100, `Runtime.scala` +110, `IdExecutionService` +60, visualization job +40,
language server +350, TreeToIr 16) and about 1.8–2.2k tests: about 3.5–4k in
total.

---

## 3. GUI design (#977)

**Where body values live.**

- `ExecutionContext`
  (`G\app\gui\src\providers\openedProjects\project\executionContext.ts`) keeps
  `frameSamples: reactive Map<ExternalId /*lambda*/, FrameSample>`.
- `FrameSample = { state: 'pending'|'sampled'|'notReached'|'notEvaluated'|'notFound'|'unsupported', entry?: CallSampleEntry, last?: CallSampleEntry, infos: Map<ExternalId, ExpressionInfo>, unavailable: Map<ExternalId, reason> }`.
- `infos` is built from `entry.values` with the registry's `combineInfo` (export
  it from `computedValueRegistry.ts`). It is rebuilt only when `entry.snapshot`
  changes.
- Accepting an entry follows the rule in 1.3, with
  `selectedAt: Map<lambda, revision>`.

**How node components read them.** `GraphDb.getExpressionInfo`
(`G\app\gui\src\providers\openedProjects\graph\graphDatabase.ts`) keeps its "is
this in a frame body" lookup (`getExpressionNodeId` → `frameHost` →
`getNodeFrame(host).lambdaId`), then reads the frame sample instead of the
global registry:

- `sampled`: the info, or for `unavailable` ids
  `Pending { message: 'Not run in call N' | 'Value not observed (tail call)' }`;
- `pending`: `withoutValue(last info)`, keeping type and method call so the
  layout does not jump (the existing behaviour);
- `notReached` / `notEvaluated` / `notFound`: `withoutValue`.

The rest stays as it is: `getMethodCall` reads `functionSchema` from the frame
infos instead of `valuesRegistry`, and errors, panics and warnings show as on
any node because the payloads are the same types. `hideFrameBodyValues` and the
global-registry indirection go.

**Visualizations.**

- A body node's `NodeVisualizationConfiguration` gets a GUI-only field
  `sampleKey = "${lambdaId}:${answeringRevision}"`. It is compared in
  `visualizationConfigEqual` and not serialized.
- While the frame is not `sampled`, the node asks for no slot
  (`setVisualization(id, null)`). This replaces `suppressed` in
  `GraphNode/nodeVisualization.ts`.
- `reconcileVisualizationSlots` already re-creates the slot when the config
  changes, so slot data is for the shown call by construction. **I did not trace
  where a node's configuration is built** (`GraphVisualization.vue` → the
  visualization data registry); the implementer should start at
  `executionContext.ts` `setVisualization` (line ~298) and its callers.

**Graph store** (`graph\graph.ts`):

- The watch on `sampledCalls` stays, and feeds `setCallSample(lambda, call)`,
  which now edits the desired set and bumps the revision.
- The clamp watch becomes status-driven: on `notReached` with `totalCalls > 0`
  and `firstFailedCall !== totalCalls` (the N10 rule: a count cut short by a
  failure does not move the call), set the call to `totalCalls`.
- `frameBodyValuesHidden(host)` becomes `state !== 'sampled'`.
- `GraphFrame.vue`: the stepper total comes from `(entry ?? last).totalCalls`
  and the failed chip from `(entry ?? last).failedCalls`, dimmed while
  `pending`. `notEvaluated` / `notReached(0)` show "not run"; `notFound` shows
  "not found".

**Removed:**

- `knownTotalCalls`, `knownFailedCalls`, `lastTotalCalls`, `lastFailedCalls`;
- `UNKNOWN_SELECTION`, `callSampleSelections`, the per-lambda send/clear loop
  with its `failed` map, `callSampleFailureReported` (keep a single log);
- the `requestedCall` / `sampledCall` heuristics in the clamp watch;
- `db.hideFrameBodyValues`.

Kept: the retry with backoff, simplified to one idempotent whole-set request
(`CALL_SAMPLE_RETRY_*`).

**`staleFrameMetadata.ts` stays.** It is about node metadata outliving a lambda
in the GUI's own AST, which the engine cannot tell. `notFound` does not replace
it. A possible improvement is to store `lambdaId` in the `frame` metadata, which
ties into the parked "metadata follows the node" question; it is not part of
this rework.

**Shared types:**

- `G\app\ydoc-shared\src\languageServerTypes.ts`: `CallSampleEntry`, the
  `'executionContext/callSamples'` notification; remove `CallSample` and
  `'executionContext/callSampleUpdate'`.
- `languageServer.ts`: `setCallSamples(contextId, revision, selections)`,
  `ErrorCode.INVALID_CALL_SAMPLE = 2008`, and reading `features` from the init
  result (find where the GUI handles `initProtocolConnection`'s result; I did
  not check).

**Mock language server** (`G\app\gui\integration-test\mock\lsHandler.ts`):

- Replace the `executionContext/setCallSample` case with `setCallSamples`:
  record `{revision, selections}`, validate as the engine does (including 2008),
  and after `mockCallSampleDelayMs` send `executionContext/callSamples` with one
  entry per selection. The status comes from `mockCallSampleTotal`
  (`call ≤ total` → `sampled`, else `notReached`; total 0 → `notReached`).
- New knobs: `setMockCallSampleStatus(lambdaId, status)` for `notEvaluated` /
  `notFound`, and
  `setMockCallSampleValues((lambdaId, call) => ExpressionUpdate[])` with a
  helper next to `mockExpressionUpdate`
  (`integration-test\project-view\expressionUpdates.ts`) that resolves a body
  binding's id the same way.
- `mockCallSamplingUnsupported` stays (`-32601`), plus a variant with no feature
  in the init result.

---

## 4. Council findings

Ledger lines 144–151 of
`C:\Repos\Enso\ide\.superpowers\sdd\2026-12-10-function-frames\progress.md`. GPT
Sol's items are S1–S8 as numbered there; Opus's are numbered O1–O9 in ledger
order.

| #   | Finding                                                                                                        | Outcome                                                                                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Cancellation releases locks before the guest stops                                                             | **Obsolete here**: split to draft #980; not brought back                                                                                                                                                                                              |
| S2  | Per-node environment applies only on the reporting call                                                        | **Resolved**: the sampling binding never sets an environment; body nodes behave the same on every call, as on develop. Owner ruling 6.2                                                                                                               |
| S3  | Tail calls run in probes change the stack; a warned tail call that panics counts as success                    | **Resolved / documented**: nothing runs in probes; stack and warnings untouched; #979 not emulated. Limits (a)–(d) in 2.4                                                                                                                             |
| S4  | No invocation ownership: lazy value under the wrong call; two summaries with one id                            | **Resolved for wrong-call filing**: a node records only while its own lambda's innermost call is the sampled one, and there is one store entry per id. **Documented limit:** a suspended value forced after its call is `notExecuted`, not attributed |
| S5  | Clamped replay has a null frame, so `InFrame` fails                                                            | **Obsolete**: no replay, no clamp; `InFrame` on a body expression fails explicitly (6.3)                                                                                                                                                              |
| S6  | Pruning compares the call number only                                                                          | **Obsolete**: no pruning; client revision plus the store comparison                                                                                                                                                                                   |
| S7  | Kept bindings outlive the context; another context's probes stay installed                                     | **Resolved in E6**: the session is owned by the context state and closed on destroy, stack change, lambda-set change or recompilation; per context                                                                                                    |
| S8  | Benchmark measures first completion; the path without sampling adds synchronized lookups                       | **Resolved**: the benchmark waits until no further run starts, measures the cold first run and a develop baseline; without sampling, `ExecutionCallbacks` is develop's and nothing is added per event (one parameter read per run)                    |
| O1  | Abort change engine-wide and unsafe                                                                            | **Obsolete here** (#980)                                                                                                                                                                                                                              |
| O2  | A host that never creates the lambda is never answered: host never cached, recomputed on every edit, GUI stuck | **Resolved**: `notEvaluated` is stored and answers the selection, so the host is cached normally afterwards; test E3-n3                                                                                                                               |
| O3  | A second client must guess: selections vanish, values carry no call number, absence means three things         | **Resolved**: selections are client parameters and never vanish (`notFound` instead); values sit inside the entry with `revision` and `requestedCall`; `status` and `unavailable` name every case                                                     |
| O4  | Abort during `prepareFunctionCall` takes the wrong path                                                        | **Obsolete here** (#980)                                                                                                                                                                                                                              |
| O5  | Kept bindings and values lifetime (Tables retained, context destroy, second context disposes the first's)      | **Resolved**: values only in the store, freed per 2.1; per-context sessions                                                                                                                                                                           |
| O6  | TreeToIr.java:980 changes the id of every block lambda                                                         | **Open, handled by E0**: own commit/PR with a guard test that a program without selections sends the same updates as develop                                                                                                                          |
| O7  | Benchmark omits the cold first run                                                                             | **Resolved** in E6                                                                                                                                                                                                                                    |
| O8  | Size 6.6k lines; five pieces of state per selection                                                            | **Resolved**: about 3.5–4k lines; two pieces per selection                                                                                                                                                                                            |
| O9  | Design: snapshot plus stateless selections; replay call N from captured arguments                              | Snapshot **adopted**. Replay **out of scope**: it re-runs the body, which may have side effects; it would be safe only for bodies the engine can prove pure, which it cannot                                                                          |

Parked items that change status:

- CodeRabbit 4882146563 (a late value under another lambda's call): resolved by
  S4's rule.
- "Node environment not held over a going-on tail call": obsolete.
- "failedCalls too low for a failing going-on tail call": still a documented
  limit (a).
- "Interrupted replay leaves the value in the cache": obsolete.

---

## 5. Implementation plan

**Branches (recommendation).**

- **Engine:** restart as `feat/call-samples` from current `develop`, porting
  pieces file by file (not by cherry-pick). The new diff mostly _deletes_ #978's
  rules, and a 40-commit history of rules then reverted is harder to review than
  a clean diff. Close #978 with a link once the new PR is open, and keep the old
  branch for reference.
- **GUI:** rework on `feat/function-frames-readonly`. Most of #977 (layout,
  frame UI, edges) is untouched.
- Reuse from #978:
  - test helpers `lf()`, `Program`, `mapProgram`, `openAndPush(In)`, `attach`,
    `receiveExecution`, `benchmarkProgram`, `measure` in
    `RuntimeCallSampleTest.scala`;
  - `findLambda`, `hostsOf` and the `createSection` ranges;
  - `EntryEventNode`, the root-block counting and the range filter;
  - the language-server handler/registry plumbing and `ContextRegistryTest`
    structure;
  - `polyglot-api/CLAUDE.md`.

Each engine task is red first, then green, then
`sbt "scalafmtCheckAll; javafmtCheckAll"`, then commit. Gotchas from the report:
`polyglot-api/clean` after `Runtime.scala` changes; `runtime/clean` after
`IdExecutionService` changes; `buildEngineDistribution` once for
`Standard.Base`. The neighbour suite ("N") is:

```
sbt "runtime-integration-tests/testOnly org.enso.interpreter.test.instrument.RuntimeServerTest org.enso.interpreter.test.instrument.RuntimeRecomputeTest org.enso.interpreter.test.instrument.RuntimeVisualizationsTest org.enso.interpreter.test.instrument.RuntimeInstrumentTest org.enso.interpreter.test.instrument.AvoidIdInstrumentationTagTest org.enso.interpreter.test.instrument.RuntimeErrorsTest org.enso.interpreter.test.instrument.RuntimeAsyncCommandsTest org.enso.interpreter.test.instrument.RuntimeExecutionEnvironmentTest org.enso.interpreter.test.semantic.RuntimeManagementTest"
```

Check `RuntimeExecutionEnvironmentTest`'s package before running it.

### Engine work package (E)

**E0 — Block-lambda id (O6)**

- Files:
  `engine/runtime-parser/src/main/java/org/enso/compiler/core/TreeToIr.java`
  (port 677a42e0d6), `EnsoParserTest.java`.
- Tests first:
  - keep the parser test from 677a42e0d6;
  - new `RuntimeInstrumentTest` case "a block lambda's own id changes no update
    without a selection": a program with a block lambda and an id map from spans
    gives the same `ExpressionUpdates` set as develop. Write it on develop first
    to capture the expected set.
- Verify: `sbt "runtime-parser/testOnly org.enso.compiler.core.EnsoParserTest"`
  plus N.
- As its own small PR or the first commit (6.5).

**E1 — Messages, parameters, store, command**

- Files: `Runtime.scala` (1.2), `ExecutionContextState.scala`,
  `ExecutionContextManager.scala`, `command/SetCallSamplesCmd.scala`,
  `CommandFactoryImpl.scala`,
  `PushContextCmd`/`PopContextCmd`/`DestroyContextCmd`.
- Tests first:
  - `ExecutionContextManagerTest` (JUnit; replace the 8 old tests):
    - `setCallSamplesReplacesTheWholeSet`;
    - `aChangedCallDropsItsStoredSample` / `anUnchangedCallKeepsIt` /
      `aRemovedSelectionDropsIt`;
    - `pushAndPopClearTheStoreNotTheSelections`;
    - `destroyClosesTheSession` (with a stub session).
  - `RuntimeCallSampleTest`: adapt "refuse … unknown context" and "accept …
    known context"; rewrite "refuse a call below 1" for 2008, including a
    duplicate id.
  - New "removing a selection runs nothing": no `ExecutionComplete` within 2 s.
- Verify:
  `sbt "runtime-instrument-common/testOnly org.enso.interpreter.instrument.ExecutionContextManagerTest"`,
  then `RuntimeCallSampleTest`.

**E2 — The sampling binding (observe only)**

- Files: `IdExecutionService.java` (`SampledLambda` with `parentIndex`,
  `SampleListener`, `bindCallSamples`, `Counters`), `IdExecutionInstrument.java`
  (sampling factory, `EntryEventNode`, `LambdaCallEventNode`, sampling-mode body
  nodes; regular binding = develop), new `service/CallSampleRun.java`,
  `ExecutionService.java` (one nullable `CallSampleRun` parameter; bind per run
  in this task).
- Tests first (minimal resolution, no messages yet; assert through the new
  message added in E3 — so write E2's tests together with E3's first test, or
  assert counts through a test-only accessor):
  - invariant tests, new: "sampling does not change the result" (map, fold,
    `map_with_index`, recursion, `@Tail_Call` self-loop, warnings, panics,
    `Debug.eval` tail call — results with and without a selection are equal);
  - "the stack trace in a body is the same with and without a selection" (S3);
  - "a per-node execution environment never applies in a body node" (S2; use the
    setup of `RuntimeExecutionEnvironmentTest`).
  - kept as invariants: "compute every call's own values while a call is
    sampled", "not answer a sampled body's expressions/bindings from the cache",
    "run a tail-call loop inside a sampled body", "run a sampled lambda that
    tail-calls itself thousands of times", "stop a map at a panic of a sampled
    lambda's tail call…", "keep the warnings of a sampled lambda's tail call",
    "run a sampled lambda's tail call that needs the caller's frame…", "drop a
    tail call's warnings in a caller's loop…", "not count a sampled lambda
    called by a visualization in the sampled call", "not report a sampled lambda
    called after the run's samples are taken".
- Verify: `RuntimeCallSampleTest` and `AvoidIdInstrumentationTagTest`.

**E3 — Run start/end, statuses, snapshot message**

- Files: `job/ProgramExecutionSupport.scala` (resolution, invalidation rule,
  end-of-run decision, `toExpressionUpdate` refactor, store write, send).
- Tests first — the 55 existing tests, mapped:
  - **Adapted, with values read from `CallSample.values` and an assertion that
    no body id appears in any `ExpressionUpdates`:**
    - basic sampling: "report the body's values for the sampled call only",
      "report another call when the selection changes", "report zero calls for
      an empty input" (`notReached`, 0), "restore the usual behaviour when the
      selection is cleared" (no run, no message), "count one call per element of
      map_with_index", "count one call per element of fold";
    - failures: "count a call returning a dataflow error as failed", "count a
      call left by a panic as failed", "… when the host has an id" (also assert
      the failing expression's `Panic` payload when call 2 is sampled);
    - nesting and scope: "count an inner lambda within the outer lambda's
      sampled call", "not sample a lambda of another module at the same offset",
      "not sample a lambda of the caller in an entered function" (`notFound`),
      "not report an unselected lambda nested in a selected one", "count the
      recursive calls of a lambda in one sample";
    - lambda shapes: "sample a lambda in parentheses", "sample a one-line lambda
      without parentheses", "sample a lambda that is not the last argument",
      "sample a curried lambda in parentheses";
    - interruption and ordering: "send nothing for a sampled run that is
      interrupted" (then the next run answers), "count a lambda called from two
      places across both", "report the selection a run started with, not a later
      one" (now by `revision`);
    - edits and ids: "sample the right lambda after an edit moves it", "forget
      the selection when its id names something else than a lambda" (now
      `notFound`, selection kept);
    - cache and visualizations: "report nothing for a recompute that answers the
      host from the cache", "… a visualization attached outside the sampled
      lambda", "… an edit of a line below the host" (all three: entry sent again
      with the same `snapshot`), "report a failing body expression only as a
      panic" (no body update in `expressionUpdates` ever);
    - before the first run: "answer a selection made before the context's stack
      is pushed", "… before the context's first run";
    - id map arrives late: "keep a selection whose id no module holds yet"
      (`notFound`, then `sampled` after the id-map edit, through the `resolved`
      rule);
    - host evaluations: "evaluate the host once per selection", "evaluate the
      host once for a selection with a body visualization attached first",
      "answer only the latest selection when the selection changes during a
      run".
  - **Rewritten:**
    - "sample the last call when the selection is beyond the total" →
      `notReached`, `totalCalls = 3`, no values;
    - "forget the selection of a lambda that an edit removed" → `notFound`,
      selection kept, and the next re-add answers;
    - "evaluate in the frame of a sampled lambda's tail expression" →
      `unavailable: tailCall`, result unchanged;
    - "count a selected inner lambda tail-called by the outer one within the
      outer's call" → limit (d): the inner gets `notEvaluated`.
  - **Retired:** "send no samples when the replay of the last call is
    interrupted" (no replay); "not answer a sampled lambda's expression from the
    cache after its call" (covered by the invariant). Kept as is: "compute a
    binding in a lambda body for every call (cache hazard)".
  - **New:**
    - `n1` "a body expression not run in the sampled call is unavailable as
      notExecuted" (an `if` in the body);
    - `n2` "a suspended body value forced after its call is not filed under a
      later call" (S4);
    - `n3` "a host that does not create the lambda reports notEvaluated and is
      answered from the cache afterwards" (O2: a second recompute evaluates the
      host 0 times);
    - `n4` "a lambda called directly and inside another selected lambda has one
      entry";
    - `n5` "every executionComplete is preceded by callSamples for the run's
      revision" (several runs: edit, recompute, visualization attach);
    - `n6` "push and pop drop stored values; the entered function reports
      notFound";
    - `n7` "a nested visualization re-running the host with the call from the
      cache sends the stored entry again" (D2 shape).
- Verify: `RuntimeCallSampleTest` plus N.

**E4 — Visualizations of body expressions**

- Files: `job/UpsertVisualizationJob.scala`, `ProgramExecutionSupport.scala`
  (publish-time evaluation), `VisualizationHolder.scala` (back to develop).
- Tests first:
  - adapt "send the sampled call's value to a visualization attached to a body
    node" (no extra host evaluation);
  - new: "a body visualization attached before the answer gets the sampled value
    when it arrives, with no extra run"; "a body visualization is re-evaluated
    by a fresh snapshot after an edit"; "a step drops the old value: a
    visualization attached between the step and its answer gets only the new
    call's value"; "an InFrame visualization of a body expression fails
    explicitly"; "a modify of a body visualization is served from the store".
- Verify: `RuntimeCallSampleTest`, `RuntimeVisualizationsTest`.

**E5 — Language server**

- Files: `ExecutionApi.scala`, `SetCallSamplesHandler.scala`,
  `SetCallSamplesContextHandler.scala`, `ContextRegistry(Protocol).scala`,
  `ContextEventsListener.scala`, `RuntimeFailureMapper.scala` (2008),
  `JsonConnectionController.scala`, `JsonRpc.scala`, `SessionApi.scala`
  (`features`).
- Tests first:
  - `ContextRegistryTest`: "set call samples forwards the whole set and answers
    null"; "AccessDenied for a context it doesn't hold"; "an invalid call
    answers 2008"; "call samples are delivered with values in the
    expressionUpdates item shape".
  - `ContextEventsListenerSpec`: callSamples sent at once, no flush dependency.
  - The init test: `features` contains `callSamples`.
- Verify:
  `sbt "language-server/testOnly org.enso.languageserver.websocket.json.ContextRegistryTest org.enso.languageserver.runtime.ContextEventsListenerSpec"`
  plus the init test's class. Then update the wiki.

**E6 — Performance: session owned by the context**

- Files: `IdExecutionService.java` / `IdExecutionInstrument.java`
  (`SamplingSession`: regular and sampling bindings kept, per-run callbacks
  through a field, owner-thread guard), `ExecutionContextState`
  (`callSampleSession`), `ProgramExecutionSupport` (open/reuse/close rules from
  2.1), `DestroyContextCmd`.
- Tests first:
  - "two contexts sampling the same function do not disturb each other" (results
    and samples correct in both);
  - "destroying a context disposes its bindings" (instrument counter of live
    bindings, test-only);
  - "a run without selections after a sampled one has no sampling binding".
  - Benchmark (keep `ENSO_CALL_SAMPLE_BENCH=1 … -- -z benchmark`; add a cold
    first run, quiescence — no `ExecutionComplete` for 2 s — and the same
    program on develop as the baseline).
- Acceptance:
  - 100k `map` with one selection ≤ 1.5× the unsampled median;
  - unsampled within noise of develop;
  - 1 host evaluation per step.
  - Record the numbers in the PR. Measure on a quiet machine.

**E7 — PR**

- PR body: protocol, Known limits (2.4 (a)–(d), lazy values, calls counted
  across all call sites, entered function only, no `InFrame` in bodies), what
  was deleted, verification.
- Label `CI: No changelog needed` if nothing user-visible changes until #977.

### GUI work package (G) — runs in parallel against section 1, with the mock

**G1 — Types and client**

- Files: `app/ydoc-shared/src/languageServerTypes.ts`,
  `app/ydoc-shared/src/languageServer.ts` (`setCallSamples`,
  `INVALID_CALL_SAMPLE = 2008`, `features`).
- Tests: the existing languageServer tests in ydoc-shared, if any. Typecheck.

**G2 — Execution context state**

- File: `executionContext.ts` (whole set, revision, `selectedAt`, `FrameSample`,
  the removals in section 3).
- Rewrite `project/__tests__/callSamples.test.ts`:
  - **kept, adapted:** "setCallSample sends the selection, and null clears it"
    (now sends the whole set); "an unchanged selection is not sent again"; "a
    callSamples for another context is ignored"; "the selections are sent again
    after the context is recreated"; "a rejected request does not block the
    synchronisation that follows"; "an engine without call sampling is asked
    again once the context is recreated"; "a transient failure is retried
    without any other activity"; "a request that keeps failing is retried ever
    more slowly, and blocks nothing";
  - **new:** "an entry with an older revision only refreshes `last`";
    "notReached / notEvaluated / notFound map to their states"; "pending keeps
    `last` for the stepper"; "no features in init means unsupported, no request
    sent";
  - **retired:** the `UNKNOWN_SELECTION` tests, "the last known total/failed
    count stays…" (covered by `last`), "…looks like a clamp".

**G3 — Body values**

- Files: `graphDatabase.ts`, `computedValueRegistry.ts` (export `combineInfo`).
- Rewrite `graph/__tests__/frameBodyValues.test.ts`: values come from the
  sample; `unavailable` → Pending with a message; pending keeps type and method
  call; `notEvaluated` shows no values; unsupported shows engine values; closing
  the frame clears; no node lookup when no frame is open.

**G4 — Frame states and stepper**

- Files: `graph.ts`, `GraphFrame.vue`, `GraphNode.vue`.
- Rewrite `frameCallSample.test.ts`: `notReached` moves the call to
  `totalCalls`; not when `firstFailedCall === totalCalls`; an older revision
  never moves it; `notEvaluated` leaves it.

**G5 — Body visualizations**

- Files: where the node visualization configuration is built, plus
  `visualizationConfigEqual`, `nodeVisualization.ts`.
- Unit test "a body node's visualization slot is created only when sampled, and
  re-created per answering revision".

**G6 — Mock and Playwright**

- Files: `integration-test/mock/lsHandler.ts`, `localApi.ts`,
  `expressionUpdates.ts`, `project-view/functionFrame.spec.ts`.
- Adapt the selection/request polls (`mockCallSampleRequests` now holds sets)
  and "a body that never ran shows `not run`".
- Add "a body node shows the sampled value and its error from the snapshot" and
  "a step re-creates the body visualization slot".

**G7 — PR:** before/after screenshots on `pr-screenshots`; PR body.

Verification for G:

- `corepack pnpm -C app/gui test:unit -- <file>` per task, then
  `corepack pnpm -C app/gui test:unit`;
- `corepack pnpm -C app/gui typecheck`;
- `corepack pnpm -C app/gui lint`;
- `corepack pnpm -C app/gui test:integration -- project-view/functionFrame.spec.ts`;
- `corepack pnpm -C app/ydoc-shared test` if that package has tests touched.

**After both:** rebuild the real-engine checkout (`C:\Repos\Enso\wff`) and run
the WP4-style smoke test: open, step, the failed chip, body visualization, a
100k-item map, the not-taken branch (`notEvaluated`), close. Then a council
round on both PRs.

---

## 6. Open questions for the owner (each with a recommendation)

1. **No engine clamp.** A selection beyond the last call gets `notReached` and
   the GUI selects the last call itself, which costs one more run of the host in
   that rare case.
   - It differs from the spec ("the engine samples the last call and says so").
   - It removes candidate recording, the replay and the outbox, and with them
     S5.
   - **Recommend: accept, and update the spec.**
2. **The per-node execution-environment override does not apply to body nodes**
   (as on develop). Otherwise a body node set to Live would run Live on every
   call, including uncounted ones, through the instrument. **Recommend: yes,
   documented; revisit only with a real use.**
3. **`InFrame` one-shot evaluation on a body expression fails explicitly.** The
   option of keeping the sampled call's `MaterializedFrame` in the stored sample
   and evaluating there later is unproven: does evaluating in a frame whose call
   has returned behave? **Recommend: fail now; follow-up ticket if a feature
   needs it.**
4. **Restart the engine branch from develop (new PR, close #978) and rework #977
   in place.** **Recommend: yes.**
5. **Block-lambda id (TreeToIr) as its own PR merged first.** **Recommend: own
   PR, with the develop-equality guard test.**

Not for the owner (decided above): error code 2008 instead of 2006 (2006 clashes
with `VISUALIZATION_NOT_FOUND` in the GUI); body values sent again with every
run that keeps the host (small, keyed by `snapshot`); Opus's replay idea (out of
scope).

**Risks:**

- (a) The "answered from the cache" detection through
  `methodCallsCache.getNotExecuted` is my reading of develop's `executeProgram`,
  not tested. E3 test `n7` must prove it.
- (b) The session in E6 reuses the round-5 finding that attaching or disposing
  any binding invalidates the lambda's compiled code. If the per-context session
  does not reach ≤ 1.5×, the fallback is the round-5 numbers (about 1.3–2.1×)
  with a documented note.
- (c) The language server's `features` field: I did not check how the GUI reads
  `initProtocolConnection`'s result. G1 should confirm before relying on it,
  keeping `-32601` as the fallback.

### Critical Files for Implementation

- C:\Users\jdunk\.t3\worktrees\ide\t3-e58bf7c9-ae50d5db52853ab2\engine\runtime-instrument-id-execution\src\main\java\org\enso\interpreter\instrument\id\execution\IdExecutionInstrument.java
- C:\Users\jdunk\.t3\worktrees\ide\t3-e58bf7c9-ae50d5db52853ab2\engine\runtime-instrument-common\src\main\scala\org\enso\interpreter\instrument\job\ProgramExecutionSupport.scala
- C:\Users\jdunk\.t3\worktrees\ide\t3-e58bf7c9-ae50d5db52853ab2\engine\polyglot-api\src\main\scala\org\enso\polyglot\runtime\Runtime.scala
- C:\Users\jdunk\.t3\worktrees\ide\t3-e58bf7c9-ae50d5db52853ab2\engine\runtime-instrument-common\src\main\scala\org\enso\interpreter\instrument\job\UpsertVisualizationJob.scala
- C:\Users\jdunk\.t3\worktrees\ide\t3-9e5b3865-3f09f6a33a806608\app\gui\src\providers\openedProjects\project\executionContext.ts
- C:\Users\jdunk\.t3\worktrees\ide\t3-9e5b3865-3f09f6a33a806608\app\gui\src\providers\openedProjects\graph\graphDatabase.ts
