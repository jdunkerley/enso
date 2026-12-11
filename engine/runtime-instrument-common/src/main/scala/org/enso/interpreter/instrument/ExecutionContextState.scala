package org.enso.interpreter.instrument

import org.enso.polyglot.runtime.Runtime.Api.{ExpressionId, StackItem}

import scala.collection.mutable

/** Represents a state of an execution context.
  *
  * @param stack the current call stack for the execution context
  * @param visualizations the holder of all visualizations attached to the
  *                       execution context
  * @param callSamples the sampled call (1-based) of each selected lambda, by
  *                    the lambda's expression id
  * @param unansweredCallSamples the selected lambdas no run has sent a sample
  *                              for since they were selected (Note [A
  *                              Selection Is Answered Once] in CallSampler)
  * @param resolvedCallSamples the selected lambdas a run has found in a module
  *                            since they were selected (Note [A Selection
  *                            Ends With Its Lambda] in ProgramExecutionSupport)
  * @param callSampleAsks how many times each selected lambda was asked to be
  *                       answered again (Note [A Selection Is Answered Once]
  *                       in CallSampler)
  * @param answeredCallSamples the call a run answered for each selected
  *                            lambda, kept until the selection changes
  */
case class ExecutionContextState(
  stack: mutable.Stack[InstrumentFrame],
  visualizations: VisualizationHolder,
  callSamples: mutable.Map[ExpressionId, Int]         = mutable.Map(),
  unansweredCallSamples: mutable.Set[ExpressionId]    = mutable.Set(),
  resolvedCallSamples: mutable.Set[ExpressionId]      = mutable.Set(),
  callSampleAsks: mutable.Map[ExpressionId, Long]     = mutable.Map(),
  answeredCallSamples: mutable.Map[ExpressionId, Int] = mutable.Map()
) {
  def close(): Unit = {
    stack.foreach(_.cache.asInstanceOf[RuntimeCache.Mutable].clear())
  }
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
