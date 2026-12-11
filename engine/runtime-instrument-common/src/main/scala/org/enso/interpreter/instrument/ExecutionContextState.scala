package org.enso.interpreter.instrument

import org.enso.interpreter.service.CallSampleSession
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
  var callSampleSession: Option[CallSampleSession] = None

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
    stack.foreach(_.cache.asInstanceOf[RuntimeCache.Mutable].clear())
  }
}

/** The selected calls of a context.
  *
  * @param revision the client's revision of the set
  * @param selections the selected call of each lambda
  */
final case class CallSampleParams(
  revision: Long,
  selections: Map[ExpressionId, Int]
)

object CallSampleParams {
  val empty: CallSampleParams = CallSampleParams(0L, Map())
}

/** What the last run that reported a selected lambda found.
  *
  * @param sample the entry the run sent
  * @param resolved whether the run found the lambda in the function it ran
  * @param values the sampled call's guest values, kept for visualizations
  * @param bodyIds the ids of the lambda's own body expressions
  */
final case class StoredSample(
  sample: Api.CallSample,
  resolved: Boolean,
  values: Map[ExpressionId, AnyRef],
  bodyIds: Set[ExpressionId]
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
