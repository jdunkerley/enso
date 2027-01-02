package org.enso.interpreter.instrument

import org.enso.interpreter.runtime.state.ExecutionEnvironment
import org.enso.interpreter.service.CallSampleGuard
import org.enso.polyglot.debugger.IdExecutionService.SamplingSession
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.{ExpressionId, StackItem}

import scala.collection.mutable

/** Represents a state of an execution context.
  *
  * @param stack the current call stack for the execution context
  * @param visualizations the holder of all visualizations attached to the
  *                       execution context
  */
case class ExecutionContextState(
  stack: mutable.Stack[InstrumentFrame],
  visualizations: VisualizationHolder
) {

  /** The number of the last interrupt of the context, 0 if there was none (Note
    * [A Stop Reaches What Has Not Started] in ExecuteJob).
    */
  var lastInterrupt: Long = 0

  /** Whether a job runs the context, the programs whose guest code has not
    * ended, each with whether it may write, and whether a client waits to be told
    * that nothing runs any more (Note [A Stop Ends When The Run Has Ended] in
    * InterruptContextCmd).
    */
  var isRunning: Boolean                     = false
  val programs: mutable.Map[AnyRef, Boolean] = mutable.Map()
  var isStopUnanswered: Boolean              = false

  /** How many interrupts had arrived when the client last asked for the
    * program to be run (Note [A Stopped Node Waits To Be Asked For] in
    * StoppedExpressions).
    */
  var resumedAfter: Long = 0

  /** The nodes that are to be run alone since the client stopped the program. */
  val askedFor: mutable.Map[ExpressionId, AskedFor] = mutable.Map()

  /** The number of the last of them. */
  var lastAskedFor: Long = 0

  /** Whether the run under way evaluates only those. */
  var isRunOfAskedFor: Boolean = false

  /** What the client was told of the expressions. */
  val expressionReports = new ExpressionReports

  /** The selected calls (function frames): a parameter of the context,
    * written only by `SetCallSamplesCmd`, kept until the context goes.
    */
  var callSampleParams: CallSampleParams = CallSampleParams.empty

  /** One stored sample per selected lambda, written at the end of each run
    * that reports the lambda; the only owner of sampled values.
    */
  val callSampleStore: mutable.Map[ExpressionId, StoredSample] =
    mutable.Map()

  /** The instrument bindings kept between the runs that sample lambdas. */
  var callSampleSession: Option[SamplingSession] = None

  /** Keeps earlier runs from writing back the hosts a later run invalidated
    * (Note [A Superseded Run Writes No Cache] in CallSampleGuard).
    */
  val callSampleGuard = new CallSampleGuard()

  /** The number of the last run that took a snapshot. */
  var lastCallSampleRun: Long = 0

  /** Changes each time the stack changes: a run's samples are of the
    * function shown when it started.
    */
  var stackEpoch: Long = 0

  /** The body ids of each selected lambda, with the module IR they were read
    * from; pruned when a selection goes.
    */
  val callSampleBodyIds
    : mutable.Map[ExpressionId, (AnyRef, Set[ExpressionId])] =
    mutable.Map()

  /** The registration and the stored entry each visualization last received
    * an outcome for (Note [A Body Visualization Shows The Stored Entry] in
    * CallSamplesOfRun); pruned on detach and whenever an entry goes.
    */
  val callSampleDelivered: mutable.Map[java.util.UUID, (AnyRef, StoredSample)] =
    mutable.Map()

  /** The generation of each selection: changed when the lambda's call
    * changes or it is selected again after a removal, kept while the set
    * keeps it unchanged (Note [A Run Owns One Snapshot] in CallSamplesOfRun).
    */
  val callSampleGenerations: mutable.Map[ExpressionId, Long] = mutable.Map()

  /** The last selection generation given out. */
  var lastCallSampleGeneration: Long = 0

  /** The receive order of the last applied SetCallSamplesRequest. */
  var lastCallSampleOrder: Long = 0

  /** The last snapshot number given to a stored sample. */
  var lastCallSampleSnapshot: Long = 0

  /** Closes the call-sample session, if any. */
  def closeCallSampleSession(): Unit = {
    callSampleSession.foreach(_.close())
    callSampleSession = None
  }

  def close(): Unit = {
    closeCallSampleSession()
    callSampleStore.clear()
    callSampleBodyIds.clear()
    callSampleDelivered.clear()
    stack.foreach(_.cache.asInstanceOf[RuntimeCache.Mutable].clear())
  }
}

/** A node that is to be run although the rest of the program stays stopped (Note
  * [A Stopped Node Waits To Be Asked For] in StoppedExpressions).
  *
  * @param isRequest whether the client has asked for it, or only for one that it
  *                  depends on
  * @param environment the environment of the request, if it has one of its own
  * @param interruptsBefore how many interrupts had arrived before the request
  * @param number tells it from a later request for the same node
  */
final case class AskedFor(
  isRequest: Boolean,
  environment: Option[ExecutionEnvironment],
  interruptsBefore: Long,
  number: Long
)

/** The selected calls of a context.
  *
  * @param revision the client's revision of the set
  * @param selections the selected call of each lambda
  */
final case class CallSampleParams(
  revision: Long,
  selections: Map[ExpressionId, Int]
)

/** What one run takes of its context's call samples when it starts, in one
  * step (Note [A Run Owns One Snapshot] in CallSamplesOfRun).
  *
  * @param params the selections and their revision
  * @param run the run's number (Note [A Superseded Run Writes No Cache] in
  *            CallSampleGuard)
  * @param stackEpoch the stack the run shows
  * @param stored the stored samples, by lambda
  * @param guard the context's guard of its cache writes
  * @param generations the generation of each selection
  */
final case class CallSampleSnapshot(
  params: CallSampleParams,
  run: Long,
  stackEpoch: Long,
  stored: Map[ExpressionId, StoredSample],
  guard: CallSampleGuard,
  generations: Map[ExpressionId, Long] = Map()
)

object CallSampleParams {
  val empty: CallSampleParams = CallSampleParams(0L, Map())
}

/** What a module says of a selected lambda, read from its IR and the text
  * the IR was built from in one step: the lambda's own text, and where each
  * expression id in it sits relative to the lambda's start. An entry is
  * current only while the module says the same (and what else it rests on,
  * SampleBasis, is the same): compiling the same text with the same ids again
  * keeps it, and so do edits above or below the lambda, which move it whole; an edit
  * of the lambda, or an id map that makes an id name another expression,
  * does not. Code outside the lambda that its result depends on is covered by
  * the host's cache: the engine invalidates the host when it changes (Note
  * [A Run Owns One Snapshot] in CallSamplesOfRun).
  *
  * @param locations the start (relative to the lambda's) and length of each
  *                  id's expression
  * @param code the lambda's own text, if it could be read
  */
final case class BodyMapping(
  locations: Map[ExpressionId, (Int, Int)],
  code: Option[String]
)

/** What a stored sample rests on besides the lambda's own code (BodyMapping):
  * a sample is served only while all of it is as it was (Note [A Stored Sample
  * Outlives A Host's Value] in CallSamplesOfRun).
  *
  * @param cache the cache of the frame the run showed; entering the function
  *              again gives another frame, with a cache and a count of its own
  * @param invalidations how many invalidations that cache had had when the run
  *                      had made its own
  * @param environment the name of the execution environment the run was made
  *                    in; none if some value of it was computed in another
  * @param hosts the bindings that hold the lambda or depend on it
  */
final case class SampleBasis(
  cache: RuntimeCache,
  invalidations: Long,
  environment: Option[String],
  hosts: Set[ExpressionId]
) {

  /** Whether a sample made then still holds.
    *
    * @param cache the cache of the frame shown now
    * @param environment the name of the execution environment now
    * @param hosts the bindings that hold the lambda or depend on it now
    */
  def holds(
    cache: RuntimeCache,
    environment: String,
    hosts: Set[ExpressionId]
  ): Boolean =
    (cache eq this.cache) &&
    this.environment.contains(environment) &&
    hosts == this.hosts &&
    !cache.runQuery[Boolean](
      null,
      now => hosts.exists(now.isInvalidatedSince(_, invalidations))
    )
}

/** What the last run that reported a selected lambda found.
  *
  * @param sample the entry the run sent
  * @param resolved whether the sample answers its selection while the code
  *                 is unchanged: false only for a run that did not look
  * @param values the sampled call's guest values, kept for visualizations
  * @param bodyIds the ids of the lambda's own body expressions
  * @param bodyMapping what the IR the entry was counted against said of the
  *                    lambda: where each of its ids is, and its code; null
  *                    when unknown. Stamped again,
  *                 under the manager's lock, when a run replays the entry
  * @param ancestorCalls the selected lambdas the lambda is written in, with
  *                      their calls, when the entry was made
  * @param seenLambda for `notFound`: the IR id of the lambda the id named when
  *                   the run looked, if any
  * @param basis what else the entry rests on; null when unknown, and then the
  *              entry is not served. Stamped again, as `bodyMapping`
  */
final case class StoredSample(
  sample: Api.CallSample,
  resolved: Boolean,
  values: Map[ExpressionId, AnyRef],
  bodyIds: Set[ExpressionId],
  seenLambda: Option[java.util.UUID]    = None,
  var bodyMapping: BodyMapping          = null,
  ancestorCalls: Map[ExpressionId, Int] = Map(),
  var basis: SampleBasis                = null
) {

  /** Whether this sample answers a selection of the given call. */
  def answers(call: Int): Boolean =
    resolved && sample.requestedCall == call
}

object ExecutionContextState {

  /** Returns empty state.
    */
  def empty: ExecutionContextState =
    ExecutionContextState(mutable.Stack.empty, VisualizationHolder.empty)
}

/** Stack frame of the context.
  *
  * @param item the stack item.
  * @param cache the cache of this stack frame.
  * @param syncState the synchronization state of runtime updates.
  */
case class InstrumentFrame(
  item: StackItem,
  cache: RuntimeCache,
  syncState: UpdatesSynchronizationState
)

case object InstrumentFrame {

  /** Create an instrument frame.
    *
    * @param item the stack item
    * @return an instance of [[InstrumentFrame]]
    */
  def apply(item: StackItem): InstrumentFrame =
    new InstrumentFrame(
      item,
      RuntimeCache.create.cache,
      new UpdatesSynchronizationState
    )
}
