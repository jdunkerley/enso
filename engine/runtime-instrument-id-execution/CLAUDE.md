# engine/runtime-instrument-id-execution

The Truffle instrument (`IdExecutionInstrument`, service `IdExecutionService`
from `polyglot-api`) that observes the identified expressions of the function a
context runs and reports their values to `ExecutionCallbacks`
(`runtime-instrument-common`).

- `bind` is the regular binding: identified nodes of the entered function, minus
  those tagged `AvoidIdInstrumentationTag` (every node of an inline lambda's
  body, so that loops stay fast). It may answer a node from the cache, set a
  per-node execution environment and stop a panic at a node. A tail call that
  leaves an identified node is run in place, once, and its value returned from
  the node; see Note [An Identified Tail Call Runs In Place].
- `bindCallSamples` is the sampling binding (function frames): it counts the
  calls of selected lambdas and records the values of the sampled call. It only
  observes: no cache, no tail call run in place, no execution environment, no
  change of control flow. `openSamplingSession` keeps both bindings between the
  runs of a context that samples lambdas. See the Notes in the instrument.
- Changing `IdExecutionService` (in `polyglot-api`) needs `runtime/clean` before
  the next build: the annotation-generated `Instrumentor` class of `Builtins`
  goes missing in an incremental compile.
- Tests: `runtime-integration-tests` (`RuntimeInstrumentTest`,
  `RuntimeTailCallTest`, `TailCallInstrumentTest`,
  `AvoidIdInstrumentationTagTest`, `RuntimeCallSampleTest`).
