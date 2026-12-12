package org.enso.interpreter.instrument

import org.enso.pkg.QualifiedName
import org.enso.polyglot.runtime.Runtime.Api.{
  ContextId,
  ExpressionId,
  StackItem
}

import scala.collection.mutable

/** Storage for active execution contexts.
  */
class ExecutionContextManager {

  private var contexts: Map[ContextId, ExecutionContextState] =
    Map().withDefaultValue(ExecutionContextState.empty)

  /** Creates a new context with a given id.
    *
    * @param id the context id.
    */
  def create(id: ContextId): Unit =
    synchronized {
      contexts.get(id).foreach(_.closeCallSampleSession())
      contexts += id -> ExecutionContextState.empty
    }

  /** Destroys a context with a given id.
    * @param id the context id.
    */
  def destroy(id: ContextId): Unit =
    synchronized {
      if (contexts.contains(id)) {
        contexts.get(id).foreach(_.close())
      }
      contexts -= id
    }

  def close(): Unit = {
    synchronized {
      contexts.foreach(_._2.close());
    }
  }

  /** Gets a stack for a given context id.
    *
    * @param id the context id.
    * @return the stack.
    */
  def getStack(id: ContextId): mutable.Stack[InstrumentFrame] =
    synchronized {
      contexts(id).stack
    }

  /** Gets all execution contexts.
    *
    * @return all currently available execution contexts.
    */
  def getAllContexts
    : collection.MapView[ContextId, mutable.Stack[InstrumentFrame]] =
    synchronized {
      contexts.view.mapValues(_.stack)
    }

  /** If the context exists, push the item on the stack.
    *
    * @param id the context id.
    * @param item stack item.
    * @return Unit representing success or None if the context does not exist.
    */
  def push(id: ContextId, item: StackItem): Option[Unit] =
    synchronized {
      for {
        state <- contexts.get(id)
      } yield {
        forgetCallSamples(state)
        state.stack.push(InstrumentFrame(item))
      }
    }

  /** If the context exists and stack not empty, pop the item from the stack.
    *
    * @param id the context id.
    * @return stack frame or None if the stack is empty or not exists.
    */
  def pop(id: ContextId): Option[InstrumentFrame] =
    synchronized {
      for {
        state <- contexts.get(id)
        if state.stack.nonEmpty
      } yield {
        forgetCallSamples(state)
        state.stack.pop()
      }
    }

  /** The function a context shows changes: its stored samples and kept
    * bindings are of the old one. The selections stay.
    */
  private def forgetCallSamples(state: ExecutionContextState): Unit = {
    state.stackEpoch += 1
    state.callSampleStore.clear()
    state.closeCallSampleSession()
  }

  /** Tests if a context specified by its id is stored by the manager.
    *
    * @param contextId the identifier of the execution context
    * @return true if the context is stored or false otherwise
    */
  def contains(contextId: ContextId): Boolean =
    synchronized {
      contexts.contains(contextId)
    }

  /** Set oneshot expression for the specified context.
    *
    * @param contextId the identifier of the execution context
    * @param oneshotExpression the oneshot visualization
    */
  def setOneshotExpression(
    contextId: ContextId,
    oneshotExpression: OneshotExpression
  ): Unit =
    synchronized {
      val state = contexts(contextId)
      state.visualizations.setOneshotExpression(oneshotExpression)
    }

  /** Upserts a visualization for the specified context.
    *
    * @param contextId the identifier of the execution context
    * @param visualization the visualization to upsert
    */
  def upsertVisualization(
    contextId: ContextId,
    visualization: Visualization
  ): Unit =
    synchronized {
      val state = contexts(contextId)
      state.visualizations.upsert(visualization)
    }

  /** Gets a context with a given id.
    *
    * @param id the context id.
    * @return the context with the given id, if exists.
    */
  def getVisualizationHolder(id: ContextId): VisualizationHolder =
    synchronized {
      contexts.get(id).map(_.visualizations).getOrElse(new VisualizationHolder)
    }

  /** Get visualizations of all execution contexts. */
  def getAllVisualizations: Iterable[Visualization] =
    synchronized {
      contexts.values.flatMap(_.visualizations.getAll)
    }

  /** Get visualizations defined in the module.
    *
    * @param module the qualified module name
    * @return the list of matching visualizations
    */
  def getVisualizations(module: QualifiedName): Iterable[Visualization] =
    synchronized {
      contexts.values.flatMap(_.visualizations.findByModule(module))
    }

  /** Finds all visualizations attached to an expression.
    *
    * @param contextId the identifier of the execution context
    * @param expressionId the unique identifier of the expression
    * @return a list of matching visualization
    */
  def findVisualizationsForExpression(
    contextId: ContextId,
    expressionId: ExpressionId
  ): List[Visualization] =
    synchronized {
      for {
        state         <- contexts.get(contextId).toList
        visualization <- state.visualizations.find(expressionId)
      } yield visualization
    }

  /** Get all visualizations invalidated by the provided list of expressions.
    *
    * @param module the module containing the visualizations
    * @param invalidatedExpressions the list of invalidated expressions
    * @return a list of matching visualization
    */
  def getInvalidatedVisualizations(
    module: QualifiedName,
    invalidatedExpressions: Set[ExpressionId]
  ): Iterable[Visualization] = {
    synchronized {
      for {
        state         <- contexts.values
        visualization <- state.visualizations.findByModule(module)
        if visualization.visualizationExpressionId.exists(
          invalidatedExpressions.contains
        )
      } yield visualization
    }
  }

  /** Replaces the selected calls of a context (function frames), and drops
    * the stored samples of the lambdas that are no longer selected or whose
    * call changed.
    *
    * Requests are applied in the order they were received: one received
    * before the set in force is dropped (a later set replaced it).
    *
    * @param contextId the identifier of the execution context
    * @param params the new selections
    * @param order the receive order of the request
    * @return whether some selection was added or its call changed, or `None`
    *         if the context does not exist
    */
  def setCallSamples(
    contextId: ContextId,
    params: CallSampleParams,
    order: Long
  ): Option[Boolean] =
    synchronized {
      contexts.get(contextId).map { state =>
        if (order <= state.lastCallSampleOrder) false
        else applyCallSamples(state, params, order)
      }
    }

  private def applyCallSamples(
    state: ExecutionContextState,
    params: CallSampleParams,
    order: Long
  ): Boolean = {
    state.lastCallSampleOrder = order
    val before = state.callSampleParams.selections
    state.callSampleParams = params
    state.callSampleStore.filterInPlace { case (lambdaId, stored) =>
      params.selections.get(lambdaId).contains(stored.sample.requestedCall)
    }
    // the body ids hold the module IR: only those of selected lambdas stay
    state.callSampleBodyIds.filterInPlace { case (lambdaId, _) =>
      params.selections.contains(lambdaId)
    }
    if (params.selections.isEmpty) {
      // without selections the runs bind as without sampling
      state.closeCallSampleSession()
    }
    params.selections.exists { case (lambdaId, call) =>
      !before.get(lambdaId).contains(call)
    }
  }

  /** Takes what a run needs of the context's call samples, in one step (Note
    * [A Run Owns One Snapshot] in CallSamplesOfRun), and numbers the run.
    *
    * @param contextId the identifier of the execution context
    * @return the run's snapshot
    */
  def snapshotCallSamples(contextId: ContextId): CallSampleSnapshot =
    synchronized {
      contexts.get(contextId) match {
        case Some(state) =>
          state.lastCallSampleRun += 1
          CallSampleSnapshot(
            state.callSampleParams,
            state.lastCallSampleRun,
            state.stackEpoch,
            state.callSampleStore.toMap,
            state.callSampleGuard
          )
        case None =>
          CallSampleSnapshot(
            CallSampleParams.empty,
            0,
            0,
            Map(),
            new org.enso.interpreter.service.CallSampleGuard()
          )
      }
    }

  /** Whether the context still shows the function and selects the call a
    * snapshot had for a lambda.
    */
  private def stillSelects(
    state: ExecutionContextState,
    snapshot: CallSampleSnapshot,
    lambdaId: ExpressionId
  ): Boolean =
    state.stackEpoch == snapshot.stackEpoch &&
    state.callSampleParams.selections.get(lambdaId) ==
    snapshot.params.selections.get(lambdaId)

  /** Stores what a run found, for the selections the context still has as
    * the run started with them, and says which of the run's entries may be
    * published (Note [A Run Owns One Snapshot] in CallSamplesOfRun).
    *
    * @param contextId the identifier of the execution context
    * @param snapshot the run's snapshot
    * @param fresh the run's new samples, by lambda
    * @param replayed the stored samples the run sends again, by lambda
    * @return the lambdas whose entry the context now stores: the fresh ones
    *         stored, and the replayed ones still stored
    */
  def storeSamplesFor(
    contextId: ContextId,
    snapshot: CallSampleSnapshot,
    fresh: Map[ExpressionId, StoredSample],
    replayed: Map[ExpressionId, StoredSample]
  ): Set[ExpressionId] =
    synchronized {
      contexts.get(contextId) match {
        case Some(state) =>
          val stored = fresh.collect {
            case (lambdaId, sample)
                if stillSelects(state, snapshot, lambdaId) =>
              state.callSampleStore.update(lambdaId, sample)
              lambdaId
          }
          val kept = replayed.collect {
            case (lambdaId, sample)
                if stillSelects(state, snapshot, lambdaId) &&
                state.callSampleStore.get(lambdaId).exists(_ eq sample) =>
              lambdaId
          }
          (stored ++ kept).toSet
        case None => Set()
      }
    }

  /** Keeps a run's session for the context's next runs, closing the one it
    * had, if the context still shows the function and has the selections the
    * run started with.
    *
    * @param contextId the identifier of the execution context
    * @param snapshot the run's snapshot
    * @param session the session, or `None` to close the current one only
    * @return whether the context took it; if not, nothing changed and the run
    *         owns the session
    */
  def keepCallSampleSession(
    contextId: ContextId,
    snapshot: CallSampleSnapshot,
    session: Option[
      org.enso.polyglot.debugger.IdExecutionService.SamplingSession
    ]
  ): Boolean =
    synchronized {
      contexts.get(contextId) match {
        case Some(state)
            if state.stackEpoch == snapshot.stackEpoch &&
            state.callSampleParams.selections == snapshot.params.selections =>
          if (state.callSampleSession != session) {
            state.closeCallSampleSession()
            state.callSampleSession = session
          }
          true
        case _ => false
      }
    }

  /** The body ids of a selected lambda, read once per module IR.
    *
    * @param contextId the identifier of the execution context
    * @param lambdaId the lambda
    * @param ir the module IR they are read from
    * @param read reads them
    * @return the ids
    */
  def bodyIdsOf(
    contextId: ContextId,
    lambdaId: ExpressionId,
    ir: AnyRef,
    read: java.util.function.Supplier[Set[ExpressionId]]
  ): Set[ExpressionId] = {
    val known = synchronized {
      contexts.get(contextId).flatMap(_.callSampleBodyIds.get(lambdaId))
    }
    known match {
      case Some((seen, ids)) if seen eq ir => ids
      case _ =>
        val ids = read.get()
        synchronized {
          contexts.get(contextId).foreach { state =>
            if (state.callSampleParams.selections.contains(lambdaId)) {
              state.callSampleBodyIds.update(lambdaId, (ir, ids))
            }
          }
        }
        ids
    }
  }

  /** @param contextId the identifier of the execution context
    * @return how many lambdas' body ids the context keeps
    */
  def bodyIdCacheSize(contextId: ContextId): Int =
    synchronized {
      contexts.get(contextId).map(_.callSampleBodyIds.size).getOrElse(0)
    }

  /** @param contextId the identifier of the execution context
    * @return the selected calls of the context
    */
  def getCallSampleParams(contextId: ContextId): CallSampleParams =
    synchronized {
      contexts
        .get(contextId)
        .map(_.callSampleParams)
        .getOrElse(CallSampleParams.empty)
    }

  /** @param contextId the identifier of the execution context
    * @return the stored samples of the context, by lambda
    */
  def getStoredSamples(contextId: ContextId): Map[ExpressionId, StoredSample] =
    synchronized {
      contexts.get(contextId).map(_.callSampleStore.toMap).getOrElse(Map())
    }

  /** Stores what a run found for its selections. An entry is kept only if
    * its lambda is still selected with the same call: a selection changed
    * while the run ran is answered by the next run.
    *
    * @param contextId the identifier of the execution context
    * @param samples the samples by lambda
    */
  def storeSamples(
    contextId: ContextId,
    samples: Map[ExpressionId, StoredSample]
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        val selections = state.callSampleParams.selections
        samples.foreach { case (lambdaId, stored) =>
          if (selections.get(lambdaId).contains(stored.sample.requestedCall)) {
            state.callSampleStore.update(lambdaId, stored)
          }
        }
      }
    }

  /** @param contextId the identifier of the execution context
    * @return a new snapshot number for a stored sample of the context
    */
  def nextCallSampleSnapshot(contextId: ContextId): Long =
    synchronized {
      contexts
        .get(contextId)
        .map { state =>
          state.lastCallSampleSnapshot += 1
          state.lastCallSampleSnapshot
        }
        .getOrElse(0L)
    }

  /** @param contextId the identifier of the execution context
    * @return the instrument bindings kept between the context's runs
    */
  def getCallSampleSession(
    contextId: ContextId
  ): Option[org.enso.polyglot.debugger.IdExecutionService.SamplingSession] =
    synchronized {
      contexts.get(contextId).flatMap(_.callSampleSession)
    }

  /** Keeps a session for the context's next runs, closing the one it had.
    *
    * @param contextId the identifier of the execution context
    * @param session the session, or `None` to close the current one
    * @return whether the context exists (else the session is closed)
    */
  def setCallSampleSession(
    contextId: ContextId,
    session: Option[
      org.enso.polyglot.debugger.IdExecutionService.SamplingSession
    ]
  ): Boolean =
    synchronized {
      contexts.get(contextId) match {
        case Some(state) =>
          if (state.callSampleSession != session) {
            state.closeCallSampleSession()
            state.callSampleSession = session
          }
          true
        case None =>
          session.foreach(_.close())
          false
      }
    }

  /** Registers a visualization for a subexpression of a potentially cached expression.
    *
    * @param contextId the identifier of the execution context
    * @param expressionId the id of the expression, which cached result is to be ignored
    */
  def setExpressionFlyby(
    contextId: ContextId,
    expressionId: ExpressionId
  ): Unit = {
    synchronized {
      val state = contexts(contextId)
      state.visualizations.upsertNestedVisualization(expressionId)
    }
  }

}
