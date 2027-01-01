package org.enso.interpreter.instrument.job

import org.enso.interpreter.instrument.{ExpressionReports, RuntimeCache}
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.runtime.control.ThreadInterruptedException
import org.enso.interpreter.service.ProgramObserver
import org.enso.interpreter.service.ProgramObserver.Evaluation
import org.enso.polyglot.runtime.Runtime.Api

import java.util.UUID
import java.util.function.{BooleanSupplier, UnaryOperator}

/** What a context knows of the program of one of its frames while its guest code
  * runs (Note [What Runs Belongs To A Program] in ExpressionReports).
  *
  * @param contextId the context
  * @param next the call to enter, or `null` for the program of the shown function
  * @param isStopped whether the run was stopped
  * @param isHeld whether the run evaluates nothing that is stopped (Note [A
  *               Stopped Node Waits To Be Asked For] in StoppedExpressions)
  * @param needed all that a held run evaluates, if it was asked for that alone
  * @param writes whether the program may write
  * @param guardCache guards what the program writes to the cache
  */
final private[job] class ObservedProgram(
  contextId: Api.ContextId,
  next: UUID,
  isStopped: BooleanSupplier,
  isHeld: Boolean,
  needed: Option[NeededExpressions],
  writes: Boolean,
  guardCache: UnaryOperator[RuntimeCache.Mutable]
)(implicit ctx: RuntimeContext)
    extends ProgramObserver {

  private val threads = ctx.executionService.getContext.getThreadManager
  private val reports = ctx.contextManager.getExpressionReports(contextId)

  /** Of the shown function only, as the reports are. */
  private var program: ExpressionReports.Program = _

  /** Whether the evaluation of the call to enter has begun. */
  private var isAtCall = false

  /** Whether a held run has the call, and ends the program. */
  @volatile private var hasCall = false

  /** @inheritdoc */
  override def starts(cache: RuntimeCache.Mutable): RuntimeCache.Mutable = {
    threads.setOwnerOfCurrentTask(contextId)
    // Note [A Stop Reaches What Has Not Started] in ExecuteJob
    if (isStopped.getAsBoolean) throw new ThreadInterruptedException()
    val guarded = guardCache.apply(cache)
    if (next == null)
      reports.foreach { reports =>
        program = reports.programStarts(threads.writeLogOfCurrentTask())
      }
    ctx.contextManager.programStarts(contextId, this, writes)
    guarded
  }

  /** @inheritdoc */
  override def evaluates(id: UUID): Evaluation = {
    // what the call is made of has no value in the cache
    if (id == next) isAtCall = true
    val evaluation =
      if (!isHeld || isAtCall) Evaluation.EVALUATE
      else
        needed match {
          case Some(needed) if needed.parts(id) => Evaluation.EVALUATE
          case Some(_)                          => Evaluation.PASS_OVER
          case None if next == null && !reports.exists(_.isStopped(id)) =>
            Evaluation.EVALUATE
          case None => Evaluation.END
        }
    if (evaluation == Evaluation.END) threads.interruptCurrentTask()
    if (evaluation == Evaluation.EVALUATE && next == null)
      reports.foreach(_.setRunning(program, id))
    evaluation
  }

  /** The client has the value of an expression. */
  def setValued(id: UUID): Unit = reports.foreach(_.setValued(program, id))

  /** The call to enter is known, and need not be made. */
  def callIsKnown(): Unit =
    if (isHeld) {
      hasCall = true
      threads.interruptCurrentTask()
    }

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
