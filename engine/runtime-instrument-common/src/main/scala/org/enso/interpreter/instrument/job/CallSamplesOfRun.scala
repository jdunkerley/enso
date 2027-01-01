package org.enso.interpreter.instrument.job

import com.oracle.truffle.api.exception.AbstractTruffleException
import org.enso.compiler.core.IR
import org.enso.compiler.core.ir.{Expression, Name, Function => IrFunction}
import org.enso.interpreter.instrument.{
  BodyMapping,
  CacheInvalidation,
  CallSampleSnapshot,
  InstrumentFrame,
  RuntimeCache,
  SampleBasis,
  StoredSample,
  UpdatesSynchronizationState
}
import org.enso.interpreter.instrument.command.RecomputeContextCmd
import org.enso.interpreter.instrument.execution.{ErrorResolver, RuntimeContext}
import org.enso.interpreter.instrument.profiling.ExecutionTime
import org.enso.interpreter.runtime.Module
import org.enso.interpreter.runtime.error.DataflowError
import org.enso.interpreter.runtime.state.ExecutionEnvironment
import org.enso.interpreter.service.CallSampleRun
import org.enso.interpreter.service.ExecutionService.ExpressionValue
import org.enso.polyglot.debugger.IdExecutionService
import org.enso.polyglot.debugger.IdExecutionService.SamplingSession
import org.enso.polyglot.runtime.Runtime.Api

import java.util.UUID
import java.util.function.{Supplier, UnaryOperator}
import scala.collection.concurrent.TrieMap
import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters.RichOptional
import scala.util.Try

/* Note [A Run Answers The Selections It Started With]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * The selected calls are a parameter of the context (SetCallSamplesCmd).
 * A run reads them once, when it starts, and answers exactly those: every
 * run that reaches its end sends one CallSamplesUpdate with one entry per
 * selection and the revision it read, before its ExecutionComplete (or
 * ExecutionFailed). A run that fails before it reaches the shown function
 * (a failure in a lower frame, or an empty stack) answers every selection
 * as `notEvaluated`. A run interrupted by `executionContext/interrupt`
 * still ends with ExecutionComplete, as on develop, but sends no call
 * samples, and an aborted run sends nothing; the selection waits for the
 * next run. When sets overlap (a set arrives while a run of the one before
 * goes on), each run answers its own; the last set received is the one in
 * force, and the runs that start with it echo its revision.
 *
 * The context keeps one stored sample per selection (StoredSample); Note
 * [A Stored Sample Is Replayed Whole Or Not At All] says when a run sends
 * it again and when it makes the hosts run again.
 */

/* Note [A Run Owns One Snapshot]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * Everything a run knows of its context's call samples comes from one
 * snapshot, taken in one step when it starts (CallSampleSnapshot): the
 * selections and their revision, its own number (Note [A Superseded Run
 * Writes No Cache] in CallSampleGuard), the stack it shows and the stored
 * samples. From those the run decides which stored entries it replays, and
 * it keeps those very entries: it sends them, never a re-read of the store,
 * so a set changed under it cannot turn its answer into an empty list. Its
 * counts are copied before it releases its session. What it may store and
 * publish is decided at its end, again in one step with the context
 * (ExecutionContextManager.storeSamplesFor): an entry is stored only if the
 * context still shows the same function and still selects the same call of
 * that lambda with the same selection generation (a step away and back gives
 * a new one, an identical set keeps it), and only a stored entry (or a
 * replayed one the context still holds) is published to the visualizations
 * of the body. An entry also records the selected lambdas it was counted
 * within, with their calls; a replay needs the same (removing or changing an
 * outer selection changes what an inner one counts). A replayed entry is
 * stamped with the body mapping of the IR the replay decision was made on. A run whose set was
 * replaced still sends its whole answer, with its own revision. Likewise its
 * new sampling session is kept for the context only if the context's set is
 * still the run's; otherwise the run closes it once it has stopped it.
 */

/* Note [A Stored Sample Is Replayed Whole Or Not At All]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * A lambda's calls are counted across every place that calls it. A run
 * that takes some of those hosts from the cache and evaluates others would
 * count only part of the calls (and number them anew), and a run that
 * evaluates none says nothing about the lambda. So before the run starts,
 * for each selection, the stored sample is sent again, unchanged, with its
 * snapshot number, only if it answers the selection and every statement of
 * the function that holds the lambda or calls it (directly, or through a
 * name bound to it: `g = f` makes `g` one too, but `r = xs.map f` does not
 * make `r` one) is a binding whose value the frame's cache still holds, and
 * this run invalidates none of its hosts and no selected lambda it is
 * written in (stepping an outer lambda runs the shared host again, so an
 * inner selection is counted again within the new outer call). A statement that is not a binding (the
 * return line, `IO.println (xs.map f)`) is never cached, so it always runs,
 * and a lambda it calls is never replayed. Otherwise every host is
 * invalidated, so the run counts every call again; its stored entry is
 * dropped in the same step, so a run that ends without storing a new one
 * (interrupted, aborted, failed) leaves nothing to replay, and the next run
 * counts afresh. The cache keeps its
 * values behind soft references, so a run that decides to replay holds the
 * cached values of that selection's binding hosts until it ends
 * (PinnedHosts): the decision stays true through the run's own cache reads. A `notFound` the run
 * looked for answers its selection while the id still names the same lambda
 * (or none), so a function entered from the lambda's function does not run
 * the caller's hosts again on every run; an edit that rebuilds the module IR
 * gives the lambda a new IR id, so the caller's host runs once more after
 * it. A run that started earlier cannot undo the invalidation (Note [A
 * Superseded Run Writes No Cache] in CallSampleGuard).
 */

/* Note [Selections Are Resolved When The Run Enters The Function]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * The lambdas are looked up in the modules' IR when the run enters the
 * function (CallSampleRun.enter), not when it starts: the run that a push
 * starts does not wait for the modules to be compiled (PushContextCmd
 * does not wait for its EnsureCompiledJob), so a module can have no IR
 * when the run starts. By the time the run enters the function, the
 * function's module is compiled.
 */

/* Note [Sampling Never Fails The Run]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * Call sampling is an observation; a failure in it must not fail the user's
 * run. If preparing a run's selections fails (the IR walk, the invalidation),
 * the run goes on unsampled: every selected host is invalidated as far as
 * possible and every selection is answered `notEvaluated`, unresolved, so the
 * next run counts again. If setting up the sampling bindings fails, the
 * session started for the run is stopped (and closed if the context did not
 * take it), the counters lose their owner, and the run goes on with the
 * regular binding only, answering `notEvaluated`; the resolution of the
 * selections at the function's entry is covered the same way, and a session
 * whose second binding cannot be attached disposes its first. The
 * protection a run took is released when it ends, however it ends.
 * CallSampleFaults injects failures for the tests, and only when the JVM was
 * started with enso.callSamples.enableFaults.
 */

/* Note [Sampled Ranges Are In The Runtime's Coordinates]
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * An IR location is an offset into the text the module was compiled
 * from. A simple edit (a literal changed, say) patches the compiled code
 * in place and keeps the IR, so after `rate = 2` becomes `rate = 200`
 * the IR still has the old offsets of everything after it, while the
 * runtime's source sections, which the instrument compares, are shifted
 * (Module.createSection applies the patch). The sampled ranges are
 * therefore made with Module.createSection too.
 */

/** The call samples of one run of a context (function frames).
  *
  * @param contextId the context
  * @param snapshot what the run took of the context when it started
  * @param environment the execution environment the run asks for, if any
  */
final private[job] class CallSamplesOfRun(
  contextId: Api.ContextId,
  snapshot: CallSampleSnapshot,
  environment: Option[ExecutionEnvironment]
)(implicit ctx: RuntimeContext) {
  import CallSamplesOfRun._

  private val params = snapshot.params

  /** What the resolution at the function's entry found for each lambda. */
  private val found = TrieMap[UUID, ResolvedLambda]()

  /** The stored samples this run sends again, as it took them (Note [A
    * Stored Sample Is Replayed Whole Or Not At All]).
    */
  @volatile private var replay = Map[UUID, StoredSample]()

  private var sent = false

  /** The guarded cache of each frame, made when the run starts to use it. */
  private val guarded =
    new java.util.IdentityHashMap[RuntimeCache.Mutable, RuntimeCache.Mutable]()

  /** Wraps the run's cache (Note [A Superseded Run Writes No Cache] and Note
    * [A Run Writes Nothing That Changed Since It Started] in CallSampleGuard).
    */
  val guardCache: UnaryOperator[RuntimeCache.Mutable] =
    cache =>
      guarded.synchronized {
        guarded.computeIfAbsent(
          cache,
          snapshot.guard.guard(_, snapshot.run)
        )
      }

  /** The calls of the run's selections of some lambdas. */
  private def ancestorCallsOf(ancestors: Set[UUID]): Map[UUID, Int] =
    ancestors.flatMap(a => params.selections.get(a).map(a -> _)).toMap

  /** What this run's samples rest on, as it was when the run had made its
    * invalidations, but for the hosts of each lambda (Note [A Stored Sample
    * Outlives A Host's Value]); null before that.
    */
  @volatile private var basisAtStart: SampleBasis = null

  private val configsAtStart = ctx.state.expressionExecutionState.appliedConfigs

  /** The body mapping of the IR each replay was decided on, and the lambda's
    * binding hosts in it.
    */
  private val decidedOn = TrieMap[UUID, (BodyMapping, Set[UUID])]()

  /** Ends the run's protection of the hosts it invalidated. */
  def release(): Unit = {
    snapshot.guard.release(snapshot.run)
    pinned.values.foreach(_.release())
    pinned.clear()
  }

  /** The values of the hosts of the selections this run replays, held until
    * it ends (PinnedHosts).
    */
  private val pinned =
    TrieMap[UUID, org.enso.interpreter.service.PinnedHosts]()

  /** Holds the cached values of a selection's binding hosts.
    *
    * @return whether all of them are still cached
    */
  private def pin(
    lambda: UUID,
    stack: List[InstrumentFrame],
    hosts: Set[UUID]
  ): Boolean = {
    val held = org.enso.interpreter.service.PinnedHosts.of(
      hosts.asJava,
      (id: UUID) =>
        stack.headOption
          .map(_.cache.runQuery(null, cache => cache.get(id)))
          .orNull
    )
    if (held.allPresent()) {
      pinned.put(lambda, held)
      true
    } else {
      held.release()
      false
    }
  }

  /** Decides, before the run, which stored samples it sends again, and
    * invalidates every host of the other selections.
    */
  def prepare(stack: List[InstrumentFrame]): Unit =
    if (params.selections.nonEmpty) {
      org.enso.interpreter.service.CallSampleFaults.fireIfSet(
        org.enso.interpreter.service.CallSampleFaults.PREPARATION
      )
      val decided = params.selections.toSeq.map { case (lambda, call) =>
        val now = lambdaNow(lambda)
        val hosts =
          now
            .map { case (ir, lambdaIr) => hostsOf(ir, lambdaIr) }
            .getOrElse(Set()) ++ dependentsOf(lambda)
        val ancestors = now
          .map { case (ir, lambdaIr) =>
            selectedAncestorsOf(ir, lambdaIr, params.selections.keySet)
          }
          .getOrElse(Set())
        // read once: the replay is checked against it and stamped with it
        val present = now.flatMap { case (_, lambdaIr) =>
          ctx.executionService.getContext
            .findModuleByExpressionId(lambda)
            .toScala
            .map(module => bodyMappingOf(module, lambdaIr))
        }
        val replayed = snapshot.stored.get(lambda).filter { sample =>
          sample.answers(call) && (sample.sample.status match {
            case Api.CallSampleStatus.NotFound() =>
              // the same lambda (or none) as when the run looked for it
              sample.seenLambda == now.map(_._2.getId)
            case _ =>
              // counted in the same scope: the same selected ancestors, with
              // the same calls
              sample.ancestorCalls == ancestorCallsOf(ancestors) &&
              now.exists { case (ir, lambdaIr) =>
                // the same lambda text, its ids at the same places in it
                (sample.bodyMapping == null || present.contains(
                  sample.bodyMapping
                )) &&
                callersCached(stack, ir, lambdaIr, hosts) &&
                pin(lambda, stack, bindingHostsOf(ir, hosts))
              }
          })
        }
        if (replayed.isDefined) {
          // what authorised the replay: the very reading it was checked on
          for { mapping <- present; (ir, _) <- now } decidedOn.put(
            lambda,
            (mapping, bindingHostsOf(ir, hosts))
          )
        }
        (lambda, replayed, hosts, ancestors)
      }
      def commandsOf(lambda: UUID, hosts: Set[UUID]): Seq[CacheInvalidation] =
        RecomputeContextCmd.invalidateDependent(lambda) :+
        CacheInvalidation(
          CacheInvalidation.StackSelector.All,
          CacheInvalidation.Command.InvalidateKeys(
            hosts,
            "the call sample of a selected lambda is counted again"
          )
        )
      def keysOf(commands: Seq[CacheInvalidation]): Set[UUID] =
        commands
          .map(_.command)
          .collect { case CacheInvalidation.Command.InvalidateKeys(ids, _) =>
            ids
          }
          .flatten
          .toSet
      // a selection replays only if this run invalidates none of its hosts
      // and no selected lambda it is written in (Note [A Stored Sample Is
      // Replayed Whole Or Not At All])
      var invalidated = decided.collect { case (lambda, None, hosts, _) =>
        lambda -> commandsOf(lambda, hosts)
      }.toMap
      var keys    = keysOf(invalidated.values.flatten.toSeq)
      var growing = true
      while (growing) {
        val more = decided.collect {
          case (lambda, Some(_), hosts, ancestors)
              if !invalidated.contains(lambda) &&
              (hosts.exists(keys.contains) ||
              ancestors.exists(invalidated.contains)) =>
            lambda -> commandsOf(lambda, hosts)
        }
        growing = more.nonEmpty
        invalidated ++= more
        keys ++= keysOf(more.flatMap(_._2))
      }
      replay = decided.collect {
        case (lambda, Some(sample), _, _) if !invalidated.contains(lambda) =>
          lambda -> sample
      }.toMap
      // only the hosts of what is replayed stay held
      pinned.keySet.toSet
        .diff(replay.keySet)
        .foreach(lambda => pinned.remove(lambda).foreach(_.release()))
      if (invalidated.nonEmpty) {
        val commands = invalidated.values.flatten.toSeq
        // Note [A Superseded Run Writes No Cache] in CallSampleGuard; the
        // entries of what is counted afresh go in the same step, so a run
        // that ends without storing new ones leaves none to replay
        snapshot.guard.protect(
          snapshot.run,
          keys.asJava,
          () => {
            ctx.contextManager.dropStoredSamples(contextId, invalidated.keySet)
            CacheInvalidation.runAll(stack, commands)
          }
        )
        RecomputeContextCmd.sendPendingUpdates(stack, contextId, commands)
      }
      basisAtStart = stack.headOption
        .map(frame =>
          SampleBasis(
            frame.cache,
            frame.cache.runQuery[Long](null, _.invalidations()),
            Some(environment.getOrElse(globalEnvironment).getName),
            Set()
          )
        )
        .orNull
      // the decision proves each replayed entry current for the IR it was
      // made on, and its hosts cached
      replay.foreach { case (lambda, sample) =>
        decidedOn.get(lambda).foreach { case (mapping, hosts) =>
          ctx.contextManager.restampReplayed(
            contextId,
            lambda,
            sample,
            mapping,
            Option(basisAtStart).map(_.copy(hosts = hosts)).orNull
          )
        }
      }
    }

  /** The preparation failed: the run goes on unsampled and answers every
    * selection `notEvaluated`, after every selected host is invalidated as
    * far as that is possible, so the next run counts them again (Note
    * [Sampling Never Fails The Run]).
    */
  def fallBack(stack: List[InstrumentFrame]): Unit = {
    unsampled = true
    replay    = Map()
    // nothing is counted: no stored entry may be replayed by a later run
    // (Note [A Stored Sample Is Replayed Whole Or Not At All])
    ctx.contextManager.dropStoredSamples(contextId, params.selections.keySet)
    params.selections.keys.foreach { lambda =>
      Try {
        val hosts = lambdaNow(lambda)
          .map { case (ir, lambdaIr) => hostsOf(ir, lambdaIr) }
          .getOrElse(Set())
        val commands = RecomputeContextCmd.invalidateDependent(lambda) :+
          CacheInvalidation(
            CacheInvalidation.StackSelector.All,
            CacheInvalidation.Command.InvalidateKeys(
              hosts,
              "the call samples of the run could not be prepared"
            )
          )
        CacheInvalidation.runAll(stack, commands)
      }
    }
  }

  @volatile private var unsampled = false

  /** Whether an expression is in the body of a lambda the run samples, or of
    * a selected lambda when the run goes on unsampled (its visualizations
    * then wait for the next sample, Note [Sampling Never Fails The Run]).
    */
  def isBodyId(expressionId: UUID): Boolean =
    found.values.exists(_.bodyIds.contains(expressionId)) ||
    unsampled && params.selections.keys.exists(lambda =>
      cachedBodyIds(contextId, lambda).contains(expressionId)
    )

  /** The regular binding reported an expression: unless it is inside a
    * selected lambda (nested lambdas included), the continuations of the
    * sampled calls have ended (Note [The Continuation Of A Sampled Call] in
    * IdExecutionInstrument).
    */
  def onRegularEvent(run: CallSampleRun, expressionId: UUID): Unit =
    if (!found.values.exists(_.subtreeIds.contains(expressionId))) {
      run.onRegularEvent()
    }

  /** Starts observing the selected lambdas in the shown function.
    *
    * @return the run's observer, or `null` if nothing is selected
    */
  def start(): CallSampleRun =
    if (params.selections.isEmpty || unsampled) null
    else {
      // Note [Selections Are Resolved When The Run Enters The Function]
      val resolve: Supplier[java.util.List[CallSampleRun.Resolved]] = () =>
        resolveSelections().asJava
      started = new CallSampleRun(
        params.selections.view.mapValues(Integer.valueOf).toMap.asJava,
        resolve,
        (value: ExpressionValue, trace: AnyRef) =>
          ProgramExecutionSupport
            .toExpressionUpdate(
              value,
              Option(trace).map(_.asInstanceOf[Seq[UUID]])
            )
            .orNull,
        (value: ExpressionValue) => minimalUpdate(value),
        (value: AnyRef) => capturePanicTrace(value).orNull,
        new CallSampleRun.SessionSlot {
          override def get(): SamplingSession =
            ctx.contextManager.getCallSampleSession(contextId).orNull
          override def set(session: SamplingSession): Boolean =
            ctx.contextManager
              .keepCallSampleSession(contextId, snapshot, Option(session))
        }
      )
      started
    }

  /** The observer of the run, once the run has come to the shown function. */
  private var started: CallSampleRun = _

  private def resolveSelections(): Seq[CallSampleRun.Resolved] = {
    val selected = params.selections.keySet
    found.clear()
    selected.toSeq.flatMap { lambdaId =>
      ctx.executionService.getContext
        .findModuleByExpressionId(lambdaId)
        .toScala
        .flatMap { module =>
          val ir = module.getIr
          Option(ir).flatMap(findLambda(_, lambdaId)).flatMap { lambda =>
            rangeOf(module, lambda).map { range =>
              found.put(
                lambdaId,
                ResolvedLambda(
                  bodyMappingOf(module, lambda),
                  selectedAncestorsOf(ir, lambda, selected),
                  bindingHostsOf(
                    ir,
                    hostsOf(ir, lambda) ++ dependentsOf(lambdaId)
                  ),
                  bodyIdsOf(lambda),
                  lambda.preorder().flatMap(_.getExternalId.toList).toSet
                )
              )
              new CallSampleRun.Resolved(
                lambdaId,
                module,
                range.start,
                range.length,
                unsampledLambdas(module, lambda, selected)
              )
            }
          }
        }
    }
  }

  /** Sends the run's call samples, stores them and evaluates the
    * visualizations of the sampled values (Note [A Run Owns One Snapshot]).
    */
  def finish(
    run: CallSampleRun,
    cache: RuntimeCache,
    syncState: UpdatesSynchronizationState
  ): Unit = {
    sent = true
    val observed =
      run.observed().asScala.map(o => o.id() -> o).toMap
    val fresh = freshSamples(run, observed)
    run.release()
    val stored =
      ctx.contextManager.storeSamplesFor(contextId, snapshot, fresh, replay)
    send(fresh)
    publish(fresh, stored, cache, syncState)
  }

  /** Answers the selections of a run that was stopped. A selection whose hosts
    * have their values is answered as ever, as the next run need not evaluate
    * them, and so is one that the run sends again. Of any other the client gets
    * what the call had come to, and nothing is stored: the next run counts it
    * again, and its body visualizations wait for that.
    */
  def finishStopped(
    cache: RuntimeCache,
    syncState: UpdatesSynchronizationState
  ): Unit =
    if (!sent && params.selections.nonEmpty) {
      sent = true
      val run = started
      if (run != null) ctx.executionService.describeStopped(run).await()
      val observed: Map[UUID, CallSampleRun.Observed] =
        if (run == null) Map()
        else run.observed().asScala.map(o => o.id() -> o).toMap
      val reports = ctx.contextManager.getExpressionReports(contextId)
      def isComplete(lambda: UUID): Boolean =
        found
          .get(lambda)
          .exists(resolved =>
            resolved.hosts.nonEmpty &&
            resolved.hosts.forall(id => reports.exists(_.isFinished(id)))
          )
      val complete =
        if (run == null || !run.entered()) Map[UUID, StoredSample]()
        else
          freshSamples(run, observed).filter { case (lambda, _) =>
            isComplete(lambda)
          }
      val incomplete = (params.selections -- complete.keys -- replay.keys)
        .map { case (lambda, call) =>
          lambda -> stoppedSample(lambda, call, observed.get(lambda))
        }
      if (run != null) run.release()
      val stored = ctx.contextManager
        .storeSamplesFor(contextId, snapshot, complete, replay)
      send(complete ++ incomplete)
      publish(complete, stored, cache, syncState)
    }

  /** What a selected call had come to when the run was stopped. */
  private def stoppedSample(
    lambda: UUID,
    call: Int,
    observed: Option[CallSampleRun.Observed]
  ): StoredSample = {
    val bodyIds = found
      .get(lambda)
      .map(_.bodyIds)
      .getOrElse(unreachedBodyIds(lambda))
    val values = observed
      .filter(_.totalCalls() >= call)
      .map(
        _.updates().asScala.toVector.map(_.asInstanceOf[Api.ExpressionUpdate])
      )
      .getOrElse(Vector())
    val sample = entry(
      lambda,
      call,
      Api.CallSampleStatus.Stopped(),
      observed.map(_.totalCalls()).getOrElse(0),
      observed.map(_.failedCalls()).getOrElse(0),
      observed.map(_.firstFailedCall()).getOrElse(0)
    ).copy(
      values = values,
      unavailable = (bodyIds -- values.map(_.expressionId)).toVector
        .map(Api.UnavailableValue(_, Api.UnavailableReason.Stopped()))
    )
    StoredSample(sample, resolved = false, Map(), bodyIds)
  }

  /** Answers the selections of a run that did not reach the shown function:
    * nothing was evaluated, and nothing looked for.
    */
  def finishUnreached(): Unit =
    if (!sent && params.selections.nonEmpty) {
      sent = true
      val fresh = params.selections.map { case (lambda, call) =>
        lambda -> StoredSample(
          entry(lambda, call, notEvaluated, 0, 0, 0),
          resolved = false,
          Map(),
          unreachedBodyIds(lambda)
        )
      }
      val stored =
        ctx.contextManager.storeSamplesFor(contextId, snapshot, fresh, Map())
      send(fresh)
      stored.foreach(lambda => failNoValues(lambda, fresh(lambda)))
    }

  private val notEvaluated = Api.CallSampleStatus.NotEvaluated()

  /** The body ids of a lambda the run did not reach: from its module's IR,
    * and those of its last stored sample (the IR can be unreadable when the
    * run failed), so that its body visualizations are told there is no value.
    */
  private def unreachedBodyIds(lambda: UUID): Set[UUID] =
    cachedBodyIds(contextId, lambda) ++
    snapshot.stored.get(lambda).map(_.bodyIds).getOrElse(Set())

  private def entry(
    lambda: UUID,
    call: Int,
    status: Api.CallSampleStatus,
    total: Int,
    failed: Int,
    firstFailed: Int
  ): Api.CallSample =
    Api.CallSample(
      lambda,
      call,
      status,
      ctx.contextManager.nextCallSampleSnapshot(contextId),
      total,
      failed,
      Option.when(firstFailed > 0)(firstFailed),
      Vector(),
      Vector()
    )

  /** The new stored samples of the run; a selection whose stored sample is
    * sent again has none.
    */
  private def freshSamples(
    run: CallSampleRun,
    observed: Map[UUID, CallSampleRun.Observed]
  ): Map[UUID, StoredSample] = {
    // an expression with an environment of its own (a node the user runs in
    // Live) was evaluated: no environment describes the run
    val mixed =
      ctx.state.expressionExecutionState.appliedConfigs != configsAtStart
    foundSamples(run, observed).map { case (lambda, sample) =>
      val basis = for {
        start    <- Option(basisAtStart)
        resolved <- found.get(lambda)
      } yield start.copy(
        environment = if (mixed) None else start.environment,
        hosts       = resolved.hosts
      )
      lambda -> sample.copy(basis = basis.orNull)
    }
  }

  private def foundSamples(
    run: CallSampleRun,
    observed: Map[UUID, CallSampleRun.Observed]
  ): Map[UUID, StoredSample] =
    params.selections.flatMap { case (lambda, call) =>
      val replayed = replay.contains(lambda)
      observed.get(lambda) match {
        case None if run.entered() && replayed =>
          None
        case None if run.entered() =>
          // the shown function has no such lambda; the run looked for it
          Some(
            lambda -> StoredSample(
              entry(lambda, call, Api.CallSampleStatus.NotFound(), 0, 0, 0),
              resolved = true,
              Map(),
              Set(),
              lambdaNow(lambda).map(_._2.getId)
            )
          )
        case None =>
          Some(
            lambda -> StoredSample(
              entry(lambda, call, notEvaluated, 0, 0, 0),
              resolved = false,
              Map(),
              unreachedBodyIds(lambda)
            )
          )
        case Some(o) =>
          val bodyIds = found.get(lambda).map(_.bodyIds).getOrElse(Set())
          def counted(status: Api.CallSampleStatus) =
            entry(
              lambda,
              call,
              status,
              o.totalCalls(),
              o.failedCalls(),
              o.firstFailedCall()
            )
          if (o.totalCalls() >= call) {
            val values = o
              .updates()
              .asScala
              .toVector
              .map(_.asInstanceOf[Api.ExpressionUpdate])
            val tailCalls = o.tailCalls().asScala
            val recorded  = o.rawValues().keySet().asScala
            val unavailable = bodyIds.toVector
              .filterNot(recorded.contains)
              .map { id =>
                Api.UnavailableValue(
                  id,
                  if (tailCalls.contains(id))
                    Api.UnavailableReason.TailCall()
                  else Api.UnavailableReason.NotExecuted()
                )
              }
            Some(
              lambda -> StoredSample(
                counted(Api.CallSampleStatus.Sampled())
                  .copy(values = values, unavailable = unavailable),
                resolved = true,
                o.rawValues().asScala.toMap,
                bodyIds,
                bodyMapping = found.get(lambda).map(_.bodyMapping).orNull,
                ancestorCalls = ancestorCallsOf(
                  found.get(lambda).map(_.ancestors).getOrElse(Set())
                )
              )
            )
          } else if (o.totalCalls() == 0 && replayed) {
            // Note [A Stored Sample Is Replayed Whole Or Not At All]
            None
          } else {
            val status =
              if (o.totalCalls() > 0 || o.created())
                Api.CallSampleStatus.NotReached()
              else notEvaluated
            Some(
              lambda -> StoredSample(
                counted(status),
                resolved = true,
                Map(),
                bodyIds,
                bodyMapping = found.get(lambda).map(_.bodyMapping).orNull,
                ancestorCalls = ancestorCallsOf(
                  found.get(lambda).map(_.ancestors).getOrElse(Set())
                )
              )
            )
          }
      }
    }

  /** Sends one entry per selection the run started with: its fresh sample
    * or the stored one it took for replay.
    */
  private def send(fresh: Map[UUID, StoredSample]): Unit = {
    val samples = params.selections.toVector.flatMap { case (lambda, _) =>
      fresh.get(lambda).orElse(replay.get(lambda)).map(_.sample)
    }
    ctx.endpoint.sendToClient(
      Api.Response(
        Api.CallSamplesUpdate(contextId, params.revision, samples)
      )
    )
  }

  /** Evaluates the visualizations of the sampled body expressions of the
    * entries the context stores: all of a fresh sample's, and the ones not
    * yet sent of a sample sent again. A visualization of a body expression
    * without a value in a fresh sample is told so.
    */
  private def publish(
    fresh: Map[UUID, StoredSample],
    stored: Set[UUID],
    cache: RuntimeCache,
    syncState: UpdatesSynchronizationState
  ): Unit =
    stored.foreach { lambda =>
      fresh.get(lambda).orElse(replay.get(lambda)).foreach { sample =>
        // Note [A Body Visualization Shows The Stored Entry]
        // fresh or replayed: every registration without an outcome for this
        // entry gets one
        sample.values.foreach { case (expressionId, value) =>
          publishValue(
            contextId,
            lambda,
            sample,
            expressionId,
            value,
            cache,
            syncState
          )
        }
        failNoValues(lambda, sample)
      }
    }

  /** Tells every visualization of a body expression that has no value in a
    * stored entry, evaluated or not, why: one outcome per entry.
    */
  private def failNoValues(lambda: UUID, sample: StoredSample): Unit = {
    val unevaluated =
      ctx.contextManager.getVisualizationHolder(contextId).getAllUnevaluated
    (sample.bodyIds -- sample.values.keySet).foreach { expressionId =>
      val registrations: Seq[(UUID, AnyRef)] =
        ctx.contextManager
          .findVisualizationsForExpression(contextId, expressionId)
          .map(v => (v.id, v: AnyRef)) ++
        unevaluated
          .filter(_.expressionId == expressionId)
          .map(u => (u.id, u: AnyRef))
      registrations.foreach { case (visualizationId, registration) =>
        failNoValue(
          contextId,
          visualizationId,
          expressionId,
          noValueMessage(sample, expressionId),
          guardedDelivery(contextId, lambda, sample)(
            visualizationId,
            expressionId,
            registration
          )
        )
      }
    }
  }

  /** The module IR and the lambda an id names now, if any. */
  private def lambdaNow(
    lambdaId: UUID
  ): Option[(IR, IrFunction.Lambda)] =
    ctx.executionService.getContext
      .findModuleByExpressionId(lambdaId)
      .toScala
      .flatMap(module =>
        Option(module.getIr).flatMap(ir =>
          findLambda(ir, lambdaId).map(lambda => (ir, lambda))
        )
      )
}

private[job] object CallSamplesOfRun {

  /** What the resolution of a selected lambda found.
    *
    * @param bodyMapping what the IR it was found in says of the lambda
    * @param ancestors the selected lambdas it is written in
    * @param hosts the bindings that hold it or depend on it
    * @param bodyIds the ids of the lambda's own body expressions
    * @param subtreeIds the ids of every expression inside the lambda, those
    *                   of the lambdas written in it included
    */
  final case class ResolvedLambda(
    bodyMapping: BodyMapping,
    ancestors: Set[UUID],
    hosts: Set[UUID],
    bodyIds: Set[UUID],
    subtreeIds: Set[UUID]
  )

  /** Whether the top frame's cache holds every host and dependent of the
    * lambda that is the expression of a binding, and every statement of the
    * function that can call the lambda is such a binding (Note [A Stored
    * Sample Is Replayed Whole Or Not At All]).
    *
    * @param stack the context's stack
    * @param ir the module's IR
    * @param lambda the lambda
    * @param hosts the ids of the lambda's hosts and dependents
    */
  def callersCached(
    stack: List[InstrumentFrame],
    ir: IR,
    lambda: IrFunction.Lambda,
    hosts: Set[UUID]
  ): Boolean =
    bindingHostsOf(ir, hosts).forall(isCached(stack, _)) &&
    callSitesCached(stack, ir, lambda)

  /** The hosts that are the expressions of bindings: those the cache keeps. */
  private def bindingHostsOf(ir: IR, hosts: Set[UUID]): Set[UUID] = {
    val found = Set.newBuilder[UUID]
    IR.preorder(
      ir,
      (node: IR) =>
        node match {
          case binding: Expression.Binding =>
            found ++= binding.expression.getExternalId.filter(hosts.contains)
          case _ =>
        }
    )
    found.result()
  }

  /** Whether every statement of the function holding the lambda that can
    * call it (it holds the lambda, or names it through a name bound to it) is
    * a binding whose value the top frame's cache holds. A statement that only
    * uses a value computed by a call is not a call site.
    */
  private def callSitesCached(
    stack: List[InstrumentFrame],
    ir: IR,
    lambda: IrFunction.Lambda
  ): Boolean =
    pathTo(ir, lambda)
      .getOrElse(Nil)
      .collectFirst { case block: Expression.Block => block }
      .exists { block =>
        val statements = block.expressions :+ block.returnValue
        // the names bound to the lambda, and to those names (`g = f`), in
        // the function; not a name bound to what a call taking it returns
        var names   = Set[String]()
        var growing = true
        while (growing) {
          val more = statements.collect {
            case binding: Expression.Binding
                if (binding.expression eq lambda) ||
                isNameOf(binding.expression, names) =>
              binding.name.name
          }.toSet
          growing = !more.subsetOf(names)
          names ++= more
        }
        def touches(statement: IR): Boolean =
          contains(statement, lambda) || refersTo(statement, names)
        statements.forall { statement =>
          !touches(statement) || (statement match {
            case binding: Expression.Binding if binding.expression eq lambda =>
              // the definition: it calls nothing
              true
            case binding: Expression.Binding =>
              binding.expression.getExternalId.exists(isCached(stack, _))
            case _ =>
              false
          })
        }
      }

  /** What an IR says of a lambda (BodyMapping): the locations of its ids,
    * read from the IR, and the text at the lambda's location. If the module's
    * text is newer than its IR, that text differs from what a fresh compile
    * reports, so the entry is judged stale (an extra run, never an old value).
    */
  def bodyMappingOf(module: Module, lambda: IrFunction.Lambda): BodyMapping = {
    // the text is read with the IR; if it is newer than the IR, the slice at
    // the IR's location is not the lambda's text, and the entry is judged
    // stale (an extra run, never an old value)
    val text  = Option(module.getLiteralSource).map(_.toString)
    val start = lambda.location.map(_.start).getOrElse(0)
    BodyMapping(
      lambda
        .preorder()
        .flatMap(node =>
          node.getExternalId.toList.flatMap(id =>
            node.location.map(l => id -> ((l.start - start, l.length)))
          )
        )
        .toMap,
      for {
        location <- lambda.location
        source   <- text
        if location.end <= source.length
      } yield source.substring(location.start, location.end)
    )
  }

  /** The selected lambdas a lambda is written in. */
  private def selectedAncestorsOf(
    ir: IR,
    lambda: IrFunction.Lambda,
    selected: collection.Set[UUID]
  ): Set[UUID] =
    pathTo(ir, lambda)
      .getOrElse(Nil)
      .collect { case outer: IrFunction.Lambda => outer.getExternalId }
      .flatten
      .filter(selected.contains)
      .toSet

  private def isNameOf(ir: IR, names: Set[String]): Boolean =
    ir match {
      case name: Name.Literal => names.contains(name.name)
      case _                  => false
    }

  private def contains(ir: IR, node: IR): Boolean =
    ir.preorder().exists(_ eq node)

  private def refersTo(ir: IR, names: Set[String]): Boolean =
    names.nonEmpty && ir.preorder().exists {
      case name: Name.Literal => names.contains(name.name)
      case _                  => false
    }

  /** The execution environment of a run that asks for none. */
  private def globalEnvironment(implicit
    ctx: RuntimeContext
  ): ExecutionEnvironment =
    ctx.executionService.getContext.getGlobalExecutionEnvironment

  private def isCached(stack: List[InstrumentFrame], id: UUID): Boolean =
    stack.headOption.exists { frame =>
      frame.cache.runQuery(null, cache => cache.get(id) != null)
    }

  /** The trace of a panic, read from the stack when it is recorded; it runs
    * no guest code (Note [A Sampled Value Is Described After The Program] in
    * CallSampleRun).
    */
  def capturePanicTrace(
    value: AnyRef
  )(implicit ctx: RuntimeContext): Option[Seq[UUID]] =
    value match {
      case _: DataflowError => None
      case panic: AbstractTruffleException =>
        Try(
          ErrorResolver
            .getStackTrace(panic)(ctx.executionService)
            .flatMap(_.expressionId)
            .toSeq
        ).toOption
      case _ => None
    }

  /** The update of a sampled value whose description failed: its type, if
    * known, and a plain value payload.
    */
  def minimalUpdate(value: ExpressionValue): Api.ExpressionUpdate =
    Api.ExpressionUpdate(
      value.getExpressionId,
      Option(value.getType).map(ProgramExecutionSupport.toExpressionType),
      None,
      value.getProfilingInfo.map { case e: ExecutionTime =>
        Api.ProfilingInfo.ExecutionTime(e.getNanoTimeElapsed)
      }.toVector,
      false,
      false,
      Api.ExpressionUpdate.Payload.Value()
    )

  /** Evaluates the visualizations of a sampled body expression.
    *
    * @param all whether to evaluate all of them, or only those not sent yet
    */
  def publishValue(
    contextId: Api.ContextId,
    lambdaId: UUID,
    sample: StoredSample,
    expressionId: UUID,
    value: AnyRef,
    cache: RuntimeCache,
    syncState: UpdatesSynchronizationState
  )(implicit ctx: RuntimeContext): Unit = {
    def deliverFor(visualizationId: UUID, registration: AnyRef) =
      guardedDelivery(contextId, lambdaId, sample)(
        visualizationId,
        expressionId,
        registration
      )
    ctx.contextManager
      .findVisualizationsForExpression(contextId, expressionId)
      .foreach { visualization =>
        // not evaluated again once it had its outcome for this entry
        if (
          !ctx.contextManager
            .isDelivered(contextId, visualization.id, visualization, sample)
        ) {
          ProgramExecutionSupport.executeAndSendVisualizationUpdate(
            contextId,
            cache,
            syncState,
            visualization,
            expressionId,
            value,
            deliverFor(visualization.id, visualization)
          )
        }
      }
    ctx.contextManager
      .getVisualizationHolder(contextId)
      .getAllUnevaluated
      .filter(_.expressionId == expressionId)
      .foreach { unevaluated =>
        ProgramExecutionSupport.processUnevaluatedVisualization(
          contextId,
          cache,
          syncState,
          unevaluated,
          value,
          registration => deliverFor(unevaluated.id, registration)
        )
      }
  }

  /** The delivery of an outcome for a stored entry to one visualization: it
    * happens only while the context stores that very entry for the lambda,
    * and at most once per visualization and entry (Note [A Body Visualization
    * Shows The Stored Entry]).
    */
  def guardedDelivery(
    contextId: Api.ContextId,
    lambdaId: UUID,
    sample: StoredSample
  )(visualizationId: UUID, expressionId: UUID, registration: AnyRef)(implicit
    ctx: RuntimeContext
  ): (=> Unit) => Unit =
    send => {
      val _ = ctx.contextManager.deliverIfStored(
        contextId,
        lambdaId,
        sample,
        visualizationId,
        expressionId,
        registration
      )(send)
    }

  /** Prepares an outcome, then delivers it: the preparation (which can run
    * guest code) never runs inside the delivery's lock.
    */
  def prepareThenDeliver[T](
    prepare: => Option[T],
    deliver: (=> Unit) => Unit
  )(send: T => Unit): Unit = {
    val prepared = prepare
    prepared.foreach(message => deliver(send(message)))
  }

  /** Tells a visualization of a body expression that the sampled call has no
    * value for it. The visualization stays: a later sample with a value is
    * sent to it.
    */
  def failNoValue(
    contextId: Api.ContextId,
    visualizationId: UUID,
    expressionId: UUID,
    message: String,
    deliver: (=> Unit) => Unit
  )(implicit ctx: RuntimeContext): Unit = {
    val response = ctx.endpoint.prepare(
      Api.Response(
        Api.VisualizationEvaluationFailed(
          Api.VisualizationContext(visualizationId, contextId, expressionId),
          message,
          None
        )
      )
    )
    deliver(ctx.endpoint.sendToClient(response))
  }

  /** Why a stored sample has no value for one of its body expressions. */
  def noValueMessage(sample: StoredSample, expressionId: UUID): String =
    sample.sample.status match {
      case Api.CallSampleStatus.Sampled() =>
        sample.sample.unavailable.find(_.expressionId == expressionId) match {
          case Some(
                Api.UnavailableValue(_, Api.UnavailableReason.TailCall())
              ) =>
            "The expression left the sampled call by a tail call: it has no value in that call."
          case _ =>
            "The expression was not evaluated in the sampled call."
        }
      case Api.CallSampleStatus.NotReached() =>
        s"The selected call was not reached: the lambda was called ${sample.sample.totalCalls} times."
      case _ =>
        "The lambda was not called: the expression has no value."
    }

  /* Note [A Body Visualization Is Served From The Stored Sample]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The values of a selected lambda's body live only in the context's stored
   * sample (StoredSample.values), never in the value cache. A visualization
   * attached to (or modified on) a body expression is evaluated from there at
   * once, with no run, also while a run holds the compilation lock for
   * reading; the visualization is evaluated only under the read compilation
   * lock, never while a compilation rewrites the module. The attach waits for
   * that lock rather than deferring: a deferred visualization schedules a run,
   * and the IDE attaches several body visualizations around every step, so
   * each step ran the program twice (#991; Note [A Body Expression Is Not
   * Looked Up In A Half-Compiled Module]). The wait is bounded (the job
   * holds the context's read lock meanwhile, which a teardown of the context
   * waits for); after it the attach defers like any other. When the stored sample answers the selection but has
   * no value for the expression (it is `unavailable`, or the call was not
   * reached or the lambda not called, also by a run that never reached the
   * function), the visualization is registered and told at once, with
   * VisualizationEvaluationFailed, as every visualization of the expression,
   * evaluated or still waiting, is again when a later sample has no value
   * for it. A stored sample is current only while the lambda's own text is
   * unchanged, its ids sit at the same places relative to the lambda's start
   * (BodyMapping), and what else it rests on is as it was (SampleBasis):
   * edits above or below the lambda keep it, an edit of the lambda or an id
   * map that makes an id name another expression does not, and an executed
   * edit of anything the host depends on invalidates the host. A sample that
   * is not current is not served, nor replayed: a run answers the selection again (`Stale`). When there is no stored sample yet, the
   * visualization is only registered: no flyby on the host and no run, since
   * the run that answers the selection evaluates it when it publishes the
   * sample (and a sample sent again evaluates the visualizations it has not
   * served yet). The stored sample of a lambda is dropped when its call
   * changes, so a visualization never shows another call's value. The job
   * looks the stored sample up again after registering the visualization: a
   * run that stored the value in between published it before the
   * visualization was there (seen as a lost value in a test). A one-shot
   * (InFrame) visualization of a body expression fails explicitly: there is
   * no frame of the sampled call to evaluate it in.
   */

  /* Note [A Body Expression Is Not Looked Up In A Half-Compiled Module]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * What a selected lambda's body has for an expression (`sampledBody`) is
   * read from the module's IR, and a compilation, also one of the same text
   * with a new id map, puts the freshly parsed IR in the module before it runs
   * the passes. A look-up in that IR misleads: it has no dependency analysis,
   * so asking for the lambda's dependents fails; and a function of two
   * parameters (`acc-> item-> ...`) is still two lambdas, the outer of which
   * has no body expression of its own. The expression was then taken for one
   * outside every frame, its visualization was deferred as an ordinary one,
   * and that scheduled a run although the stored sample was current (#1014) or
   * the edit's own run was about to evaluate it (#1007, `fold` only). So an
   * attach looks the expression up, and acts on the answer, under the read
   * compilation lock. It gets the lock at once while a run holds it, also when
   * a compilation is queued behind that run; it waits only for a compilation
   * that is under way. An attach in a context without selections looks nothing
   * up and never waits.
   */

  /* Note [A Stored Sample Outlives A Host's Value]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Whether a run may replay a stored sample and whether an attach may be
   * served from it are two questions. A replay needs every host's value in the
   * cache: a host without one runs again and calls the lambda again. An
   * attach only needs the sample to be of the last run, that is, nothing may
   * have invalidated a host since. The cache keeps no value of a host that
   * panicked (one failing call of the lambda is enough), nor of a binding
   * after the panic that the run never reached, so asking for a cached value
   * there made every sample of a failing host stale: each attach that followed
   * a step ran the program again, and found the sample of that run stale
   * again (#998). So the cache counts its invalidations, also of expressions
   * without a value, and a sample remembers the count at its run's start,
   * after the run invalidated what it counts again.
   *
   * A value in the cache was a proof; without one, everything the sample rests
   * on has to be the same, or a run answers again (SampleBasis): an old value
   * shown as current is worse than one run too many. So a sample also
   * remembers whose count that is (a function entered again has another frame,
   * whose cache counts from zero), the lambda's hosts (one with a new id was
   * never invalidated, but nothing is known of it), and the execution
   * environment (a change of the global one also invalidates every value of
   * every context, so that a run cannot replay an old value either). A run in
   * an environment of its own (a Live recompute), or one that evaluated some
   * node in another, leaves samples that the next attach does not take: the run
   * it asks for replays them if the hosts are cached, and they are current from
   * then on.
   */

  /* Note [Every Attach Ends In An Outcome Or A Run]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * An attach of a body expression without a stored sample asks for no run,
   * because one is coming: the selection was just made, or a run has dropped
   * the sample to count it again. (After an interrupted run, or when an outer
   * selection was removed, it waits for the next one, #989.) A sample that is
   * there but does not know the expression means that the code has changed.
   * After an executed edit a run is coming too, so the compilation of the edit
   * drops the samples whose lambda it changed (`dropOutdated`); that run could
   * not have replayed them. So whoever executes an edit asks for its run only
   * when the compilation is done: a run that overtook the compilation would
   * leave nothing to come after the drop. If the sample is still there, only
   * the ids have changed, no run is coming, and the attach asks for one. It
   * also asks for one if it could not look at its own set-up because a
   * compilation held the module for too long: that compilation need not have a
   * run after it.
   */

  /* Note [An Attach Counts On The Run Of A Pending Edit]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The compilation of an edit waits for the run that is going; an attach does
   * not. So an attach that comes right after the edit looks in the code from
   * before it. An expression that the edit adds is unknown there, was taken for
   * one outside every frame, and asked for a run beside the one of the edit
   * (#1049). An attach of any other deferred visualization did the same.
   *
   * While an edit that is to be executed is pending, its run is still to be
   * asked for: that happens at the end of its compilation, and the compilation
   * has yet to take the edit. The visualization is registered by then, so that
   * run evaluates it, and the attach asks for none. An attach that comes before
   * the edit is pending has come before it altogether (Note [An Attach Follows
   * The Edits Before It] in CommandExecutionEngine). One that comes when the
   * compilation has taken the edit does ask for a run. That one waits for the
   * compilation, which asks for the run of the edit before it lets any run
   * start: the two are equal, and one is made. Whatever aborts that
   * compilation (a later edit) or its run (also a step, or a change of the
   * frames) asks for another run. An edit that leaves the program as it is
   * brings none (Note [A Comment Runs Nothing] in EditFileCmd) and does not
   * count.
   */

  /** What a body expression of a selected lambda has for a visualization. */
  sealed trait SampledBody

  /** The stored sample holds the expression's value. */
  final case class StoredValue(
    value: AnyRef,
    lambdaId: UUID,
    sample: StoredSample
  ) extends SampledBody

  /** The stored sample answers the selection and has no value for the
    * expression.
    */
  final case class NoValue(
    message: String,
    lambdaId: UUID,
    sample: StoredSample
  ) extends SampledBody

  /** The expression is in a selected lambda's body, with no sample yet. */
  case object WaitsForSample extends SampledBody

  /** The stored sample is of code that has changed since: a run answers it
    * again.
    */
  case object Stale extends SampledBody

  /** Whether an expression is in the body of a selected lambda of a context
    * (Note [A Body Visualization Is Served From The Stored Sample]).
    *
    * @param contextId the identifier of the execution context
    * @param expressionId the expression
    * @return what the stored sample has for it, or `None` for an expression
    *         outside every selected lambda (always, without selections)
    */
  def sampledBody(
    contextId: Api.ContextId,
    expressionId: UUID
  )(implicit ctx: RuntimeContext): Option[SampledBody] = {
    val params = ctx.contextManager.getCallSampleParams(contextId)
    if (params.selections.isEmpty) None
    else
      // the lookups read the module's IR; one that fails (a module being
      // compiled) never fails the visualization's job: it is handled as an
      // ordinary expression, as without a selection
      try lookUpSampledBody(contextId, expressionId, params)
      catch {
        case e: Exception
            if !e.isInstanceOf[
              org.enso.interpreter.runtime.control.ThreadInterruptedException
            ] =>
          logger.debug("Cannot look the body expression {} up", expressionId, e)
          None
      }
  }

  private lazy val logger =
    org.slf4j.LoggerFactory.getLogger(classOf[CallSamplesOfRun])

  private def lookUpSampledBody(
    contextId: Api.ContextId,
    expressionId: UUID,
    params: org.enso.interpreter.instrument.CallSampleParams
  )(implicit ctx: RuntimeContext): Option[SampledBody] = {
    {
      val samples    = ctx.contextManager.getStoredSamples(contextId)
      val stored     = samples.values
      lazy val stack = ctx.contextManager.getStack(contextId).toList
      stored
        .collectFirst {
          case sample
              if sample.bodyIds.contains(expressionId) ||
              sample.values.contains(expressionId) =>
            if (!isCurrent(stack, sample, params.selections)) Stale
            else if (sample.values.contains(expressionId))
              StoredValue(
                sample.values(expressionId),
                sample.sample.expressionId,
                sample
              )
            else
              NoValue(
                noValueMessage(sample, expressionId),
                sample.sample.expressionId,
                sample
              )
        }
        .orElse {
          // Note [Every Attach Ends In An Outcome Or A Run]
          params.selections.keys
            .find(lambdaId =>
              cachedBodyIds(contextId, lambdaId).contains(expressionId)
            )
            .map(lambdaId =>
              if (samples.contains(lambdaId)) Stale else WaitsForSample
            )
        }
    }
  }

  /* Note [A Body Visualization Shows The Stored Entry]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A visualization result for a body expression always belongs to the
   * stored entry for the current selection, and to the registration the
   * client's latest request made. One mechanism decides it. Every outcome
   * for a body expression (a run's publication, fresh or replayed; an attach
   * or modify served from the store; a "no value" failure) is prepared first,
   * with no lock (serialising it, or describing a failure, which looks up the
   * value's type and so can wait for the guest thread), and is then handed
   * to the endpoint, under the manager's lock, only if all three hold:
   *
   *   - the entry is still the one the context stores for the lambda;
   *   - that (registration, entry) pair has not had its outcome yet;
   *   - the registration that produced it (the Visualization, or the
   *     UnevaluatedVisualization of a deferred request) is the one the
   *     holder currently has for that visualization id, compared by
   *     identity, so a modify is a new registration. This is checked and
   *     the outcome handed over in one critical section of the holder.
   *
   * The holder alone decides which request is current. Every attach, modify
   * and detach carries the number of its request and takes effect only if no
   * later request changed that visualization (Note [Visualization Requests
   * Take Effect In The Order They Arrived]). A request served at once drops
   * the older pending registration of the same visualization. A pending
   * registration, once evaluated, is promoted in one step and only if it is
   * still the latest request (VisualizationHolder.promote); otherwise its
   * evaluation is discarded and nothing is overwritten or removed. A detach
   * removes the registration and its record together, under the manager's
   * lock, so it cannot fall between a check and a hand-over. Locks are taken
   * in the order manager, holder, synchronization state; the holder calls
   * nothing that takes the manager's lock.
   *
   * The pair is recorded after the hand-over returned. The record holds the
   * last pair per visualization id; it goes on detach, whenever its entry
   * goes (a step, a removal, push, pop, destroy, a run that counts the
   * selection afresh) and with the context.
   * Each run that sends an entry, fresh or replayed, publishes it to every
   * registration of its body expressions that has no record for that entry
   * (and does not evaluate the others again).
   *
   *   ordering                         | who races            | outcome
   *   ---------------------------------|----------------------|-------------
   *   attach served now / publication  | attach job, run      | one, whoever
   *                                    |                      | is first
   *   attach deferred / publication    | attach job, run      | one: the run
   *                                    |                      | evaluates the
   *                                    |                      | pending one
   *   modify served now / publication  | modify job, run      | the old one's
   *     of the old registration        |                      | only if ready
   *                                    |                      | first; the new
   *                                    |                      | one's last
   *   modify deferred / publication    | modify job, run      | the old one is
   *                                    |                      | not current:
   *                                    |                      | the new one's
   *   modify served now / an older     | modify job, run      | the pending
   *     deferred attach still pending  |                      | one is dropped;
   *                                    |                      | the modify's
   *   pending A being set up / a       | run, modify job      | A is discarded
   *     modify installs pending B      |                      | (not promoted);
   *                                    |                      | B's outcome
   *   detach / publication             | detach job, run      | the detach
   *                                    |                      | waits for a
   *                                    |                      | hand-over under
   *                                    |                      | way; none after
   *                                    |                      | it
   *   step / publication or attach     | set-samples, run/job | the old entry
   *                                    |                      | is not stored:
   *                                    |                      | dropped; the
   *                                    |                      | new run's
   *   replay of an entry               | run, earlier outcome | only to those
   *                                    |                      | without one
   *   interrupt after the entry was    | interrupt, run       | the rest with
   *     sent, before all outcomes      |                      | the next run
   *                                    |                      | sending it
   *   two runs sending one entry       | run, run             | one each
   *
   * The visualization's own set-up failing (a missing module, an expression
   * that does not compile) is answered as for an ordinary node
   * (VisualizationExpressionFailed or ModuleNotFound); the guarantee above
   * is for a visualization that can be set up.
   */

  /** Whether a stored entry may still be served as the code is now: it is of
    * the same lambda text, with its ids at the same places in it
    * (BodyMapping), its lambda is still there, and what else it rests on is as
    * it was (Note [A Stored Sample Outlives A Host's Value]).
    */
  private def isCurrent(
    stack: List[InstrumentFrame],
    sample: StoredSample,
    selections: Map[UUID, Int]
  )(implicit ctx: RuntimeContext): Boolean = {
    val lambdaId = sample.sample.expressionId
    !sample.resolved || ctx.executionService.getContext
      .findModuleByExpressionId(lambdaId)
      .toScala
      .exists { module =>
        val ir = module.getIr
        ir != null && findLambda(ir, lambdaId).exists { lambda =>
          val hosts = hostsOf(ir, lambda) ++ dependentsOf(lambdaId)
          // counted in the scope the selections give now: the same selected
          // lambdas around it, with the same calls (as for a replay)
          val ancestors = selectedAncestorsOf(ir, lambda, selections.keySet)
            .flatMap(a => selections.get(a).map(a -> _))
            .toMap
          // the present IR says of the lambda what the IR the entry was
          // counted against said: the same ids at the same places, the same
          // code (compiling the same text with the same ids again keeps it)
          (sample.bodyMapping == null || sample.bodyMapping == bodyMappingOf(
            module,
            lambda
          )) &&
          sample.ancestorCalls == ancestors &&
          sample.basis != null && stack.headOption.exists(frame =>
            sample.basis.holds(
              frame.cache,
              globalEnvironment.getName,
              bindingHostsOf(ir, hosts)
            )
          )
        }
      }
  }

  /** Drops the stored samples whose lambda an executed edit has changed: the
    * run after the edit counts them again (Note [Every Attach Ends In An
    * Outcome Or A Run]). Called when the edit has been compiled, under the
    * write compilation lock.
    */
  def dropOutdated()(implicit ctx: RuntimeContext): Unit =
    ctx.contextManager.getAllContexts.keys.foreach { contextId =>
      val outdated =
        ctx.contextManager.getStoredSamples(contextId).collect {
          case (lambdaId, sample)
              if sample.bodyMapping != null &&
              ctx.executionService.getContext
                .findModuleByExpressionId(lambdaId)
                .toScala
                .exists(module =>
                  findLambda(module.getIr, lambdaId).exists(
                    bodyMappingOf(module, _) != sample.bodyMapping
                  )
                ) =>
            lambdaId
        }
      if (outdated.nonEmpty) {
        ctx.contextManager.dropStoredSamples(contextId, outdated.toSet)
      }
    }

  /** The body ids of a selected lambda, read from its module's current IR
    * once per IR and kept by the context.
    */
  private[job] def cachedBodyIds(
    contextId: Api.ContextId,
    lambdaId: UUID
  )(implicit ctx: RuntimeContext): Set[UUID] =
    ctx.executionService.getContext
      .findModuleByExpressionId(lambdaId)
      .toScala
      .flatMap(module => Option(module.getIr))
      .map { ir =>
        ctx.contextManager.bodyIdsOf(
          contextId,
          lambdaId,
          ir,
          () => findLambda(ir, lambdaId).map(bodyIdsOf).getOrElse(Set[UUID]())
        )
      }
      .getOrElse(Set())

  /** Finds the lambda an expression id names. Other nodes can carry the same
    * id (the argument holding a lambda written as one, say), so the search is
    * for a lambda, not for the first node with the id.
    *
    * @param ir the module's IR
    * @param id the expression id
    * @return the lambda, if a lambda has the id
    */
  def findLambda(ir: IR, id: UUID): Option[IrFunction.Lambda] = {
    var found: Option[IrFunction.Lambda] = None
    IR.preorder(
      ir,
      (node: IR) =>
        node match {
          case lambda: IrFunction.Lambda
              if found.isEmpty && lambda.getExternalId.contains(id) =>
            found = Some(lambda)
          case _ =>
        }
    )
    found
  }

  /** The nodes from the root down to a node, the node left out. */
  private def pathTo(root: IR, target: IR): Option[List[IR]] =
    if (root eq target) Some(Nil)
    else
      root.children.iterator
        .map(pathTo(_, target))
        .collectFirst { case Some(path) => root :: path }

  /** The ids of the expressions a lambda is written in, from the method's
    * body down to the lambda. The nodes carrying the lambda's own id (the
    * argument it is written as) are left out.
    *
    * @param ir the module's IR
    * @param lambda the lambda
    * @return the ids of the expressions holding it
    */
  def hostsOf(ir: IR, lambda: IrFunction.Lambda): Set[UUID] =
    pathTo(ir, lambda)
      .getOrElse(Nil)
      .flatMap(_.getExternalId.toList)
      .filterNot(lambda.getExternalId.contains)
      .toSet

  /** The ids of the expressions that depend on a lambda (a lambda bound to a
    * name is used where the name is), as `RecomputeContextCmd` finds them.
    */
  def dependentsOf(
    lambdaId: UUID
  )(implicit ctx: RuntimeContext): Set[UUID] =
    RecomputeContextCmd
      .invalidateDependent(lambdaId)
      .map(_.command)
      .collect { case CacheInvalidation.Command.InvalidateKeys(ids, _) =>
        ids
      }
      .flatten
      .toSet - lambdaId

  /** The ids of a lambda's own body expressions: those whose innermost
    * lambda is this one, which can have a value (not the names that bindings
    * define). The bodies of the lambdas written in it belong to those
    * lambdas.
    *
    * @param lambda the lambda
    * @return the ids
    */
  def bodyIdsOf(lambda: IrFunction.Lambda): Set[UUID] = {
    val ids = Set.newBuilder[UUID]
    def collect(ir: IR): Unit = ir match {
      case _: IrFunction.Lambda        =>
      case binding: Expression.Binding =>
        // the name a binding defines is never evaluated: it has no value
        ids ++= binding.getExternalId.toList
        collect(binding.expression)
      case _ =>
        ids ++= ir.getExternalId.toList
        ir.children.foreach(collect)
    }
    collect(lambda.body)
    ids.result() -- lambda.getExternalId.toList
  }

  /** The range of an IR node in the module's current source.
    *
    * @param module the module holding the node
    * @param ir the node
    * @return its range, if it has a location still in the source
    */
  def rangeOf(
    module: Module,
    ir: IR
  ): Option[IdExecutionService.SourceRange] =
    ir.location.flatMap { location =>
      // Note [Sampled Ranges Are In The Runtime's Coordinates]
      Option(module.createSection(location.start, location.length)).map(
        section =>
          new IdExecutionService.SourceRange(
            section.getCharIndex,
            section.getCharLength
          )
      )
    }

  /** The ranges of the lambdas written inside a sampled lambda that have no
    * selection of their own: their expressions are not observed, as without
    * a selection.
    *
    * @param module the module holding the lambda
    * @param lambda the sampled lambda
    * @param selected the ids of the selected lambdas
    * @return the ranges of the nested lambdas that are not selected
    */
  def unsampledLambdas(
    module: Module,
    lambda: IR,
    selected: collection.Set[UUID]
  ): java.util.List[IdExecutionService.SourceRange] = {
    val ranges = new java.util.ArrayList[IdExecutionService.SourceRange]()
    IR.preorder(
      lambda,
      (ir: IR) =>
        ir match {
          case nested: IrFunction.Lambda
              if (nested ne lambda) && !nested.getExternalId.exists(
                selected.contains
              ) =>
            rangeOf(module, nested).foreach(ranges.add)
          case _ =>
        }
    )
    ranges
  }
}
