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

  /** What the programs that were interrupted were evaluating, until it is told,
    * and the nodes that may have been written by one whose values do not count.
    */
  private val interrupted = mutable.Map[ExpressionId, Stopped]()

  /** The nodes that asked whether they may write when they were evaluated
    * last. Kept for the next run, which may be stopped before it comes to them.
    */
  private val writing = mutable.Set[ExpressionId]()

  /** The nodes of the shown function: each of its expressions with the one that
    * it is part of, or is (Note [Nodes And Other Expressions] in FrameNodes).
    */
  private var nodeOf: Map[ExpressionId, ExpressionId] = Map()

  /** Whether those are all of them. An edit brings new ones, and the function may
    * not have been found: then every expression that is not known is taken for a
    * node, so that none that is stopped is run unasked.
    */
  private var knowsNodes = false

  /** The nodes of the shown function, or none if it was not found. */
  private def shows(nodes: Option[Map[ExpressionId, ExpressionId]]): Unit = {
    nodeOf     = nodes.getOrElse(Map())
    knowsNodes = nodes.isDefined
  }

  private def isNode(id: ExpressionId): Boolean =
    nodeOf.get(id).fold(!knowsNodes)(_ == id)

  /** What is known of the node that an expression is part of, if it is stopped. */
  private def stoppedNodeOf(id: ExpressionId): Option[Stopped] =
    nodeOf.get(id).flatMap(stopped.get)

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
      valued --= ids
      ids.foreach { id =>
        if (!nodeOf.contains(id)) knowsNodes = false
        val stays =
          if (isHeld) stopped.get(id).orElse(stoppedNodeOf(id)) else None
        stays match {
          case Some(known) => stopped.update(id, known)
          case None =>
            stopped -= id
            pending += id
        }
      }
    }

  /** The expressions have lost their values, and the client was told that they are
    * pending. What a program computes of them that has begun before is not kept
    * (Note [A Run Writes Nothing That Changed Since It Started] in
    * CallSampleGuard). The client is sent it, but it is not their value.
    *
    * @param isHeld as for `setPending`
    */
  def setInvalidated(ids: Iterable[ExpressionId], isHeld: Boolean): Unit =
    synchronized {
      programs.foreach(_.outdated ++= ids)
      setPending(ids, isHeld)
    }

  /** The nodes that the client takes to be pending, and that are not stopped. */
  def pendingNodes: Set[ExpressionId] =
    synchronized(pending.flatMap(nodeOf.get).filterNot(stopped.contains).toSet)

  /** Those of some nodes whose value the client has. */
  def valuedOf(nodes: Set[ExpressionId]): Set[ExpressionId] =
    synchronized(nodes.filter(valued).filterNot(stopped.contains))

  /** The guest code of a program begins.
    *
    * @param log what it writes
    * @param nodes the nodes of the shown function, or none if it was not found
    */
  def programStarts(
    log: WriteLog,
    nodes: Option[Map[ExpressionId, ExpressionId]]
  ): Program = synchronized {
    shows(nodes)
    val program = new Program(log, nodes.isDefined)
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
      if (program.node != null) {
        if (program.log.hasAsked) writing += program.node
        if (isInterrupted) {
          interrupted.update(
            program.node,
            Stopped(true, program.written, canWrite = writing(program.node))
          )
        }
        program.node = null
      }
    }

  /** The evaluation of a node begins. */
  def nodeStarts(program: Program, node: ExpressionId): Unit = synchronized {
    // if the nodes are not known, a part of one is taken for one as well
    if (program.knowsNodes || program.node == null) {
      program.node = node
      program.log.nodeStarts()
    }
    valued -= node
    interrupted -= node
  }

  /** The client has the value, or the error, of an expression.
    *
    * @param program the program that has evaluated it, or taken it from the cache
    */
  def setValued(program: Program, id: ExpressionId): Unit = synchronized {
    interrupted -= id
    if (program == null || !program.outdated(id)) {
      pending -= id
      stopped -= id
      valued += id
    } else if (id == program.node && program.log.hasAsked) {
      // it can have written for all that
      interrupted.update(id, Stopped(false, program.written, canWrite = true))
    }
    if (program != null) {
      program.finished += id
      if (id == program.node) {
        if (program.log.hasAsked) writing += id else writing -= id
        program.node = null
      }
    }
  }

  def isStopped(id: ExpressionId): Boolean = synchronized(stopped.contains(id))

  /** Whether some node is stopped. A part of one that was told to be pending is no
    * reason to hold anything.
    */
  def isAnyStopped: Boolean = synchronized(stopped.keysIterator.exists(isNode))

  /** Whether the run under way, or the last one, has come to the end of an
    * expression. One of `valued` can have its value from an earlier run, which
    * this one computes anew without telling the client before it starts.
    */
  def isFinished(id: ExpressionId): Boolean =
    synchronized(current != null && current.finished(id))

  /** A run starts.
    *
    * @param nodes as for `programStarts`
    */
  def runStarts(nodes: Option[Map[ExpressionId, ExpressionId]]): Unit =
    synchronized {
      shows(nodes)
      current = null
    }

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
      val (waiting, parts) =
        (pending ++ nodes.filterNot(valued))
          .filterNot(stopped.contains)
          .partition(isNode)
      waiting.foreach { id =>
        val isRunning = programs.exists(_.node == id)
        stopped.update(
          id,
          // one that still runs can write until it has ended
          if (isRunning) Stopped(true, None, canWrite = true)
          else Stopped(false, Some(false), canWrite   = writing(id))
        )
      }
      // a part is told as its node is
      parts.foreach { id =>
        stopped.update(
          id,
          stoppedNodeOf(id)
            .getOrElse(Stopped(false, Some(false), canWrite = false))
        )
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
    val cleared = stopped.keySet.toSet
    stopped.clear()
    pending ++= cleared
    cleared
  }

  /** As `clearStopped`, for some nodes and their parts. */
  def clearStopped(nodes: Set[ExpressionId]): Set[ExpressionId] = synchronized {
    val cleared =
      stopped.keySet.filter(id => nodes(nodeOf.getOrElse(id, id))).toSet
    stopped --= cleared
    pending ++= cleared
    cleared
  }
}

object ExpressionReports {

  /** A program, while its guest code runs. Guarded by the reports.
    *
    * @param log what it writes
    * @param knowsNodes whether the nodes of its function are known
    */
  final class Program private[ExpressionReports] (
    private[ExpressionReports] val log: WriteLog,
    private[ExpressionReports] val knowsNodes: Boolean
  ) {

    /** The node whose evaluation has begun and not ended, or `null`. */
    private[ExpressionReports] var node: ExpressionId = _

    /** Whether the node has written something, if that is known. */
    private[ExpressionReports] def written: Option[Boolean] =
      Option(log.hasWritten).map(_.booleanValue)

    /** The expressions that have lost their values since it began. */
    private[ExpressionReports] val outdated = mutable.Set[ExpressionId]()

    /** The expressions that it has evaluated, or taken from the cache. */
    private[ExpressionReports] val finished = mutable.Set[ExpressionId]()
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
