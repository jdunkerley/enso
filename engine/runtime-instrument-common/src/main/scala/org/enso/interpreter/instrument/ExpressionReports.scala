package org.enso.interpreter.instrument

import org.enso.interpreter.runtime.state.WriteLog
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import scala.collection.mutable

/** What the client was last told of each expression of a context: that it is
  * pending, or stopped, or its value (Note [What A Stopped Run Leaves] in
  * StoppedExpressions). An expression that is in none was never run.
  */
final class ExpressionReports {
  import ExpressionReports._

  private val pending = mutable.Set[ExpressionId]()
  private val valued  = mutable.Set[ExpressionId]()
  private val stopped = mutable.Map[ExpressionId, Stopped]()

  /* Note [What Runs Belongs To A Program]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The program of a run can outlive it: the job that is given up, because the
   * user runs another node or enters a function, ends at once, and its guest code
   * goes on (#996), maybe in the middle of a write. The next run has started by
   * then, and it is its job that tells of a Stop. It must not say of the node that
   * still writes that it only waited.
   *
   * So what is being evaluated, and the record of what that has written, belong to
   * a program. It has them from the first to the last thing that its guest task
   * does, and nobody else clears them. What an interrupted program was evaluating
   * is kept (`interrupted`) until the client has been told. That is done by the job
   * that waits for the guest thread, or by the program itself if it is the last
   * thing that runs (`ObservedProgram`).
   */

  /** The programs whose guest code has not ended. */
  private val programs = mutable.Set[Program]()

  /** The program of the run under way, or of the last one. */
  private var current: Program = _

  /** What the programs that were interrupted were evaluating, until it is told. */
  private val interrupted = mutable.Map[ExpressionId, Stopped]()

  /** The expressions that asked whether they may write when they were evaluated
    * last. Kept for the next run, which may be stopped before it comes to them.
    */
  private val writing = mutable.Set[ExpressionId]()

  /** The client was told that the expressions are pending. In a held context those
    * that are stopped stay so, with what is known of them: a run invalidates the
    * hosts of a call that is picked, and what depends on a node that is run alone,
    * and must not take them for nodes that it may evaluate. The client is told
    * again when the run starts or ends.
    *
    * @param isHeld whether the context is held (Note [A Stopped Node Waits To Be
    *               Asked For] in StoppedExpressions)
    */
  def setPending(ids: Iterable[ExpressionId], isHeld: Boolean): Unit =
    synchronized {
      val evaluated = if (isHeld) ids.filterNot(stopped.contains) else ids
      valued --= ids
      stopped --= evaluated
      pending ++= evaluated
    }

  /** The expressions that the client takes to be pending. */
  def pendingIds: Set[ExpressionId] = synchronized(pending.toSet)

  /** Those of the expressions whose value the client has. */
  def valuedOf(ids: Iterable[ExpressionId]): Set[ExpressionId] =
    synchronized(ids.filter(valued).toSet)

  /** The guest code of a program begins.
    *
    * @param log what it writes
    */
  def programStarts(log: WriteLog): Program = synchronized {
    val program = new Program(log)
    programs += program
    current = program
    program
  }

  /** The guest code of a program has ended.
    *
    * @param isInterrupted whether by an interrupt
    */
  def programEnds(program: Program, isInterrupted: Boolean): Unit =
    synchronized {
      programs -= program
      if (program.outermost != null) {
        if (program.log.hasAsked) writing += program.outermost
        if (isInterrupted) {
          val written = Option(program.log.hasWritten).map(_.booleanValue)
          // a part of an expression that writes is not told apart from it
          val canWrite = writing(program.outermost)
          program.running.foreach(
            interrupted.update(_, Stopped(true, written, canWrite))
          )
        }
      }
      program.nothingRuns()
    }

  /** The evaluation of an expression begins. */
  def setRunning(program: Program, id: ExpressionId): Unit = synchronized {
    if (program.running.isEmpty) {
      // not part of another one
      program.outermost = id
      program.log.nodeStarts()
    }
    program.running += id
    valued -= id
    interrupted -= id
  }

  /** The client has the value, or the error, of an expression.
    *
    * @param program the program that has evaluated it, or taken it from the cache
    */
  def setValued(program: Program, id: ExpressionId): Unit = synchronized {
    pending -= id
    stopped -= id
    interrupted -= id
    valued += id
    if (program != null) {
      program.finished += id
      if (id == program.outermost) {
        if (program.log.hasAsked) writing += id else writing -= id
        program.nothingRuns()
      } else program.running -= id
    }
  }

  def isStopped(id: ExpressionId): Boolean = synchronized(stopped.contains(id))

  def isAnyStopped: Boolean = synchronized(stopped.nonEmpty)

  /** Whether the run under way, or the last one, has come to the end of an
    * expression. One of `valued` can have its value from an earlier run, which
    * this one computes anew without telling the client before it starts.
    */
  def isFinished(id: ExpressionId): Boolean =
    synchronized(current != null && current.finished(id))

  /** A run starts. */
  def runStarts(): Unit = synchronized { current = null }

  /** The values that the client has are not current any more: the context shows
    * another function, which may be another call of it, or has another
    * environment.
    */
  def forgetValues(): Unit = synchronized(valued.clear())

  /** Marks what has no value as stopped. What was stopped before stays as it
    * was: it has not run since.
    *
    * @param nodes the nodes of the shown function that have no value in the
    *              cache
    * @return what to tell the client of
    */
  def stop(nodes: Iterable[ExpressionId]): Map[ExpressionId, Stopped] =
    synchronized {
      stopped ++= interrupted
      (pending ++ nodes.filterNot(valued)).foreach { id =>
        if (!stopped.contains(id)) {
          val isRunning = programs.exists(_.running(id))
          stopped.update(
            id,
            // one that still runs can write until it has ended
            if (isRunning) Stopped(true, None, canWrite = true)
            else Stopped(false, Some(false), canWrite   = writing(id))
          )
        }
      }
      pending.clear()
      interrupted.clear()
      stopped.toMap
    }

  /** Takes the marks away, as a run starts that evaluates the expressions.
    *
    * @return those that were stopped, which are pending now
    */
  def clearStopped(): Set[ExpressionId] = synchronized {
    clearStopped(stopped.keySet.toSet)
  }

  /** As `clearStopped`, for some of them. */
  def clearStopped(ids: Set[ExpressionId]): Set[ExpressionId] = synchronized {
    val cleared = ids.filter(stopped.contains)
    stopped --= cleared
    pending ++= cleared
    cleared
  }
}

object ExpressionReports {

  /** A program, while its guest code runs. Guarded by the reports.
    *
    * @param log what it writes
    */
  final class Program private[ExpressionReports] (
    private[ExpressionReports] val log: WriteLog
  ) {

    /** The expressions whose evaluation has begun and not ended. */
    private[ExpressionReports] val running = mutable.Set[ExpressionId]()

    /** The one of `running` that is not part of another one, or `null`. */
    private[ExpressionReports] var outermost: ExpressionId = _

    /** The expressions that it has evaluated, or taken from the cache. */
    private[ExpressionReports] val finished = mutable.Set[ExpressionId]()

    private[ExpressionReports] def nothingRuns(): Unit = {
      running.clear()
      outermost = null
    }
  }

  /** @param wasRunning whether the expression was being evaluated
    * @param written whether it has written something, if that is known
    * @param canWrite whether it is one that writes: it asked whether it may
    */
  final case class Stopped(
    wasRunning: Boolean,
    written: Option[Boolean],
    canWrite: Boolean
  )
}
