# engine/runtime-instrument-common

Shared infrastructure of the runtime-server instrument: the handler that
receives `polyglot-api` requests from the language server, the commands they
become (`command/`, built by `CommandFactoryImpl`), the jobs those commands
schedule (`job/`, run by `execution/JobExecutionEngine`), execution contexts,
caches and visualizations.

## Commands and jobs

- A request becomes a **command** (`command/*Cmd`), which runs synchronously or
  asynchronously and usually schedules one or more **jobs** (`job/*Job`) on the
  `JobControlPlane`.
- An `ExecuteJob` requested while an equal one runs is dropped only if the
  running one has not started its program yet; otherwise it runs once that one
  ends (Note [A Duplicate Must Not Drop A Needed Job] in `JobExecutionEngine`).
  A visualization deferred after an execution's last pass relies on this.
- A visualization is **deferred** (`UpsertVisualizationJob`) when it cannot take
  the write compilation lock, e.g. while a background `SerializeModuleJob` holds
  the read lock. `ProgramExecutionSupport` evaluates it from the value just
  computed or, failing that, from the cache, which keeps only bindings' values;
  so it must look at the computed value, or one on a non-binding expression is
  never sent (#546).
- With progress reporting on (as in the language server, but off in most
  instrument tests), the computed-value callback also receives a binding's
  progress reports, which carry no value. They must only update the node's
  pending state, never feed a visualization (Note [A Progress Report Is Not A
  Computed Value], #611).
- Not every command needs a job: `StartBackgroundProcessingCmd` calls
  `JobControlPlane.startBackgroundJobs()` directly. Before adding a `Job`
  subclass, check something will actually submit it.

## Testing

Covered mainly by `runtime-integration-tests` (the `instrument` tests).

## Call samples (function frames)

The client selects calls of lambdas with `SetCallSamplesRequest` (the whole set,
with a client revision). The selections are a parameter of the context
(`ExecutionContextState.callSampleParams`); the context also keeps one
`StoredSample` per selection, the only owner of sampled values (never the
`RuntimeCache`), and a `CallSampleSession` (the instrument bindings kept between
runs). Each top-frame run (`ProgramExecutionSupport`) reads the selections once,
invalidates the hosts of the ones the stored samples do not answer, observes the
run through a `service/CallSampleRun`, and sends one `CallSamplesUpdate` before
its `ExecutionComplete`/`ExecutionFailed`. Body visualizations are served from
the stored sample (`UpsertVisualizationJob`). With no selection none of this
runs. The Notes in `ProgramExecutionSupport`, `CallSampleRun` and the
id-execution instrument say why each rule exists; the tests are
`RuntimeCallSampleTest` and `ExecutionContextManagerTest`.
