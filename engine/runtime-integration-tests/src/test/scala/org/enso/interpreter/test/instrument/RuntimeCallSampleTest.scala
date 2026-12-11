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

  /** @param sequential whether commands run one after another; a command can
    *                   interrupt a running execution only when they do not
    */
  class TestContext(packageName: String, sequential: Boolean = true)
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
        .option(
          RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION,
          sequential.toString
        )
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

  override protected def beforeEach(): Unit = startContext(sequential = true)

  private def startContext(sequential: Boolean): Unit = {
    context = new TestContext("Test", sequential)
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

  /** The text with `\n` line ends (see [[Program]]). */
  private def lf(text: String): String = text.replace("\r\n", "\n")

  /** A test program with an id on each expression the tests look at.
    *
    * @param body the body of `main`, every line indented by four spaces
    * @param ids for each id name, an anchor and the expression's text: the
    *            text is looked for inside the first occurrence of the anchor
    *            at or after the previous id's anchor
    * @param header the imports before `main`
    * @param trailer the definitions after `main`
    *
    * The program's text has `\n` line ends whatever the line ends of this
    * source file are: a multi-line literal takes the file's own (`\r\n` in a
    * Windows checkout), while the escaped snippets the tests look for have
    * `\n`. The offsets sent to the runtime are offsets into that text.
    */
  final class Program(
    body: String,
    ids: Seq[(String, String, String)],
    header: String  = "from Standard.Base import all\n",
    trailer: String = ""
  ) {
    val code: String     = lf(header + "\nmain =\n" + body + trailer)
    private val metadata = new Metadata
    val id: Map[String, UUID] = {
      var from = 0
      ids.map { case (name, anchorText, snippet) =>
        val anchor   = lf(anchorText)
        val text     = lf(snippet)
        val anchorAt = code.indexOf(anchor, from)
        val start    = code.indexOf(text, anchorAt)
        if (
          anchorAt < 0 || start < 0 || start + text.length > anchorAt + anchor.length
        ) {
          throw new IllegalArgumentException(
            s"`$text` of `$name` is not in the program"
          )
        }
        from = anchorAt
        name -> metadata.addItem(start, text.length)
      }.toMap
    }
    val contents: String = metadata.appendToCode(code)

    /** The 0-based line and column of the first occurrence of `text`. */
    def position(text: String): model.Position = {
      val at     = code.indexOf(lf(text))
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

  /** Selects a call of a lambda and receives the execution it starts. */
  private def setCallSample(
    contextId: UUID,
    lambdaId: UUID,
    call: Option[Int]
  ): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    context.send(
      Api.Request(
        requestId,
        Api.SetCallSampleRequest(contextId, lambdaId, call)
      )
    )
    val responses = receiveExecution(contextId)
    responses should contain(
      Api.Response(requestId, Api.SetCallSampleResponse(contextId))
    )
    responses
  }

  /** The call samples reported in an execution; checks there is at most one
    * report and that it comes before the end of the execution.
    */
  private def samplesIn(responses: Seq[Api.Response]): Seq[Api.CallSample] = {
    val reports = responses.zipWithIndex.collect {
      case (Api.Response(None, Api.CallSampleUpdate(_, samples)), at) =>
        (samples, at)
    }
    reports.size should be <= 1
    reports.headOption.foreach { case (_, at) =>
      at should be < responses.lastIndexWhere {
        case Api.Response(_, Api.ExecutionComplete(_))  => true
        case Api.Response(_, Api.ExecutionFailed(_, _)) => true
        case _                                          => false
      }
    }
    reports.headOption.map(_._1).getOrElse(Vector())
  }

  /** A program whose `main` holds one lambda written as an argument. */
  private def lambdaProgram(
    prices: String,
    resultLine: String,
    ids: Seq[(String, String, String)]
  ): Program =
    new Program(
      s"""    prices = $prices
         |    rate = 2
         |    result = $resultLine
         |    result
         |""".stripMargin,
      ("prices", s"prices = $prices", prices) +: ids
    )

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

  private def openAndPush(
    program: Program,
    contextId: UUID
  ): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    openAndPushIn(program, contextId)
  }

  /** Opens the program and pushes `main` in an existing context. */
  private def openAndPushIn(
    program: Program,
    contextId: UUID
  ): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    val mainFile  = context.writeMain(program.contents)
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
  ): (UUID, List[Api.Response]) =
    attach(
      contextId,
      expressionId,
      Api.VisualizationExpression.Text(moduleName, "x -> x.to_text", Vector())
    )

  /** Attaches a visualization; an `InFrame` one runs once, in the frame of
    * the expression's next evaluation.
    */
  private def attach(
    contextId: UUID,
    expressionId: UUID,
    expression: Api.VisualizationExpression
  ): (UUID, List[Api.Response]) = {
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          expressionId,
          Api.VisualizationConfiguration(contextId, expression, moduleName)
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
  private def updatesFor(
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

  /** Pushes a stack item and receives the execution it starts. */
  private def push(
    contextId: UUID,
    item: Api.StackItem
  ): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item))
    )
    val responses = receiveExecution(contextId)
    responses should contain(
      Api.Response(requestId, Api.PushContextResponse(contextId))
    )
    responses
  }

  /** Writes and opens a module of the test project. */
  private def openModule(name: String, contents: String): Unit = {
    val requestId = UUID.randomUUID()
    val file      = new java.io.File(context.pkg.sourceDir, s"$name.enso")
    java.nio.file.Files.write(file.toPath, contents.getBytes)
    context.send(Api.Request(requestId, Api.OpenFileRequest(file, contents)))
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )
  }

  /** Receives the acknowledgement of an interrupt and the end of the run it
    * interrupted, in either order.
    */
  private def receiveInterrupted(
    contextId: UUID,
    interrupt: UUID
  ): List[Api.Response] = {
    val received = ListBuffer[Api.Response]()
    def acknowledged = received.contains(
      Api.Response(interrupt, Api.InterruptContextResponse(contextId))
    )
    def ended = received.exists {
      case Api.Response(_, Api.ExecutionComplete(`contextId`))  => true
      case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) => true
      case _                                                    => false
    }
    while (!acknowledged || !ended) {
      context.receiveWithTimeout(60) match {
        case Some(msg) => received += msg
        case None      => fail(s"Not interrupted; received: $received")
      }
    }
    received.toList
  }

  /** Every call sample update in the responses. */
  private def sampleUpdates(responses: Seq[Api.Response]): Seq[Api.Response] =
    responses.collect {
      case r @ Api.Response(None, Api.CallSampleUpdate(_, _)) => r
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

  it should "report the body's values for the sampled call only" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visLast, _)  = attachToText(contextId, program.id("last"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(2))
    updatesFor(responses, program.id("gross")).size shouldEqual 1
    updatesFor(responses, program.id("last")).size shouldEqual 1
    visualizationTexts(responses, visGross) shouldEqual Seq("16")
    visualizationTexts(responses, visLast) shouldEqual Seq("17")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
  }

  it should "report another call when the selection changes" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visLast, _)  = attachToText(contextId, program.id("last"))
    setCallSample(contextId, program.id("lambda"), Some(2))

    val responses = setCallSample(contextId, program.id("lambda"), Some(3))
    updatesFor(responses, program.id("gross")).size shouldEqual 1
    updatesFor(responses, program.id("last")).size shouldEqual 1
    visualizationTexts(responses, visGross) shouldEqual Seq("40")
    visualizationTexts(responses, visLast) shouldEqual Seq("41")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 3, 3, 0, None, Some(3))
    )
    // the expressions before the lambda's host come from the cache
    updatesFor(responses, program.id("prices")) shouldBe empty
    updatesFor(responses, program.id("rate")) shouldBe empty
  }

  it should "sample the last call when the selection is beyond the total" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visLast, _)  = attachToText(contextId, program.id("last"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(10))
    updatesFor(responses, program.id("gross")).size shouldEqual 1
    updatesFor(responses, program.id("last")).size shouldEqual 1
    visualizationTexts(responses, visGross) shouldEqual Seq("40")
    visualizationTexts(responses, visLast) shouldEqual Seq("41")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 10, 3, 0, None, Some(3))
    )
  }

  it should "report zero calls for an empty input" in {
    val program   = mapProgram(prices = "[]")
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    updatesFor(responses, program.id("gross")) shouldBe empty
    updatesFor(responses, program.id("last")) shouldBe empty
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 0, 0, None, None)
    )
  }

  it should "restore the usual behaviour when the selection is cleared" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, _) = attachToText(contextId, program.id("mainLast"))
    setCallSample(contextId, program.id("lambda"), Some(2))

    val responses = setCallSample(contextId, program.id("lambda"), None)
    samplesIn(responses) shouldBe empty
    responses.collect { case Api.Response(None, Api.CallSampleUpdate(_, _)) =>
      ()
    } shouldBe empty
    // the body is not instrumented without a selection
    updatesFor(responses, program.id("gross")) shouldBe empty
    updatesFor(responses, program.id("last")) shouldBe empty
    visualizationTexts(responses, visMain) shouldEqual Seq("[26.0, 17, 41]")
  }

  it should "count one call per element of map_with_index" in {
    val lambda = "index-> item-> item * index"
    val program = lambdaProgram(
      "[12.5, 8, 20]",
      s"prices.map_with_index $lambda",
      Seq(
        ("lambda", lambda, lambda),
        ("body", "item * index", "item * index")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(3))
    visualizationTexts(responses, visBody) shouldEqual Seq("40")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 3, 3, 0, None, Some(3))
    )
  }

  it should "count one call per element of fold" in {
    val lambda = "accumulator-> item-> accumulator + item"
    val program = lambdaProgram(
      "[12.5, 8, 20]",
      s"prices.fold 0 $lambda",
      Seq(
        ("lambda", lambda, lambda),
        ("body", "accumulator + item", "accumulator + item")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(3))
    visualizationTexts(responses, visBody) shouldEqual Seq("40.5")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 3, 3, 0, None, Some(3))
    )
  }

  // `'n/a' * rate` is `'n/an/a'` (Text repeats); `rate * 'n/a'` is a type error
  it should "count a call returning a dataflow error as failed" in {
    val lambda =
      "item->\n        Panic.catch Any (rate * item) c-> Error.throw c.payload"
    val program = lambdaProgram(
      "[12.5, 'n/a', 20]",
      s"prices.map $lambda",
      Seq(("lambda", lambda, lambda))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 2, 1, Some(2), Some(1))
    )
  }

  it should "count a call left by a panic as failed" in {
    val lambda = "item->\n        rate * item"
    val program = lambdaProgram(
      "[12.5, 'n/a', 20]",
      s"prices.map $lambda",
      Seq(("lambda", lambda, lambda), ("body", lambda, "rate * item"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 2, 1, Some(2), Some(1))
    )
    // the sampled call's value is sent although the run fails afterwards
    updatesFor(responses, program.id("body")).size shouldEqual 1
    visualizationTexts(responses, visBody) shouldEqual Seq("25.0")

    // the failed call reports its panic, and nothing else does
    val failed = setCallSample(contextId, program.id("lambda"), Some(2))
    samplesIn(failed) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 2, 1, Some(2), Some(2))
    )
    val bodyUpdates = updatesFor(failed, program.id("body"))
    bodyUpdates.size shouldEqual 1
    bodyUpdates.head.payload shouldBe a[Api.ExpressionUpdate.Payload.Panic]
    visualizationTexts(failed, visBody) shouldBe empty
  }

  it should "not answer a sampled body's expressions from the cache" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visMain, _)  = attachToText(contextId, program.id("mainLast"))
    setCallSample(contextId, program.id("lambda"), Some(2))

    // `prices` does not feed `item * rate` in the dependency graph; the new
    // text has the same length, so the ids in the metadata stay in place
    val at = program.position("[12.5, 8, 20]")
    editFile(
      at,
      model.Position(at.line, at.character + "[12.5, 8, 20]".length),
      "[10.0, 2, 30]"
    )
    val responses = receiveExecution(contextId)
    visualizationTexts(responses, visGross) shouldEqual Seq("4")
    visualizationTexts(responses, visMain) shouldEqual Seq("[21.0, 5, 61]")
  }

  it should "compute every call's own values while a call is sampled" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, _) = attachToText(contextId, program.id("mainLast"))

    // the sampled call's `gross` is offered to the cache; the later calls
    // must not be answered with it
    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    visualizationTexts(responses, visMain) shouldEqual Seq("[26.0, 17, 41]")
    val again = setCallSample(contextId, program.id("lambda"), Some(2))
    visualizationTexts(again, visMain) shouldEqual Seq("[26.0, 17, 41]")
  }

  // Bindings in a lambda are cache preferences when the cache preference
  // analysis reaches the lambda: here, through the binding `f = ...` (it does
  // not look into a call's arguments after the first).
  it should "not answer a sampled body's bindings from the cache" in {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    f = $lambda
         |    result = prices.map f
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("mainLast", "    result" + "\n", "result")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visMain, _)  = attachToText(contextId, program.id("mainLast"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    visualizationTexts(responses, visGross) shouldEqual Seq("25.0")
    visualizationTexts(responses, visMain) shouldEqual Seq("[26.0, 17, 41]")
    val again = setCallSample(contextId, program.id("lambda"), Some(2))
    visualizationTexts(again, visGross) shouldEqual Seq("16")
    visualizationTexts(again, visMain) shouldEqual Seq("[26.0, 17, 41]")
  }

  it should "count a call left by a panic as failed when the host has an id" in {
    // as in the IDE: the panic stops at the node holding the lambda
    val lambda = "item->\n        rate * item"
    val program = lambdaProgram(
      "[12.5, 'n/a', 20]",
      s"prices.map $lambda",
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("body", lambda, "rate * item")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    responses.last shouldEqual context.executionComplete(contextId)
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 2, 1, Some(2), Some(1))
    )
    updatesFor(responses, program.id("body")).size shouldEqual 1
    visualizationTexts(responses, visBody) shouldEqual Seq("25.0")
    // the host holds the panic
    updatesFor(responses, program.id("result")).map(
      _.payload.getClass
    ) shouldEqual Seq(classOf[Api.ExpressionUpdate.Payload.Panic])

    val failed = setCallSample(contextId, program.id("lambda"), Some(2))
    failed.last shouldEqual context.executionComplete(contextId)
    val bodyUpdates = updatesFor(failed, program.id("body"))
    bodyUpdates.size shouldEqual 1
    bodyUpdates.head.payload shouldBe a[Api.ExpressionUpdate.Payload.Panic]
    visualizationTexts(failed, visBody) shouldBe empty
  }

  it should "count an inner lambda within the outer lambda's sampled call" in {
    val inner = "cell->\n            cell * 2"
    val outer = s"row->\n        row.map $inner"
    val program = new Program(
      s"""    rows = [[1, 2], [10, 20, 30]]
         |    result = rows.map $outer
         |    result
         |""".stripMargin,
      Seq(
        ("outer", outer, outer),
        ("inner", inner, inner),
        ("body", "cell * 2", "cell * 2")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val outerOnly = setCallSample(contextId, program.id("outer"), Some(2))
    samplesIn(outerOnly) shouldEqual Seq(
      Api.CallSample(program.id("outer"), 2, 2, 0, None, Some(2))
    )

    // outer call 2 is `[10, 20, 30]`; its inner call 3 is `30`
    val both = setCallSample(contextId, program.id("inner"), Some(3))
    visualizationTexts(both, visBody) shouldEqual Seq("60")
    updatesFor(both, program.id("body")).size shouldEqual 1
    samplesIn(both) should contain theSameElementsAs Seq(
      Api.CallSample(program.id("outer"), 2, 2, 0, None, Some(2)),
      Api.CallSample(program.id("inner"), 3, 3, 0, None, Some(3))
    )

    // outer call 1 is `[1, 2]`: the inner call 3 is clamped to its call 2
    val clamped = setCallSample(contextId, program.id("outer"), Some(1))
    visualizationTexts(clamped, visBody) shouldEqual Seq("4")
    updatesFor(clamped, program.id("body")).size shouldEqual 1
    samplesIn(clamped) should contain theSameElementsAs Seq(
      Api.CallSample(program.id("outer"), 1, 2, 0, None, Some(1)),
      Api.CallSample(program.id("inner"), 3, 2, 0, None, Some(2))
    )
  }

  /** Pops the top of the stack; the execution it starts, if any, is received.
    */
  private def pop(contextId: UUID, executes: Boolean): Unit = {
    val requestId = UUID.randomUUID()
    val response  = Api.Response(requestId, Api.PopContextResponse(contextId))
    context.send(Api.Request(requestId, Api.PopContextRequest(contextId)))
    if (executes) {
      receiveExecution(contextId) should contain(response)
    } else {
      context.receive shouldEqual Some(response)
    }
  }

  it should "not sample a lambda of another module at the same offset" in {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    other = A.run
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("last", "gross + 1", "gross + 1"),
        ("other", "other = A.run", "A.run")
      ),
      header = "from Standard.Base import all\nimport project.A\n"
    )
    // the lambda of module A starts at the same character index as Main's
    val start   = program.code.indexOf(lambda)
    val aLambda = "x->\n        y = x * 1000\n        y + 1"
    val aBefore =
      "from Standard.Base import all\n\nrun =\n    # \n    [1, 2].map "
    val aCode =
      "from Standard.Base import all\n\nrun =\n    # " +
      ("p" * (start - aBefore.length)) + "\n    [1, 2].map " + aLambda + "\n"
    aCode.indexOf(aLambda) shouldEqual start
    val aMetadata = new Metadata
    val idY       = aMetadata.addItem(aCode.indexOf("x * 1000"), 8)
    val idYPlus   = aMetadata.addItem(aCode.indexOf("y + 1"), 5)
    openModule("A", aMetadata.appendToCode(aCode))
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    samplesIn(
      setCallSample(contextId, program.id("lambda"), Some(2))
    ) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )

    // entering A.run from main
    val entered = push(contextId, Api.StackItem.LocalCall(program.id("other")))
    sampleUpdates(entered) shouldBe empty
    updatesFor(entered, idY) shouldBe empty
    updatesFor(entered, idYPlus) shouldBe empty

    // A.run at the bottom of the stack; the selection is still there
    pop(contextId, executes = true)
    pop(contextId, executes = false)
    val explicitly = push(
      contextId,
      Api.StackItem.ExplicitCall(
        Api.MethodPointer("Enso_Test.Test.A", "Enso_Test.Test.A", "run"),
        None,
        Vector()
      )
    )
    sampleUpdates(explicitly) shouldBe empty
    updatesFor(explicitly, idY) shouldBe empty
    updatesFor(explicitly, idYPlus) shouldBe empty
  }

  it should "not sample a lambda of the caller in an entered function" in {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    f = $lambda
         |    result = prices.map f
         |    other = apply prices f
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("last", "gross + 1", "gross + 1"),
        ("other", "other = apply prices f", "apply prices f")
      ),
      trailer = "\napply xs g = xs.map g\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    samplesIn(
      setCallSample(contextId, program.id("lambda"), Some(2))
    ) should not be empty

    // the lambda is called inside `apply`, but it is not `apply`'s lambda
    val entered = push(contextId, Api.StackItem.LocalCall(program.id("other")))
    sampleUpdates(entered) shouldBe empty
    updatesFor(entered, program.id("gross")) shouldBe empty
    updatesFor(entered, program.id("last")) shouldBe empty
  }

  it should "not report an unselected lambda nested in a selected one" in {
    val inner = "cell->\n            cell * 2"
    val outer = s"row->\n        row.map $inner"
    val program = new Program(
      s"""    rows = [[1, 2], [10, 20, 30]]
         |    result = rows.map $outer
         |    result
         |""".stripMargin,
      Seq(
        ("outer", outer, outer),
        ("inner", inner, inner),
        ("body", "cell * 2", "cell * 2")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val outerOnly = setCallSample(contextId, program.id("outer"), Some(2))
    updatesFor(outerOnly, program.id("body")) shouldBe empty
    visualizationTexts(outerOnly, visBody) shouldBe empty
    samplesIn(outerOnly) shouldEqual Seq(
      Api.CallSample(program.id("outer"), 2, 2, 0, None, Some(2))
    )
  }

  it should "count the recursive calls of a lambda in one sample" in {
    val lambda = "n-> if n == 0 then 0 else 1 + (f n-1)"
    val program = new Program(
      s"""    f = $lambda
         |    result = [3].map f
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("body", lambda, "if n == 0 then 0 else 1 + (f n-1)")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    // f 3, f 2, f 1, f 0: four executions of the body
    val first = setCallSample(contextId, program.id("lambda"), Some(1))
    samplesIn(first) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 4, 0, None, Some(1))
    )
    updatesFor(first, program.id("body")).size shouldEqual 1
    visualizationTexts(first, visBody) shouldEqual Seq("3")

    val second = setCallSample(contextId, program.id("lambda"), Some(2))
    samplesIn(second) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 4, 0, None, Some(2))
    )
    updatesFor(second, program.id("body")).size shouldEqual 1
    visualizationTexts(second, visBody) shouldEqual Seq("2")

    val beyond = setCallSample(contextId, program.id("lambda"), Some(9))
    samplesIn(beyond) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 9, 4, 0, None, Some(4))
    )
    updatesFor(beyond, program.id("body")).size shouldEqual 1
    visualizationTexts(beyond, visBody) shouldEqual Seq("0")
  }

  /** Samples a call of a lambda written as `lambda` in `resultLine`, whose
    * body is `body`, and checks the call's value and the total (three calls).
    *
    * The selection names the lambda itself: for `(item-> ...)` that is the
    * lambda inside the parentheses. A group leaves no node in the IR (the
    * lambda keeps its own location and id), so the id of the parenthesised
    * group selects nothing. The block lambda is `mapProgram`'s.
    */
  private def checkShape(
    resultLine: String,
    lambda: String,
    body: String,
    call: Int,
    expected: String
  ): Unit = {
    val program = lambdaProgram(
      "[12.5, 8, 20]",
      resultLine,
      Seq(("lambda", lambda, lambda), ("body", lambda, body))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(call))
    withClue(resultLine) {
      updatesFor(responses, program.id("body")).size shouldEqual 1
      visualizationTexts(responses, visBody) shouldEqual Seq(expected)
      samplesIn(responses) shouldEqual Seq(
        Api.CallSample(program.id("lambda"), call, 3, 0, None, Some(call))
      )
    }
  }

  it should "sample a lambda in parentheses" in {
    checkShape(
      "prices.map (item-> item * rate)",
      "item-> item * rate",
      "item * rate",
      2,
      "16"
    )
  }

  it should "sample a one-line lambda without parentheses" in {
    checkShape(
      "prices.map item-> item * rate",
      "item-> item * rate",
      "item * rate",
      2,
      "16"
    )
  }

  it should "sample a lambda that is not the last argument" in {
    checkShape(
      "prices.map (item-> item * rate) on_problems=..Ignore",
      "item-> item * rate",
      "item * rate",
      2,
      "16"
    )
  }

  it should "sample a curried lambda in parentheses" in {
    checkShape(
      "prices.fold 0 (acc-> item-> acc + item)",
      "acc-> item-> acc + item",
      "acc + item",
      3,
      "40.5"
    )
  }

  it should "send nothing for a sampled run that is interrupted" in {
    // a command can interrupt a running execution only when commands do not
    // wait for each other
    context.close()
    startContext(sequential = false)
    val lambda =
      "item->\n        IO.println \"call\"\n        Thread.sleep 100\n        item * rate"
    val program = new Program(
      s"""    prices = (1.up_to 21).to_vector
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("body", "item * rate", "item * rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))
    // every call is a candidate for call 30; the last one is sampled
    val selected = setCallSample(contextId, program.id("lambda"), Some(30))
    visualizationTexts(selected, visBody) shouldEqual Seq("40")

    // an edit runs the program again (a command that does not wait for the
    // run), which is interrupted while its calls are candidates
    context.out.reset()
    val at = program.position("rate = 2")
    editFile(
      model.Position(at.line, at.character + 7),
      model.Position(at.line, at.character + 8),
      "3"
    )
    val deadline = System.currentTimeMillis() + 60000
    while ("call".r.findAllIn(context.out.toString).size < 3) {
      if (System.currentTimeMillis() > deadline) {
        fail("The run after the edit did not start")
      }
      Thread.sleep(20)
    }
    val interrupt = UUID.randomUUID()
    context.send(
      Api.Request(interrupt, Api.InterruptContextRequest(contextId))
    )
    // the acknowledgement and the end of the interrupted run, in either order
    val interrupted = receiveInterrupted(contextId, interrupt)
    // the interrupted run neither sent its candidate's values nor its counts
    "call".r.findAllIn(context.out.toString).size should be < 40
    updatesFor(interrupted, program.id("body")) shouldBe empty
    visualizationTexts(interrupted, visBody) shouldBe empty
    sampleUpdates(interrupted) shouldBe empty

    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    updatesFor(responses, program.id("body")).size shouldEqual 1
    visualizationTexts(responses, visBody) shouldEqual Seq("3")
    sampleUpdates(responses) shouldEqual Seq(
      Api.Response(
        None,
        Api.CallSampleUpdate(
          contextId,
          Vector(Api.CallSample(program.id("lambda"), 1, 20, 0, None, Some(1)))
        )
      )
    )
  }

  it should "refuse a call below 1" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    setCallSample(contextId, program.id("lambda"), Some(2))

    for (call <- Seq(0, -1)) {
      val requestId = UUID.randomUUID()
      context.send(
        Api.Request(
          requestId,
          Api.SetCallSampleRequest(contextId, program.id("lambda"), Some(call))
        )
      )
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.InvalidCallSampleError(contextId, call))
      )
      context.receiveNone shouldEqual None
    }
    // the selection made before is kept: clearing an unselected id runs the
    // context again from `rate`, which feeds the lambda's host
    val responses = setCallSample(contextId, program.id("rate"), None)
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
  }

  it should "forget the selection of a lambda that an edit removed" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    samplesIn(
      setCallSample(contextId, program.id("lambda"), Some(2))
    ) should not be empty

    // the lambda is replaced: its id is gone
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val from   = program.position(lambda)
    val to = model.Position(
      from.line + 2,
      "        gross + 1".length
    )
    editFile(from, to, "item-> item")
    val removed = receiveExecution(contextId)
    sampleUpdates(removed) shouldBe empty

    // a lambda gets the old id again: it was not selected
    val start = program.code.indexOf(lambda)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(),
          execute = true,
          idMap = Some(
            model.IdMap(
              Vector(
                model.Span(start, start + "item-> item".length) ->
                program.id("lambda")
              )
            )
          )
        )
      )
    )
    val again = receiveExecution(contextId)
    sampleUpdates(again) shouldBe empty
  }

  it should "run a tail-call loop inside a sampled body" in {
    val lambda =
      "item->\n        loop n acc = if n == 0 then acc else\n            @Tail_Call loop n-1 acc+item\n        loop 10000 0"
    val program = lambdaProgram(
      "[1, 2, 3]",
      s"prices.map $lambda",
      Seq(
        ("lambda", lambda, lambda),
        ("body", "loop 10000 0", "loop 10000 0")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val responses = setCallSample(contextId, program.id("lambda"), Some(2))
    responses.last shouldEqual context.executionComplete(contextId)
    visualizationTexts(responses, visBody) shouldEqual Seq("20000")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
  }

  it should "run a sampled lambda that tail-calls itself thousands of times" in {
    val lambda =
      "n-> acc-> if n == 0 then acc else @Tail_Call f n-1 acc+1"
    val program = new Program(
      s"""    f = $lambda
         |    result = [5000].map n-> f n 0
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("body", lambda, "if n == 0 then acc else @Tail_Call f n-1 acc+1"),
        ("mainLast", "    result\n", "result")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, _) = attachToText(contextId, program.id("mainLast"))
    val (visBody, _) = attachToText(contextId, program.id("body"))

    // the sampled call's own tail call runs in place, to report its value
    val first = setCallSample(contextId, program.id("lambda"), Some(1))
    first.last shouldEqual context.executionComplete(contextId)
    visualizationTexts(first, visMain) shouldEqual Seq("[5000]")
    visualizationTexts(first, visBody) shouldEqual Seq("5000")
    samplesIn(first) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 5001, 0, None, Some(1))
    )

    // every call is a candidate; the last one (n = 0) does not tail-call
    val beyond = setCallSample(contextId, program.id("lambda"), Some(9000))
    beyond.last shouldEqual context.executionComplete(contextId)
    visualizationTexts(beyond, visMain) shouldEqual Seq("[5000]")
    visualizationTexts(beyond, visBody) shouldEqual Seq("5000")
    samplesIn(beyond) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 9000, 5001, 0, None, Some(5001))
    )
  }

  // the spec's accepted limit: the calls are counted across every place that
  // calls the lambda, in the order they run
  it should "count a lambda called from two places across both" in {
    val lambda = "item-> item * rate"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    f = $lambda
         |    first = prices.map f
         |    second = [100, 200].map f
         |    second
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("body", lambda, "item * rate")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    // calls 1-3 come from `first`, 4-5 from `second`
    val third = setCallSample(contextId, program.id("lambda"), Some(3))
    visualizationTexts(third, visBody) shouldEqual Seq("40")
    samplesIn(third) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 3, 5, 0, None, Some(3))
    )
    val fourth = setCallSample(contextId, program.id("lambda"), Some(4))
    updatesFor(fourth, program.id("body")).size shouldEqual 1
    visualizationTexts(fourth, visBody) shouldEqual Seq("200")
    samplesIn(fourth) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 4, 5, 0, None, Some(4))
    )
  }

  it should "report the selection a run started with, not a later one" in {
    // the second selection must be able to arrive while the first run is on
    context.close()
    startContext(sequential = false)
    val lambda =
      "item->\n        IO.println \"call\"\n        Thread.sleep 50\n        item * rate"
    val program = new Program(
      s"""    prices = (1.up_to 21).to_vector
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(("lambda", lambda, lambda)),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    samplesIn(
      setCallSample(contextId, program.id("lambda"), Some(2))
    ) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 20, 0, None, Some(2))
    )

    // a run in the live environment is not aborted by the next command, so
    // it goes on under call 2 while the selection changes to call 3
    context.out.reset()
    val second = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          Some(Api.InvalidatedExpressions.All()),
          Some(Api.ExecutionEnvironment.Live()),
          Seq()
        )
      )
    )
    val deadline = System.currentTimeMillis() + 60000
    while ("call".r.findAllIn(context.out.toString).size < 3) {
      if (System.currentTimeMillis() > deadline) {
        fail("The run for call 2 did not start")
      }
      Thread.sleep(20)
    }
    context.send(
      Api.Request(
        second,
        Api.SetCallSampleRequest(contextId, program.id("lambda"), Some(3))
      )
    )
    val received = ListBuffer[Api.Response]()
    while (sampleUpdates(received.toSeq).size < 2) {
      context.receiveWithTimeout(120) match {
        case Some(msg) => received += msg
        case None      => fail(s"Missing call samples; received: $received")
      }
    }
    // the first run's samples are sent after the selection changed to 3
    val updates = sampleUpdates(received.toSeq)
    val changed = received.indexOf(
      Api.Response(second, Api.SetCallSampleResponse(contextId))
    )
    changed should be >= 0
    changed should be < received.indexOf(updates.head)
    updates shouldEqual Seq(
      Api.Response(
        None,
        Api.CallSampleUpdate(
          contextId,
          Vector(Api.CallSample(program.id("lambda"), 2, 20, 0, None, Some(2)))
        )
      ),
      Api.Response(
        None,
        Api.CallSampleUpdate(
          contextId,
          Vector(Api.CallSample(program.id("lambda"), 3, 20, 0, None, Some(3)))
        )
      )
    )
  }

  it should "sample the right lambda after an edit moves it" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visLast, _)  = attachToText(contextId, program.id("last"))
    setCallSample(contextId, program.id("lambda"), Some(2))

    // a longer literal moves the lambda on by two characters
    val at = program.position("rate = 2")
    editFile(
      model.Position(at.line, at.character + 7),
      model.Position(at.line, at.character + 8),
      "200"
    )
    val responses = receiveExecution(contextId)
    updatesFor(responses, program.id("gross")).size shouldEqual 1
    updatesFor(responses, program.id("last")).size shouldEqual 1
    visualizationTexts(responses, visGross) shouldEqual Seq("1600")
    visualizationTexts(responses, visLast) shouldEqual Seq("1601")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
  }

  it should "not answer a sampled lambda's expression from the cache after its call" in {
    // each call returns a function that evaluates `item + 1` later, after
    // the call has ended
    val lambda = "item-> delay (item + 1)"
    val program = new Program(
      s"""    f = $lambda
         |    thunks = [1, 2, 3].map f
         |    result = thunks.map g-> g Nothing
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("self", "(item + 1)", "item"),
        ("body", "(item + 1)", "item + 1"),
        ("mainLast", "    result\n", "result")
      ),
      trailer = "\ndelay ~x = _-> x\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, attached) = attachToText(contextId, program.id("mainLast"))
    visualizationTexts(attached, visMain) shouldEqual Seq("[2, 3, 4]")

    val responses = setCallSample(contextId, program.id("lambda"), Some(2))
    visualizationTexts(responses, visMain) shouldEqual Seq("[2, 3, 4]")
    // evaluated after the calls: the value belongs to no counted call
    updatesFor(responses, program.id("body")) shouldBe empty
    updatesFor(responses, program.id("self")) shouldBe empty
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
  }

  it should "count a selected inner lambda tail-called by the outer one within the outer's call" in {
    val inner = "r-> r.length * 10"
    val outer = s"row->\n        inner = $inner\n        @Tail_Call inner row"
    val program = new Program(
      s"""    rows = [[1, 2], [10, 20, 30]]
         |    result = rows.map $outer
         |    result
         |""".stripMargin,
      Seq(
        ("outer", outer, outer),
        ("inner", inner, inner),
        ("body", inner, "r.length * 10")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))
    setCallSample(contextId, program.id("outer"), Some(2))

    // the inner call 1 of the outer call 2 is `[10, 20, 30]`
    val both = setCallSample(contextId, program.id("inner"), Some(1))
    updatesFor(both, program.id("body")).size shouldEqual 1
    visualizationTexts(both, visBody) shouldEqual Seq("30")
    samplesIn(both) should contain theSameElementsAs Seq(
      Api.CallSample(program.id("outer"), 2, 2, 0, None, Some(2)),
      Api.CallSample(program.id("inner"), 1, 1, 0, None, Some(1))
    )
  }

  it should "stop a map at a panic of a sampled lambda's tail call, as without a selection" in {
    val tail   = "if item > 0 then @Tail_Call fail item else 0"
    val lambda = "item->\n        IO.println \"call\"\n        " + tail
    val program = new Program(
      s"""    prices = [1, 2]
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(("lambda", lambda, lambda), ("tail", tail, tail)),
      trailer = "\nfail x = Panic.throw \"boom \"+x.to_text\n"
    )
    val contextId = UUID.randomUUID()
    context.out.reset()
    openAndPush(program, contextId)
    "call".r.findAllIn(context.out.toString).size shouldEqual 1

    context.out.reset()
    val sampled = setCallSample(contextId, program.id("lambda"), Some(1))
    "call".r.findAllIn(context.out.toString).size shouldEqual 1
    samplesIn(sampled) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 1, 1, Some(1), Some(1))
    )
    val tailUpdates = updatesFor(sampled, program.id("tail"))
    tailUpdates.size shouldEqual 1
    tailUpdates.head.payload shouldBe a[Api.ExpressionUpdate.Payload.Panic]
  }

  it should "keep the warnings of a sampled lambda's tail call" in {
    val lambda = "item-> @Tail_Call f item"
    val program = new Program(
      s"""    f = Warning.attach "warn" (x-> x * 2)
         |    g = $lambda
         |    result = g 21
         |    result
         |""".stripMargin,
      Seq(("lambda", lambda, lambda), ("mainLast", "    result\n", "result"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visWarnings, attached) = attach(
      contextId,
      program.id("mainLast"),
      Api.VisualizationExpression.Text(
        moduleName,
        "x -> (Warning.get_all x).length.to_text",
        Vector()
      )
    )
    visualizationTexts(attached, visWarnings) shouldEqual Seq("1")

    val responses = setCallSample(contextId, program.id("lambda"), Some(1))
    visualizationTexts(responses, visWarnings) shouldEqual Seq("1")
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 1, 1, 0, None, Some(1))
    )
  }

  it should "evaluate in the frame of a sampled lambda's tail expression" in {
    val tail   = "if item > 0 then @Tail_Call helper item else 0"
    val lambda = s"item->\n        $tail"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(("lambda", lambda, lambda), ("tail", tail, tail)),
      trailer = "\nhelper x = x * 2\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visItem, _) = attach(
      contextId,
      program.id("tail"),
      Api.VisualizationExpression.InFrame("item.to_text")
    )

    val responses = setCallSample(contextId, program.id("lambda"), Some(2))
    visualizationTexts(responses, visItem) shouldEqual Seq("8")
    responses.collect {
      case Api.Response(None, failed: Api.VisualizationEvaluationFailed) =>
        failed
    } shouldBe empty
  }

  it should "forget the selection when its id names something else than a lambda" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    samplesIn(
      setCallSample(contextId, program.id("lambda"), Some(2))
    ) should not be empty

    // the lambda is replaced, and its id is given to the new body, a name
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val start  = program.code.indexOf(lambda)
    val from   = program.position(lambda)
    val to     = model.Position(from.line + 2, "        gross + 1".length)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(model.TextEdit(model.Range(from, to), "item-> item")),
          execute = true,
          idMap = Some(
            model.IdMap(
              Vector(
                model.Span(start + 7, start + 11) -> program.id("lambda")
              )
            )
          )
        )
      )
    )
    sampleUpdates(receiveExecution(contextId)) shouldBe empty

    // the id names a lambda again: it was not selected
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(),
          execute = true,
          idMap = Some(
            model.IdMap(
              Vector(model.Span(start, start + 11) -> program.id("lambda"))
            )
          )
        )
      )
    )
    sampleUpdates(receiveExecution(contextId)) shouldBe empty
  }

  it should "not report a sampled lambda called after the run's samples are taken" in {
    val bLambda = "x-> x * 2"
    val aLambda = "item-> item + 1"
    val program = new Program(
      s"""    b = $bLambda
         |    a = $aLambda
         |    first = [5].map b
         |    second = [1, 2].map a
         |    second
         |""".stripMargin,
      Seq(
        ("b", bLambda, bLambda),
        ("bBody", bLambda, "x * 2"),
        ("a", aLambda, aLambda),
        ("aBody", aLambda, "item + 1")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visB, _) = attachToText(contextId, program.id("bBody"))
    setCallSample(contextId, program.id("b"), Some(1))
    // evaluated when `a`'s last call is replayed, after the counting
    attach(
      contextId,
      program.id("aBody"),
      Api.VisualizationExpression.InFrame("b 99")
    )

    val responses = setCallSample(contextId, program.id("a"), Some(10))
    updatesFor(responses, program.id("bBody")).size shouldEqual 1
    visualizationTexts(responses, visB) shouldEqual Seq("10")
    samplesIn(responses) should contain theSameElementsAs Seq(
      Api.CallSample(program.id("b"), 1, 1, 0, None, Some(1)),
      Api.CallSample(program.id("a"), 10, 2, 0, None, Some(2))
    )
  }

  it should "send no samples when the replay of the last call is interrupted" in {
    context.close()
    startContext(sequential = false)
    val lambda = "item-> item * rate"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(("lambda", lambda, lambda), ("body", lambda, "item * rate")),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n",
      trailer =
        "\nslow_text x =\n    IO.println \"vis\"\n    Thread.sleep 3000\n    x.to_text\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attach(
      contextId,
      program.id("body"),
      Api.VisualizationExpression.Text(moduleName, "x -> slow_text x", Vector())
    )
    // every call is a candidate; the last one is replayed after the run
    val selected = setCallSample(contextId, program.id("lambda"), Some(10))
    visualizationTexts(selected, visBody) shouldEqual Seq("40")

    context.out.reset()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          Some(Api.InvalidatedExpressions.All()),
          None,
          Seq()
        )
      )
    )
    val deadline = System.currentTimeMillis() + 60000
    while (!context.out.toString.contains("vis")) {
      if (System.currentTimeMillis() > deadline) {
        fail("The replay did not start")
      }
      Thread.sleep(20)
    }
    val interrupt = UUID.randomUUID()
    context.send(
      Api.Request(interrupt, Api.InterruptContextRequest(contextId))
    )
    val interrupted = receiveInterrupted(contextId, interrupt)
    sampleUpdates(interrupted) shouldBe empty
    // the replayed call's values are dropped with its counts
    updatesFor(interrupted, program.id("body")) shouldBe empty
    visualizationTexts(interrupted, visBody) shouldBe empty
  }

  it should "run a sampled lambda's tail call that needs the caller's frame as without a selection" in {
    val tail   = "@Tail_Call Debug.eval \"item * 2\""
    val lambda = s"item-> $tail"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("tail", lambda, tail),
        ("mainLast", "    result\n", "result")
      ),
      header =
        "from Standard.Base import all\nimport Standard.Base.Runtime.Debug\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visResult, attached) = attachToText(contextId, program.id("mainLast"))
    visualizationTexts(attached, visResult) shouldEqual Seq("[25.0, 16, 40]")
    val (visTail, _) = attachToText(contextId, program.id("tail"))

    // call 1 is a candidate, call 2 is sampled, call 3 is skipped
    val sampled = setCallSample(contextId, program.id("lambda"), Some(2))
    visualizationTexts(sampled, visResult) shouldEqual Seq("[25.0, 16, 40]")
    visualizationTexts(sampled, visTail) shouldEqual Seq("16")
    samplesIn(sampled) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
  }

  it should "drop a tail call's warnings in a caller's loop as without a selection" in {
    val inner = "item-> @Tail_Call f item"
    val program = new Program(
      s"""    f = Warning.attach "warn" (x-> x * 2)
         |    result = [1].map (i-> @Tail_Call apply ($inner) i)
         |    result
         |""".stripMargin,
      Seq(("inner", inner, inner), ("mainLast", "    result\n", "result")),
      trailer = "\napply h x = @Tail_Call h x\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visResult, attached) = attach(
      contextId,
      program.id("mainLast"),
      Api.VisualizationExpression.Text(
        moduleName,
        "x -> x.to_text + \" \" + (Warning.get_all x).length.to_text",
        Vector()
      )
    )
    val unsampled = visualizationTexts(attached, visResult)
    unsampled.size shouldEqual 1

    val sampled = setCallSample(contextId, program.id("inner"), Some(1))
    visualizationTexts(sampled, visResult) shouldEqual unsampled
    samplesIn(sampled) shouldEqual Seq(
      Api.CallSample(program.id("inner"), 1, 1, 0, None, Some(1))
    )
  }

  it should "not count a sampled lambda called by a visualization in the sampled call" in {
    val bLambda = "x-> x * 2"
    val aLambda = "item-> item + 1"
    val program = new Program(
      s"""    b = $bLambda
         |    a = $aLambda
         |    first = [5].map b
         |    second = [1, 2].map a
         |    second
         |""".stripMargin,
      Seq(
        ("b", bLambda, bLambda),
        ("bBody", bLambda, "x * 2"),
        ("a", aLambda, aLambda),
        ("aBody", aLambda, "item + 1")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visB, _) = attachToText(contextId, program.id("bBody"))
    setCallSample(contextId, program.id("b"), Some(1))
    // evaluated in `a`'s sampled call, while the run is counting
    attach(
      contextId,
      program.id("aBody"),
      Api.VisualizationExpression.InFrame("b 99")
    )

    val responses = setCallSample(contextId, program.id("a"), Some(1))
    updatesFor(responses, program.id("bBody")).size shouldEqual 1
    visualizationTexts(responses, visB) shouldEqual Seq("10")
    samplesIn(responses) should contain theSameElementsAs Seq(
      Api.CallSample(program.id("b"), 1, 1, 0, None, Some(1)),
      Api.CallSample(program.id("a"), 1, 2, 0, None, Some(1))
    )
  }

  /** The map program with a node after the host that does not depend on it.
    *
    * {{{
    * main =
    *     prices = [12.5, 8, 20]
    *     rate = 2
    *     result = prices.map item->
    *         gross = item * rate
    *         gross + 1
    *     other = 5
    *     result
    * }}}
    */
  private def hostProgram: Program = {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    other = 5
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("last", "gross + 1", "gross + 1"),
        ("other", "other = 5", "5"),
        ("mainLast", "    result\n", "result")
      )
    )
  }

  /** Opens the host program and samples call 2, as the IDE does when a
    * frame is opened and stepped to the second call.
    */
  private def sampledHost(contextId: UUID): Program = {
    val program = hostProgram
    openAndPush(program, contextId)
    samplesIn(
      setCallSample(contextId, program.id("lambda"), Some(2))
    ) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
    program
  }

  // Note [A Run That Takes The Host From The Cache Reports Nothing]: what the
  // IDE does after a frame shows its values must not turn the frame to "not
  // run" (totalCalls 0) or leave a body node's visualization without a value
  it should "report nothing for a recompute that answers the host from the cache" in {
    val contextId = UUID.randomUUID()
    sampledHost(contextId)

    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    sampleUpdates(receiveExecution(contextId)) shouldBe empty
  }

  it should "report nothing for a visualization attached outside the sampled lambda" in {
    val contextId = UUID.randomUUID()
    val program   = sampledHost(contextId)

    val (visMain, attached) = attachToText(contextId, program.id("mainLast"))
    visualizationTexts(attached, visMain) shouldEqual Seq("[26.0, 17, 41]")
    sampleUpdates(attached) shouldBe empty
  }

  it should "send the sampled call's value to a visualization attached to a body node" in {
    val contextId = UUID.randomUUID()
    val program   = sampledHost(contextId)
    val earlier   = Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))

    // Note [The Sampled Call's Values Are Kept]: served without a run
    val (visGross, gross) = attachServed(contextId, program.id("gross"))
    samplesIn(gross).foreach(_ shouldEqual earlier)
    visualizationTexts(gross, visGross) shouldEqual Seq("16")

    val (visLast, last) = attachServed(contextId, program.id("last"))
    samplesIn(last).foreach(_ shouldEqual earlier)
    visualizationTexts(last, visLast) shouldEqual Seq("17")
    furtherRuns(contextId) shouldEqual 0

    // the run that answered the visualizations does not start another one
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    val recomputed = receiveExecution(contextId)
    sampleUpdates(recomputed) shouldBe empty
    visualizationTexts(recomputed, visGross) shouldBe empty
    context.receiveNone shouldEqual None
  }

  it should "report nothing for an edit of a line below the host" in {
    val contextId = UUID.randomUUID()
    val program   = sampledHost(contextId)

    val at = program.position("other = 5")
    editFile(
      model.Position(at.line, at.character + 8),
      model.Position(at.line, at.character + 9),
      "6"
    )
    sampleUpdates(receiveExecution(contextId)) shouldBe empty
  }

  // D4: the failing body expression of `bad` was shown as a plain value
  it should "report a failing body expression only as a panic" in {
    val lambda = "item->\n        rate * item"
    val program = lambdaProgram(
      "[12.5, 'n/a', 20]",
      s"prices.map $lambda",
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("body", lambda, "rate * item")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val body = program.id("body")
    val message =
      "Type error: expected `that` to be Integer, but got Text."

    val first = setCallSample(contextId, program.id("lambda"), Some(1))
    updatesFor(first, body).map(_.payload) shouldEqual Seq(
      Api.ExpressionUpdate.Payload.Value()
    )

    // as the host gets it, with the body where the panic started
    val failed = setCallSample(contextId, program.id("lambda"), Some(2))
    updatesFor(failed, body).map(_.payload) shouldEqual Seq(
      Api.ExpressionUpdate.Payload
        .Panic(message, Seq(body, program.id("result")))
    )
    updatesFor(failed, program.id("result")).map(_.payload) shouldEqual Seq(
      Api.ExpressionUpdate.Payload.Panic(message, Seq(program.id("result")))
    )

    // the host is a panic, so it is never cached and runs again: the body
    // is the sampled call's panic again, never a plain value
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    updatesFor(receiveExecution(contextId), body).map(_.payload).foreach {
      _ shouldEqual Api.ExpressionUpdate.Payload
        .Panic(message, Seq(body, program.id("result")))
    }

    // runs that do not sample the call say nothing about the body
    updatesFor(
      setCallSample(contextId, program.id("lambda"), None),
      body
    ) shouldBe empty
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    updatesFor(receiveExecution(contextId), body) shouldBe empty
  }

  /** Receives messages until the samples include one for the lambda and the
    * execution that sent them has completed; fails on a timeout.
    */
  private def receiveUntilSampled(
    contextId: UUID,
    lambdaId: UUID
  ): List[Api.Response] = {
    val received = ListBuffer[Api.Response]()
    def sampled = received.exists {
      case Api.Response(None, Api.CallSampleUpdate(_, samples)) =>
        samples.exists(_.expressionId == lambdaId)
      case _ => false
    }
    def completedAfter = sampled && (received.last match {
      case Api.Response(_, Api.ExecutionComplete(`contextId`)) => true
      case _                                                   => false
    })
    while (!completedAfter) {
      context.receiveWithTimeout(60) match {
        case Some(msg) => received += msg
        case None      => fail(s"No sample; received: ${received.mkString("\n")}")
      }
    }
    received.toList
  }

  // D5: a frame saved open sends its selection while the project starts
  it should "answer a selection made before the context's stack is pushed" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    context.send(
      Api.Request(
        requestId,
        Api.SetCallSampleRequest(contextId, program.id("lambda"), Some(2))
      )
    )
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.SetCallSampleResponse(contextId))
    )

    val responses = openAndPushIn(program, contextId)
    samplesIn(responses) shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
    updatesFor(responses, program.id("gross")).size shouldEqual 1
  }

  it should "answer a selection made before the context's first run" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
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
    // the selection follows the push at once, as the IDE sends them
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
    context.send(
      Api.Request(
        requestId,
        Api.SetCallSampleRequest(contextId, program.id("lambda"), Some(2))
      )
    )

    val responses = receiveUntilSampled(contextId, program.id("lambda"))
    responses should contain(
      Api.Response(requestId, Api.SetCallSampleResponse(contextId))
    )
    // what the runs still to come send does not contradict the sample
    val rest = Iterator
      .continually(context.receiveWithTimeout(5))
      .takeWhile(_.isDefined)
      .flatten
      .toList
    sampleUpdates(responses ++ rest)
      .collect { case Api.Response(_, Api.CallSampleUpdate(_, samples)) =>
        samples
      }
      .flatten
      .distinct shouldEqual Seq(
      Api.CallSample(program.id("lambda"), 2, 3, 0, None, Some(2))
    )
  }

  it should "keep a selection whose id no module holds yet" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

    // the id the IDE gives the lambda reaches the runtime after the selection
    val later = UUID.randomUUID()
    sampleUpdates(setCallSample(contextId, later, Some(2))) shouldBe empty

    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val start  = program.code.indexOf(lambda)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(),
          execute = true,
          idMap = Some(
            model.IdMap(
              Vector(model.Span(start, start + lambda.length) -> later)
            )
          )
        )
      )
    )
    samplesIn(receiveUntilSampled(contextId, later)) shouldEqual Seq(
      Api.CallSample(later, 2, 3, 0, None, Some(2))
    )
  }

  /** The map program with a body that prints `call` each time it runs. */
  private def countedMapProgram: Program = {
    val lambda =
      "item->\n        IO.println \"call\"\n        gross = item * rate\n        gross + 1"
    new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("last", "gross + 1", "gross + 1")
      )
    )
  }

  /** Attaches a text visualization whose value the runtime has without a
    * run, and receives its first value.
    */
  private def attachServed(
    contextId: UUID,
    expressionId: UUID
  ): (UUID, List[Api.Response]) = {
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.AttachVisualization(
          visualizationId,
          expressionId,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression
              .Text(moduleName, "x -> x.to_text", Vector()),
            moduleName
          )
        )
      )
    )
    val received = ListBuffer[Api.Response]()
    while (visualizationTexts(received.toList, visualizationId).isEmpty) {
      context.receiveWithTimeout(60) match {
        case Some(msg) => received += msg
        case None      => fail(s"No value; received: ${received.mkString("\n")}")
      }
    }
    (visualizationId, received.toList)
  }

  /** How many times the lambda's body ran since the output was reset. */
  private def bodyRuns: Int =
    context.out
      .toString(StandardCharsets.UTF_8)
      .linesIterator
      .count(_ == "call")

  /** Receives what follows an action until nothing comes for two seconds;
    * returns how many executions ended in that time.
    */
  private def furtherRuns(contextId: UUID): Int = {
    var ended = 0
    var next  = context.receiveWithTimeout(2)
    while (next.isDefined) {
      next.foreach {
        case Api.Response(_, Api.ExecutionComplete(`contextId`)) => ended += 1
        case _                                                   =>
      }
      next = context.receiveWithTimeout(2)
    }
    ended
  }

  // N5: one step of the stepper evaluates the host once, whatever else the
  // IDE does around it
  it should "evaluate the host once per selection" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")

    // select: one evaluation, and no run after it
    context.out.reset()
    samplesIn(setCallSample(contextId, lambda, Some(1))) shouldEqual Seq(
      Api.CallSample(lambda, 1, 3, 0, None, Some(1))
    )
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3

    // a recompute after it takes the host from the cache
    context.out.reset()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    sampleUpdates(receiveExecution(contextId)) shouldBe empty
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 0

    // a visualization attached to a body node after the selection's run
    // shows the sampled call's value without running the host again
    context.out.reset()
    val (visGross, attached) = attachServed(contextId, program.id("gross"))
    visualizationTexts(attached, visGross) shouldEqual Seq("25.0")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 0

    // a step with the visualization attached: one evaluation, and its value
    context.out.reset()
    val stepped = setCallSample(contextId, lambda, Some(2))
    samplesIn(stepped) shouldEqual Seq(
      Api.CallSample(lambda, 2, 3, 0, None, Some(2))
    )
    visualizationTexts(stepped, visGross) shouldEqual Seq("16")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3

    // and back, with a second visualization attached before the step
    val (visLast, _) = attachServed(contextId, program.id("last"))
    furtherRuns(contextId) shouldEqual 0
    context.out.reset()
    val back = setCallSample(contextId, lambda, Some(1))
    visualizationTexts(back, visGross) shouldEqual Seq("25.0")
    visualizationTexts(back, visLast) shouldEqual Seq("26.0")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3
  }

  it should "evaluate the host once for a selection with a body visualization attached first" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")

    // without a selection the body reports nothing
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    furtherRuns(contextId)
    context.out.reset()
    val selected = setCallSample(contextId, lambda, Some(3))
    samplesIn(selected) shouldEqual Seq(
      Api.CallSample(lambda, 3, 3, 0, None, Some(3))
    )
    visualizationTexts(selected, visGross) shouldEqual Seq("40")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3
  }

  // N5: a step that comes while the run of the step before it is going.
  // That run is not stopped (its guest code finishes, which takes about 9 ms
  // on 100,000 elements once compiled); only the latest selection is answered
  it should "answer only the latest selection when the selection changes during a run" in {
    // a command can abort a running execution only when commands do not wait
    // for each other
    context.close()
    startContext(sequential = false)
    val lambda =
      "item->\n        IO.println \"call\"\n        Thread.sleep 100\n        item * rate"
    val program = new Program(
      s"""    prices = (1.up_to 21).to_vector
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("body", "item * rate", "item * rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)

    // the run for call 20 is under way ...
    context.out.reset()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.SetCallSampleRequest(contextId, program.id("lambda"), Some(20))
      )
    )
    val deadline = System.currentTimeMillis() + 60000
    while (bodyRuns < 3) {
      if (System.currentTimeMillis() > deadline) {
        fail("The run for call 20 did not start")
      }
      Thread.sleep(20)
    }
    // ... when the next step comes: only this one answers
    val stepped = setCallSample(contextId, program.id("lambda"), Some(1))
    Thread.sleep(5000)
    val rest = ListBuffer[Api.Response]()
    var next = context.receiveWithTimeout(2)
    while (next.isDefined) {
      rest ++= next
      next = context.receiveWithTimeout(2)
    }
    sampleUpdates(stepped ++ rest) shouldEqual Seq(
      Api.Response(
        None,
        Api.CallSampleUpdate(
          contextId,
          Vector(Api.CallSample(program.id("lambda"), 1, 20, 0, None, Some(1)))
        )
      )
    )
    // the superseded run's 20 calls and this run's 20
    bodyRuns should be <= 40
  }

  // Benchmark (function frames on a large input). Not a test: it runs only
  // with ENSO_CALL_SAMPLE_BENCH set, and prints its numbers, e.g.
  //   ENSO_CALL_SAMPLE_BENCH=1 sbt "runtime-integration-tests/testOnly
  //     *RuntimeCallSampleTest -- -z benchmark"
  private val benchmarkEnabled = sys.env.contains("ENSO_CALL_SAMPLE_BENCH")

  /** The map of 100,000 elements with a two-line body; `host_of` prints
    * `host` each time the host expression is evaluated.
    */
  private def benchmarkProgram(size: Int): Program = {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    new Program(
      s"""    prices = 0.up_to $size . to_vector
         |    rate = 2
         |    result = (host_of prices).map $lambda
         |    result
         |""".stripMargin,
      Seq(
        (
          "result",
          s"(host_of prices).map $lambda",
          s"(host_of prices).map $lambda"
        ),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("last", "gross + 1", "gross + 1")
      ),
      trailer = "\nhost_of xs =\n    IO.println \"host\"\n    xs\n"
    )
  }

  /** How many times the output says `text`. */
  private def outputCount(text: String): Int =
    context.out.toString(StandardCharsets.UTF_8).linesIterator.count(_ == text)

  /** Runs an action a few times after a warm-up and prints its wall time.
    *
    * @param action sends a request and receives every message up to the end
    *               of the last execution it causes
    */
  private def measure(name: String, warmUp: Int = 3, runs: Int = 5)(
    action: => List[Api.Response]
  ): Unit = {
    /* receives the messages of any further run the action started; returns
     * how many runs ended */
    def drain(): Int = {
      var ended = 0
      var next  = context.receiveWithTimeout(2)
      while (next.isDefined) {
        next.foreach {
          case Api.Response(_, Api.ExecutionComplete(_)) => ended += 1
          case _                                         =>
        }
        next = context.receiveWithTimeout(2)
      }
      ended
    }
    (1 to warmUp).foreach { _ =>
      val _ = action
      drain()
    }
    val times     = ListBuffer[Double]()
    val hosts     = ListBuffer[Int]()
    var extraRuns = 0
    (1 to runs).foreach { _ =>
      context.out.reset()
      val start = System.nanoTime()
      val _     = action
      times += (System.nanoTime() - start) / 1e6
      extraRuns += drain()
      hosts += outputCount("host")
    }
    val sorted = times.sorted
    println(
      f"BENCH $name%-44s median ${sorted(sorted.size / 2)}%8.1f ms  min ${sorted.head}%8.1f ms  host evaluations per action ${hosts
        .mkString(",")}  extra runs $extraRuns"
    )
  }

  private def benchmark(name: String)(body: => Unit): Unit =
    if (benchmarkEnabled) it should name in body
    else ignore should name in body

  benchmark("benchmark sampling a 100,000-element map") {
    val size      = 100000
    val program   = benchmarkProgram(size)
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

    def recomputeHost(): List[Api.Response] = {
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.RecomputeContextRequest(
            contextId,
            Some(
              Api.InvalidatedExpressions.Expressions(
                Vector(program.id("result")),
                "benchmark"
              )
            ),
            None,
            Seq()
          )
        )
      )
      receiveExecution(contextId)
    }
    def select(call: Int): List[Api.Response] = {
      val responses = setCallSample(contextId, program.id("lambda"), Some(call))
      val samples   = samplesIn(responses)
      samples.map(_.totalCalls) shouldEqual Seq(size)
      samples.flatMap(_.sampledCall) shouldEqual Seq(Math.min(call, size))
      responses
    }

    measure("no selection: recompute the host")(recomputeHost())
    // for a profiler: one case, many times
    sys.env.get("ENSO_CALL_SAMPLE_BENCH_ONLY").foreach { only =>
      measure(
        s"setCallSample $only",
        runs =
          sys.env.get("ENSO_CALL_SAMPLE_BENCH_RUNS").map(_.toInt).getOrElse(60)
      )(
        select(only.toInt)
      )
      cancel("only one case measured")
    }
    for (call <- Seq(1, size / 2, size, 2 * size)) {
      measure(s"setCallSample $call")(select(call))
    }
    select(size / 2)
    measure(s"recompute the host, call ${size / 2} selected")(recomputeHost())
    // the selection's run keeps the value: no run
    val (visGross, _) = attachServed(contextId, program.id("gross"))
    for (call <- Seq(1, size / 2, size, 2 * size)) {
      measure(s"setCallSample $call, body visualization") {
        val responses = select(call)
        visualizationTexts(responses, visGross) should have size 1
        responses
      }
    }
    setCallSample(contextId, program.id("lambda"), None)
    measure("no selection again: recompute the host")(recomputeHost())
  }
}
