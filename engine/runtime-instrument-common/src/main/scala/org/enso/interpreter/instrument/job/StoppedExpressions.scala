package org.enso.interpreter.instrument.job

import org.enso.compiler.core.IR
import org.enso.compiler.core.ir.{Expression, Function, Module => ModuleIr}
import org.enso.compiler.core.ir.module.scope.definition
import org.enso.interpreter.instrument.InstrumentFrame
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.pkg.QualifiedName
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import scala.jdk.OptionConverters.RichOptional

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
   * (`ProgramExecutionSupport.answerWhatHasAValue`). Only a one-shot expression
   * after it is not: it needs the frame at its node, so it is told of the Stop.
   *
   * To get to an entered function, a run executes the callers below it, down to
   * the call. A held run does not evaluate anything of them: it ends at the first
   * node that has no value there. And it ends the program of a caller when it has
   * the call, as the call itself would evaluate the function's stopped nodes
   * (`ObservedProgram`).
   *
   * The user can ask for one node alone ("Run", or "Write" for one that writes).
   * That does not end the hold: the run evaluates the node, what it needs, and
   * what depends on it and had a value, and passes over everything else that has
   * none (`NeededExpressions`). So another writer that was stopped writes nothing,
   * also in a live project, and is still shown as stopped. What is passed over
   * gets a value that stands for its own. Nothing that is evaluated uses it, as
   * what it needs is evaluated too. What is needed for a node that is to run in
   * design mode runs in design mode as well.
   *
   * Whether the context is held is asked once, when the run starts. A request
   * that comes later asks for a run of its own.
   */

  /** Tells the client what a run is going to evaluate of what was stopped. */
  def onRunStart(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    isHeld: Boolean
  )(implicit ctx: RuntimeContext): Unit = {
    val reports = ctx.contextManager.getExpressionReports(contextId)
    reports.foreach(_.runStarts())
    // what became pending since the Stop, for an edit from before it, is
    // stopped too
    if (isHeld) report(contextId, stack)
    else
      reports.foreach { reports =>
        send(
          contextId,
          reports
            .clearStopped()
            .map(_ -> Api.ExpressionUpdate.Payload.Pending(None, None))
        )
      }
  }

  /** Tells the client what a run is going to evaluate of what is stopped, when
    * it evaluates no more than some expressions.
    */
  def onRunOf(contextId: Api.ContextId, needed: Set[ExpressionId])(implicit
    ctx: RuntimeContext
  ): Unit =
    ctx.contextManager.getExpressionReports(contextId).foreach { reports =>
      send(
        contextId,
        reports
          .clearStopped(needed)
          .map(_ -> Api.ExpressionUpdate.Payload.Pending(None, None))
      )
    }

  /** Tells the client what a stopped run leaves unfinished.
    *
    * @param stack the frames of the run, empty if the compilation lock is not
    *              held: then only what the client takes to be pending is told
    */
  def report(contextId: Api.ContextId, stack: List[InstrumentFrame])(implicit
    ctx: RuntimeContext
  ): Unit =
    ctx.contextManager.getExpressionReports(contextId).foreach { reports =>
      val nodes =
        if (stack.nonEmpty && ctx.contextManager.isShown(contextId, stack)) {
          val ids = statementsOf(stack)
          stack.head.cache.runQuery[List[ExpressionId]](
            null,
            cache => ids.filter(id => cache.get(id) == null)
          )
        } else Nil
      send(
        contextId,
        reports.stop(nodes).map { case (id, stopped) =>
          id -> Api.ExpressionUpdate.Payload
            .Stopped(stopped.wasRunning, stopped.written, stopped.canWrite)
        }
      )
    }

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

  /** The ids of the statements of the shown function: for a binding, that of
    * what is bound.
    */
  private def statementsOf(
    stack: List[InstrumentFrame]
  )(implicit ctx: RuntimeContext): List[ExpressionId] =
    shownBody(stack).fold(List[ExpressionId]()) { case (_, statements) =>
      statements.flatMap(nodeOf)
    }

  /** The statements of the function in the top frame, and the IR of its module.
    */
  def shownBody(
    stack: List[InstrumentFrame]
  )(implicit ctx: RuntimeContext): Option[(ModuleIr, List[IR])] =
    for {
      (moduleName, typeName, name) <- shownFunction(stack)
      module <- ctx.executionService.getContext
        .findModule(moduleName)
        .toScala
      ir <- Option(module.getIr)
      method <- ir.bindings.collectFirst {
        case method: definition.Method
            if method.methodName.name == name &&
            isDefinedOn(method, typeName, moduleName) =>
          method
      }
    } yield (ir, statementsOf(method.body))

  private def isDefinedOn(
    method: definition.Method,
    typeName: String,
    moduleName: String
  ): Boolean =
    method.methodReference.typePointer.map(_.name) match {
      case Some(name) =>
        QualifiedName.fromString(typeName).item ==
        QualifiedName.fromString(name).item
      case None => typeName == moduleName
    }

  /** The module, the type and the name of the function in the top frame. */
  private def shownFunction(
    stack: List[InstrumentFrame]
  ): Option[(String, String, String)] =
    stack match {
      case InstrumentFrame(
            Api.StackItem.ExplicitCall(pointer, _, _),
            _,
            _
          ) :: _ =>
        Some((pointer.module, pointer.definedOnType, pointer.name))
      case InstrumentFrame(Api.StackItem.LocalCall(id), _, _) :: caller :: _ =>
        for {
          call <- Option(
            caller.cache
              .runQuery[
                org.enso.interpreter.service.ExecutionService.FunctionCallInfo
              ](
                null,
                _.getCall(id)
              )
          )
          pointer <- Option(call.functionPointer())
        } yield (
          pointer.moduleName().toString,
          pointer.typeName().toString,
          pointer.functionName()
        )
      case _ => None
    }

  private def statementsOf(body: IR): List[IR] =
    body match {
      case lambda: Function.Lambda => statementsOf(lambda.body)
      case block: Expression.Block => block.expressions :+ block.returnValue
      case expression              => List(expression)
    }

  /** The id of a statement: for a binding, that of what is bound. */
  def nodeOf(statement: IR): Option[ExpressionId] =
    statement match {
      case binding: Expression.Binding => binding.expression.getExternalId
      case expression                  => expression.getExternalId
    }
}
