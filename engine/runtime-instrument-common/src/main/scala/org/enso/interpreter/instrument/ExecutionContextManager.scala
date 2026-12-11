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
      } yield state.stack.push(InstrumentFrame(item))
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
      } yield state.stack.pop()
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

  /** Selects which call of a lambda is sampled, or clears the selection.
    *
    * @param contextId the execution context
    * @param expressionId the id of the lambda expression
    * @param call the 1-based call number, or `None` to clear it
    * @return `false` if the context does not exist
    */
  def setCallSample(
    contextId: ContextId,
    expressionId: ExpressionId,
    call: Option[Int]
  ): Boolean =
    synchronized {
      contexts.get(contextId) match {
        case Some(state) =>
          call match {
            case Some(n) =>
              state.callSamples.update(expressionId, n)
              state.unansweredCallSamples.add(expressionId)
            case None =>
              state.callSamples.remove(expressionId)
              state.unansweredCallSamples.remove(expressionId)
              state.callSampleAsks.remove(expressionId)
          }
          // a selection is found again before it can be forgotten
          state.resolvedCallSamples.remove(expressionId)
          state.answeredCallSamples.remove(expressionId)
          true
        case None => false
      }
    }

  /** Clears the selections of lambdas, as [[setCallSample]] with `None`
    * does for one, unless they changed since they were read: a selection
    * sent again for the same lambda in between is kept.
    *
    * @param contextId the execution context
    * @param snapshot the selections to clear, as [[getCallSamples]] read them
    */
  def removeCallSamples(
    contextId: ContextId,
    snapshot: collection.Map[ExpressionId, Int]
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        snapshot.foreach { case (expressionId, call) =>
          if (state.callSamples.get(expressionId).contains(call)) {
            state.callSamples.remove(expressionId)
            state.unansweredCallSamples.remove(expressionId)
            state.resolvedCallSamples.remove(expressionId)
            state.callSampleAsks.remove(expressionId)
            state.answeredCallSamples.remove(expressionId)
          }
        }
      }
    }

  /** Records that a run found the selected lambdas in a module: from then on
    * a selection is forgotten when its lambda is gone (Note [A Selection Ends
    * With Its Lambda] in ProgramExecutionSupport).
    *
    * @param contextId the execution context
    * @param found the ids of the lambdas found
    */
  def markCallSamplesResolved(
    contextId: ContextId,
    found: collection.Set[ExpressionId]
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        found.foreach { expressionId =>
          if (state.callSamples.contains(expressionId)) {
            state.resolvedCallSamples.add(expressionId)
          }
        }
      }
    }

  /** The selected lambdas of a context that a run has found in a module.
    *
    * @param contextId the execution context
    * @return the ids of the lambdas
    */
  def getResolvedCallSamples(contextId: ContextId): Set[ExpressionId] =
    synchronized {
      contexts
        .get(contextId)
        .map(_.resolvedCallSamples.toSet)
        .getOrElse(Set())
    }

  /** Records that a run sent the samples of selected lambdas (Note [A
    * Selection Is Answered Once] in CallSampler). A selection changed since
    * the run read it stays unanswered.
    *
    * @param contextId the execution context
    * @param answered the call each sample answered, by the lambda's id
    */
  def markCallSamplesAnswered(
    contextId: ContextId,
    answered: collection.Map[ExpressionId, Int]
  ): Unit =
    markCallSamplesAnswered(contextId, answered, getCallSampleAsks(contextId))

  /** The number of times each selection was asked again since it was made
    * ([[markCallSampleUnanswered]]), read when a run starts.
    *
    * @param contextId the execution context
    * @return the count, by the lambda's id
    */
  def getCallSampleAsks(contextId: ContextId): Map[ExpressionId, Long] =
    synchronized {
      contexts
        .get(contextId)
        .map(_.callSampleAsks.toMap)
        .getOrElse(Map())
    }

  /** Records that a run sent the samples of selected lambdas, as the
    * two-argument overload does, but keeps unanswered a selection asked again
    * ([[markCallSampleUnanswered]]) since the run started: the run may have
    * computed the body before the visualization that asked was attached
    * (Note [A Selection Is Answered Once] in CallSampler).
    *
    * @param contextId the execution context
    * @param answered the call each sample answered, by the lambda's id
    * @param asksAtStart [[getCallSampleAsks]] as the run read it when it started
    */
  def markCallSamplesAnswered(
    contextId: ContextId,
    answered: collection.Map[ExpressionId, Int],
    asksAtStart: collection.Map[ExpressionId, Long]
  ): Unit =
    markCallSamplesAnswered(contextId, answered, asksAtStart, answered.keySet)

  /** Records that a run sent the samples of selected lambdas. A selection
    * asked again since the run started stays unanswered only if a
    * visualization that asked is still waiting for a value: one the run has
    * served (it computed the value after the visualization was attached, or
    * the frame keeps it) needs no further run (Note [A Selection Is Answered
    * Once] in CallSampler).
    *
    * @param contextId the execution context
    * @param answered the call each sample answered, by the lambda's id
    * @param asksAtStart [[getCallSampleAsks]] as the run read it when it started
    * @param stillAsked the lambdas whose body has a visualization still
    *                   waiting for a value when the run ended
    */
  def markCallSamplesAnswered(
    contextId: ContextId,
    answered: collection.Map[ExpressionId, Int],
    asksAtStart: collection.Map[ExpressionId, Long],
    stillAsked: collection.Set[ExpressionId]
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        answered.foreach { case (expressionId, call) =>
          val askedSince =
            state.callSampleAsks.getOrElse(expressionId, 0L) !=
            asksAtStart.getOrElse(expressionId, 0L)
          if (
            state.callSamples.get(expressionId).contains(call) &&
            !(askedSince && stillAsked.contains(expressionId))
          ) {
            state.unansweredCallSamples.remove(expressionId)
            state.answeredCallSamples.update(expressionId, call)
          }
        }
      }
    }

  /** The selections that are unanswered only because a visualization asked
    * for them again: a run has answered the selected call, and the selection
    * has not changed since (Note [A Selection Is Answered Once] in
    * CallSampler).
    *
    * @param contextId the execution context
    * @return the selected call, by the lambda's id
    */
  def getAskedCallSamples(contextId: ContextId): Map[ExpressionId, Int] =
    synchronized {
      contexts
        .get(contextId)
        .map { state =>
          state.unansweredCallSamples.iterator
            .flatMap(id => state.callSamples.get(id).map(id -> _))
            .filter { case (id, call) =>
              state.answeredCallSamples.get(id).contains(call)
            }
            .toMap
        }
        .getOrElse(Map())
    }

  /** Takes back the asks of a selection that [[getAskedCallSamples]] gave,
    * if it has not changed since: the values the visualizations that asked
    * need are kept already.
    *
    * @param contextId the execution context
    * @param expressionId the id of the selected lambda
    * @param call the selected call, as [[getAskedCallSamples]] gave it
    */
  def withdrawCallSampleAsks(
    contextId: ContextId,
    expressionId: ExpressionId,
    call: Int
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        if (
          state.callSamples.get(expressionId).contains(call) &&
          state.answeredCallSamples.get(expressionId).contains(call)
        ) {
          state.unansweredCallSamples.remove(expressionId)
        }
      }
    }

  /** Asks for a selection to be answered again by the next run: a
    * visualization of an expression of its body needs the sampled call to
    * run (Note [A Selection Is Answered Once] in CallSampler).
    *
    * @param contextId the execution context
    * @param expressionId the id of the selected lambda
    */
  def markCallSampleUnanswered(
    contextId: ContextId,
    expressionId: ExpressionId
  ): Unit =
    synchronized {
      contexts.get(contextId).foreach { state =>
        if (state.callSamples.contains(expressionId)) {
          state.unansweredCallSamples.add(expressionId)
          state.callSampleAsks.update(
            expressionId,
            state.callSampleAsks.getOrElse(expressionId, 0L) + 1
          )
        }
      }
    }

  /** The selected lambdas of a context that no run has answered yet.
    *
    * @param contextId the execution context
    * @return the ids of the lambdas
    */
  def getUnansweredCallSamples(contextId: ContextId): Set[ExpressionId] =
    synchronized {
      contexts
        .get(contextId)
        .map(_.unansweredCallSamples.toSet)
        .getOrElse(Set())
    }

  /** The sampled call of each selected lambda of a context.
    *
    * @param contextId the execution context
    * @return the selected call by the lambda's expression id
    */
  def getCallSamples(contextId: ContextId): Map[ExpressionId, Int] =
    synchronized {
      contexts.get(contextId).map(_.callSamples.toMap).getOrElse(Map())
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
