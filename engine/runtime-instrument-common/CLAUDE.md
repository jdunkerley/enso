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
- An edit that changes only comments, documentation and blank lines is compiled
  but not executed, and neither aborts nor invalidates anything (Note [A Comment
  Runs Nothing] in `EditFileCmd`, #999). A new reason to run after an edit must
  not rely on every edit asking for a run, and a command that changes a file's
  code without asking for one has to say so (`FilePrograms.changedWithoutRun`).
- Edits are handled one by one on a thread of their own, other commands on a
  pool, so a command can overtake an edit. One whose run has effects must not:
  it overrides `followsEdits` (Note [A Run With Effects Follows The Edits Before
  It] in `CommandExecutionEngine`).
- An attach or a modification of a visualization waits for the edits before it
  (`countsOnEdits`), so that it counts on their run. The run of an edit is asked
  for by its compile job, before that lets go of the compilation lock: asked for
  any later, it can come beside an equal run that waited for the lock (Note [An
  Attach Counts On The Run Of A Pending Edit] in `CallSamplesOfRun`).
- An `ExecuteJob` requested while an equal one runs is dropped only if the
  running one has not started its program yet; otherwise it runs once that one
  ends (Note [A Duplicate Must Not Drop A Needed Job] in `JobExecutionEngine`).
  A visualization deferred after an execution's last pass relies on this. An
  aborted job that has not started stays in the queue, and is spared its late
  cancellation once it has covered a newer request (Note [An Aborted Job Can Be
  Needed Again], #987). Two `ExecuteJob`s are equal only if they show the same
  frames, not just the same stack items.
- A context has one run at a time, from its hooks to its end (Note [One Run Of A
  Context At A Time] in `ExecuteJob`). An ordinary run whose frames are not
  shown any more does nothing. A Live run (`recompute` with the environment
  `live`) is dropped only by a Stop that came after it (`InterruptContextCmd`,
  Note [A Stop Reaches What Has Not Started]) or if its context is destroyed:
  somebody asked for its effects. It alone runs the hooks of its request, such
  as the invalidation of what it is to evaluate.
- `InterruptContextRequest` is the user's **Stop**. It ends the run that has
  begun and the Live ones that wait. The client is told of every node left
  without a value (`Stopped`, Note [What A Stopped Run Leaves] in
  `StoppedExpressions`; whoever sends a pending or a value update must tell
  `ExpressionReports`) and, with `ExecutionEnded`, that nothing of the context
  runs any more (Note [A Stop Ends When The Run Has Ended]). That is not the end
  of a job: a program goes on when its job is given up, so what it evaluates and
  has written belongs to the program (`ObservedProgram`, Note [What Runs Belongs
  To A Program]). Until a request comes that is for the program itself, runs
  evaluate no stopped node (Note [A Stopped Node Waits To Be Asked For]): a new
  command that is such a request must call `ExecutionContextManager.resume`. A
  request for one node alone does not: its run passes over the rest
  (`NodesOfRun`). To end one evaluation of a one-shot expression, detach it: the
  run goes on.
- The IDE gives an id to every part of the code, not only to what it shows as a
  component: assignments, parameters and their defaults, sub-expressions and
  bodies have one and are instrumented too. What is run, passed over or stopped
  is a **node** (`FrameNodes`, Note [Nodes And Other Expressions]). A test that
  gives ids only to what is bound misses that: `RuntimeStopTest` gives them to
  everything.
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
- A job waits on its own thread, holding its locks, for the **guest tasks** it
  submits (`ExecutionService`). An abort interrupts that wait and the job lets
  go of its locks, so a guest task that can compile a module must not outlive
  it: wait for one with `GuestTask.await`, never with a bare `get()` (Note [An
  Aborted Job Compiles Nothing], #1001). A program that is already running still
  goes on without the locks (#996).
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
runs). Each run takes one snapshot of all that when it starts
(`CallSampleSnapshot`) and works from it alone: `job/CallSamplesOfRun` decides
which stored samples it replays (keeping those entries), invalidates the hosts
of the others under `service/CallSampleGuard` (which keeps earlier runs from
writing them back), observes the run through a `service/CallSampleRun`, sends
one `CallSamplesUpdate` before its `ExecutionComplete`/`ExecutionFailed`, and
stores and publishes only what the context still selects. Body visualizations
are served from the stored sample (`UpsertVisualizationJob`,
`CallSamplesOfRun.sampledBody`). Read that look-up only under the read
compilation lock (Note [A Body Expression Is Not Looked Up In A Half-Compiled
Module]): a wrong answer schedules an extra run (#1014, #1007). A stored sample
may be served while everything it rests on is as it was (`SampleBasis`), also
when a host has no cached value because it panicked (Note [A Stored Sample
Outlives A Host's Value], #998); only a replay needs the values. If that is not
certain, a run answers again. An attach must end in an outcome or a run (Note
[Every Attach Ends In An Outcome Or A Run]). With no selection none of this
runs, except that every run's cache writes go through the guard (one uncontended
lock per write) so that an earlier run cannot write back a protected host. The
Notes in `CallSamplesOfRun`, `CallSampleGuard`, `CallSampleRun` and the
id-execution instrument say why each rule exists; the tests are
`RuntimeCallSampleTest`, `ExecutionContextManagerTest`, `CallSampleRunTest` and
`CallSampleGuardTest`.
