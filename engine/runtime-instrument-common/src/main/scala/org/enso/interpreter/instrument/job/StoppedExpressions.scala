package org.enso.interpreter.instrument.job

import org.enso.interpreter.instrument.InstrumentFrame
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

/** Tells the client which nodes a stopped run leaves unfinished. */
private[job] object StoppedExpressions {

  /* Note [What A Stopped Run Leaves]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The client is told that an expression is pending when it is invalidated and
   * when its evaluation starts, and then its value. A run that was interrupted
   * sent nothing more, so the node that ran and all that come after it looked as
   * if they were still to come, for good.
   *
   * So at the end of an interrupted run the client is told that they are
   * stopped, and whether each was being evaluated or only waited. They are
   *
   *   - every expression that it was told is pending, as no run is under way that
   *     would change that;
   *   - the nodes of the shown function that have no value, as the first run of
   *     a program tells of no node before it comes to it. Only its statements:
   *     an expression inside one need not ever be evaluated.
   *
   * A node that has its value keeps it, in the client and in the cache, and so
   * does one that failed: the next run does not need the one, and runs the
   * other again as it always does. What was stopped has no value in the cache,
   * also when it was writing: the next run evaluates it, without effects unless
   * it is asked for them (Note [A Stop Reaches What Has Not Started] in
   * ExecuteJob).
   *
   * They are pending again when a run starts that evaluates them.
   */

  /* Note [A Stopped Node Waits To Be Asked For]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Much asks for a run without the user having asked for one: a visualization
   * that is opened, the next rows of a table, an edit from before the Stop whose
   * compilation ends after it. Each would start again what the user has just
   * stopped.
   *
   * So after a Stop the context is held until a request comes that is for the
   * program itself: an edit of it, a recompute, a change of the function that is
   * shown or of the environment (`ExecutionContextManager.resume`). A run in a
   * held context goes as far as the first stopped node and ends there, as if it
   * was stopped again. What comes before has its value, and its visualizations
   * are answered; so are those after it, from the cache
   * (`ProgramExecutionSupport.answerAfterStop`). Only a one-shot expression
   * after it is not: it needs the frame at its node, so it is told of the Stop.
   *
   * A line that binds nothing has no value in the cache, so a run evaluates it
   * again, before it comes to the first stopped node. It writes nothing then, also
   * in a live project: nobody has asked for that. A node that has failed has no
   * value in the cache either. It is left as it is.
   *
   * To get to an entered function, a run executes the callers below it, down to
   * the call. A held run does not evaluate anything of them: it ends at the first
   * node that has no value there. And it ends the program of a caller when it has
   * the call, as the call itself would evaluate the function's stopped nodes
   * (`ObservedProgram`).
   *
   * The user can ask for one node alone ("Run", or "Write" for one that writes).
   * That does not end the hold: the run evaluates the node, what it needs, and
   * what depends on it and had a value, and passes over every other node that has
   * none (`ObservedProgram.Only`, `FrameNodes.needed`). So another writer that was
   * stopped writes nothing, also in a live project, and is still shown as
   * stopped. What depends on the node and was stopped as well waits on. What is
   * passed over gets a value that stands for its own. Nothing that is evaluated
   * uses it, as what it needs is evaluated too.
   *
   * What is needed for a node that is to run in design mode runs in design mode as
   * well, unless a node that is to write needs it too. What depended on the node
   * had been evaluated before the Stop: it is evaluated again in the environment
   * of the project, as it is without a Stop.
   *
   * If the node cannot be found, nothing is run: it stays stopped, and so does
   * everything else. To run the program instead would write what the user has
   * stopped.
   *
   * Whether the context is held is asked once, when the run starts. A request
   * that comes later asks for a run of its own.
   */

  /** Tells the client what a run is going to evaluate of what was stopped.
    *
    * @param nodes the nodes of the shown function, if it was found
    */
  def onRunStart(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    nodes: Option[FrameNodes],
    isHeld: Boolean
  )(implicit ctx: RuntimeContext): Unit = {
    val reports = ctx.contextManager.getExpressionReports(contextId)
    reports.foreach(_.runStarts(nodes.map(_.nodeOf)))
    // what became pending since the Stop, for an edit from before it, is
    // stopped too
    if (isHeld) report(contextId, stack, nodes)
    else
      reports.foreach(reports => sendPending(contextId, reports.clearStopped()))
  }

  /** Tells the client what a run is going to evaluate of what is stopped, when
    * it evaluates no more than some nodes.
    */
  def onRunOf(contextId: Api.ContextId, needed: Set[ExpressionId])(implicit
    ctx: RuntimeContext
  ): Unit =
    ctx.contextManager
      .getExpressionReports(contextId)
      .foreach(reports => sendPending(contextId, reports.clearStopped(needed)))

  /** Tells the client what a stopped run leaves unfinished.
    *
    * @param stack the frames of the run, empty if the compilation lock is not
    *              held: then only what the client takes to be pending is told
    * @param nodes the nodes of the shown function, if it was found
    */
  def report(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    nodes: Option[FrameNodes]
  )(implicit ctx: RuntimeContext): Unit =
    ctx.contextManager.getExpressionReports(contextId).foreach { reports =>
      val unfinished =
        if (stack.nonEmpty && ctx.contextManager.isShown(contextId, stack))
          nodes.fold(Seq[ExpressionId]()) { nodes =>
            stack.head.cache.runQuery[Seq[ExpressionId]](
              null,
              cache => nodes.nodes.filter(id => cache.get(id) == null)
            )
          }
        else Nil
      send(
        contextId,
        reports.stop(unfinished).map { case (id, stopped) =>
          id -> Api.ExpressionUpdate.Payload
            .Stopped(stopped.wasRunning, stopped.written, stopped.canWrite)
        }
      )
    }

  private def sendPending(contextId: Api.ContextId, ids: Set[ExpressionId])(
    implicit ctx: RuntimeContext
  ): Unit =
    send(
      contextId,
      ids.map(_ -> Api.ExpressionUpdate.Payload.Pending(None, None))
    )

  private def send(
    contextId: Api.ContextId,
    updates: Iterable[(ExpressionId, Api.ExpressionUpdate.Payload)]
  )(implicit ctx: RuntimeContext): Unit =
    if (updates.nonEmpty) {
      ctx.endpoint.sendToClient(
        Api.Response(
          Api.ExpressionUpdates(
            contextId,
            updates.map { case (id, payload) =>
              Api.ExpressionUpdate(
                id,
                None,
                None,
                Vector.empty,
                true,
                false,
                payload
              )
            }.toSet
          )
        )
      )
    }
}
