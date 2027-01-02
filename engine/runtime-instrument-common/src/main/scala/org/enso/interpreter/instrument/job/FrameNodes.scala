package org.enso.interpreter.instrument.job

import org.enso.compiler.core.IR
import org.enso.compiler.core.ir.{Expression, Function, Module => ModuleIr}
import org.enso.compiler.core.ir.module.scope.definition
import org.enso.compiler.pass.analyse.DependencyInfo
import org.enso.interpreter.instrument.InstrumentFrame
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.service.ExecutionService.FunctionCallInfo
import org.enso.pkg.QualifiedName
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.ExpressionId

import java.util.UUID
import scala.collection.mutable
import scala.jdk.OptionConverters.RichOptional

/** The nodes of the function that a frame shows, in order.
  *
  * @param statements the statements of its body
  * @param module the IR of its module
  */
final private[instrument] class FrameNodes private (
  statements: IndexedSeq[FrameNodes.Statement],
  module: ModuleIr
) {

  /* Note [Nodes And Other Expressions]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The IDE gives an id to every part of the code: to an assignment, to its name
   * and its value, to what is in the value, to the parameters of a function, to
   * their defaults and to the body as a whole. All of these are evaluated, each
   * in another one, and the instrument asks about every one of them.
   *
   * What the user sees as a component, runs, or stops, is a statement. Its id is
   * that of what is bound, or of the line if it binds nothing. Only such a node
   * is passed over, is said to run, to write or to be finished. Anything else is
   * evaluated as ever: an assignment that is passed over leaves its variable
   * empty, and a parameter its argument.
   */

  /** The node that an expression is part of, or is. */
  val nodeOf: Map[ExpressionId, ExpressionId] =
    (for {
      statement <- statements
      node      <- statement.node.toSeq
      part      <- statement.parts
    } yield part -> node).toMap

  val nodes: Seq[ExpressionId] = statements.flatMap(_.node)

  /** Whether nobody can use the value of a node: it is a line that binds nothing
    * and is not the last one.
    */
  def isLine(node: ExpressionId): Boolean = lines(node)

  private lazy val lines: Set[ExpressionId] =
    statements.dropRight(1).filterNot(_.isBinding).flatMap(_.node).toSet

  /** Whether the cache keeps the value of a node. */
  def isBinding(node: ExpressionId): Boolean = bindings(node)

  private lazy val bindings: Set[ExpressionId] =
    statements.filter(_.isBinding).flatMap(_.node).toSet

  /** What each statement uses of the others. The lines of a lambda need not be
    * used by its value, so this looks at every expression in the statement.
    */
  private lazy val uses: IndexedSeq[Set[Int]] = {
    val definedIn = mutable.Map[UUID, Int]()
    statements.zipWithIndex.foreach { case (statement, index) =>
      statement.expressions.foreach(ir => definedIn.update(ir.getId, index))
    }
    val dependencies = DependencyInfo.find(module).dependencies
    statements.zipWithIndex.map { case (statement, index) =>
      val used = mutable.Set[Int]()
      statement.expressions.foreach { ir =>
        dependencies
          .getDirect(new DependencyInfo.Type.Static(ir.getId, ir.getExternalId))
          .foreach(_.foreach {
            case dependency: DependencyInfo.Type.Static =>
              definedIn.get(dependency.id).filter(_ != index).foreach(used.add)
            case _ =>
          })
      }
      used.toSet
    }
  }

  /** Some nodes, and all the nodes that these need. */
  def needed(some: Set[ExpressionId]): Set[ExpressionId] = {
    val found = mutable.Set[Int]()
    val left = mutable.Queue.from(
      statements.indices.filter(statements(_).node.exists(some))
    )
    while (left.nonEmpty) {
      val index = left.dequeue()
      if (found.add(index)) left ++= uses(index)
    }
    found.flatMap(statements(_).node).toSet
  }
}

private[instrument] object FrameNodes {

  final private class Statement(ir: IR) {
    val isBinding: Boolean = ir.isInstanceOf[Expression.Binding]

    /** The id of the node. */
    val node: Option[ExpressionId] =
      ir match {
        case binding: Expression.Binding => binding.expression.getExternalId
        case expression                  => expression.getExternalId
      }
    val expressions: List[IR]    = ir.preorder().toList
    val parts: Set[ExpressionId] = expressions.flatMap(_.getExternalId).toSet
  }

  /** Finds the function in the top frame. To be called under the compilation
    * lock.
    *
    * @param stack the frames, that of the function first
    * @param ids expressions that are in the function: several conversions have
    *            the same type and name
    * @return none if it was not found
    */
  def of(stack: List[InstrumentFrame], ids: => Set[ExpressionId] = Set())(
    implicit ctx: RuntimeContext
  ): Option[FrameNodes] =
    for {
      shown <- shownFunction(stack)
      module <- ctx.executionService.getContext
        .findModule(shown.module)
        .toScala
      ir <- Option(module.getIr)
      methods = ir.bindings.collect {
        case method: definition.Method
            if method.methodName.name == shown.name && shown.isOn(method) =>
          method
      }
      method <- methods match {
        case List(only) => Some(only)
        case several =>
          several
            .find(_.preorder().exists(_.getExternalId.exists(ids)))
            .orElse(several.find(shown.isAt))
      }
    } yield new FrameNodes(
      statementsOf(method.body).map(new Statement(_)).toIndexedSeq,
      ir
    )

  private def statementsOf(body: IR): List[IR] =
    body match {
      case lambda: Function.Lambda => statementsOf(lambda.body)
      case block: Expression.Block => block.expressions :+ block.returnValue
      case expression              => List(expression)
    }

  /** @param start where the code of the function starts, if it is known */
  private case class Shown(
    module: String,
    typeName: String,
    name: String,
    start: Option[Int]
  ) {
    def isOn(method: definition.Method): Boolean =
      method.methodReference.typePointer.map(_.name) match {
        case Some(name) =>
          QualifiedName.fromString(typeName).item ==
          QualifiedName.fromString(name).item
        case None => typeName == module
      }

    def isAt(method: definition.Method): Boolean =
      start.exists(start =>
        Option(method.identifiedLocation)
          .exists(at => at.start <= start && start < at.end)
      )
  }

  private def shownFunction(stack: List[InstrumentFrame]): Option[Shown] =
    stack match {
      case InstrumentFrame(
            Api.StackItem.ExplicitCall(pointer, _, _),
            _,
            _
          ) :: _ =>
        Some(Shown(pointer.module, pointer.definedOnType, pointer.name, None))
      case InstrumentFrame(Api.StackItem.LocalCall(id), _, _) :: caller :: _ =>
        for {
          call <- Option(
            caller.cache.runQuery[FunctionCallInfo](null, _.getCall(id))
          )
          pointer <- ProgramExecutionSupport.toMethodPointer(
            call.functionPointer()
          )
        } yield Shown(
          pointer.module,
          pointer.definedOnType,
          pointer.name,
          Option(
            call.ref.getFunction.getCallTarget.getRootNode.getSourceSection
          ).filter(_.isAvailable).map(_.getCharIndex)
        )
      case _ => None
    }
}
