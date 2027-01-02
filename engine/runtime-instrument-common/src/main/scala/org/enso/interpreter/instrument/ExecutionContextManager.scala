package org.enso.interpreter.instrument

import org.enso.interpreter.instrument.execution.LiveRequest
import org.enso.interpreter.runtime.state.ExecutionEnvironment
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
      // whoever waits for its programs in `beginRun`
      notifyAll()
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

  /** Whether a context exists and shows these very frames.
    *
    * @param id the context id.
    * @param stack the frames.
    */
  def isShown(id: ContextId, stack: List[InstrumentFrame]): Boolean =
    synchronized {
      contexts.get(id).exists(_.stack.toList == stack)
    }

  /** Makes an interrupt known to what was asked for before it.
    *
    * @param id the context id.
    * @param number the number of the interrupt.
    * @return whether something runs: then the client is told of it when that has
    *         ended.
    */
  def interrupt(id: ContextId, number: Long): Boolean =
    synchronized {
      contexts.get(id).exists { state =>
        state.lastInterrupt = Math.max(state.lastInterrupt, number)
        val isRunning = state.isRunning || state.programs.nonEmpty
        if (isRunning) state.isStopUnanswered = true
        isRunning
      }
    }

  /** A run of the context begins. There is one at a time (Note [One Run Of A
    * Context At A Time] in ExecuteJob), but the program of an earlier one may
    * still run. If that is stopped, this waits for its end, so that the client
    * is told of it and does not take this run for what it has stopped.
    *
    * @param id the context id.
    * @return the number of the last interrupt: a later one is for this run.
    */
  @throws[InterruptedException]
  def beginRun(id: ContextId): Long =
    synchronized {
      while (
        contexts
          .get(id)
          .exists(state => state.isStopUnanswered && state.programs.nonEmpty)
      ) wait()
      contexts.get(id).fold(0L) { state =>
        state.isRunning       = true
        state.isRunOfAskedFor = false
        state.lastInterrupt
      }
    }

  /** The run of the context has ended.
    *
    * @param id the context id.
    * @param tellEnd tells the client, if nothing of the context runs any more,
    *                whether it was stopped. Called in the monitor, so that no run
    *                begins before that
    */
  def endRun(id: ContextId, tellEnd: Boolean => Unit): Unit =
    synchronized {
      contexts.get(id).foreach { state =>
        state.isRunning = false
        endIfNothingRuns(state, tellEnd)
      }
    }

  /** The guest code of a program of the context begins.
    *
    * @param writes whether it may write
    */
  def programStarts(id: ContextId, program: AnyRef, writes: Boolean): Unit =
    synchronized {
      contexts.get(id).foreach(_.programs.update(program, writes))
    }

  /** Whether a program is all that still runs of its context, and the client has
    * stopped it: then nobody else tells what it leaves.
    */
  def isLeftToBeStopped(id: ContextId, program: AnyRef): Boolean =
    synchronized {
      contexts.get(id).exists { state =>
        state.isStopUnanswered && !state.isRunning &&
        state.programs.keySet == Set(program)
      }
    }

  /** The guest code of a program of the context has ended.
    *
    * @param tellEnd as for `endRun`
    */
  def programEnds(
    id: ContextId,
    program: AnyRef,
    tellEnd: Boolean => Unit
  ): Unit =
    synchronized {
      contexts.get(id).foreach { state =>
        state.programs -= program
        endIfNothingRuns(state, tellEnd)
      }
      notifyAll()
    }

  /** Whether the program of an earlier run still runs, and may write. */
  def isProgramWriting(id: ContextId): Boolean =
    synchronized(contexts.get(id).exists(_.programs.values.exists(identity)))

  /** It was stopped also if an interrupt from before kept a run from going on. A
    * client may ask again after a run for what it was not given: after such a run
    * it would be told the same, for ever. Not so the run of what the client has
    * asked for, which has done all of it.
    */
  private def endIfNothingRuns(
    state: ExecutionContextState,
    tellEnd: Boolean => Unit
  ): Unit =
    if (!state.isRunning && state.programs.isEmpty) {
      val wasStopped = state.isStopUnanswered ||
        (isHeld(state) && state.expressionReports.isAnyStopped &&
        !state.isRunOfAskedFor)
      state.isStopUnanswered = false
      tellEnd(wasStopped)
    }

  /** No value that a client has is current any more, in any context. */
  def forgetReportedValues(): Unit =
    synchronized(
      contexts.values.foreach(_.expressionReports.forgetValues())
    )

  /** The client asks for the program of a context to be run.
    *
    * @param id the context id.
    * @param interruptsBefore how many interrupts had arrived before the request:
    *                         a later one still stops it.
    */
  def resume(id: ContextId, interruptsBefore: Long): Unit =
    synchronized(contexts.get(id).foreach(resume(_, interruptsBefore)))

  /** The client asks for the programs of all contexts to be run. */
  def resumeAll(interruptsBefore: Long): Unit =
    synchronized(contexts.values.foreach(resume(_, interruptsBefore)))

  private def resume(
    state: ExecutionContextState,
    interruptsBefore: Long
  ): Unit =
    state.resumedAfter = Math.max(state.resumedAfter, interruptsBefore)

  /** The client asks for some nodes of a context to be run alone. If the context
    * is held, and something is stopped or can be, the rest stays so. Otherwise it
    * is a run like any other.
    *
    * @param id the context id.
    * @param requests the nodes that were found, with the environment of each, if
    *                 it is one of its own
    * @param dependents finds the nodes that depend on them and lose their values
    * @param interruptsBefore as for `resume`
    * @return whether the rest stays stopped
    */
  def askFor(
    id: ContextId,
    requests: Map[ExpressionId, Option[ExecutionEnvironment]],
    dependents: ExpressionReports => Set[ExpressionId],
    interruptsBefore: Long
  ): Boolean =
    synchronized {
      contexts.get(id).exists { state =>
        // what is stopped in the callers of the shown function is not reported
        val isHeldBack = isHeld(state) &&
          (state.expressionReports.isAnyStopped || state.stack.size > 1)
        def add(
          node: ExpressionId,
          isRequest: Boolean,
          environment: Option[ExecutionEnvironment]
        ): Unit = {
          state.lastAskedFor += 1
          state.askedFor.update(
            node,
            AskedFor(
              isRequest,
              environment,
              interruptsBefore,
              state.lastAskedFor
            )
          )
        }
        if (isHeldBack) {
          dependents(state.expressionReports)
            .filterNot(node =>
              state.askedFor.get(node).exists(isCurrent(state, _))
            )
            .foreach(add(_, isRequest = false, None))
          requests.foreach { case (node, environment) =>
            add(node, isRequest = true, environment)
          }
        } else resume(state, interruptsBefore)
        isHeldBack
      }
    }

  /** The nodes that are to be run alone, if the context is held. */
  def askedFor(id: ContextId): Map[ExpressionId, AskedFor] =
    synchronized {
      contexts
        .get(id)
        .filter(isHeld)
        .fold(Map[ExpressionId, AskedFor]())(state =>
          state.askedFor.filter { case (_, entry) =>
            isCurrent(state, entry)
          }.toMap
        )
    }

  private def isCurrent(
    state: ExecutionContextState,
    entry: AskedFor
  ): Boolean = entry.interruptsBefore >= state.lastInterrupt

  /** Whether a request is still to be done. */
  def isAskedFor(id: ContextId, node: ExpressionId, number: Long): Boolean =
    synchronized(
      contexts
        .get(id)
        .exists(_.askedFor.get(node).exists(_.number == number))
    )

  /** A request is done. A later one for the same node is not: two contexts can
    * run at once, and the hook that asks may be run by either.
    */
  def isDone(id: ContextId, node: ExpressionId, number: Long): Unit =
    synchronized {
      if (isAskedFor(id, node, number)) contexts(id).askedFor -= node
    }

  /** The run under way evaluates what the client has asked for, and no more. */
  def runOfAskedForStarts(id: ContextId): Unit =
    synchronized(contexts.get(id).foreach(_.isRunOfAskedFor = true))

  /** Whether the client has not asked for the program to be run since it
    * stopped it.
    */
  def isHeld(id: ContextId): Boolean =
    synchronized {
      contexts
        .get(id)
        .exists(isHeld)
    }

  private def isHeld(state: ExecutionContextState): Boolean =
    state.lastInterrupt > state.resumedAfter

  /** What the client was told of the expressions, if the context exists. */
  def getExpressionReports(id: ContextId): Option[ExpressionReports] =
    synchronized(contexts.get(id).map(_.expressionReports))

  /** Whether the context was interrupted, or has gone, since a request.
    *
    * @param id the context id.
    * @param interruptsBefore how many interrupts had arrived before the request,
    *                         of all contexts.
    */
  def isInterruptedSince(id: ContextId, interruptsBefore: Long): Boolean =
    synchronized {
      contexts.get(id).forall(_.lastInterrupt > interruptsBefore)
    }

  /** Whether a request for effects was stopped, or its context is gone. */
  def isStopped(request: LiveRequest): Boolean =
    isInterruptedSince(request.contextId, request.interruptsBefore)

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
    state.expressionReports.forgetValues()
    state.callSampleStore.clear()
    state.callSampleDelivered.clear()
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
  def addOneshotExpression(
    contextId: ContextId,
    oneshotExpression: OneshotExpression
  ): Boolean =
    synchronized {
      contexts
        .get(contextId)
        .map(_.visualizations.addOneshotExpression(oneshotExpression))
        .isDefined
    }

  /** The one-shot expressions that a run of `stack` has to answer.
    *
    * @param id the context id.
    * @param stack the frames the run runs.
    * @return those waiting in the context, none if it shows other frames.
    */
  def waitingOneshotExpressions(
    id: ContextId,
    stack: List[InstrumentFrame]
  ): List[OneshotExpression] =
    synchronized {
      if (isShown(id, stack))
        contexts(id).visualizations.waitingOneshotExpressions
      else Nil
    }

  /** Takes the one-shot expressions of a context whose stack is empty, which
    * the caller then answers.
    *
    * @param id the context id.
    * @return them, none if the stack is not empty or the context does not exist.
    */
  def takeOneshotExpressionsOfEmptyStack(
    id: ContextId
  ): List[OneshotExpression] =
    synchronized {
      contexts
        .get(id)
        .filter(_.stack.isEmpty)
        .map(_.visualizations.takeAllOneshotExpressions())
        .getOrElse(Nil)
    }

  /** Takes the one-shot expressions of a context asked for before a request,
    * which the caller then answers.
    *
    * @param id the context id.
    * @param requestOrder the number of that request.
    * @return them, none if the context does not exist.
    */
  def takeOneshotExpressionsAskedBefore(
    id: ContextId,
    requestOrder: Long
  ): List[OneshotExpression] =
    synchronized {
      contexts
        .get(id)
        .map(_.visualizations.takeOneshotExpressionsAskedBefore(requestOrder))
        .getOrElse(Nil)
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
      params.selections.get(lambdaId).contains(stored.sample.requestedCall) &&
      withinSelections(stored, params.selections)
    }
    pruneDeliveries(state)
    // the body ids hold the module IR: only those of selected lambdas stay
    state.callSampleBodyIds.filterInPlace { case (lambdaId, _) =>
      params.selections.contains(lambdaId)
    }
    if (params.selections.isEmpty) {
      // without selections the runs bind as without sampling
      state.closeCallSampleSession()
    }
    val changed = params.selections.filter { case (lambdaId, call) =>
      !before.get(lambdaId).contains(call)
    }
    state.callSampleGenerations.filterInPlace { case (lambdaId, _) =>
      params.selections.contains(lambdaId)
    }
    changed.keys.foreach { lambdaId =>
      state.lastCallSampleGeneration += 1
      state.callSampleGenerations.update(
        lambdaId,
        state.lastCallSampleGeneration
      )
    }
    changed.nonEmpty
  }

  /** Stamps a replayed entry with what the run proved it current for, if the
    * context still stores it (its identity is unchanged).
    *
    * @param contextId the identifier of the execution context
    * @param lambdaId the lambda
    * @param sample the replayed entry
    * @param bodyMapping what the IR the replay was decided against says
    * @param basis what else the entry rests on then
    */
  def restampReplayed(
    contextId: ContextId,
    lambdaId: ExpressionId,
    sample: StoredSample,
    bodyMapping: BodyMapping,
    basis: SampleBasis
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        if (state.callSampleStore.get(lambdaId).exists(_ eq sample)) {
          sample.bodyMapping = bodyMapping
          sample.basis       = basis
        }
      }
    }

  /** Whether the selected lambdas an entry was counted within are still
    * selected with the same calls: an inner entry goes with its outer
    * selection (Note [A Run Owns One Snapshot] in CallSamplesOfRun).
    */
  private def withinSelections(
    sample: StoredSample,
    selections: Map[ExpressionId, Int]
  ): Boolean =
    sample.ancestorCalls.forall { case (outer, call) =>
      selections.get(outer).contains(call)
    }

  /** Keeps a visualization's delivery record only while its entry is stored
    * (compared by identity: the entries hold guest values).
    */
  private def pruneDeliveries(state: ExecutionContextState): Unit =
    state.callSampleDelivered.filterInPlace { case (_, (_, sample)) =>
      state.callSampleStore.valuesIterator.exists(_ eq sample)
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
            state.callSampleGuard,
            state.callSampleGenerations.toMap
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

  /** Takes the snapshot of a run of the given frames. If the context does not
    * show them any more, its selections are not about them, so the run answers
    * none (Note [A Run Of A Function That Was Left] in ExecuteJob).
    *
    * @param contextId the identifier of the execution context
    * @param stack the frames that are run
    * @return the run's snapshot
    */
  def snapshotCallSamples(
    contextId: ContextId,
    stack: List[InstrumentFrame]
  ): CallSampleSnapshot =
    synchronized {
      val snapshot = snapshotCallSamples(contextId)
      if (isShown(contextId, stack)) snapshot
      else snapshot.copy(params = CallSampleParams.empty, stored = Map())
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
    snapshot.params.selections.get(lambdaId) &&
    // stepped away and back since the snapshot: another selection
    state.callSampleGenerations.get(lambdaId) ==
    snapshot.generations.get(lambdaId)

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
                if stillSelects(state, snapshot, lambdaId) &&
                withinSelections(sample, state.callSampleParams.selections) =>
              state.callSampleStore.update(lambdaId, sample)
              lambdaId
          }
          val kept = replayed.collect {
            case (lambdaId, sample)
                if stillSelects(state, snapshot, lambdaId) &&
                state.callSampleStore.get(lambdaId).exists(_ eq sample) =>
              lambdaId
          }
          pruneDeliveries(state)
          (stored ++ kept).toSet
        case None => Set()
      }
    }

  /** Runs a delivery only while the context stores the given entry for a
    * lambda, under the manager's lock (Note [A Body Visualization Shows The
    * Stored Entry] in CallSamplesOfRun).
    *
    * @return whether it was delivered
    */
  def deliverIfStored(
    contextId: ContextId,
    lambdaId: ExpressionId,
    sample: StoredSample,
    visualizationId: java.util.UUID,
    expressionId: ExpressionId,
    registration: AnyRef
  )(deliver: => Unit): Boolean =
    synchronized {
      contexts.get(contextId) match {
        case Some(state) =>
          val due =
            state.callSampleStore.get(lambdaId).exists(_ eq sample) &&
            !isDeliveredIn(state, visualizationId, registration, sample) &&
            // the registration is checked and the outcome handed over in
            // one critical section of the holder
            state.visualizations.handOverIfCurrent(
              visualizationId,
              expressionId,
              registration
            )(deliver)
          if (due) {
            // recorded once handed over: at most one outcome per
            // registration and stored entry
            state.callSampleDelivered.update(
              visualizationId,
              (registration, sample)
            )
          }
          due
        case None => false
      }
    }

  private def isDeliveredIn(
    state: ExecutionContextState,
    visualizationId: java.util.UUID,
    registration: AnyRef,
    sample: StoredSample
  ): Boolean =
    state.callSampleDelivered.get(visualizationId).exists {
      case (delivered, entry) =>
        (delivered eq registration) && (entry eq sample)
    }

  /** Whether a registration has had its outcome for a stored entry, so that
    * a run need not evaluate it again.
    */
  def isDelivered(
    contextId: ContextId,
    visualizationId: java.util.UUID,
    registration: AnyRef,
    sample: StoredSample
  ): Boolean =
    synchronized {
      contexts
        .get(contextId)
        .exists(isDeliveredIn(_, visualizationId, registration, sample))
    }

  /** Detaches a visualization for a request, unless a later request changed
    * it, and drops its delivery record in the same step (Note [A Body
    * Visualization Shows The Stored Entry] in CallSamplesOfRun).
    *
    * @return whether it was detached
    */
  def detachInRequestOrder(
    contextId: ContextId,
    visualizationId: java.util.UUID,
    expressionId: ExpressionId,
    requestOrder: Long
  ): Boolean =
    synchronized {
      contexts.get(contextId).exists { state =>
        val detached = state.visualizations
          .removeInRequestOrder(visualizationId, expressionId, requestOrder)
        if (detached) state.callSampleDelivered -= visualizationId
        detached
      }
    }

  /** Drops the stored entries of selections a run counts afresh (Note [A
    * Stored Sample Is Replayed Whole Or Not At All] in CallSamplesOfRun).
    *
    * @param contextId the identifier of the execution context
    * @param lambdaIds the lambdas
    */
  def dropStoredSamples(
    contextId: ContextId,
    lambdaIds: collection.Set[ExpressionId]
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        state.callSampleStore --= lambdaIds
        pruneDeliveries(state)
      }
    }

  /** A visualization was detached: its delivery record goes.
    *
    * @param contextId the identifier of the execution context
    * @param visualizationId the visualization
    */
  def forgetDelivery(
    contextId: ContextId,
    visualizationId: java.util.UUID
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach(_.callSampleDelivered -= visualizationId)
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
