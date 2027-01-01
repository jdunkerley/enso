package org.enso.interpreter.instrument.job;

import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import org.enso.interpreter.instrument.InstrumentFrame;
import org.enso.interpreter.instrument.execution.Executable;
import org.enso.interpreter.instrument.execution.LiveRequest;
import org.enso.interpreter.instrument.execution.RuntimeContext;
import org.enso.interpreter.runtime.state.ExecutionEnvironment;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionComplete;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionEnded;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionEnvironment;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionFailed;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionResult$Diagnostic;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionResult$Failure;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionStarted;
import org.enso.polyglot.runtime.Runtime$Api$ExecutionUpdate;
import org.enso.polyglot.runtime.Runtime$Api$Response$;
import org.enso.scala.wrapper.ScalaConversions;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import scala.Option;
import scala.runtime.BoxedUnit;

/**
 * A job responsible for executing a call stack for the provided context.
 *
 * @see Job
 * @see UniqueJob
 */
@SuppressWarnings("unchecked")
public class ExecuteJob extends Job<Void> implements UniqueJob<Void>, SkipSchedulingUniqueJob {

  private static final Logger logger = LoggerFactory.getLogger(ExecuteJob.class);

  private final UUID contextId;
  private final scala.collection.immutable.List<InstrumentFrame> stack;
  private final Option<?> executionEnvironment;
  private final String triggerContext;
  private final scala.collection.Iterable<UUID> visualizationTriggered;

  /** The request of a Live run, {@code null} for another one. */
  private final LiveRequest liveRequest;

  private String threadName = "<unknown>";
  private volatile boolean hasStarted = false;
  private volatile boolean programStarted = false;

  private static final long NOT_BEGUN = -1;

  /** The number of the last interrupt when the run began, or {@link #NOT_BEGUN}. */
  private volatile long interruptsBefore = NOT_BEGUN;

  private UUID jobId;

  /* Note [One Run Of A Context At A Time]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Several jobs run at once, and two runs of one context could be under way: a Live run and an
   * ordinary one are not equal, so neither waits for the other. Their programs did not overlap,
   * since there is one guest thread, but what comes before a program did. Both runs invalidated
   * the hosts of the selected calls, then the first program put them into the cache, and the
   * second one took them from there, called no lambda and answered `NotEvaluated`, last (#1045).
   * The guard of the cache only keeps out the writes of runs that started earlier.
   *
   * So a run holds the run lock of its context from before its hooks until its end. It is the
   * first lock a job takes, so the job that has it can get all the others. A job that waits for it
   * has not started its program: it still covers equal jobs requested meanwhile. An abort that
   * interrupts the job ends the wait. Aborted guest code can still go on beside the next run
   * (#996); the guard is for that.
   */

  /* Note [A Live Run Invalidates For Itself]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A recompute names expressions to evaluate again. They are invalidated by a hook of the next
   * run, not at once, since a run that is going would put them back. An ordinary run that came
   * before the Live one took the hook, evaluated the expressions without writing anything, and
   * left their values in the cache: the Live run then found nothing to do (#1045). So only a Live
   * run of the context runs the hooks of a Live recompute. They invalidate in the frames that were
   * shown when it was asked for, which are those the run evaluates.
   *
   * A job covers equal requests until its program starts, and the hook of such a request can come
   * when the job has run its hooks and waits for a lock. So the job looks for hooks once more when
   * it has stopped covering requests, and lets go of its locks to run them, if there are any.
   */

  /* Note [A Run Of A Function That Was Left]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A job can start when its context shows other frames, or is gone: an abort leaves a job that
   * has not started in the queue. Whoever changed the frames has asked for a run of the new ones,
   * and that one may even be over, as an earlier job in the queue can count for it. The run of the
   * old frames then came last, and its answers, about a function that is not shown, replaced
   * the right ones (#1087). So a job looks at the frames when it is about to run them, and does
   * nothing if they are not shown.
   *
   * By then it must no longer cover equal jobs. If its frames are shown again after it looked,
   * the request for them must not count on it.
   *
   * A Live run is not skipped, as no abort takes it away either: somebody asked for its effects.
   * It answers no selection, though (`ExecutionContextManager.snapshotCallSamples`), and what it
   * changes in the functions below, whose values it does not report, is seen with their next run.
   * Only a Stop, or the end of the context, takes it away.
   */

  /* Note [A Stop Reaches What Has Not Started]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * An interrupt ends the programs that run. A Live run that still waited, for its turn or for a
   * compilation, started afterwards and wrote its files although the client had been told that
   * everything was stopped (#1203). So did a node that is to be evaluated in Live by an ordinary
   * run (`ExpressionExecutionState`). Nothing with effects may start after a Stop unless it was
   * asked for later.
   *
   * Commands can run in another order than they arrived in. So Stops are numbered when they arrive,
   * a request for effects takes along how many there were by then (`LiveRequest`), and the context
   * keeps the number of its last Stop. That is enough at any time to tell whether a request was
   * stopped; nothing has to be looked for and taken out of a queue. Two Live runs with a Stop in
   * between are not equal, so the one that was stopped does not count for the other.
   *
   * A job looks when it starts and before its program. But a program can wait long for the guest
   * thread after that. So each of its guest tasks looks once more as the first thing it does. By
   * then an interrupt reaches the task, and a Stop makes itself known before it interrupts: one of
   * the two always sees the other.
   *
   * A Live run that was stopped ends as one that was interrupted does, with `ExecutionComplete`:
   * the client waits for it. An ordinary run that waits is not stopped, as it has no effects, but it
   * evaluates nothing that the Stop has left without a value (Note [A Stopped Node Waits To Be
   * Asked For] in StoppedExpressions). One that has begun is stopped, wherever it is by then: it
   * remembers the number of the last Stop before it.
   */

  /**
   * Create an ExecuteJob.
   *
   * @param contextId an identifier of a context to execute
   * @param stack a call stack to execute
   * @param executionEnvironment the execution environment to use
   * @param triggerContext human-readable explanation for execution job
   * @param visualizationTriggered the UUIDs of expressions that triggered this execution
   * @param request the request, if the execution environment can be Live
   */
  private ExecuteJob(
      UUID contextId,
      scala.collection.immutable.List<InstrumentFrame> stack,
      Option<?> executionEnvironment,
      String triggerContext,
      scala.collection.Iterable<UUID> visualizationTriggered,
      LiveRequest request) {
    super(
        ScalaConversions.cons(contextId, ScalaConversions.nil()),
        computeIsCancellable(executionEnvironment),
        computeMayInterruptIfRunning(executionEnvironment));
    this.contextId = contextId;
    this.stack = stack;
    this.executionEnvironment = executionEnvironment;
    this.triggerContext = triggerContext;
    this.visualizationTriggered = visualizationTriggered;
    this.liveRequest = isLive(executionEnvironment) ? request : null;
  }

  /**
   * Create an ExecuteJob with no visualization triggered.
   *
   * @param contextId an identifier of a context to execute
   * @param stack a call stack to execute
   * @param executionEnvironment the execution environment to use
   * @param triggerContext human-readable explanation for execution job
   * @param request the request: a Stop that came after it stops the run, if it is a Live one
   */
  public ExecuteJob(
      UUID contextId,
      scala.collection.immutable.List<InstrumentFrame> stack,
      Option<?> executionEnvironment,
      String triggerContext,
      LiveRequest request) {
    this(contextId, stack, executionEnvironment, triggerContext, ScalaConversions.nil(), request);
  }

  /**
   * Create an ExecuteJob in the execution environment of the engine.
   *
   * @param contextId an identifier of a context to execute
   * @param stack a call stack to execute
   * @param triggerContext human-readable explanation for execution job
   * @param visualizationTriggered the UUIDs of expressions that triggered this execution
   */
  private ExecuteJob(
      UUID contextId,
      scala.collection.immutable.List<InstrumentFrame> stack,
      String triggerContext,
      scala.collection.Iterable<UUID> visualizationTriggered) {
    this(contextId, stack, scala.Option.empty(), triggerContext, visualizationTriggered, null);
  }

  /**
   * Computes the isCancellable flag based on the execution environment. Returns true if the
   * environment is not Live (or is not set).
   */
  private static boolean computeIsCancellable(Option<?> executionEnvironment) {
    return !isLive(executionEnvironment);
  }

  /**
   * Computes the mayInterruptIfRunning flag based on the execution environment. Returns true if the
   * environment is not Live (or is not set).
   */
  private static boolean computeMayInterruptIfRunning(Option<?> executionEnvironment) {
    return !isLive(executionEnvironment);
  }

  /**
   * Whether a run that is requested in an execution environment is a Live one.
   *
   * @param executionEnvironment the environment, empty if the request names none
   */
  public static boolean isLive(Option<?> executionEnvironment) {
    return executionEnvironment.isDefined()
        && ((Runtime$Api$ExecutionEnvironment) executionEnvironment.get()).name().equals("live");
  }

  public UUID contextId() {
    return contextId;
  }

  public scala.collection.immutable.List<InstrumentFrame> stack() {
    return stack;
  }

  public Option<?> executionEnvironment() {
    return executionEnvironment;
  }

  public scala.collection.Iterable<UUID> visualizationTriggered() {
    return visualizationTriggered;
  }

  @Override
  public String threadNameExecutingJob() {
    return threadName;
  }

  @Override
  public boolean hasStarted() {
    return hasStarted;
  }

  /**
   * An execution covers an equal one requested now until it starts running the program: the
   * program's passes over deferred visualizations, after each computed value and once at the end,
   * all come after that. A job waiting for its locks still covers it. (Note [A Duplicate Must Not
   * Drop A Needed Job] in {@code JobExecutionEngine}.) One that finds its frames gone covers
   * nothing (Note [A Run Of A Function That Was Left]).
   *
   * @return whether an equal job requested now can be dropped
   */
  public boolean coversJobsRequestedNow() {
    return !programStarted;
  }

  @Override
  public void setJobId(UUID id) {
    this.jobId = id;
  }

  /**
   * The same frames, not only the same items: a function that was left and entered again is shown
   * in another frame, with a cache of its own, and a run in the old frame leaves that cache empty.
   */
  @Override
  public boolean equalsTo(UniqueJob<?> that) {
    if (that instanceof ExecuteJob e) {
      return e.contextId.equals(contextId)
          && e.stack.equals(stack)
          && e.executionEnvironment.equals(executionEnvironment)
          && Objects.equals(e.liveRequest, liveRequest);
    }
    return false;
  }

  @Override
  public Void runImpl(RuntimeContext ctx) {
    hasStarted = true;
    threadName = Thread.currentThread().getName();
    try {
      logger.debug("Starting ExecuteJob[{}, trigger={}]", jobId, triggerContext);
      execute(ctx);
    } catch (Throwable t) {
      logger.error("Failed to execute", t);
      var errorMsg = extractErrorMessage(t);
      ctx.endpoint()
          .sendToClient(
              Runtime$Api$Response$.MODULE$.apply(
                  new Runtime$Api$ExecutionFailed(
                      contextId,
                      new Runtime$Api$ExecutionResult$Failure(errorMsg, scala.Option.empty()))));
    } finally {
      logger.trace("Finished ExecuteJob[{}]", jobId);
    }
    return null;
  }

  private static String extractErrorMessage(Throwable t) {
    if (t.getMessage() != null) {
      return t.getMessage();
    }
    if (t.getCause() != null) {
      var cause = t.getCause();
      if (cause.getMessage() != null) {
        return cause.getMessage();
      }
      return cause.getClass().getSimpleName();
    }
    return t.getClass().getSimpleName();
  }

  private void execute(RuntimeContext ctx) {
    if (isStopped(ctx)) {
      programStarted = true;
      endStopped(ScalaConversions.nil(), ctx);
      return;
    }
    // Note [One Run Of A Context At A Time]
    ctx.locking()
        .withRunLock(
            ctx.locking().getOrCreateContextLock(contextId),
            this.getClass(),
            () -> {
              executeAlone(ctx);
              return null;
            });
  }

  private void executeAlone(RuntimeContext ctx) {
    try {
      interruptsBefore = ctx.contextManager().beginRun(contextId);
    } catch (InterruptedException ex) {
      // it is aborted, and had not begun
      Thread.currentThread().interrupt();
      return;
    }
    // Note [A Stop Ends When The Run Has Ended] in InterruptContextCmd
    var writes = writes(ctx) || ctx.contextManager().isProgramWriting(contextId);
    ctx.endpoint()
        .sendToClient(
            Runtime$Api$Response$.MODULE$.apply(
                new Runtime$Api$ExecutionStarted(contextId, writes)));
    try {
      // a Stop that came while it waited for its turn: its hooks would throw values away
      if (isStopped(ctx)) {
        programStarted = true;
        endStopped(ScalaConversions.nil(), ctx);
        return;
      }
      ctx.state().executionHooks().run(liveRequest);
      // a test holds this thread here
      logger.trace("Hooks are run for ExecuteJob[{}]", jobId);
      if (!executeWithLocks(ctx)) {
        // it covers no other request any more, so once is enough
        ctx.state().executionHooks().run(liveRequest);
        executeWithLocks(ctx);
      }
    } finally {
      ctx.contextManager()
          .endRun(
              contextId,
              wasStopped -> {
                ctx.endpoint()
                    .sendToClient(
                        Runtime$Api$Response$.MODULE$.apply(
                            new Runtime$Api$ExecutionEnded(contextId, (Boolean) wasStopped)));
                return BoxedUnit.UNIT;
              });
    }
  }

  /** Whether the run may write, except for a single expression. */
  private boolean writes(RuntimeContext ctx) {
    var environment =
        executionEnvironment.isDefined()
            ? ExecutionEnvironment.forName(
                ((Runtime$Api$ExecutionEnvironment) executionEnvironment.get()).name())
            : ctx.executionService().getContext().getGlobalExecutionEnvironment();
    return environment.isOutputEnabled();
  }

  /**
   * Whether the run is not to be, or not to go on: Note [A Stop Reaches What Has Not Started].
   *
   * @param ctx the runtime context
   */
  public boolean isStopped(RuntimeContext ctx) {
    return (liveRequest != null && ctx.contextManager().isStopped(liveRequest))
        || (interruptsBefore != NOT_BEGUN
            && ctx.contextManager().isInterruptedSince(contextId, interruptsBefore));
  }

  /**
   * Ends a run that was stopped before its program.
   *
   * @param shown the frames of the run, empty if it does not hold the compilation lock
   */
  private void endStopped(
      scala.collection.immutable.List<InstrumentFrame> shown, RuntimeContext ctx) {
    logger.debug("Skipping ExecuteJob[{}]: it was stopped, or its context is gone", jobId);
    if (liveRequest != null) {
      ctx.state().executionHooks().drop(liveRequest);
    }
    if (ctx.contextManager().contains(contextId)) {
      ProgramExecutionSupport$.MODULE$.endStopped(contextId, shown, ctx);
      handleOutcome(Option.empty(), ctx);
    }
  }

  /**
   * @return false if the job has to run hooks first: those of a request that it came to cover after
   *     it had run its hooks (Note [A Live Run Invalidates For Itself])
   */
  private boolean executeWithLocks(RuntimeContext ctx) {
    var hasLateHooks = new boolean[1];
    ctx.locking()
        .withReadContextLock(
            ctx.locking().getOrCreateContextLock(contextId),
            this.getClass(),
            () -> {
              ctx.locking()
                  .withReadCompilationLock(
                      this.getClass(),
                      () -> {
                        try {
                          ExecutionEnvironment runInEnv = null;
                          if (executionEnvironment.isDefined()) {
                            var env = (Runtime$Api$ExecutionEnvironment) executionEnvironment.get();
                            runInEnv = ExecutionEnvironment.forName(env.name());
                          }
                          if (!programStarted) {
                            programStarted = true;
                            if (ctx.state().executionHooks().hasHooks(liveRequest)) {
                              hasLateHooks[0] = true;
                              return null;
                            }
                          }
                          if (isStopped(ctx)) {
                            endStopped(stack, ctx);
                            return null;
                          }
                          // Note [A Run Of A Function That Was Left]
                          if (liveRequest == null
                              && !ctx.contextManager().isShown(contextId, stack)) {
                            logger.debug(
                                "Skipping ExecuteJob[{}]: its frames are not shown any more",
                                jobId);
                            return null;
                          }
                          Option<?> outcome =
                              ProgramExecutionSupport$.MODULE$.runProgram(
                                  contextId,
                                  stack,
                                  Option.apply(runInEnv),
                                  () -> isStopped(ctx),
                                  ctx);
                          handleOutcome(outcome, ctx);
                        } catch (ExecutionException e) {
                          ctx.endpoint()
                              .sendToClient(
                                  Runtime$Api$Response$.MODULE$.apply(
                                      new Runtime$Api$ExecutionFailed(
                                          contextId,
                                          new Runtime$Api$ExecutionResult$Failure(
                                              e.getMessage(), scala.Option.empty()))));
                          throw e;
                        }
                        return null;
                      });
              return null;
            });
    return !hasLateHooks[0];
  }

  private void handleOutcome(Option<?> outcome, RuntimeContext ctx) {
    if (outcome.isDefined()) {
      var result = outcome.get();
      if (result instanceof Runtime$Api$ExecutionResult$Diagnostic diagnostic) {
        if (diagnostic.isError()) {
          ctx.endpoint()
              .sendToClient(
                  Runtime$Api$Response$.MODULE$.apply(
                      new Runtime$Api$ExecutionFailed(contextId, diagnostic)));
        } else {
          ctx.endpoint()
              .sendToClient(
                  Runtime$Api$Response$.MODULE$.apply(
                      new Runtime$Api$ExecutionUpdate(
                          contextId, ScalaConversions.seq(List.of(diagnostic)))));
          ctx.endpoint()
              .sendToClient(
                  Runtime$Api$Response$.MODULE$.apply(
                      new Runtime$Api$ExecutionComplete(contextId)));
        }
      } else if (result instanceof Runtime$Api$ExecutionResult$Failure failure) {
        ctx.endpoint()
            .sendToClient(
                Runtime$Api$Response$.MODULE$.apply(
                    new Runtime$Api$ExecutionFailed(contextId, failure)));
      }
    } else {
      ctx.endpoint()
          .sendToClient(
              Runtime$Api$Response$.MODULE$.apply(new Runtime$Api$ExecutionComplete(contextId)));
    }
  }

  @Override
  public String toString() {
    return "ExecuteJob(contextId="
        + contextId
        + ", jobId="
        + jobId
        + ", triggeredByVisualization="
        + visualizationTriggered
        + ")";
  }

  /**
   * Create execute job from the executable.
   *
   * @param executable the executable to run
   * @param triggerContext human-readable explanation for execution job
   * @param visualizationTriggered the UUID of an expression that triggered this execution, empty
   *     otherwise
   * @return the new execute job
   */
  public static ExecuteJob apply(
      Executable executable, String triggerContext, Option<UUID> visualizationTriggered) {
    return new ExecuteJob(
        executable.contextId(),
        executable.stack().toList(),
        triggerContext,
        visualizationTriggered.toList());
  }

  /**
   * Create execute job from the executable.
   *
   * @param executable the executable to run
   * @param triggerContext human-readable explanation for execution job
   * @return the new execute job
   */
  public static ExecuteJob apply(Executable executable, String triggerContext) {
    return apply(executable, triggerContext, scala.Option.empty());
  }

  /**
   * Create execute job from the context and stack.
   *
   * @param contextId the contextId to execute
   * @param stack the stack to execute
   * @param triggerContext human-readable explanation for execution job
   * @return new execute job
   */
  public static ExecuteJob apply(
      UUID contextId,
      scala.collection.immutable.List<InstrumentFrame> stack,
      String triggerContext) {
    return new ExecuteJob(contextId, stack, triggerContext, ScalaConversions.nil());
  }
}
