package org.enso.interpreter.test.instrument

import org.apache.commons.io.output.TeeOutputStream
import org.enso.common.{LanguageInfo, RuntimeOptions}
import org.enso.interpreter.test.Metadata
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.text.editing.model
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.UUID
import scala.collection.mutable.ListBuffer

/** Sampling one call of a lambda written as an argument (function frames).
  *
  * The IDE shows the body of `prices.map item-> ...` as a frame of nodes, so
  * it asks the engine to report the values of the body's expressions for one
  * chosen call only, and to report how many calls there were.
  */
@scala.annotation.nowarn("msg=multiarg infix syntax")
class RuntimeCallSampleTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  var context: TestContext = _

  class TestContext(packageName: String)
      extends InstrumentTestContext(packageName) {

    val out: ByteArrayOutputStream    = new ByteArrayOutputStream()
    val logOut: ByteArrayOutputStream = new ByteArrayOutputStream()
    protected val context =
      Context
        .newBuilder(LanguageInfo.ID)
        .allowExperimentalOptions(true)
        .allowAllAccess(true)
        .option(RuntimeOptions.PROJECT_ROOT, pkg.root.getAbsolutePath)
        .option(
          RuntimeOptions.LOG_LEVEL,
          java.util.logging.Level.WARNING.getName
        )
        .option(RuntimeOptions.CHECK_CWD, "false")
        .option(RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION, "true")
        .option(RuntimeOptions.ENABLE_PROJECT_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_PROGRESS_REPORT, "false")
        .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_EXECUTION_TIMER, "false")
        .option(RuntimeOptions.STRICT_ERRORS, "false")
        .option(
          RuntimeOptions.DISABLE_IR_CACHES,
          InstrumentTestContext.DISABLE_IR_CACHE
        )
        .option(RuntimeServerInfo.ENABLE_OPTION, "true")
        .option(RuntimeOptions.INTERACTIVE_MODE, "true")
        .logHandler(new TeeOutputStream(logOut, System.err))
        .out(new TeeOutputStream(out, System.err))
        .serverTransport(runtimeServerEmulator.makeServerTransport)
        .build()
  }

  override protected def beforeEach(): Unit = {
    context = new TestContext("Test")
    context.init()
    val Some(Api.Response(_, Api.InitializedNotification())) = context.receive
  }

  override protected def afterEach(): Unit = {
    if (context != null) {
      context.close()
      context.out.reset()
      context = null
    }
  }

  private val moduleName = "Enso_Test.Test.Main"

  /** A test program with an id on each expression the tests look at.
    *
    * @param body the body of `main`, every line indented by four spaces
    * @param ids for each id name, an anchor and the expression's text: the
    *            text is looked for inside the first occurrence of the anchor
    *            at or after the previous id's anchor
    */
  final class Program(body: String, ids: Seq[(String, String, String)]) {
    val code: String     = "from Standard.Base import all\n\nmain =\n" + body
    private val metadata = new Metadata
    val id: Map[String, UUID] = {
      var from = 0
      ids.map { case (name, anchor, text) =>
        val anchorAt = code.indexOf(anchor, from)
        val start    = code.indexOf(text, anchorAt)
        if (anchorAt < 0 || start < 0 || start + text.length > anchorAt + anchor.length) {
          throw new IllegalArgumentException(s"`$text` of `$name` is not in the program")
        }
        from = anchorAt
        name -> metadata.addItem(start, text.length)
      }.toMap
    }
    val contents: String = metadata.appendToCode(code)

    /** The 0-based line and column of the first occurrence of `text`. */
    def position(text: String): model.Position = {
      val at     = code.indexOf(text)
      val before = code.substring(0, at)
      model.Position(
        before.count(_ == '\n'),
        at - before.lastIndexOf('\n') - 1
      )
    }
  }

  /** The map program of the plan.
    *
    * {{{
    * main =
    *     prices = [12.5, 8, 20]
    *     rate = 2
    *     result = prices.map item->
    *         gross = item * rate
    *         gross + 1
    *     result
    * }}}
    */
  private def mapProgram(prices: String = "[12.5, 8, 20]"): Program = {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    new Program(
      s"""    prices = $prices
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("prices", s"prices = $prices", prices),
        ("rate", "rate = 2", "2"),
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("last", "gross + 1", "gross + 1"),
        ("mainLast", "    result\n", "result")
      )
    )
  }

  /** Receives every message up to the end of the next execution. */
  private def receiveExecution(contextId: UUID): List[Api.Response] = {
    val received = ListBuffer[Api.Response]()
    var done     = false
    while (!done) {
      context.receiveWithTimeout(120) match {
        case Some(msg) =>
          received += msg
          msg match {
            case Api.Response(_, Api.ExecutionComplete(`contextId`)) =>
              done = true
            case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) =>
              done = true
            case _ =>
          }
        case None =>
          fail(s"No end of execution; received: ${received.mkString("\n")}")
      }
    }
    received.toList
  }

  private def openAndPush(program: Program, contextId: UUID): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    val mainFile  = context.writeMain(program.contents)
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, program.contents))
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )
    context.send(
      Api.Request(
        requestId,
        Api.PushContextRequest(
          contextId,
          Api.StackItem.ExplicitCall(
            Api.MethodPointer(moduleName, moduleName, "main"),
            None,
            Vector()
          )
        )
      )
    )
    val responses = receiveExecution(contextId)
    responses should contain(
      Api.Response(requestId, Api.PushContextResponse(contextId))
    )
    responses
  }

  /** Attaches a visualization showing the value as text. */
  private def attachToText(
    contextId: UUID,
    expressionId: UUID
  ): (UUID, List[Api.Response]) = {
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          expressionId,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(
              moduleName,
              "x -> x.to_text",
              Vector()
            ),
            moduleName
          )
        )
      )
    )
    val responses = receiveExecution(contextId)
    responses should contain(
      Api.Response(requestId, Api.VisualizationAttached())
    )
    (visualizationId, responses)
  }

  /** The texts a visualization sent, in order. */
  private def visualizationTexts(
    responses: Seq[Api.Response],
    visualizationId: UUID
  ): Seq[String] =
    responses.collect {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(`visualizationId`, _, _),
              data
            )
          ) =>
        new String(data, StandardCharsets.UTF_8)
    }

  /** The value updates sent for an expression. */
  def updatesFor(
    responses: Seq[Api.Response],
    expressionId: UUID
  ): Seq[Api.ExpressionUpdate] =
    responses.collect {
      case Api.Response(None, Api.ExpressionUpdates(_, updates)) =>
        updates.toSeq.filter(u =>
          u.expressionId == expressionId && !u.payload
            .isInstanceOf[Api.ExpressionUpdate.Payload.Pending]
        )
    }.flatten

  private def editFile(
    from: model.Position,
    to: model.Position,
    text: String
  ): Unit = {
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(model.TextEdit(model.Range(from, to), text)),
          execute = true,
          idMap   = None
        )
      )
    )
  }

  it should "compute a binding in a lambda body for every call (cache hazard)" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

    // a visualization on the body's binding makes its value strongly cached
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visMain, attached) =
      attachToText(contextId, program.id("mainLast"))
    visualizationTexts(attached, visMain) shouldEqual Seq("[26.0, 17, 41]")

    val at = program.position("rate = 2")
    editFile(
      model.Position(at.line, at.character + 7),
      model.Position(at.line, at.character + 8),
      "3"
    )
    val responses = receiveExecution(contextId)
    visualizationTexts(responses, visMain) shouldEqual Seq("[38.5, 25, 61]")
    visGross should not be null
  }

  it should "refuse a call sample for an unknown context" in {
    val contextId = UUID.randomUUID()
    val requestId = UUID.randomUUID()
    context.send(
      Api.Request(
        requestId,
        Api.SetCallSampleRequest(contextId, UUID.randomUUID(), Some(2))
      )
    )
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.ContextNotExistError(contextId))
    )
  }

  it should "accept a call sample for a known context" in {
    val contextId = UUID.randomUUID()
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    context.send(
      Api.Request(
        requestId,
        Api.SetCallSampleRequest(contextId, UUID.randomUUID(), Some(2))
      )
    )
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.SetCallSampleResponse(contextId))
    )
    context.receiveNone shouldEqual None
  }
}
