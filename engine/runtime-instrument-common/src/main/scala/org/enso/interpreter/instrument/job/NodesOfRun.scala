package org.enso.interpreter.instrument.job

import org.enso.interpreter.instrument.{
  AskedFor,
  ExpressionExecutionState,
  InstrumentFrame
}
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.runtime.state.ExecutionEnvironment
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import scala.collection.mutable
import scala.jdk.CollectionConverters._

/** What a run evaluates in each of its frames (Note [A Stopped Node Waits To Be
  * Asked For] in StoppedExpressions). Used under the compilation lock.
  *
  * @param contextId the context
  * @param stack the frames, that of the shown function first
  * @param isHeld whether the context is held
  * @param askedFor the nodes that are to be run alone, if it is
  */
final private[job] class NodesOfRun(
  contextId: Api.ContextId,
  stack: List[InstrumentFrame],
  isHeld: Boolean,
  askedFor: Map[ExpressionId, AskedFor]
)(implicit ctx: RuntimeContext) {

  /** By how many calls lead from the frame to the shown function. */
  private val found = mutable.Map[Int, FrameNodes]()

  /** All that the run evaluates of the shown function, if it is not to evaluate
    * the rest.
    */
  private var needed: Option[Set[ExpressionId]] = None

  /** The nodes of the shown function. An entered function can be unknown until its
    * caller has run.
    */
  def shown: Option[FrameNodes] = in(0)

  private def in(calls: Int): Option[FrameNodes] =
    found.get(calls).orElse {
      val nodes = FrameNodes.of(
        stack.drop(calls),
        if (calls == 0) askedFor.keySet else callIn(calls).toSet
      )
      nodes.foreach(found.update(calls, _))
      nodes
    }

  /** The call that is entered from a frame. */
  private def callIn(calls: Int): Option[ExpressionId] =
    stack.lift(calls - 1).map(_.item).collect {
      case Api.StackItem.LocalCall(call) => call
    }

  /** Whether the run evaluates no more than some nodes. */
  def isOfSome: Boolean = needed.isDefined

  /** The nodes of a frame, as far as the run has a use for them. */
  def of(calls: Int): Option[FrameNodes] =
    if (calls == 0 || isHeld) in(calls) else None

  def selection(calls: Int): ObservedProgram.Selection =
    if (!isHeld) ObservedProgram.Everything
    else
      needed match {
        case None => ObservedProgram.UpToStopped
        case Some(nodes) if calls == 0 =>
          ObservedProgram.Only(
            nodes,
            askedFor.map { case (node, entry) =>
              node -> entry.number
            }
          )
        case _ =>
          neededOfCaller(calls).fold[ObservedProgram.Selection](
            ObservedProgram.UpToStopped
          )(ObservedProgram.Only(_, Map()))
      }

  /** What the call that is entered needs, with the node that it is in. */
  private def neededOfCaller(calls: Int): Option[Set[ExpressionId]] =
    for {
      nodes <- in(calls)
      call  <- callIn(calls)
      node  <- nodes.nodeOf.get(call)
    } yield nodes.needed(Set(node))

  /** What a held run evaluates before the first stopped node nobody has asked for:
    * it writes nothing.
    */
  private def writeNothing(run: ExpressionExecutionState#Run): Unit =
    shown.foreach(nodes =>
      run.evaluateIn(
        ExecutionEnvironment.DESIGN,
        nodes.nodes.filterNot(nodes.isBinding).asJava
      )
    )

  /** Finds what the run evaluates, if it is one of some nodes alone. What the
    * client has asked for and is not in the shown function is given up: to run
    * everything in its place would write what is stopped.
    *
    * @param mayWrite whether the run may write
    * @param run has the nodes that are not to write evaluated in an environment
    *            of their own
    */
  def findNeeded(mayWrite: Boolean, run: ExpressionExecutionState#Run): Unit = {
    val (known, unknown) = askedFor.partition { case (node, _) =>
      shown.exists(_.nodeOf.contains(node))
    }
    unknown.foreach { case (node, entry) =>
      ctx.contextManager.isDone(contextId, node, entry.number)
    }
    if (known.isEmpty) {
      if (mayWrite) writeNothing(run)
    } else {
      shown.foreach { nodes =>
        val (requests, dependents) = known.partition(_._2.isRequest)
        val ofRequests             = nodes.needed(requests.keySet)
        needed = Some(
          ofRequests ++ ofOthers(nodes, ofRequests, dependents.keySet)
        )
        // a node that is to write nothing makes nothing else write for it
        if (mayWrite) {
          val (silent, writing) =
            requests.partition(_._2.environment.exists(!_.isOutputEnabled))
          silent.values.flatMap(_.environment).headOption.foreach {
            runSilently(nodes, silent.keySet, writing.keySet, run, _)
          }
        }
      }
    }
  }

  /** What had a value and lost it, as it depends on a node that is asked for or
    * holds a call that is sampled, with what it needs. Without those for which
    * something else that is stopped would have to run.
    */
  private def ofOthers(
    nodes: FrameNodes,
    ofRequests: Set[ExpressionId],
    dependents: Set[ExpressionId]
  ): Set[ExpressionId] = {
    val reports = ctx.contextManager.getExpressionReports(contextId)
    val others =
      (dependents ++ reports.fold(Set[ExpressionId]())(_.pendingNodes)) --
      ofRequests
    def needsNoStopped(all: Set[ExpressionId]): Boolean =
      (all -- ofRequests -- others)
        .forall(node => !reports.exists(_.isStopped(node)))
    val all = nodes.needed(others)
    if (needsNoStopped(all)) all
    else
      others.map(node => nodes.needed(Set(node))).filter(needsNoStopped).flatten
  }

  private def runSilently(
    nodes: FrameNodes,
    silent: Set[ExpressionId],
    writing: Set[ExpressionId],
    run: ExpressionExecutionState#Run,
    environment: ExecutionEnvironment
  ): Unit = {
    val ofCallers =
      if (writing.nonEmpty) Set[ExpressionId]()
      else
        stack.indices.drop(1).flatMap(neededOfCaller(_).toSeq.flatten).toSet
    run.evaluateIn(
      environment,
      (nodes.needed(silent) -- nodes.needed(writing) ++ ofCallers).asJava
    )
  }

  /** The nodes that `findNeeded` has found. */
  def neededOfShown: Set[ExpressionId] = needed.getOrElse(Set())
}
