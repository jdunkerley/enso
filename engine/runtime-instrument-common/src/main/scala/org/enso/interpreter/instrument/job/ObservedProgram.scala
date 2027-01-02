package org.enso.interpreter.instrument.job

import org.enso.interpreter.instrument.{ExpressionReports, RuntimeCache}
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.runtime.control.ThreadInterruptedException
import org.enso.interpreter.service.ProgramObserver
import org.enso.interpreter.service.ProgramObserver.Evaluation
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import java.util.UUID
import java.util.function.{BooleanSupplier, UnaryOperator}

/** What a context knows of the program of one of its frames while its guest code
  * runs (Note [What Runs Belongs To A Program] in ExpressionReports).
  *
  * @param contextId the context
  * @param next the call to enter, or `null` for the program of the shown function
  * @param nodes the nodes of the function, or none if it was not found: then
  *              every expression is taken for one
  * @param selection what the run evaluates
  * @param isStopped whether the run was stopped
  * @param writes whether the program may write
  * @param guardCache guards what the program writes to the cache
  */
final private[job] class ObservedProgram(
  contextId: Api.ContextId,
  next: UUID,
  nodes: Option[FrameNodes],
  selection: ObservedProgram.Selection,
  isStopped: BooleanSupplier,
  writes: Boolean,
  guardCache: UnaryOperator[RuntimeCache.Mutable]
)(implicit ctx: RuntimeContext)
    extends ProgramObserver {
  import ObservedProgram._

  private val threads = ctx.executionService.getContext.getThreadManager
  private val reports = ctx.contextManager.getExpressionReports(contextId)
  private val isHeld  = selection != Everything

  /** Of the shown function only, as the reports are. */
  private var program: ExpressionReports.Program = _

  /** Whether a held run has come to its end, and no node is evaluated any more.
    */
  @volatile private var isAtEnd = false

  /** Whether that is as it has the call to enter. */
  @volatile private var hasCall = false

  /** @inheritdoc */
  override def starts(cache: RuntimeCache.Mutable): RuntimeCache.Mutable = {
    threads.setOwnerOfCurrentTask(contextId)
    // Note [A Stop Reaches What Has Not Started] in ExecuteJob
    if (isStopped.getAsBoolean) throw new ThreadInterruptedException()
    val guarded = guardCache.apply(cache)
    if (next == null)
      reports.foreach { reports =>
        program = reports.programStarts(
          threads.writeLogOfCurrentTask(),
          nodes.map(_.nodeOf)
        )
      }
    ctx.contextManager.programStarts(contextId, this, writes)
    guarded
  }

  /** @inheritdoc */
  override def evaluates(id: UUID, hasValue: Boolean): Evaluation = {
    // the call need not be made, and what comes after it is not for this run
    if (
      isHeld && next != null && hasValue &&
      (id == next || nodeOf(next).contains(id))
    ) callIsKnown()
    if (hasValue) {
      if (isAtEnd) Evaluation.END else Evaluation.EVALUATE
    } else if (!nodeOf(id).contains(id)) {
      // Note [Nodes And Other Expressions] in FrameNodes
      Evaluation.EVALUATE
    } else if (isAtEnd) Evaluation.END
    else {
      val evaluation = ofNode(id)
      if (evaluation == Evaluation.END) end()
      if (evaluation == Evaluation.EVALUATE && program != null)
        reports.foreach(_.nodeStarts(program, id))
      evaluation
    }
  }

  private def ofNode(node: UUID): Evaluation =
    selection match {
      case Everything => Evaluation.EVALUATE
      case UpToStopped =>
        val isToBeStopped =
          if (next == null) reports.exists(_.isStopped(node))
          else !nodeOf(next).contains(node)
        if (isToBeStopped) Evaluation.END
        // it has failed: the client has the error
        else if (next == null && nodes.exists(_.isBinding(node)))
          Evaluation.PASS_OVER
        else Evaluation.EVALUATE
      case Only(needed, asked) =>
        if (needed(node) && !isDoneElsewhere(node, asked)) Evaluation.EVALUATE
        else if (nodes.exists(_.isLine(node))) Evaluation.PASS_OVER_LINE
        else Evaluation.PASS_OVER
    }

  private def nodeOf(id: UUID): Option[UUID] =
    nodes.fold(Option(id))(_.nodeOf.get(id))

  /** The program of an earlier run that was given up can have done what was asked
    * for since this run was made, and a line that binds nothing leaves no value
    * in the cache to tell of it.
    */
  private def isDoneElsewhere(node: UUID, asked: Map[UUID, Long]): Boolean =
    !nodes.exists(_.isBinding(node)) && asked
      .get(node)
      .exists(!ctx.contextManager.isAskedFor(contextId, node, _))

  /** The client has the value of an expression. */
  def setValued(id: UUID): Unit = {
    reports.foreach(_.setValued(program, id))
    selection match {
      case Only(_, asked) =>
        asked.get(id).foreach(ctx.contextManager.isDone(contextId, id, _))
      case _ =>
    }
  }

  /** The call to enter is known, and need not be made. */
  def callIsKnown(): Unit =
    if (isHeld) {
      hasCall = true
      end()
    }

  private def end(): Unit = {
    isAtEnd = true
    threads.interruptCurrentTask()
  }

  /** Whether a held run has come to a node that is stopped. */
  def endedAtStopped: Boolean = isAtEnd && !hasCall

  /** Whether the program was ended because it had done what it was to do. */
  def endedAtCall: Boolean = hasCall && !isStopped.getAsBoolean

  /** @inheritdoc */
  override def ends(): Unit = {
    if (program != null)
      reports.foreach(_.programEnds(program, threads.isInterrupted))
    try {
      if (ctx.contextManager.isLeftToBeStopped(contextId, this))
        ProgramExecutionSupport.endStopped(contextId, Nil)
    } finally {
      ctx.contextManager.programEnds(
        contextId,
        this,
        wasStopped =>
          ctx.endpoint.sendToClient(
            Api.Response(Api.ExecutionEnded(contextId, wasStopped))
          )
      )
    }
  }
}

private[job] object ObservedProgram {

  /** What a run evaluates of the nodes that have no value (Note [A Stopped Node
    * Waits To Be Asked For] in StoppedExpressions).
    */
  sealed trait Selection

  case object Everything extends Selection

  /** The run ends at the first node that is stopped. In a caller of the shown
    * function that is any without a value, before the call. Of what is not stopped
    * and has no value in the cache, it evaluates only the lines that bind nothing:
    * no cache keeps what they gave.
    */
  case object UpToStopped extends Selection

  /** No more than some nodes: the others are passed over.
    *
    * @param needed the nodes
    * @param asked those that the client has asked for, with the numbers of the
    *              requests
    */
  final case class Only(
    needed: Set[ExpressionId],
    asked: Map[ExpressionId, Long]
  ) extends Selection
}
