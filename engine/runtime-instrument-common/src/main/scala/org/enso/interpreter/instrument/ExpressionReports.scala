package org.enso.interpreter.instrument

import org.enso.interpreter.instrument.ExpressionReports.Stopped
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import scala.collection.mutable

/** What the client was last told of each expression of a context: that it is
  * pending, or stopped, or its value (Note [What A Stopped Run Leaves] in
  * StoppedExpressions). An expression that is in none was never run.
  */
final class ExpressionReports {

  private val pending = mutable.Set[ExpressionId]()
  private val valued  = mutable.Set[ExpressionId]()
  private val stopped = mutable.Map[ExpressionId, Stopped]()

  /** The expressions whose evaluation has begun and not ended. The client is
    * told of none of them as such.
    */
  private val running = mutable.Set[ExpressionId]()

  /** The expressions that the run under way has evaluated, or taken from the
    * cache. One of `valued` can have its value from an earlier run, which this
    * one computes anew without telling the client before it starts.
    */
  private val finished = mutable.Set[ExpressionId]()

  /** The one of `running` that is not part of another one, or `null`. */
  private var outermost: ExpressionId = _

  /** The expressions that asked whether they may write when they were evaluated
    * last. Kept for the next run, which may be stopped before it comes to them.
    */
  private val writing = mutable.Set[ExpressionId]()

  /** Whether the run under way evaluates nothing that is stopped. */
  private var isHeld = false

  /** The client was told that the expressions are pending. In a held run those
    * that are stopped stay so: the run invalidates the hosts of a call that is
    * picked, and would take one of them for a node that it may evaluate. The
    * client is told again at the end of the run.
    */
  def setPending(ids: Iterable[ExpressionId]): Unit = synchronized {
    val evaluated = if (isHeld) ids.filterNot(stopped.contains) else ids
    valued --= ids
    stopped --= evaluated
    pending ++= evaluated
  }

  /** The evaluation of an expression begins.
    *
    * @return whether no other one was under way: it is not part of another
    *         expression
    */
  def setRunning(id: ExpressionId): Boolean = synchronized {
    val isOutermost = running.isEmpty
    if (isOutermost) outermost = id
    running += id
    valued -= id
    isOutermost
  }

  /** The client has the value, or the error, of an expression.
    *
    * @param hasAsked whether the expression whose evaluation began last, as the
    *                 outermost one, has asked whether it may write
    */
  def setValued(id: ExpressionId, hasAsked: => Boolean): Unit = synchronized {
    pending -= id
    stopped -= id
    valued += id
    finished += id
    if (id == outermost) {
      if (hasAsked) writing += id else writing -= id
      noneRuns()
    } else running -= id
  }

  private def noneRuns(): Unit = {
    running.clear()
    outermost = null
  }

  def isStopped(id: ExpressionId): Boolean = synchronized(stopped.contains(id))

  def isAnyStopped: Boolean = synchronized(stopped.nonEmpty)

  /** Whether the run under way, or the last one, has come to the end of an
    * expression.
    */
  def isFinished(id: ExpressionId): Boolean =
    synchronized(finished.contains(id))

  /** A run starts: nothing is being evaluated yet.
    *
    * @param isHeld whether it evaluates nothing that is stopped (Note [A Stopped
    *               Node Waits To Be Asked For] in StoppedExpressions)
    */
  def runStarts(isHeld: Boolean): Unit = synchronized {
    this.isHeld = isHeld
    finished.clear()
    noneRuns()
  }

  /** The values that the client has are not current any more: the context shows
    * another function, which may be another call of it, or has another
    * environment.
    */
  def forgetValues(): Unit = synchronized {
    valued.clear()
    noneRuns()
  }

  /** Marks what has no value as stopped. What was stopped before stays as it
    * was: it has not run since.
    *
    * @param nodes the nodes of the shown function that have no value in the
    *              cache
    * @param written whether what was being evaluated has written something, if
    *                that is known
    * @param hasAsked whether what was being evaluated has asked whether it may
    *                 write
    * @return what to tell the client of
    */
  def stop(
    nodes: Iterable[ExpressionId],
    written: Option[Boolean],
    hasAsked: Boolean
  ): Map[ExpressionId, Stopped] = synchronized {
    if (outermost != null && hasAsked) writing += outermost
    (pending ++ nodes.filterNot(valued)).foreach { id =>
      if (!stopped.contains(id)) {
        val wasRunning = running.contains(id)
        stopped.update(
          id,
          Stopped(
            wasRunning,
            if (wasRunning) written else Some(false),
            // a part of an expression that writes is not told apart from it
            canWrite = writing(if (wasRunning) outermost else id)
          )
        )
      }
    }
    pending.clear()
    noneRuns()
    stopped.toMap
  }

  /** Takes the marks away, as a run starts that evaluates the expressions.
    *
    * @return those that were stopped, which are pending now
    */
  def clearStopped(): Set[ExpressionId] = synchronized {
    val ids = stopped.keySet.toSet
    stopped.clear()
    pending ++= ids
    ids
  }
}

object ExpressionReports {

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
