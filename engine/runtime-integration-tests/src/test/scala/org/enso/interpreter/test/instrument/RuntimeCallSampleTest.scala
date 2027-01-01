package org.enso.interpreter.test.instrument

import org.apache.commons.io.output.TeeOutputStream
import org.enso.common.{LanguageInfo, RuntimeOptions}
import org.enso.interpreter.runtime.`type`.ConstantsGen
import org.enso.interpreter.test.Metadata
import org.enso.logger.ObservedMessage
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.debugger.IdExecutionService
import org.enso.polyglot.runtime.Runtime.{Api, ApiRequest}
import org.enso.text.editing.model
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.LoggerFactory

import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.UUID
import scala.collection.mutable.ListBuffer

/** Call samples (function frames): one snapshot of a selected call per run.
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
    * @param parallelism how many regular jobs run at once; the language
    *                    server allows one per processor
    * @param delayed whether edits and attaches are held up (Note [Delays That A
    *                Test Asks For] in HandlerFactoryMock)
    */
  class TestContext(
    packageName: String,
    sequential: Boolean = true,
    parallelism: Int    = 1,
    delayed: Boolean    = false
  ) extends InstrumentTestContext(packageName) {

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
        .option(
          RuntimeOptions.INTERPRETER_RANDOM_DELAYED_COMMAND_EXECUTION,
          delayed.toString
        )
        .option(RuntimeOptions.JOB_PARALLELISM, parallelism.toString)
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

  private def startContext(
    sequential: Boolean,
    parallelism: Int = 1,
    delayed: Boolean = false
  ): Unit = {
    context = new TestContext("Test", sequential, parallelism, delayed)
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
    private val placed: Seq[(String, model.Span, UUID)] = {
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
        (
          name,
          model.Span(start, start + text.length),
          metadata.addItem(start, text.length)
        )
      }
    }
    val id: Map[String, UUID] =
      placed.map { case (name, _, id) => name -> id }.toMap

    /** Where each id's expression is in [[code]]: the program's id map. */
    val spans: Seq[(model.Span, UUID)] =
      placed.map { case (_, span, id) => span -> id }
    val contents: String = metadata.appendToCode(code)

    /** The 0-based line and column of the first occurrence of `text`. */
    def position(text: String, offset: Int = 0): model.Position = {
      val at     = code.indexOf(lf(text)) + offset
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
      (("prices", s"prices = $prices", prices) +: ids) :+
      (("mainLast", "    result\n", "result"))
    )

  // the revision of the next set of selections; the engine only echoes it
  private var nextRevision = 0L

  /** Sends a whole set of selections, without waiting for anything.
    *
    * @return the request id and the revision sent
    */
  private def sendCallSamples(
    contextId: UUID,
    selections: (UUID, Int)*
  ): (UUID, Long) = {
    val requestId = UUID.randomUUID()
    nextRevision += 1
    context.send(
      Api.Request(
        requestId,
        Api.SetCallSamplesRequest(
          contextId,
          nextRevision,
          selections.map { case (id, call) =>
            Api.CallSampleSelection(id, call)
          }.toVector
        )
      )
    )
    (requestId, nextRevision)
  }

  /** Selects calls (the whole set) and receives the run it starts. */
  private def setCallSamples(
    contextId: UUID,
    selections: (UUID, Int)*
  ): List[Api.Response] = {
    val (requestId, revision) = sendCallSamples(contextId, selections: _*)
    val responses             = receiveExecution(contextId)
    responses should contain(
      Api.Response(requestId, Api.SetCallSamplesResponse(contextId))
    )
    revisionIn(responses) shouldEqual revision
    responses
  }

  /** Changes the selections in a way that starts no run, and checks that none
    * starts.
    */
  private def setCallSamplesNoRun(
    contextId: UUID,
    selections: (UUID, Int)*
  ): Unit = {
    val (requestId, _) = sendCallSamples(contextId, selections: _*)
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.SetCallSamplesResponse(contextId))
    )
    furtherRuns(contextId) shouldEqual 0
  }

  /** The call samples update of a run: exactly one, before its end. */
  private def updateIn(responses: Seq[Api.Response]): Api.CallSamplesUpdate = {
    val updates = responses.zipWithIndex.collect {
      case (Api.Response(None, update: Api.CallSamplesUpdate), at) =>
        (update, at)
    }
    withClue(s"call samples in ${responses.mkString("\n")}: ") {
      updates.size shouldEqual 1
    }
    updates.head._2 should be < responses.lastIndexWhere {
      case Api.Response(_, Api.ExecutionComplete(_))  => true
      case Api.Response(_, Api.ExecutionFailed(_, _)) => true
      case _                                          => false
    }
    updates.head._1
  }

  /** The call samples of a run. */
  private def samplesIn(responses: Seq[Api.Response]): Vector[Api.CallSample] =
    updateIn(responses).samples

  /** The revision a run answered. */
  private def revisionIn(responses: Seq[Api.Response]): Long =
    updateIn(responses).revision

  /** Every call samples update in the responses. */
  private def sampleUpdates(
    responses: Seq[Api.Response]
  ): Seq[Api.CallSamplesUpdate] =
    responses.collect {
      case Api.Response(None, update: Api.CallSamplesUpdate) => update
    }

  /** A call sample without its snapshot number and values. */
  case class Brief(
    lambda: UUID,
    requestedCall: Int,
    status: String,
    totalCalls: Int,
    failedCalls: Int,
    firstFailedCall: Option[Int]
  )

  private def brief(sample: Api.CallSample): Brief =
    Brief(
      sample.expressionId,
      sample.requestedCall,
      sample.status.getClass.getSimpleName,
      sample.totalCalls,
      sample.failedCalls,
      sample.firstFailedCall
    )

  private def briefs(responses: Seq[Api.Response]): Seq[Brief] =
    samplesIn(responses).map(brief)

  private def sampled(
    lambda: UUID,
    call: Int,
    total: Int,
    failed: Int              = 0,
    firstFailed: Option[Int] = None
  ): Brief = Brief(lambda, call, "Sampled", total, failed, firstFailed)

  private def notReached(
    lambda: UUID,
    call: Int,
    total: Int,
    failed: Int              = 0,
    firstFailed: Option[Int] = None
  ): Brief = Brief(lambda, call, "NotReached", total, failed, firstFailed)

  private def notEvaluated(lambda: UUID, call: Int): Brief =
    Brief(lambda, call, "NotEvaluated", 0, 0, None)

  private def notFound(lambda: UUID, call: Int): Brief =
    Brief(lambda, call, "NotFound", 0, 0, None)

  /** The sample of a lambda in a run. */
  private def sampleOf(
    responses: Seq[Api.Response],
    lambda: UUID
  ): Api.CallSample =
    samplesIn(responses).find(_.expressionId == lambda).getOrElse {
      fail(s"No sample of $lambda")
    }

  /** The sampled value of a body expression, if the sample has one. */
  private def valueIn(
    sample: Api.CallSample,
    expressionId: UUID
  ): Option[Api.ExpressionUpdate] =
    sample.values.find(_.expressionId == expressionId)

  /** Why a body expression has no value in the sample, if it has none. */
  private def unavailableIn(
    sample: Api.CallSample,
    expressionId: UUID
  ): Option[Api.UnavailableReason] =
    sample.unavailable.find(_.expressionId == expressionId).map(_.reason)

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

  /** Attaches a visualization and receives the run it starts. */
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

  /** Attaches a text visualization whose value the runtime has without a
    * run, and receives its first value.
    */
  private def attachServed(
    contextId: UUID,
    expressionId: UUID,
    code: String = "x -> x.to_text"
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
            Api.VisualizationExpression.Text(moduleName, code, Vector()),
            moduleName
          )
        )
      )
    )
    (visualizationId, receiveUntilVisualized(visualizationId))
  }

  /** Receives messages until a visualization has sent something. */
  private def receiveUntilVisualized(
    visualizationId: UUID
  ): List[Api.Response] = {
    val received = ListBuffer[Api.Response]()
    def visualized = received.exists {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(`visualizationId`, _, _),
              _
            )
          ) =>
        true
      case Api.Response(
            None,
            Api.VisualizationEvaluationFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              _,
              _
            )
          ) =>
        true
      case _ => false
    }
    while (!visualized) {
      context.receiveWithTimeout(60) match {
        case Some(msg) => received += msg
        case None      => fail(s"No value; received: ${received.mkString("\n")}")
      }
    }
    received.toList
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

  /** The value updates sent for an expression in `ExpressionUpdates`. */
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

  /** Checks that no `ExpressionUpdates` carries a value of the body
    * expressions: they travel inside the call samples only.
    */
  private def noBodyUpdates(
    responses: Seq[Api.Response],
    ids: UUID*
  ): Unit =
    ids.foreach(id => updatesFor(responses, id) shouldBe empty)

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

  /** Sends an id map for the main file and runs it. */
  private def sendIdMap(ids: (model.Span, UUID)*): Unit =
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(),
          execute = true,
          idMap   = Some(model.IdMap(ids.toVector))
        )
      )
    )

  private def recompute(contextId: UUID): List[Api.Response] = {
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    receiveExecution(contextId)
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

  /** Pops the top of the stack; returns the execution it starts, if any. */
  private def pop(contextId: UUID, executes: Boolean): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    val response  = Api.Response(requestId, Api.PopContextResponse(contextId))
    context.send(Api.Request(requestId, Api.PopContextRequest(contextId)))
    if (executes) {
      val responses = receiveExecution(contextId)
      responses should contain(response)
      responses
    } else {
      context.receive shouldEqual Some(response)
      List()
    }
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

  /** Receives what follows an action until nothing comes for two seconds;
    * returns how many executions ended in that time.
    */
  private def furtherRuns(contextId: UUID): Int =
    drainFor(contextId)._1

  /** Receives what follows an action until nothing comes for two seconds.
    *
    * @return how many executions ended, and what was received
    */
  private def drainFor(contextId: UUID): (Int, List[Api.Response]) = {
    val received = ListBuffer[Api.Response]()
    var ended    = 0
    var next     = context.receiveWithTimeout(2)
    while (next.isDefined) {
      next.foreach { msg =>
        received += msg
        msg match {
          case Api.Response(_, Api.ExecutionComplete(`contextId`)) => ended += 1
          case _                                                   =>
        }
      }
      next = context.receiveWithTimeout(2)
    }
    (ended, received.toList)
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

  /** How many times the output says `text` since it was reset. */
  private def outputCount(text: String): Int =
    context.out.toString(StandardCharsets.UTF_8).linesIterator.count(_ == text)

  /** How many times the lambda's body ran since the output was reset. */
  private def bodyRuns: Int = outputCount("call")

  /** Checks that selecting a call does not change the program's result: the
    * text of `mainLast` is the same before and after.
    */
  private def checkSameResult(
    program: Program,
    lambda: String,
    call: Int,
    visualization: String = "x -> x.to_text"
  ): List[Api.Response] = {
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, attached) = attach(
      contextId,
      program.id("mainLast"),
      Api.VisualizationExpression.Text(moduleName, visualization, Vector())
    )
    val unsampled = visualizationTexts(attached, visMain)
    unsampled should have size 1
    val responses = setCallSamples(contextId, program.id(lambda) -> call)
    visualizationTexts(responses, visMain) shouldEqual unsampled
    responses
  }

  // === Requests ============================================================

  it should "compute a binding in a lambda body for every call (cache hazard)" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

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

  it should "refuse call samples for an unknown context" in {
    val contextId = UUID.randomUUID()
    val (requestId, _) =
      sendCallSamples(contextId, UUID.randomUUID() -> 2)
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.ContextNotExistError(contextId))
    )
  }

  it should "accept call samples for a known context" in {
    val contextId = UUID.randomUUID()
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    // the stack is empty: nothing runs
    setCallSamplesNoRun(contextId, UUID.randomUUID() -> 2)
  }

  it should "refuse a call below 1 and a lambda selected twice" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")
    briefs(setCallSamples(contextId, lambda -> 2)) shouldEqual Seq(
      sampled(lambda, 2, 3)
    )

    for (
      selections <- Seq(
        Seq(lambda -> 0),
        Seq(lambda -> -1),
        Seq(lambda -> 1, lambda -> 3)
      )
    ) {
      val (requestId, _) = sendCallSamples(contextId, selections: _*)
      context.receive match {
        case Some(
              Api.Response(
                Some(`requestId`),
                Api.InvalidCallSampleError(`contextId`, `lambda`, _)
              )
            ) =>
        case other => fail(s"Not refused: $other")
      }
      context.receiveNone shouldEqual None
    }
    // the selection made before is kept
    briefs(recompute(contextId)) shouldEqual Seq(sampled(lambda, 2, 3))
  }

  it should "run nothing when a selection is removed" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")
    setCallSamples(contextId, lambda -> 2)

    setCallSamplesNoRun(contextId)
    // without selections a run sends no call samples and no body values
    val responses = recompute(contextId)
    sampleUpdates(responses) shouldBe empty
    noBodyUpdates(responses, program.id("gross"), program.id("last"))
    // a selection made again is answered
    briefs(setCallSamples(contextId, lambda -> 1)) shouldEqual Seq(
      sampled(lambda, 1, 3)
    )
  }

  // === Sampling never changes the program ==================================

  it should "not change the result of a map" in {
    checkSameResult(mapProgram(), "lambda", 2)
  }

  it should "not change the result of a fold or map_with_index" in {
    val fold = "accumulator-> item-> accumulator + item"
    checkSameResult(
      lambdaProgram(
        "[12.5, 8, 20]",
        s"prices.fold 0 $fold",
        Seq(("lambda", fold, fold))
      ),
      "lambda",
      2
    )
    context.close()
    startContext(sequential = true)
    val indexed = "index-> item-> item * index"
    checkSameResult(
      lambdaProgram(
        "[12.5, 8, 20]",
        s"prices.map_with_index $indexed",
        Seq(("lambda", indexed, indexed))
      ),
      "lambda",
      3
    )
  }

  it should "not change the result of a recursive lambda" in {
    val lambda = "n-> if n == 0 then 0 else 1 + (f n-1)"
    checkSameResult(
      new Program(
        s"""    f = $lambda
           |    result = [3].map f
           |    result
           |""".stripMargin,
        Seq(("lambda", lambda, lambda), ("mainLast", "    result\n", "result"))
      ),
      "lambda",
      2
    )
  }

  it should "not change the result, the warnings or the panics of a lambda" in {
    val warned  = "item->\n        Warning.attach \"warn\" item"
    val failing = "item-> if item > 15 then Panic.throw \"big\" else item"
    val caught  = s"Panic.catch Any (prices.map ($failing)) c-> c.payload"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    warnedAll = prices.map $warned
         |    caught = $caught
         |    caught
         |""".stripMargin,
      Seq(
        ("warnedAll", s"prices.map $warned", s"prices.map $warned"),
        ("warned", warned, warned),
        ("caught", caught, caught),
        ("failing", failing, failing)
      )
    )
    val contextId = UUID.randomUUID()
    def caughtUpdate(responses: Seq[Api.Response]) =
      updatesFor(responses, program.id("caught"))
        .map(u => (u.expressionType, u.payload.getClass))
    val pushed = openAndPush(program, contextId)
    val (visWarned, warnedTexts) = attachServed(
      contextId,
      program.id("warnedAll"),
      "x -> x.to_text + \" \" + (Warning.get_all x).length.to_text"
    )
    val unsampled = visualizationTexts(warnedTexts, visWarned)
    unsampled shouldEqual Seq("[12.5, 8, 20] 3")
    caughtUpdate(pushed) should have size 1
    for (call <- Seq(1, 3)) {
      val responses = setCallSamples(
        contextId,
        program.id("warned")  -> call,
        program.id("failing") -> call
      )
      visualizationTexts(responses, visWarned) shouldEqual unsampled
      caughtUpdate(responses) shouldEqual caughtUpdate(pushed)
      // the panic leaves call 3, as without a selection
      briefs(responses) should contain(
        sampled(program.id("failing"), call, 3, 1, Some(3))
      )
    }
  }

  it should "not change the stack seen in a lambda's body" in {
    def program(lambda: String) =
      new Program(
        s"""    result = [1, 2].map $lambda
           |    result
           |""".stripMargin,
        Seq(("lambda", lambda, lambda), ("mainLast", "    result\n", "result")),
        header =
          "from Standard.Base import all\nimport Standard.Base.Runtime\n",
        trailer = "\ndepth x = Runtime.get_stack_trace.length + x\n"
      )
    checkSameResult(program("item->\n        depth item"), "lambda", 1)
    context.close()
    startContext(sequential = true)
    // S3: a tail call is never run by the instrument
    checkSameResult(program("item-> @Tail_Call depth item"), "lambda", 2)
  }

  it should "not apply a per-node execution environment in a lambda's body" in {
    // as without a selection, where the body is not instrumented at all
    val lambda = "item->\n        out = Output.is_enabled\n        out"
    val program = new Program(
      s"""    result = [1, 2].map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("out", "Output.is_enabled", "Output.is_enabled"),
        ("mainLast", "    result\n", "result")
      ),
      header =
        "from Standard.Base import all\nfrom Standard.Base.Runtime.Context import Output\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, _) = attachToText(contextId, program.id("mainLast"))
    val selected     = setCallSamples(contextId, program.id("lambda") -> 1)
    visualizationTexts(selected, visMain) shouldEqual Seq("[False, False]")

    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          Some(Api.InvalidatedExpressions.All()),
          None,
          Seq(
            Api.ExpressionConfig(
              program.id("out"),
              Some(Api.ExecutionEnvironment.Live())
            )
          )
        )
      )
    )
    val responses = receiveExecution(contextId)
    visualizationTexts(responses, visMain) shouldEqual Seq("[False, False]")
    valueIn(sampleOf(responses, program.id("lambda")), program.id("out"))
      .flatMap(_.expressionType)
      .map(_.visibleType) shouldEqual Some(Vector(ConstantsGen.BOOLEAN))
  }

  it should "compute every call's own values while a call is sampled" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, _) = attachToText(contextId, program.id("mainLast"))

    val responses = setCallSamples(contextId, program.id("lambda") -> 1)
    visualizationTexts(responses, visMain) shouldEqual Seq("[26.0, 17, 41]")
    val again = setCallSamples(contextId, program.id("lambda") -> 2)
    visualizationTexts(again, visMain) shouldEqual Seq("[26.0, 17, 41]")
  }

  // Bindings in a lambda are cache preferences when the cache preference
  // analysis reaches the lambda: here, through the binding `f = ...`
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

    val responses = setCallSamples(contextId, program.id("lambda") -> 1)
    visualizationTexts(responses, visGross) shouldEqual Seq("25.0")
    visualizationTexts(responses, visMain) shouldEqual Seq("[26.0, 17, 41]")
    val again = setCallSamples(contextId, program.id("lambda") -> 2)
    visualizationTexts(again, visGross) shouldEqual Seq("16")
    visualizationTexts(again, visMain) shouldEqual Seq("[26.0, 17, 41]")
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

    val responses = setCallSamples(contextId, program.id("lambda") -> 2)
    responses.last shouldEqual context.executionComplete(contextId)
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
    // `loop 10000 0` is in tail position: observed unless the engine's loop
    // finished it (limit (b))
    val sample = sampleOf(responses, program.id("lambda"))
    unavailableIn(sample, program.id("body")) match {
      case None =>
        visualizationTexts(responses, visBody) shouldEqual Seq("20000")
      case Some(reason) =>
        reason shouldEqual Api.UnavailableReason.TailCall()
    }
  }

  // limits (b) and (c): each re-entry of the root is a call, and the body
  // expression that made the tail call has no observed value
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
    val lambdaId     = program.id("lambda")

    val first = setCallSamples(contextId, lambdaId -> 1)
    first.last shouldEqual context.executionComplete(contextId)
    visualizationTexts(first, visMain) shouldEqual Seq("[5000]")
    briefs(first) shouldEqual Seq(sampled(lambdaId, 1, 5001))
    unavailableIn(sampleOf(first, lambdaId), program.id("body")) shouldEqual
    Some(Api.UnavailableReason.TailCall())

    // the last call (n = 0) does not tail-call
    val last = setCallSamples(contextId, lambdaId -> 5001)
    valueIn(sampleOf(last, lambdaId), program.id("body")) should not be empty
    briefs(setCallSamples(contextId, lambdaId -> 9000)) shouldEqual Seq(
      notReached(lambdaId, 9000, 5001)
    )
  }

  // limit (a): a call that ends in a tail call is not failed, even if the
  // continuation panics; `map` still stops at the panic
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
    bodyRuns shouldEqual 1

    context.out.reset()
    val responses = setCallSamples(contextId, program.id("lambda") -> 1)
    bodyRuns shouldEqual 1
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 1, 1))
    unavailableIn(
      sampleOf(responses, program.id("lambda")),
      program.id("tail")
    ) shouldEqual Some(Api.UnavailableReason.TailCall())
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
    val responses = checkSameResult(
      program,
      "lambda",
      1,
      "x -> (Warning.get_all x).length.to_text"
    )
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 1, 1))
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
    val responses = checkSameResult(program, "lambda", 2)
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
    unavailableIn(
      sampleOf(responses, program.id("lambda")),
      program.id("tail")
    ) shouldEqual Some(Api.UnavailableReason.TailCall())
  }

  it should "keep a tail call's warnings in a caller's loop as without a selection" in {
    val inner = "item-> @Tail_Call f item"
    val program = new Program(
      s"""    f = Warning.attach "warn" (x-> x * 2)
         |    result = [1].map (i-> @Tail_Call apply ($inner) i)
         |    result
         |""".stripMargin,
      Seq(("inner", inner, inner), ("mainLast", "    result\n", "result")),
      trailer = "\napply h x = @Tail_Call h x\n"
    )
    checkSameResult(
      program,
      "inner",
      1,
      "x -> x.to_text + \" \" + (Warning.get_all x).length.to_text"
    )
  }

  // Note [Visualization Code Is Not Counted] in CallSampleRun
  it should "not count a sampled lambda called by a visualization during the run" in {
    val bLambda = "x-> x * 2"
    val program = new Program(
      s"""    b = $bLambda
         |    first = [5].map b
         |    first
         |""".stripMargin,
      Seq(("b", bLambda, bLambda), ("bBody", bLambda, "x * 2"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    // evaluated when the run computes `b`, before its calls
    val (visCall, _) =
      attachServed(contextId, program.id("b"), "f -> (f 99).to_text")

    val responses = setCallSamples(contextId, program.id("b") -> 1)
    visualizationTexts(responses, visCall) shouldEqual Seq("198")
    briefs(responses) shouldEqual Seq(sampled(program.id("b"), 1, 1))
    valueIn(sampleOf(responses, program.id("b")), program.id("bBody"))
      .flatMap(_.expressionType)
      .map(_.visibleType) shouldEqual Some(Vector(ConstantsGen.INTEGER))
  }

  // === One snapshot per run ================================================

  it should "report the body's values for the sampled call only" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visLast, _)  = attachToText(contextId, program.id("last"))
    val lambda        = program.id("lambda")

    val responses = setCallSamples(contextId, lambda -> 2)
    briefs(responses) shouldEqual Seq(sampled(lambda, 2, 3))
    val sample = sampleOf(responses, lambda)
    sample.values.map(_.expressionId).toSet shouldEqual Set(
      program.id("gross"),
      program.id("last")
    )
    sample.unavailable shouldBe empty
    valueIn(sample, program.id("gross")).map(_.fromCache) shouldEqual Some(
      false
    )
    visualizationTexts(responses, visGross) shouldEqual Seq("16")
    visualizationTexts(responses, visLast) shouldEqual Seq("17")
    noBodyUpdates(responses, program.id("gross"), program.id("last"))
  }

  it should "report another call when the selection changes" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visLast, _)  = attachToText(contextId, program.id("last"))
    val lambda        = program.id("lambda")
    val first         = samplesIn(setCallSamples(contextId, lambda -> 2)).head

    val responses = setCallSamples(contextId, lambda -> 3)
    briefs(responses) shouldEqual Seq(sampled(lambda, 3, 3))
    samplesIn(responses).head.snapshot should not equal first.snapshot
    visualizationTexts(responses, visGross) shouldEqual Seq("40")
    visualizationTexts(responses, visLast) shouldEqual Seq("41")
    noBodyUpdates(responses, program.id("gross"), program.id("last"))
    // the expressions before the lambda's host come from the cache
    updatesFor(responses, program.id("prices")) shouldBe empty
    updatesFor(responses, program.id("rate")) shouldBe empty
  }

  it should "report a selection beyond the total as not reached, with no values" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val lambda        = program.id("lambda")

    val responses = setCallSamples(contextId, lambda -> 10)
    briefs(responses) shouldEqual Seq(notReached(lambda, 10, 3))
    samplesIn(responses).head.values shouldBe empty
    samplesIn(responses).head.unavailable shouldBe empty
    visualizationTexts(responses, visGross) shouldBe empty
  }

  it should "report zero calls for an empty input" in {
    val program   = mapProgram(prices = "[]")
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")

    val responses = setCallSamples(contextId, lambda -> 1)
    briefs(responses) shouldEqual Seq(notReached(lambda, 1, 0))
    noBodyUpdates(responses, program.id("gross"), program.id("last"))
  }

  it should "count one call per element of map_with_index" in {
    val lambda = "index-> item-> item * index"
    val program = lambdaProgram(
      "[12.5, 8, 20]",
      s"prices.map_with_index $lambda",
      Seq(("lambda", lambda, lambda), ("body", "item * index", "item * index"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))

    val responses = setCallSamples(contextId, program.id("lambda") -> 3)
    visualizationTexts(responses, visBody) shouldEqual Seq("40")
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 3, 3))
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

    val responses = setCallSamples(contextId, program.id("lambda") -> 3)
    visualizationTexts(responses, visBody) shouldEqual Seq("40.5")
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 3, 3))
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

    val responses = setCallSamples(contextId, program.id("lambda") -> 1)
    briefs(responses) shouldEqual Seq(
      sampled(program.id("lambda"), 1, 2, 1, Some(2))
    )
  }

  it should "count a call left by a panic as failed" in {
    val lambda = "item->\n        rate * item"
    val program = new Program(
      s"""    prices = [12.5, 'n/a', 20]
         |    rate = 2
         |    prices.map $lambda
         |""".stripMargin,
      Seq(("lambda", lambda, lambda), ("body", lambda, "rate * item"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))
    val lambdaId     = program.id("lambda")

    // the panic leaves `main`: the run fails, after its call samples
    val responses = setCallSamples(contextId, lambdaId -> 1)
    responses.last should matchPattern {
      case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) =>
    }
    briefs(responses) shouldEqual Seq(sampled(lambdaId, 1, 2, 1, Some(2)))
    visualizationTexts(responses, visBody) shouldEqual Seq("25.0")

    val failed = setCallSamples(contextId, lambdaId -> 2)
    briefs(failed) shouldEqual Seq(sampled(lambdaId, 2, 2, 1, Some(2)))
    valueIn(sampleOf(failed, lambdaId), program.id("body"))
      .map(_.payload) should matchPattern {
      case Some(_: Api.ExpressionUpdate.Payload.Panic) =>
    }
    visualizationTexts(failed, visBody) shouldBe empty
    noBodyUpdates(responses ++ failed, program.id("body"))
  }

  // D4: the failing body expression was shown as a plain value
  it should "count a call left by a panic as failed when the host has an id" in {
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
    val body     = program.id("body")
    val lambdaId = program.id("lambda")
    val message =
      "Type error: expected `that` to be Integer, but got Text."

    val first = setCallSamples(contextId, lambdaId -> 1)
    first.last shouldEqual context.executionComplete(contextId)
    briefs(first) shouldEqual Seq(sampled(lambdaId, 1, 2, 1, Some(2)))
    valueIn(sampleOf(first, lambdaId), body).map(_.payload) shouldEqual Some(
      Api.ExpressionUpdate.Payload.Value()
    )

    // as the host gets it, with the body where the panic started
    val failed = setCallSamples(contextId, lambdaId -> 2)
    failed.last shouldEqual context.executionComplete(contextId)
    valueIn(sampleOf(failed, lambdaId), body).map(_.payload) shouldEqual Some(
      Api.ExpressionUpdate.Payload
        .Panic(message, Seq(body, program.id("result")))
    )
    updatesFor(failed, program.id("result")).map(_.payload) shouldEqual Seq(
      Api.ExpressionUpdate.Payload.Panic(message, Seq(program.id("result")))
    )

    // the host is a panic, never cached: it runs again and samples again
    val again = recompute(contextId)
    valueIn(sampleOf(again, lambdaId), body).map(_.payload) shouldEqual Some(
      Api.ExpressionUpdate.Payload
        .Panic(message, Seq(body, program.id("result")))
    )

    // the body's values never travel in `ExpressionUpdates`
    setCallSamplesNoRun(contextId)
    val unsampled = recompute(contextId)
    noBodyUpdates(first ++ failed ++ again ++ unsampled, body)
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
    val outerId      = program.id("outer")
    val innerId      = program.id("inner")

    // the inner lambda is not selected: its body is not observed
    val outerOnly = setCallSamples(contextId, outerId -> 2)
    briefs(outerOnly) shouldEqual Seq(sampled(outerId, 2, 2))
    valueIn(sampleOf(outerOnly, outerId), program.id("body")) shouldBe empty
    unavailableIn(
      sampleOf(outerOnly, outerId),
      program.id("body")
    ) shouldBe empty
    visualizationTexts(outerOnly, visBody) shouldBe empty

    // outer call 2 is `[10, 20, 30]`; its inner call 3 is `30`
    val both = setCallSamples(contextId, outerId -> 2, innerId -> 3)
    briefs(both) should contain theSameElementsAs Seq(
      sampled(outerId, 2, 2),
      sampled(innerId, 3, 3)
    )
    visualizationTexts(both, visBody) shouldEqual Seq("60")

    // outer call 1 is `[1, 2]`: inner call 3 is not reached
    val shorter = setCallSamples(contextId, outerId -> 1, innerId -> 3)
    briefs(shorter) should contain theSameElementsAs Seq(
      sampled(outerId, 1, 2),
      notReached(innerId, 3, 2)
    )
    noBodyUpdates(outerOnly ++ both ++ shorter, program.id("body"))
  }

  // Note [The Continuation Of A Sampled Call]: the outer's call has ended
  // when the caller's loop runs its tail call, but the inner's calls in it
  // are counted within the outer's sampled call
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
        ("tailCall", outer, "@Tail_Call inner row"),
        ("inner", inner, inner),
        ("body", inner, "r.length * 10"),
        ("mainLast", "    result\n", "result")
      )
    )
    val outerId   = program.id("outer")
    val innerId   = program.id("inner")
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visMain, attached) = attachToText(contextId, program.id("mainLast"))
    visualizationTexts(attached, visMain) shouldEqual Seq("[20, 30]")

    val (visBody, _) = attachToText(contextId, program.id("body"))
    val both         = setCallSamples(contextId, outerId -> 2, innerId -> 1)
    visualizationTexts(both, visMain) shouldEqual Seq("[20, 30]")
    briefs(both) should contain theSameElementsAs Seq(
      sampled(outerId, 2, 2),
      sampled(innerId, 1, 1)
    )
    // the inner call 1 of the outer call 2 is `[10, 20, 30]`
    visualizationTexts(both, visBody) shouldEqual Seq("30")
    unavailableIn(sampleOf(both, outerId), program.id("tailCall")) shouldEqual
    Some(Api.UnavailableReason.TailCall())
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
    val lambdaId = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 2)) shouldEqual Seq(
      sampled(lambdaId, 2, 3)
    )

    // entering A.run from main: the selection is kept, and not found there
    val entered = push(contextId, Api.StackItem.LocalCall(program.id("other")))
    briefs(entered) shouldEqual Seq(notFound(lambdaId, 2))
    noBodyUpdates(entered, idY, idYPlus)

    // back in main, the lambda is sampled again
    briefs(pop(contextId, executes = true)) shouldEqual Seq(
      sampled(lambdaId, 2, 3)
    )
    // A.run at the bottom of the stack
    pop(contextId, executes = false)
    val explicitly = push(
      contextId,
      Api.StackItem.ExplicitCall(
        Api.MethodPointer("Enso_Test.Test.A", "Enso_Test.Test.A", "run"),
        None,
        Vector()
      )
    )
    briefs(explicitly) shouldEqual Seq(notFound(lambdaId, 2))
    noBodyUpdates(explicitly, idY, idYPlus)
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
    val lambdaId = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 2)) shouldEqual Seq(
      sampled(lambdaId, 6, 6).copy(requestedCall = 2)
    )

    // the lambda is called inside `apply`, but it is not `apply`'s lambda
    val entered = push(contextId, Api.StackItem.LocalCall(program.id("other")))
    briefs(entered) shouldEqual Seq(notFound(lambdaId, 2))
    noBodyUpdates(entered, program.id("gross"), program.id("last"))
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
    val lambdaId     = program.id("lambda")

    // f 3, f 2, f 1, f 0: four executions of the body
    val first = setCallSamples(contextId, lambdaId -> 1)
    briefs(first) shouldEqual Seq(sampled(lambdaId, 1, 4))
    visualizationTexts(first, visBody) shouldEqual Seq("3")

    val second = setCallSamples(contextId, lambdaId -> 2)
    briefs(second) shouldEqual Seq(sampled(lambdaId, 2, 4))
    visualizationTexts(second, visBody) shouldEqual Seq("2")

    val beyond = setCallSamples(contextId, lambdaId -> 9)
    briefs(beyond) shouldEqual Seq(notReached(lambdaId, 9, 4))
    visualizationTexts(beyond, visBody) shouldBe empty
  }

  /** Samples a call of a lambda written as `lambda` in `resultLine`, whose
    * body is `body`, and checks the call's value and the total (three calls).
    * The selection names the lambda itself: for `(item-> ...)` that is the
    * lambda inside the parentheses.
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

    val responses = setCallSamples(contextId, program.id("lambda") -> call)
    withClue(resultLine) {
      visualizationTexts(responses, visBody) shouldEqual Seq(expected)
      briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), call, 3))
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

  it should "say that a sampled run was stopped, and sample again once asked to run" in {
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
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("body", "item * rate", "item * rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))
    val lambdaId     = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 20)) shouldEqual Seq(
      sampled(lambdaId, 20, 20)
    )

    // an edit runs the program again, and that run is interrupted
    context.out.reset()
    val at = program.position("rate = 2")
    editFile(
      model.Position(at.line, at.character + 7),
      model.Position(at.line, at.character + 8),
      "3"
    )
    val deadline = System.currentTimeMillis() + 60000
    while (bodyRuns < 3) {
      if (System.currentTimeMillis() > deadline) {
        fail("The run after the edit did not start")
      }
      Thread.sleep(20)
    }
    val interrupt = UUID.randomUUID()
    context.send(
      Api.Request(interrupt, Api.InterruptContextRequest(contextId))
    )
    val interrupted = receiveInterrupted(contextId, interrupt)
    bodyRuns should be < 20
    // I7: an interrupted run ends with executionComplete, as on develop
    interrupted.collect {
      case Api.Response(_, Api.ExecutionComplete(`contextId`))  => "complete"
      case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) => "failed"
    } shouldEqual Seq("complete")
    briefs(interrupted).map(_.status) shouldEqual
    Seq("Stopped")
    visualizationTexts(interrupted, visBody) shouldBe empty

    // another call is not reason enough to run what was stopped (Note [A
    // Stopped Node Waits To Be Asked For] in StoppedExpressions)
    briefs(setCallSamples(contextId, lambdaId -> 1)).map(_.status) shouldEqual
    Seq("Stopped")
    bodyRuns should be < 20

    // the run that the user asks for answers
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    val responses = receiveExecution(contextId)
    briefs(responses) shouldEqual Seq(sampled(lambdaId, 1, 20))
    visualizationTexts(responses, visBody) shouldEqual Seq("3")
  }

  it should "keep the lines of a stopped call that are finished" in {
    context.close()
    startContext(sequential = false)
    val lambda = Seq(
      "item->",
      "        before = item * 10",
      "        waited = pause before",
      "        waited + 1"
    ).mkString("\n")
    val program = new Program(
      Seq(
        "    prices = [1, 2, 3]",
        s"    result = prices.map $lambda",
        "    result",
        ""
      ).mkString("\n"),
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("before", "before = item * 10", "item * 10"),
        ("waited", "waited = pause before", "pause before"),
        ("after", "waited + 1", "waited + 1")
      ),
      header = Seq(
        "from Standard.Base import all",
        "polyglot java import java.lang.System as Java_System",
        "polyglot java import java.lang.Thread",
        ""
      ).mkString("\n"),
      trailer = Seq(
        "",
        "pause value =",
        "    IO.println 'call'",
        "    hold value",
        "    value",
        "",
        "hold value =",
        "    if Java_System.getProperties.get 'sample-hold' == 'true' && value == 20 then",
        "        Thread.sleep 10",
        "        @Tail_Call hold value",
        ""
      ).mkString("\n")
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 2)) shouldEqual Seq(
      sampled(lambdaId, 2, 3)
    )

    context.out.reset()
    System.setProperty("sample-hold", "true")
    try {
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
      while (bodyRuns < 2) {
        if (System.currentTimeMillis() > deadline) fail("It did not run")
        Thread.sleep(20)
      }
      val interrupt = UUID.randomUUID()
      context.send(
        Api.Request(interrupt, Api.InterruptContextRequest(contextId))
      )
      val sample =
        sampleOf(receiveInterrupted(contextId, interrupt), lambdaId)
      sample.status shouldEqual Api.CallSampleStatus.Stopped()
      sample.totalCalls shouldEqual 2
      sample.values.map(_.expressionId) shouldEqual Vector(program.id("before"))
      sample.unavailable.toSet shouldEqual
      Set("waited", "after").map(name =>
        Api.UnavailableValue(program.id(name), Api.UnavailableReason.Stopped())
      )
    } finally System.clearProperty("sample-hold")

    // the component that makes the call, run alone
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          None,
          None,
          Seq(
            Api.ExpressionConfig(
              program.id("result"),
              Some(Api.ExecutionEnvironment.Design())
            )
          )
        )
      )
    )
    briefs(receiveExecution(contextId)) shouldEqual Seq(sampled(lambdaId, 2, 3))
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
      Seq(("lambda", lambda, lambda), ("body", lambda, "item * rate"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBody, _) = attachToText(contextId, program.id("body"))
    val lambdaId     = program.id("lambda")

    // calls 1-3 come from `first`, 4-5 from `second`
    val third = setCallSamples(contextId, lambdaId -> 3)
    visualizationTexts(third, visBody) shouldEqual Seq("40")
    briefs(third) shouldEqual Seq(sampled(lambdaId, 3, 5))
    val fourth = setCallSamples(contextId, lambdaId -> 4)
    visualizationTexts(fourth, visBody) shouldEqual Seq("200")
    briefs(fourth) shouldEqual Seq(sampled(lambdaId, 4, 5))
  }

  it should "report the revision a run started with, not a later one" in {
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
    val lambdaId = program.id("lambda")
    val first    = setCallSamples(contextId, lambdaId -> 2)
    val revision = revisionIn(first)

    // a run in the live environment is not aborted by the next command, so
    // it goes on with revision 1 while the selection changes
    context.out.reset()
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
    while (bodyRuns < 3) {
      if (System.currentTimeMillis() > deadline) {
        fail("The run for call 2 did not start")
      }
      Thread.sleep(20)
    }
    val (second, nextRevision) = sendCallSamples(contextId, lambdaId -> 3)
    val received               = ListBuffer[Api.Response]()
    while (sampleUpdates(received.toSeq).size < 2) {
      context.receiveWithTimeout(120) match {
        case Some(msg) => received += msg
        case None      => fail(s"Missing call samples; received: $received")
      }
    }
    val updates = sampleUpdates(received.toSeq)
    val changed = received.indexOf(
      Api.Response(second, Api.SetCallSamplesResponse(contextId))
    )
    changed should be >= 0
    changed should be < received.indexOf(Api.Response(None, updates.head))
    updates.map(u => (u.revision, u.samples.map(brief))) shouldEqual Seq(
      (revision, Seq(sampled(lambdaId, 2, 20))),
      (nextRevision, Seq(sampled(lambdaId, 3, 20)))
    )
  }

  it should "sample the right lambda after an edit moves it" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    val (visLast, _)  = attachToText(contextId, program.id("last"))
    setCallSamples(contextId, program.id("lambda") -> 2)

    // a longer literal moves the lambda on by two characters
    val at = program.position("rate = 2")
    editFile(
      model.Position(at.line, at.character + 7),
      model.Position(at.line, at.character + 8),
      "200"
    )
    val responses = receiveExecution(contextId)
    visualizationTexts(responses, visGross) shouldEqual Seq("1600")
    visualizationTexts(responses, visLast) shouldEqual Seq("1601")
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
    noBodyUpdates(responses, program.id("gross"), program.id("last"))
  }

  it should "report a lambda that an edit removed as not found, and keep the selection" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    setCallSamples(contextId, lambdaId -> 2)

    // the lambda is replaced: its id is gone
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val from   = program.position(lambda)
    val to     = model.Position(from.line + 2, "        gross + 1".length)
    editFile(from, to, "item-> item")
    briefs(receiveExecution(contextId)) shouldEqual Seq(notFound(lambdaId, 2))

    // a lambda gets the old id: the selection, still there, answers
    val start = program.code.indexOf(lambda)
    sendIdMap(model.Span(start, start + "item-> item".length) -> lambdaId)
    briefs(receiveExecution(contextId)) shouldEqual Seq(sampled(lambdaId, 2, 3))
  }

  it should "report an id that names something else than a lambda as not found" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    setCallSamples(contextId, lambdaId -> 2)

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
            model.IdMap(Vector(model.Span(start + 7, start + 11) -> lambdaId))
          )
        )
      )
    )
    briefs(receiveExecution(contextId)) shouldEqual Seq(notFound(lambdaId, 2))

    // the id names a lambda again
    sendIdMap(model.Span(start, start + 11) -> lambdaId)
    briefs(receiveExecution(contextId)) shouldEqual Seq(sampled(lambdaId, 2, 3))
  }

  // === A run that keeps the host ===========================================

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
        ("pricesRef", s"prices.map $lambda", "prices"),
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
    *
    * @return the program and the sample
    */
  private def sampledHost(contextId: UUID): (Program, Api.CallSample) = {
    val program = hostProgram
    openAndPush(program, contextId)
    val responses = setCallSamples(contextId, program.id("lambda") -> 2)
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
    (program, samplesIn(responses).head)
  }

  // Note [A Stored Sample Is Replayed Whole Or Not At All]
  it should "send the stored sample again for a recompute that answers the host from the cache" in {
    val contextId         = UUID.randomUUID()
    val (program, before) = sampledHost(contextId)

    val responses = recompute(contextId)
    samplesIn(responses) shouldEqual Seq(before)
    noBodyUpdates(responses, program.id("gross"), program.id("last"))
  }

  it should "send the stored sample again for a visualization attached outside the sampled lambda" in {
    val contextId         = UUID.randomUUID()
    val (program, before) = sampledHost(contextId)

    val (visMain, attached) = attachToText(contextId, program.id("mainLast"))
    visualizationTexts(attached, visMain) shouldEqual Seq("[26.0, 17, 41]")
    sampleUpdates(attached).foreach(_.samples shouldEqual Seq(before))
  }

  it should "send the stored sample again for an edit of a line below the host" in {
    val contextId         = UUID.randomUUID()
    val (program, before) = sampledHost(contextId)

    val at = program.position("other = 5")
    editFile(
      model.Position(at.line, at.character + 8),
      model.Position(at.line, at.character + 9),
      "6"
    )
    samplesIn(receiveExecution(contextId)) shouldEqual Seq(before)
  }

  // #992: an edit above the host moves the lambda whole; the entry stays
  // current and is sent again, the host taken from the cache. The new line
  // goes between the imports and `main`: an edit inside `main` borders a
  // binding there, and the engine invalidates that binding and its dependents
  // (ChangesetBuilder counts a bordering edit), so the host would not be cached
  it should "send the stored sample again for an edit above the host that moves it" in {
    val contextId         = UUID.randomUUID()
    val (program, before) = sampledHost(contextId)
    val inserted          = "helper = 7\n"
    // the empty line between the imports and `main`
    val offset = program.code.indexOf("\nmain =")
    val at     = model.Position(1, 0)
    val newCode =
      program.code.substring(0, offset) + inserted + program.code.substring(
        offset
      )
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    def span(text: String, from: Int = 0): model.Span = {
      val start = newCode.indexOf(text, from)
      model.Span(start, start + text.length)
    }
    val resultAt = newCode.indexOf(s"prices.map $lambda")
    // as the IDE does: the edit carries the ids at their new places
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(model.TextEdit(model.Range(at, at), inserted)),
          execute = true,
          idMap = Some(
            model.IdMap(
              Vector(
                span("prices", resultAt)            -> program.id("pricesRef"),
                span(s"prices.map $lambda")         -> program.id("result"),
                span(lambda)                        -> program.id("lambda"),
                span("item * rate")                 -> program.id("gross"),
                span("gross + 1")                   -> program.id("last"),
                span("5", newCode.indexOf("other")) -> program.id("other"),
                span("result", newCode.indexOf("    result\n") + 4) -> program
                  .id("mainLast")
              )
            )
          )
        )
      )
    )
    val responses = receiveExecution(contextId)
    samplesIn(responses) shouldEqual Seq(before)
  }

  // #992: an edit inside the lambda makes its entry stale: the selection is
  // counted again
  it should "count a selection again after an edit inside the lambda" in {
    val contextId         = UUID.randomUUID()
    val (program, before) = sampledHost(contextId)
    val (visLast, _)      = attachServed(contextId, program.id("last"))
    val at                = program.position("gross + 1")
    editFile(
      model.Position(at.line, at.character + 8),
      model.Position(at.line, at.character + 9),
      "5"
    )
    val responses = receiveExecution(contextId)
    val after     = samplesIn(responses)
    after.map(brief) shouldEqual Seq(brief(before))
    after.map(_.snapshot) should not contain before.snapshot
    // call 2 is 8: 8 * 2 + 5
    visualizationTexts(responses, visLast) shouldEqual Seq("21")
  }

  // n7 (D2): a visualization of an expression inside the host's binding that
  // the cache does not hold (the lambda's own expression) re-runs the
  // binding (a flyby): the lambda is created again while the call itself is
  // answered from the cache
  it should "send the stored sample again when a nested visualization re-runs the host" in {
    val contextId         = UUID.randomUUID()
    val (program, before) = sampledHost(contextId)

    val (_, attached) = attachToText(contextId, program.id("lambda"))
    sampleUpdates(attached).map(_.samples) shouldEqual Seq(Seq(before))
    furtherRuns(contextId) shouldEqual 0
  }

  // n3 (O2): `notEvaluated` answers the selection, so the host is cached
  it should "report a host that does not create the lambda as not evaluated, and cache it" in {
    // `pick` takes the lambda suspended and never forces it
    val lambda = "item-> item * rate"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = pick False prices ($lambda)
         |    result
         |""".stripMargin,
      Seq(
        (
          "result",
          s"pick False prices ($lambda)",
          s"pick False prices ($lambda)"
        ),
        ("lambda", lambda, lambda),
        ("body", lambda, "item * rate")
      ),
      trailer =
        "\npick c xs ~f =\n    IO.println \"host\"\n    if c then xs.map f else xs\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")

    context.out.reset()
    val responses = setCallSamples(contextId, lambdaId -> 1)
    briefs(responses) shouldEqual Seq(notEvaluated(lambdaId, 1))
    outputCount("host") shouldEqual 1

    // the stored sample answers the selection: nothing is invalidated, the
    // host comes from the cache, and the stored entry is sent again
    context.out.reset()
    val again = recompute(contextId)
    samplesIn(again) shouldEqual samplesIn(responses)
    outputCount("host") shouldEqual 0
    // an invalidation would have sent the lambda's id as pending
    again.collect {
      case Api.Response(None, Api.ExpressionUpdates(_, updates)) =>
        updates.filter(_.expressionId == lambdaId)
    }.flatten shouldBe empty
  }

  // === The body's values ===================================================

  // n1
  it should "report a body expression not run in the sampled call as not executed" in {
    val lambda =
      "item->\n        r = if item > 10 then item * 2 else item - 1\n        r"
    val program = lambdaProgram(
      "[12.5, 8, 20]",
      s"prices.map $lambda",
      Seq(
        ("lambda", lambda, lambda),
        ("big", lambda, "item * 2"),
        ("small", lambda, "item - 1"),
        // the reference on the last line (the name the binding defines has
        // no value and is in neither list)
        ("r", "1\n        r", "r")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")

    val sample = sampleOf(setCallSamples(contextId, lambdaId -> 2), lambdaId)
    unavailableIn(sample, program.id("big")) shouldEqual Some(
      Api.UnavailableReason.NotExecuted()
    )
    valueIn(sample, program.id("small")) should not be empty
    // every body expression is in exactly one of the two lists
    val inValues      = sample.values.map(_.expressionId).toSet
    val inUnavailable = sample.unavailable.map(_.expressionId).toSet
    (inValues intersect inUnavailable) shouldBe empty
    (inValues ++ inUnavailable) should contain allOf (
      program.id("big"),
      program.id("small"),
      program.id("r")
    )
  }

  // n2 (S4): a value forced after its call belongs to no counted call
  it should "not file a suspended body value forced after its call under a later call" in {
    // each call returns a function that evaluates `item + 1` later
    val lambda = "item-> delay (item + 1)"
    val program = new Program(
      s"""    f = $lambda
         |    thunks = [1, 2, 3].map f
         |    result = thunks.map g-> g Nothing
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("body", "(item + 1)", "item + 1"),
        ("mainLast", "    result\n", "result")
      ),
      trailer = "\ndelay ~x = _-> x\n"
    )
    val responses = checkSameResult(program, "lambda", 2)
    val sample    = sampleOf(responses, program.id("lambda"))
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
    unavailableIn(sample, program.id("body")) shouldEqual Some(
      Api.UnavailableReason.NotExecuted()
    )
  }

  // n4
  it should "send one entry for a lambda called directly and inside another selected lambda" in {
    val f     = "x-> x * 2"
    val outer = "row->\n        row.map f"
    val program = new Program(
      s"""    f = $f
         |    a = f 1
         |    result = [[1, 2], [3]].map $outer
         |    result
         |""".stripMargin,
      Seq(("f", f, f), ("outer", outer, outer))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

    val responses =
      setCallSamples(contextId, program.id("f") -> 1, program.id("outer") -> 2)
    samplesIn(responses).map(_.expressionId) should contain theSameElementsAs
    Seq(program.id("f"), program.id("outer"))
    // `f` is not written in `outer`: its calls are counted everywhere
    briefs(responses) should contain theSameElementsAs Seq(
      sampled(program.id("f"), 1, 4),
      sampled(program.id("outer"), 2, 2)
    )
  }

  // n5
  it should "precede every execution complete with the call samples of its revision" in {
    val contextId    = UUID.randomUUID()
    val (program, _) = sampledHost(contextId)
    val revision     = nextRevision
    val edited = {
      val at = program.position("other = 5")
      editFile(
        model.Position(at.line, at.character + 8),
        model.Position(at.line, at.character + 9),
        "6"
      )
      receiveExecution(contextId)
    }
    val recomputed    = recompute(contextId)
    val (_, attached) = attachToText(contextId, program.id("mainLast"))
    for (run <- Seq(edited, recomputed, attached)) {
      revisionIn(run) shouldEqual revision
    }
  }

  // n6
  it should "drop the stored values on push and pop, and report not found in an entered function" in {
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    result = prices.map item-> item * 2
         |    other = helper 5
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", "item-> item * 2", "item-> item * 2"),
        ("body", "item-> item * 2", "item * 2"),
        ("other", "other = helper 5", "helper 5")
      ),
      trailer = "\nhelper x = x + 1\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    val before   = samplesIn(setCallSamples(contextId, lambdaId -> 2)).head

    val entered = push(contextId, Api.StackItem.LocalCall(program.id("other")))
    briefs(entered) shouldEqual Seq(notFound(lambdaId, 2))

    // back in main: the stored sample was dropped, so the host runs again
    val back  = pop(contextId, executes = true)
    val after = samplesIn(back).head
    brief(after) shouldEqual sampled(lambdaId, 2, 3)
    after.snapshot should not equal before.snapshot
  }

  // === Before the first run, and ids that come late ========================

  // D5: a frame saved open sends its selection while the project starts
  it should "answer a selection made before the context's stack is pushed" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    setCallSamplesNoRun(contextId, program.id("lambda") -> 2)

    val responses = openAndPushIn(program, contextId)
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
    revisionIn(responses) shouldEqual nextRevision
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
    val (_, revision) = sendCallSamples(contextId, program.id("lambda") -> 2)
    val received      = ListBuffer[Api.Response]()
    def answered      = sampleUpdates(received.toSeq).exists(_.revision == revision)
    while (!answered) {
      context.receiveWithTimeout(60) match {
        case Some(msg) => received += msg
        case None      => fail(s"No answer; received: $received")
      }
    }
    val (_, rest) = drainFor(contextId)
    sampleUpdates(received.toSeq ++ rest)
      .filter(_.revision == revision)
      .flatMap(_.samples)
      .map(brief)
      .distinct shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
  }

  it should "keep a selection whose id no module holds yet" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)

    // the id the IDE gives the lambda reaches the runtime after the selection
    val later = UUID.randomUUID()
    briefs(setCallSamples(contextId, later -> 2)) shouldEqual Seq(
      notFound(later, 2)
    )

    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val start  = program.code.indexOf(lambda)
    sendIdMap(model.Span(start, start + lambda.length) -> later)
    briefs(receiveExecution(contextId)) shouldEqual Seq(sampled(later, 2, 3))
  }

  // === Host evaluations (N5) ===============================================

  it should "evaluate the host once per selection" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")

    // select: one evaluation, and no run after it
    context.out.reset()
    briefs(setCallSamples(contextId, lambda -> 1)) shouldEqual Seq(
      sampled(lambda, 1, 3)
    )
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3

    // a recompute after it takes the host from the cache
    context.out.reset()
    briefs(recompute(contextId)) shouldEqual Seq(sampled(lambda, 1, 3))
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 0

    // a visualization attached to a body node after the selection's run
    // shows the sampled call's value without running anything
    context.out.reset()
    val (visGross, attached) = attachServed(contextId, program.id("gross"))
    visualizationTexts(attached, visGross) shouldEqual Seq("25.0")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 0

    // a step with the visualization attached: one evaluation, and its value
    context.out.reset()
    val stepped = setCallSamples(contextId, lambda -> 2)
    briefs(stepped) shouldEqual Seq(sampled(lambda, 2, 3))
    visualizationTexts(stepped, visGross) shouldEqual Seq("16")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3

    // and back, with a second visualization attached before the step
    val (visLast, _) = attachServed(contextId, program.id("last"))
    furtherRuns(contextId) shouldEqual 0
    context.out.reset()
    val back = setCallSamples(contextId, lambda -> 1)
    visualizationTexts(back, visGross) shouldEqual Seq("25.0")
    visualizationTexts(back, visLast) shouldEqual Seq("26.0")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3
  }

  // N5: a step that comes while the run of the step before it is going.
  // That run is not stopped (#996); only the latest selection is answered
  it should "answer only the latest selection when the selection changes during a run" in {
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
    val (_, superseded) = sendCallSamples(contextId, program.id("lambda") -> 20)
    val deadline        = System.currentTimeMillis() + 60000
    while (bodyRuns < 3) {
      if (System.currentTimeMillis() > deadline) {
        fail("The run for call 20 did not start")
      }
      Thread.sleep(20)
    }
    // ... when the next step comes: only this one is answered as sampled
    val stepped   = setCallSamples(contextId, program.id("lambda") -> 1)
    val (_, rest) = drainFor(contextId)
    val updates   = sampleUpdates(stepped ++ rest)
    updates
      .filter(_.revision > superseded)
      .flatMap(_.samples)
      .map(brief) shouldEqual
    Seq(sampled(program.id("lambda"), 1, 20))
    // an aborted run sends nothing; one that finished answers its revision
    updates
      .filter(_.revision == superseded)
      .flatMap(_.samples)
      .map(brief)
      .foreach {
        _ shouldEqual sampled(program.id("lambda"), 20, 20)
      }
    bodyRuns should be <= 40
  }

  // === What is asked for during a Live run (#987) ===========================

  /** The map program with a binding after the host, `pause`, that prints
    * `pause` and waits for the latch `cs-pause`, if there is one, one,
    * `after`, that calls a method of the module, and one, `written`, that
    * prints `live` in a Live run and `design` in another. In the method,
    * `noted` prints `inner live` or `inner design`. Then every run prints
    * `turn` and acquires the semaphore `cs-turns`, if there is one.
    */
  private def pausableProgram: Program = {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    pause = await_latch prices
         |    after = plus_one rate
         |    written = write
         |    await_turn
         |    prices
         |""".stripMargin,
      Seq(
        ("rate", "rate = 2", "2"),
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("pause", "pause = await_latch prices", "await_latch prices"),
        ("after", "after = plus_one rate", "plus_one rate"),
        ("written", "written = write", "write"),
        ("y", "y = x + 1", "x + 1"),
        ("noted", "noted = note x", "note x")
      ),
      header =
        "from Standard.Base import all\nfrom Standard.Base.Runtime.Context import Output\npolyglot java import java.lang.System as Java_System\n",
      trailer =
        "\nwrite = IO.println (if Output.is_enabled then \"live\" else \"design\")\n\nnote x =\n    IO.println (if Output.is_enabled then \"inner live\" else \"inner design\")\n    x\n\nplus_one x =\n    y = x + 1\n    noted = note x\n    y\n\nawait_latch x =\n    latch = Java_System.getProperties.get \"cs-pause\"\n    if latch.is_nothing then x else\n        IO.println \"pause\"\n        Polyglot.invoke latch \"await\" []\n        x\n\nawait_turn =\n    turns = Java_System.getProperties.get \"cs-turns\"\n    if turns.is_nothing.not then\n        IO.println \"turn\"\n        Polyglot.invoke turns \"acquire\" []\n"
    )
  }

  /** The request of a Live run that evaluates some bindings again. */
  private def liveRun(contextId: UUID, expressionIds: UUID*): ApiRequest =
    Api.RecomputeContextRequest(
      contextId,
      Some(
        Api.InvalidatedExpressions.Expressions(expressionIds.toVector, "test")
      ),
      Some(Api.ExecutionEnvironment.Live()),
      Seq()
    )

  /** Opens the program with call 2 selected, holds a Live run of it in
    * `pause`, runs `during` and lets the run go on.
    *
    * @param evaluated the bindings the Live run evaluates
    * @param answered whether what was received has what the test waits for; it
    *                 fails if that never comes
    * @return what was received from `during` on, until `answered` and then
    *         until nothing came for two seconds
    */
  private def duringLiveRun(
    program: Program,
    contextId: UUID,
    evaluated: Seq[String] = Seq("pause")
  )(
    during: => Unit
  )(answered: List[Api.Response] => Boolean): List[Api.Response] = {
    openAndPush(program, contextId)
    furtherRuns(contextId)
    sendCallSamples(contextId, program.id("lambda") -> 2)
    receiveExecution(contextId)
    furtherRuns(contextId)
    withLatches("cs-pause") { latches =>
      context.out.reset()
      context.send(
        Api.Request(
          UUID.randomUUID(),
          liveRun(contextId, evaluated.map(program.id): _*)
        )
      )
      awaitOutput("pause")
      during
      latches("cs-pause").countDown()
      val received = ListBuffer[Api.Response]()
      receiveUntil(received)(answered(received.toList))
      received.toList ++ drainFor(contextId)._2
    }
  }

  // Note [A Superseded Run Writes No Cache] in CallSampleGuard: the run of the
  // new selection keeps the Live one from writing the host only
  it should "keep what a Live run evaluates after the selection changed" in {
    context.close()
    startContext(sequential = false)
    val lambda = "item->\n        item * rate"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    pause = await_latch prices
         |    written = write rate
         |    prices
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("pause", "pause = await_latch prices", "await_latch prices"),
        ("written", "written = write rate", "write rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.System as Java_System\n",
      trailer =
        "\nwrite x =\n    IO.println \"written\"\n    x\n\nawait_latch x =\n    latch = Java_System.getProperties.get \"cs-pause\"\n    if latch.is_nothing then x else\n        IO.println \"pause\"\n        Polyglot.invoke latch \"await\" []\n        x\n"
    )
    val contextId = UUID.randomUUID()
    val lambdaId  = program.id("lambda")
    var selected  = 0L
    val received = duringLiveRun(
      program,
      contextId,
      evaluated = Seq("pause", "written")
    ) {
      selected = sendCallSamples(contextId, lambdaId -> 3)._2
      Thread.sleep(500)
      outputCount("written") shouldEqual 0
    }(sampleUpdates(_).exists(_.revision == selected))
    sampleUpdates(received).last.samples.map(brief) shouldEqual
    Seq(sampled(lambdaId, 3, 3))
    // by the Live run; the one that answers the selection takes its value
    outputCount("written") shouldEqual 1
  }

  // the language server lets as many jobs run at once as there are processors
  for (parallelism <- Seq(1, 8)) {
    it should s"answer the last of the selections made during a Live run ($parallelism jobs at once)" in {
      context.close()
      startContext(sequential = false, parallelism = parallelism)
      val program   = pausableProgram
      val contextId = UUID.randomUUID()
      val lambdaId  = program.id("lambda")
      var last      = 0L
      val received = duringLiveRun(program, contextId) {
        for (call <- Seq(3, 1, 3)) {
          last = sendCallSamples(contextId, lambdaId -> call)._2
          Thread.sleep(100)
        }
      }(sampleUpdates(_).exists(_.revision == last))
      // two of the runs can start after the last selection: both answer it
      sampleUpdates(received)
        .filter(_.revision == last)
        .flatMap(_.samples)
        .map(brief)
        .distinct shouldEqual Seq(sampled(lambdaId, 3, 3))
    }

    it should s"run the last of the edits made during a Live run ($parallelism jobs at once)" in {
      context.close()
      startContext(sequential = false, parallelism = parallelism)
      val program     = pausableProgram
      val contextId   = UUID.randomUUID()
      var after: UUID = null
      val received = duringLiveRun(program, contextId) {
        for (rate <- Seq("3", "4", "5")) {
          editFile(
            program.position("rate = 2", 7),
            program.position("rate = 2", 8),
            rate
          )
          Thread.sleep(100)
        }
        after = sendAttach(contextId, program.id("after"), "x -> x.to_text")
      }(visualizationTexts(_, after).contains("6"))
      visualizationTexts(received, after).last shouldEqual "6"
      sampleUpdates(received).last.samples.map(brief) shouldEqual
      Seq(sampled(program.id("lambda"), 2, 3))
    }

    it should s"evaluate every visualization attached during a Live run ($parallelism jobs at once)" in {
      context.close()
      startContext(sequential = false, parallelism = parallelism)
      val program   = pausableProgram
      val contextId = UUID.randomUUID()
      val attached  = ListBuffer[UUID]()
      val received = duringLiveRun(program, contextId) {
        for (name <- Seq("rate", "after", "pause")) {
          attached += sendAttach(contextId, program.id(name), "x -> x.to_text")
          Thread.sleep(100)
        }
      }(got => attached.forall(visualizationTexts(got, _).nonEmpty))
      attached.toSeq
        .map(visualizationTexts(received, _).lastOption) shouldEqual
      Seq(Some("2"), Some("3"), Some("[12.5, 8, 20]"))
    }

    // Notes [One Run Of A Context At A Time] and [A Live Run Invalidates For
    // Itself] in ExecuteJob: when the first Live run ends, both the second one
    // and the run of the change can start
    for {
      change      <- Seq("a selection", "an edit")
      isLiveFirst <- Seq(true, false)
    } {
      val order = if (isLiveFirst) "before" else "after"
      it should s"make a Live run asked for during another one, $order $change ($parallelism jobs at once)" in {
        context.close()
        startContext(sequential = false, parallelism = parallelism)
        val program   = pausableProgram
        val contextId = UUID.randomUUID()
        val lambdaId  = program.id("lambda")
        def askForLiveRun(): Unit = {
          context.send(
            Api.Request(
              UUID.randomUUID(),
              liveRun(contextId, program.id("written"))
            )
          )
          Thread.sleep(300)
        }
        val received = duringLiveRun(program, contextId) {
          if (isLiveFirst) askForLiveRun()
          if (change == "a selection") sendCallSamples(contextId, lambdaId -> 3)
          else
            editFile(
              program.position("rate = 2", 7),
              program.position("rate = 2", 8),
              "3"
            )
          Thread.sleep(300)
          if (!isLiveFirst) askForLiveRun()
        }(completions(contextId)(_) >= 3)
        outputCount("live") shouldEqual 1
        outputCount("design") shouldEqual 0
        sampleUpdates(received).last.samples.map(brief) shouldEqual Seq(
          sampled(lambdaId, if (change == "a selection") 3 else 2, 3)
        )
      }
    }
  }

  private val schedulerLogger =
    "org.enso.interpreter.instrument.execution.JobExecutionEngine"

  private val executeJobLogger =
    "org.enso.interpreter.instrument.job.ExecuteJob"

  /** Logs what becomes of the jobs that are to be cancelled late. */
  private val cancellationsLogger = s"$schedulerLogger.ForceJobCancellations"

  /** Runs `body` while `handle` gets every message a logger of the scheduler
    * logs, on the thread that logs it.
    */
  private def onMessageOf(name: String)(
    handle: String => Unit
  )(body: => Unit): Unit = {
    val logger = LoggerFactory.getLogger(name) match {
      case logger: ch.qos.logback.classic.Logger => logger
      case other =>
        fail(s"Expected a logback logger, got ${other.getClass}")
    }
    val previousLevel = logger.getLevel
    val observing = ObservedMessage.observe(
      logger,
      { message: ObservedMessage => handle(message.getFormattedMessage) }
    )
    logger.setLevel(ch.qos.logback.classic.Level.TRACE)
    try body
    finally {
      logger.setLevel(previousLevel)
      observing.close()
    }
  }

  /** Runs `body` while the first thread that logs a message is held there,
    * once `arm` was called.
    *
    * @param name the logger
    * @param message what the message starts with
    * @param body gets `arm`, a function that waits until the thread is held,
    *             and one that lets it go on
    */
  private def withThreadHeldAt[T](name: String, message: String)(
    body: (() => Unit, () => Unit, () => Unit) => T
  ): Unit = {
    val isArmed  = new java.util.concurrent.atomic.AtomicBoolean()
    val held     = new java.util.concurrent.CountDownLatch(1)
    val released = new java.util.concurrent.CountDownLatch(1)
    onMessageOf(name) { logged =>
      if (
        logged.startsWith(message) &&
        isArmed.compareAndSet(true, false)
      ) {
        held.countDown()
        val _ = released.await(60, java.util.concurrent.TimeUnit.SECONDS)
      }
    } {
      try {
        val _ = body(
          () => isArmed.set(true),
          () =>
            held.await(60, java.util.concurrent.TimeUnit.SECONDS) shouldBe true,
          () => released.countDown()
        )
      } finally released.countDown()
    }
  }

  /** Runs `body` with another time after which an aborted job is cancelled. */
  private def withLateCancellationAfter(millis: Int)(body: => Unit): Unit = {
    context.close()
    System.setProperty("enso.jobs.forceInterruptTimeout", millis.toString)
    try {
      startContext(sequential = false)
      body
    } finally System.clearProperty("enso.jobs.forceInterruptTimeout")
  }

  /** Lets the run that is held in `pause` go on. */
  private def releasePause(): Unit =
    System.getProperties
      .get("cs-pause")
      .asInstanceOf[java.util.concurrent.CountDownLatch]
      .countDown()

  private def completions(
    contextId: UUID
  )(responses: Seq[Api.Response]): Int =
    responses.count(_ == Api.Response(Api.ExecutionComplete(contextId)))

  /** Sends a request that asks for a run, and waits until the scheduler has
    * decided what to do with it: queue it, or count on one that is queued.
    */
  private def awaitRunRequested(payload: ApiRequest): Unit =
    awaitRunRequested(payload, _ => ())

  /** @param sent runs once the request is sent; it gets a function that says
    *             whether the scheduler has decided
    */
  private def awaitRunRequested(
    payload: ApiRequest,
    sent: (() => Boolean) => Unit
  ): Unit = {
    val decided = new java.util.concurrent.CountDownLatch(1)
    onMessageOf(schedulerLogger) { message =>
      if (
        message.startsWith("Submitting job: ExecuteJob") ||
        message.contains("duplicate job [ExecuteJob")
      ) decided.countDown()
    } {
      context.send(Api.Request(UUID.randomUUID(), payload))
      sent(() => decided.getCount == 0)
      decided.await(
        30,
        java.util.concurrent.TimeUnit.SECONDS
      ) shouldBe true
    }
  }

  /** Runs `body` and waits until so many jobs have been cancelled late, and so
    * many have not because they were asked for again.
    */
  private def awaitLateCancellations(cancelled: Int, spared: Int)(
    body: => Unit
  ): Unit = {
    val cancellations = new java.util.concurrent.CountDownLatch(cancelled)
    val spares        = new java.util.concurrent.CountDownLatch(spared)
    onMessageOf(cancellationsLogger) { message =>
      if (message.startsWith("Timeout is reached while")) {
        cancellations.countDown()
      } else if (message.startsWith("Not cancelling job")) {
        spares.countDown()
      }
    } {
      body
      for (latch <- Seq(cancellations, spares)) {
        latch.await(60, java.util.concurrent.TimeUnit.SECONDS) shouldBe true
      }
    }
  }

  /** Runs `body` while the first thread that logs a message of a late
    * cancellation is held there.
    *
    * @param message what the message starts with
    * @param body gets a function that waits until the thread is held, and one
    *             that lets it go on
    */
  private def withLateCancellationHeld(message: String)(
    body: (() => Unit, () => Unit) => Unit
  ): Unit = {
    val held     = new java.util.concurrent.CountDownLatch(1)
    val released = new java.util.concurrent.CountDownLatch(1)
    onMessageOf(cancellationsLogger) { logged =>
      if (logged.startsWith(message)) {
        held.countDown()
        val _ = released.await(60, java.util.concurrent.TimeUnit.SECONDS)
      }
    } {
      try body(
        () =>
          held.await(60, java.util.concurrent.TimeUnit.SECONDS) shouldBe true,
        () => released.countDown()
      )
      finally released.countDown()
    }
  }

  /** Whether a thread waits for the scheduler's monitor. */
  private def isSchedulerWaitedFor: Boolean =
    Thread.getAllStackTraces.entrySet.stream.anyMatch { entry =>
      entry.getKey.getState == Thread.State.BLOCKED &&
      entry.getValue.headOption.exists(_.getClassName == schedulerLogger)
    }

  /** Asks for a run of the shown function, by a visualization of an unknown
    * expression. During a Live run it waits in the queue: one job at a time.
    */
  private def queueRun(contextId: UUID): Unit =
    awaitRunRequested(
      Api.AttachVisualization(
        UUID.randomUUID(),
        UUID.randomUUID(),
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

  /** Enters `plus_one`, which aborts the queued runs and asks for one. */
  private def enter(contextId: UUID, program: Program): Unit =
    awaitRunRequested(
      Api.PushContextRequest(
        contextId,
        Api.StackItem.LocalCall(program.id("after"))
      )
    )

  /** Leaves it, which aborts the queued runs and asks for one of `main`. */
  private def leave(contextId: UUID): Unit =
    awaitRunRequested(Api.PopContextRequest(contextId))

  // the pop finds the run of `main` that the push aborted still in the queue,
  // and so asks for no other (Note [An Aborted Job Can Be Needed Again] in
  // JobExecutionEngine)
  it should "run a function returned to during a Live run that outlasts the late cancellation" in
  withLateCancellationAfter(3000) {
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    val received = duringLiveRun(program, contextId) {
      // the run of the function that was left is cancelled, not that of `main`
      awaitLateCancellations(cancelled = 1, spared = 1) {
        queueRun(contextId)
        enter(contextId, program)
        leave(contextId)
      }
    }(completions(contextId)(_) >= 2)
    // the Live run and the one of the pop
    completions(contextId)(received) shouldEqual 2
  }

  // Note [A Run Of A Function That Was Left] in ExecuteJob: the run of `main`
  // is before that of `plus_one` in the queue
  it should "not run a function that was left while its run was in the queue" in {
    context.close()
    startContext(sequential = false)
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    val received = duringLiveRun(program, contextId) {
      queueRun(contextId)
      enter(contextId, program)
      leave(contextId)
    }(completions(contextId)(_) >= 2)
    completions(contextId)(received) shouldEqual 2
    sampleUpdates(received).last.samples.map(brief) shouldEqual
    Seq(sampled(program.id("lambda"), 2, 3))
  }

  // Note [A Duplicate Must Not Drop A Needed Job] in JobExecutionEngine: the
  // first Live run has let go of its locks, but is still in the queue
  it should "keep a Live run that waits for another one when the selection changes" in {
    context.close()
    startContext(sequential = false, parallelism = 8)
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    val lambdaId  = program.id("lambda")
    withThreadHeldAt(executeJobLogger, "Finished ExecuteJob") {
      (arm, awaitHeld, release) =>
        val received = duringLiveRun(program, contextId) {
          arm()
          releasePause()
          awaitHeld()
          awaitRunRequested(liveRun(contextId, program.id("written")))
          sendCallSamples(contextId, lambdaId -> 3)
          Thread.sleep(500)
          release()
        }(completions(contextId)(_) >= 3)
        outputCount("live") shouldEqual 1
        outputCount("design") shouldEqual 0
        sampleUpdates(received).last.samples.map(brief) shouldEqual
        Seq(sampled(lambdaId, 3, 3))
    }
  }

  // somebody asked for its effects; but its answer would be about a function
  // that is not shown
  for (parallelism <- Seq(1, 8)) {
    it should s"make a Live run of a function that was left, and answer no selection with it ($parallelism jobs at once)" in {
      context.close()
      startContext(sequential = false, parallelism = parallelism)
      val program   = pausableProgram
      val contextId = UUID.randomUUID()
      val received = duringLiveRun(program, contextId) {
        enter(contextId, program)
        context.send(
          Api.Request(
            UUID.randomUUID(),
            liveRun(contextId, program.id("noted"))
          )
        )
        Thread.sleep(300)
        leave(contextId)
      }(_ => outputCount("inner live") > 0)
      outputCount("inner live") shouldEqual 1
      outputCount("inner design") shouldEqual 0
      sampleUpdates(received).last.samples.map(brief) shouldEqual
      Seq(sampled(program.id("lambda"), 2, 3))
    }
  }

  /** Opens the program and enters `plus_one`, then starts a Live run of it and
    * holds that when it has let go of its locks. `during` runs while it is held,
    * and gets a function that lets it go on.
    */
  private def afterLiveRunOfTheFunction(program: Program, contextId: UUID)(
    during: (() => Unit) => Unit
  ): Unit = {
    context.close()
    startContext(sequential = false, parallelism = 8)
    openAndPush(program, contextId)
    furtherRuns(contextId)
    enter(contextId, program)
    furtherRuns(contextId)
    context.out.reset()
    withThreadHeldAt(executeJobLogger, "Finished ExecuteJob") {
      (arm, awaitHeld, release) =>
        arm()
        context.send(
          Api.Request(UUID.randomUUID(), liveRun(contextId, program.id("y")))
        )
        awaitHeld()
        context.out.reset()
        during(release)
    }
  }

  it should "make a Live run that waits for another one once its function was left" in {
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    afterLiveRunOfTheFunction(program, contextId) { release =>
      awaitRunRequested(liveRun(contextId, program.id("noted")))
      leave(contextId)
      release()
      furtherRuns(contextId)
      outputCount("inner live") shouldEqual 1
      outputCount("inner design") shouldEqual 0

      // nothing of the request is left for the next Live run
      context.send(
        Api.Request(UUID.randomUUID(), liveRun(contextId, program.id("rate")))
      )
      furtherRuns(contextId)
      outputCount("inner live") shouldEqual 1
    }
  }

  it should "not make a Live run once its context is destroyed" in {
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    afterLiveRunOfTheFunction(program, contextId) { release =>
      awaitRunRequested(liveRun(contextId, program.id("noted")))
      context.send(
        Api.Request(UUID.randomUUID(), Api.DestroyContextRequest(contextId))
      )
      val received = ListBuffer[Api.Response]()
      receiveUntil(received)(
        received.exists(_.payload == Api.DestroyContextResponse(contextId))
      )
      release()
      furtherRuns(contextId)
      outputCount("inner live") shouldEqual 0
    }
  }

  // Note [A Live Run Invalidates For Itself] in ExecuteJob: the first request's
  // job has run its hooks, and the second request counts on it
  it should "evaluate what a Live run is asked for when it waits for its locks" in {
    context.close()
    startContext(sequential = false, parallelism = 8)
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    context.out.reset()
    withThreadHeldAt(executeJobLogger, "Hooks are run") {
      (arm, awaitHeld, release) =>
        arm()
        context.send(
          Api.Request(UUID.randomUUID(), liveRun(contextId, program.id("rate")))
        )
        awaitHeld()
        awaitRunRequested(liveRun(contextId, program.id("written")))
        release()
        furtherRuns(contextId) shouldEqual 1
        outputCount("live") shouldEqual 1
    }
  }

  // === Stop (#1203) =========================================================

  /** Sends a Stop and waits for its answer.
    *
    * @return what was received until then
    */
  private def stop(contextId: UUID): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.InterruptContextRequest(contextId)))
    val received = ListBuffer[Api.Response]()
    receiveUntil(received)(
      received.contains(
        Api.Response(requestId, Api.InterruptContextResponse(contextId))
      )
    )
    received.toList
  }

  // Note [A Stop Reaches What Has Not Started] in ExecuteJob
  for {
    parallelism <- Seq(1, 8)
    stops       <- Seq(1, 2)
  } {
    it should s"not start a Live run that waited when it was stopped, but one asked for later ($parallelism jobs at once, $stops times)" in {
      context.close()
      startContext(sequential = false, parallelism = parallelism)
      val program   = pausableProgram
      val contextId = UUID.randomUUID()
      val received = duringLiveRun(program, contextId) {
        context.send(
          Api.Request(
            UUID.randomUUID(),
            liveRun(contextId, program.id("written"))
          )
        )
        Thread.sleep(300)
        for (_ <- 1 to stops) stop(contextId)
      }(completions(contextId)(_) >= 2)
      outputCount("live") shouldEqual 0
      // the run that was going, and the one that waited: the client waits for it
      completions(contextId)(received) shouldEqual 2

      context.send(
        Api.Request(
          UUID.randomUUID(),
          liveRun(contextId, program.id("written"))
        )
      )
      furtherRuns(contextId) shouldEqual 1
      outputCount("live") shouldEqual 1
    }
  }

  for (
    (when, logger, message) <- Seq(
      ("before it takes its locks", executeJobLogger, "Hooks are run"),
      (
        "just before its program",
        "org.enso.interpreter.instrument.job.ProgramExecutionSupport",
        "Run program"
      )
    )
  )
    it should s"not let a Live run slip through that is stopped $when" in {
      context.close()
      startContext(sequential = false, parallelism = 8)
      val program   = pausableProgram
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      furtherRuns(contextId)
      context.out.reset()
      withThreadHeldAt(logger, message) { (arm, awaitHeld, release) =>
        arm()
        context.send(
          Api.Request(
            UUID.randomUUID(),
            liveRun(contextId, program.id("written"))
          )
        )
        awaitHeld()
        stop(contextId)
        release()
        furtherRuns(contextId) shouldEqual 1
        outputCount("live") shouldEqual 0
      }
    }

  // the IDE's button on a node: an ordinary run, in which the node is Live
  for (isStopped <- Seq(true, false)) {
    val outcome = if (isStopped) "not write" else "write"
    it should s"$outcome for a node that is to run once, when its run waits and is ${if (isStopped) "stopped" else "not stopped"}" in {
      context.close()
      startContext(sequential = false)
      val program   = pausableProgram
      val contextId = UUID.randomUUID()
      duringLiveRun(program, contextId) {
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.RecomputeContextRequest(
              contextId,
              None,
              None,
              Seq(
                Api.ExpressionConfig(
                  program.id("written"),
                  Some(Api.ExecutionEnvironment.Live())
                )
              )
            )
          )
        )
        Thread.sleep(300)
        if (isStopped) stop(contextId)
      }(completions(contextId)(_) >= 2)
      outputCount("live") shouldEqual (if (isStopped) 0 else 1)
    }
  }

  it should "run a function returned to at the very moment of the late cancellation" in
  withLateCancellationAfter(3000) {
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    val received = duringLiveRun(program, contextId) {
      // the first run of `main`, and that of the function that was left
      awaitLateCancellations(cancelled = 2, spared = 0) {
        // between the check that the job is still to be cancelled and the
        // cancellation: the pop has to wait, or it would count on a job that
        // is cancelled next
        withLateCancellationHeld("Cancelling job") { (awaitHeld, release) =>
          queueRun(contextId)
          enter(contextId, program)
          awaitHeld()
          awaitRunRequested(
            Api.PopContextRequest(contextId),
            isDecided => {
              val deadline = System.nanoTime() + 30000000000L
              while (!isDecided() && !isSchedulerWaitedFor) {
                if (System.nanoTime() > deadline) fail("The pop did not come")
                Thread.sleep(5)
              }
              release()
            }
          )
        }
      }
    }(completions(contextId)(_) >= 2)
    // the Live run and the one of the pop
    completions(contextId)(received) shouldEqual 2
  }

  it should "cancel a job that was needed again once it is aborted again" in
  withLateCancellationAfter(3000) {
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    val received = duringLiveRun(program, contextId) {
      // the runs of `main` and of the function as first entered; the wait of
      // the first abort finds that the job of `main` was asked for again
      awaitLateCancellations(cancelled = 2, spared = 1) {
        queueRun(contextId)
        enter(contextId, program)
        leave(contextId)
        enter(contextId, program)
      }
    }(completions(contextId)(_) >= 2)
    // the Live run and the one of the second push; not the one of `main`
    completions(contextId)(received) shouldEqual 2
  }

  // the job is that of `main`. When its turn comes, `main` is not shown, so it
  // does nothing, but a job that was cancelled would not even get there
  it should "give a job aborted again its whole time" in
  withLateCancellationAfter(6000) {
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    val skipped   = new java.util.concurrent.atomic.AtomicInteger()
    onMessageOf(executeJobLogger) { message =>
      if (message.startsWith("Skipping ExecuteJob")) {
        val _ = skipped.incrementAndGet()
      }
    } {
      val received = duringLiveRun(program, contextId) {
        awaitLateCancellations(cancelled = 1, spared = 1) {
          // the time of the first abort is over when the last one comes
          withLateCancellationHeld("Timeout is reached for job") {
            (awaitHeld, release) =>
              queueRun(contextId)
              enter(contextId, program)
              leave(contextId)
              awaitHeld()
              enter(contextId, program)
              release()
          }
        }
      }(completions(contextId)(_) >= 2)
      // the Live run, and the one of the second push
      completions(contextId)(received) shouldEqual 2
      skipped.get shouldEqual 1
    }
  }

  // an explicit push on a stack that is not empty is refused: nothing is asked
  // for in place of what it would abort
  it should "keep the queued run, and answer an attach that waits for it, when a push is refused" in {
    context.close()
    startContext(sequential = false)
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    val turns     = new java.util.concurrent.Semaphore(1)
    val vis       = UUID.randomUUID()
    val aborted   = new java.util.concurrent.ConcurrentLinkedQueue[String]()
    try {
      val received = duringLiveRun(program, contextId) {
        System.getProperties.put("cs-turns", turns)
        queueRun(contextId)
        val requestId = UUID.randomUUID()
        onMessageOf(schedulerLogger) { message =>
          if (message.startsWith("Aborting job")) {
            val _ = aborted.add(message)
          }
        } {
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
          val refused = ListBuffer[Api.Response]()
          receiveUntil(refused)(
            refused.contains(
              Api.Response(requestId, Api.InvalidStackItemError(contextId))
            )
          )
        }
      } { _ =>
        // the Live run takes the one turn; the queued run waits for another,
        // and the attach waits for that run
        awaitOutput("turn", 2)
        awaitRunRequested(
          Api.AttachVisualization(
            vis,
            program.id("rate"),
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.InFrame("(1 + 41).to_text"),
              moduleName
            )
          )
        )
        turns.release(100)
        true
      }
      aborted.toArray shouldBe empty
      val answer =
        if (visualizationTexts(received, vis).nonEmpty) received
        else received ++ receiveUntilVisualized(vis)
      visualizationTexts(answer, vis) shouldEqual Seq("42")
    } finally {
      turns.release(100)
      System.getProperties.remove("cs-turns")
    }
  }

  it should "run a function entered again in the frame it is shown in" in {
    context.close()
    startContext(sequential = false)
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    duringLiveRun(program, contextId) {
      enter(contextId, program)
      leave(contextId)
      enter(contextId, program)
    }(completions(contextId)(_) >= 2)
    // the frame shown has the value: no run is needed for it
    val vis       = sendAttach(contextId, program.id("y"), "x -> x.to_text")
    val (runs, y) = drainFor(contextId)
    visualizationTexts(y, vis) shouldEqual Seq("3")
    runs shouldEqual 0
  }

  // === Visualizations of body expressions ==================================

  // Note [A Body Visualization Is Served From The Stored Sample]
  it should "send the sampled call's value to a visualization attached to a body node" in {
    val contextId    = UUID.randomUUID()
    val (program, _) = sampledHost(contextId)

    val (visGross, gross) = attachServed(contextId, program.id("gross"))
    visualizationTexts(gross, visGross) shouldEqual Seq("16")
    val (visLast, last) = attachServed(contextId, program.id("last"))
    visualizationTexts(last, visLast) shouldEqual Seq("17")
    // served from the stored sample: no run
    furtherRuns(contextId) shouldEqual 0
  }

  it should "serve a modify of a body visualization from the stored sample" in {
    val contextId     = UUID.randomUUID()
    val (program, _)  = sampledHost(contextId)
    val (visGross, _) = attachServed(contextId, program.id("gross"))

    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.ModifyVisualization(
          visGross,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression
              .Text(moduleName, "x -> (x * 10).to_text", Vector()),
            moduleName
          )
        )
      )
    )
    visualizationTexts(receiveUntilVisualized(visGross), visGross) shouldEqual
    Seq("160")
    furtherRuns(contextId) shouldEqual 0
  }

  it should "send a body visualization attached before the answer the sampled value, with no extra run" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")

    // without a selection the body reports nothing
    val (visGross, _) = attachToText(contextId, program.id("gross"))
    furtherRuns(contextId)
    context.out.reset()
    val selected = setCallSamples(contextId, lambda -> 3)
    briefs(selected) shouldEqual Seq(sampled(lambda, 3, 3))
    visualizationTexts(selected, visGross) shouldEqual Seq("40")
    furtherRuns(contextId) shouldEqual 0
    bodyRuns shouldEqual 3
  }

  it should "send a visualization attached between a step and its answer only the new call's value" in {
    val contextId    = UUID.randomUUID()
    val (program, _) = sampledHost(contextId)

    // the step drops the stored call 2; the visualization comes before or
    // after its answer, but never sees call 2
    sendCallSamples(contextId, program.id("lambda") -> 3)
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.AttachVisualization(
          visualizationId,
          program.id("gross"),
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression
              .Text(moduleName, "x -> x.to_text", Vector()),
            moduleName
          )
        )
      )
    )
    val received     = receiveUntilVisualized(visualizationId)
    val (runs, rest) = drainFor(contextId)
    visualizationTexts(received ++ rest, visualizationId) shouldEqual Seq("40")
    // the step's run; a visualization deferred (it could not take the locks
    // while that run held them) and registered after the run stored its value
    // takes one more run, which keeps the host
    (received.count {
      case Api.Response(_, Api.ExecutionComplete(`contextId`)) => true
      case _                                                   => false
    } + runs) should (be >= 1 and be <= 2)
    sampleUpdates(received ++ rest)
      .flatMap(_.samples)
      .map(brief)
      .distinct shouldEqual
    Seq(sampled(program.id("lambda"), 3, 3))
  }

  it should "evaluate a body visualization again from a fresh sample after an edit" in {
    val contextId     = UUID.randomUUID()
    val (program, _)  = sampledHost(contextId)
    val (visGross, _) = attachServed(contextId, program.id("gross"))

    val at = program.position("rate = 2")
    editFile(
      model.Position(at.line, at.character + 7),
      model.Position(at.line, at.character + 8),
      "3"
    )
    val responses = receiveExecution(contextId)
    briefs(responses) shouldEqual Seq(sampled(program.id("lambda"), 2, 3))
    visualizationTexts(responses, visGross) shouldEqual Seq("24")
  }

  it should "fail an InFrame visualization of a body expression explicitly" in {
    val contextId       = UUID.randomUUID()
    val (program, _)    = sampledHost(contextId)
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.AttachVisualization(
          visualizationId,
          program.id("gross"),
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.InFrame("item.to_text"),
            moduleName
          )
        )
      )
    )
    val received = receiveUntilVisualized(visualizationId)
    received.collect {
      case Api.Response(
            None,
            Api.VisualizationEvaluationFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              message,
              _
            )
          ) =>
        message
    } shouldEqual Seq(
      "An InFrame visualization is not available for an expression in a function frame."
    )
    furtherRuns(contextId) shouldEqual 0
  }

  // === Sampling sessions ===================================================

  /** Creates a context and pushes `main` of the already open main module. */
  private def createAndPush(contextId: UUID): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    push(
      contextId,
      Api.StackItem.ExplicitCall(
        Api.MethodPointer(moduleName, moduleName, "main"),
        None,
        Vector()
      )
    )
  }

  private def openSessions: Int =
    IdExecutionService.OPEN_SAMPLING_SESSIONS.get()

  // Note [A Sampling Session Keeps Both Bindings]
  it should "keep two contexts sampling the same function apart" in {
    val program = mapProgram()
    val first   = UUID.randomUUID()
    val second  = UUID.randomUUID()
    openAndPush(program, first)
    createAndPush(second)
    val lambda = program.id("lambda")
    val gross  = program.id("gross")

    briefs(setCallSamples(first, lambda -> 2)) shouldEqual Seq(
      sampled(lambda, 2, 3)
    )
    briefs(setCallSamples(second, lambda -> 3)) shouldEqual Seq(
      sampled(lambda, 3, 3)
    )
    val (visFirst, firstServed)   = attachServed(first, gross)
    val (visSecond, secondServed) = attachServed(second, gross)
    visualizationTexts(firstServed, visFirst) shouldEqual Seq("16")
    visualizationTexts(secondServed, visSecond) shouldEqual Seq("40")

    // each context's steps use its own session and give its own values
    for ((call, expected) <- Seq((1, "25.0"), (3, "40"), (2, "16"))) {
      val stepped = setCallSamples(first, lambda -> call)
      briefs(stepped) shouldEqual Seq(sampled(lambda, call, 3))
      visualizationTexts(stepped, visFirst) shouldEqual Seq(expected)
      val other = recompute(second)
      briefs(other) shouldEqual Seq(sampled(lambda, 3, 3))
      visualizationTexts(other, visSecond) shouldBe empty
    }
    val last = setCallSamples(second, lambda -> 1)
    visualizationTexts(last, visSecond) shouldEqual Seq("25.0")
  }

  it should "close a context's sampling session when the context is destroyed" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    val before    = openSessions
    openAndPush(program, contextId)
    setCallSamples(contextId, program.id("lambda") -> 2)
    openSessions shouldEqual before + 1
    // a step of the same lambda keeps the session
    setCallSamples(contextId, program.id("lambda") -> 3)
    openSessions shouldEqual before + 1

    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.DestroyContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.DestroyContextResponse(contextId))
    )
    openSessions shouldEqual before
  }

  it should "bind nothing for sampling once no lambda is selected" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    val before    = openSessions
    openAndPush(program, contextId)
    setCallSamples(contextId, program.id("lambda") -> 2)
    openSessions shouldEqual before + 1

    setCallSamplesNoRun(contextId)
    openSessions shouldEqual before
    val responses = recompute(contextId)
    sampleUpdates(responses) shouldBe empty
    openSessions shouldEqual before
  }

  // === Council round 1 =====================================================

  /** Receives messages until the end of the next execution of the context,
    * keeping everything received before it.
    */
  private def receiveUntilEnd(contextId: UUID): List[Api.Response] =
    receiveExecution(contextId)

  /** Waits until the lambda's body has printed `call` at least `n` times. */
  private def awaitBodyRuns(n: Int): Unit = {
    val deadline = System.currentTimeMillis() + 60000
    while (bodyRuns < n) {
      if (System.currentTimeMillis() > deadline) {
        fail(s"The body did not run $n times")
      }
      Thread.sleep(20)
    }
  }

  // C1: a session in use by a run is never disposed under it
  it should "keep a run's bindings when the selections are cleared while it runs" in {
    context.close()
    startContext(sequential = false)
    val lambda =
      "item->\n        IO.println \"call\"\n        Thread.sleep 100\n        item * 2"
    val program = new Program(
      s"""    prices = (1.up_to 11).to_vector
         |    result = prices.map $lambda
         |    after = Output.is_enabled
         |    IO.println after
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("after", "after = Output.is_enabled", "Output.is_enabled")
      ),
      header =
        "from Standard.Base import all\nfrom Standard.Base.Runtime.Context import Output\npolyglot java import java.lang.Thread\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    setCallSamples(contextId, program.id("lambda") -> 1)
    furtherRuns(contextId)

    // the host runs in the live environment; the selections are cleared
    // while it does
    context.out.reset()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          Some(
            Api.InvalidatedExpressions.Expressions(
              Vector(program.id("result")),
              "test"
            )
          ),
          None,
          Seq(
            Api.ExpressionConfig(
              program.id("result"),
              Some(Api.ExecutionEnvironment.Live())
            )
          )
        )
      )
    )
    awaitBodyRuns(3)
    sendCallSamples(contextId)
    val responses = receiveUntilEnd(contextId)
    responses.last shouldEqual context.executionComplete(contextId)
    // the live environment of `result` ended with it, as without a selection
    context.out.toString(StandardCharsets.UTF_8).linesIterator.toList should
    contain("False")
    context.out.toString(StandardCharsets.UTF_8).linesIterator.toList should
    not contain "True"
    // the expressions after the host are reported
    updatesFor(responses, program.id("result")) should not be empty
  }

  // C2: describing a sampled value runs no guest code inside the program
  it should "not run a value's description inside the observed run" in {
    val lambda =
      "item->\n        w = Warning.attach (Noisy.Value item) item\n        Warning.clear w"
    val program = new Program(
      s"""    IO.println "start"
         |    prices = [1, 2, 3]
         |    result = prices.map $lambda
         |    IO.println "end"
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        (
          "w",
          "Warning.attach (Noisy.Value item) item",
          "Warning.attach (Noisy.Value item) item"
        )
      ),
      trailer =
        "\ntype Noisy\n    Value x\n\n    to_display_text self =\n        IO.println \"noisy\"\n        \"noisy \" + self.x.to_text\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    def noisyWithin(): Int = {
      val lines =
        context.out.toString(StandardCharsets.UTF_8).linesIterator.toList
      lines
        .dropWhile(_ != "start")
        .takeWhile(_ != "end")
        .count(_ == "noisy")
    }
    context.out.reset()
    recompute(contextId)
    val unsampled = noisyWithin()

    context.out.reset()
    val responses = setCallSamples(contextId, program.id("lambda") -> 2)
    noisyWithin() shouldEqual unsampled
    // the value is still described, with its warning
    valueIn(sampleOf(responses, program.id("lambda")), program.id("w"))
      .map(_.payload) should matchPattern {
      case Some(Api.ExpressionUpdate.Payload.Value(Some(_), _)) =>
    }
  }

  // I1: the counts of a stored sample are whole or replayed whole
  private def twoPlacesProgram: Program = {
    val lambda = "item-> item * rate"
    new Program(
      s"""    rate = 2
         |    f = $lambda
         |    first = (log "first" [1, 2]).map f
         |    second = (log "second" [100, 200]).map f
         |    first + second
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("body", lambda, "item * rate"),
        (
          "first",
          "(log \"first\" [1, 2]).map f",
          "(log \"first\" [1, 2]).map f"
        ),
        (
          "second",
          "(log \"second\" [100, 200]).map f",
          "(log \"second\" [100, 200]).map f"
        )
      ),
      trailer = "\nlog name xs =\n    IO.println name\n    xs\n"
    )
  }

  it should "count every call again when only one of the lambda's hosts runs again" in {
    val program   = twoPlacesProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 3)) shouldEqual Seq(
      sampled(lambdaId, 3, 4)
    )

    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          Some(
            Api.InvalidatedExpressions.Expressions(
              Vector(program.id("second")),
              "test"
            )
          ),
          None,
          Seq()
        )
      )
    )
    context.out.reset()
    val recomputed = receiveExecution(contextId)
    // the stored sample cannot be replayed whole: every host runs again
    outputCount("first") shouldEqual 1
    briefs(recomputed) shouldEqual Seq(sampled(lambdaId, 3, 4))
  }

  it should "not send a stored sample again when one host ran again with no calls" in {
    val program   = twoPlacesProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 3)) shouldEqual Seq(
      sampled(lambdaId, 3, 4)
    )

    // as the IDE does, the edit comes with the id of the edited expression
    val at       = program.position("[100, 200]")
    val newCode  = program.code.replace("[100, 200]", "[]")
    val edited   = "(log \"second\" []).map f"
    val editedAt = newCode.indexOf(edited)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(
            model.TextEdit(
              model.Range(
                at,
                model.Position(at.line, at.character + "[100, 200]".length)
              ),
              "[]"
            )
          ),
          execute = true,
          idMap = Some(
            model.IdMap(
              Vector(
                model.Span(editedAt, editedAt + edited.length) ->
                program.id("second")
              )
            )
          )
        )
      )
    )
    briefs(receiveExecution(contextId)) shouldEqual Seq(
      notReached(lambdaId, 3, 2)
    )
  }

  // I3: a `notFound` the run looked for answers the selection
  it should "not run the caller's host again for a selection not found in an entered function" in {
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    result = (host_of prices).map item-> item * 2
         |    other = helper 5
         |    result
         |""".stripMargin,
      Seq(
        (
          "result",
          "(host_of prices).map item-> item * 2",
          "(host_of prices).map item-> item * 2"
        ),
        ("lambda", "item-> item * 2", "item-> item * 2"),
        ("other", "other = helper 5", "helper 5")
      ),
      trailer =
        "\nhost_of xs =\n    IO.println \"host\"\n    xs\n\nhelper x = x + 1\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    setCallSamples(contextId, lambdaId -> 2)
    briefs(
      push(contextId, Api.StackItem.LocalCall(program.id("other")))
    ) shouldEqual Seq(notFound(lambdaId, 2))

    context.out.reset()
    briefs(recompute(contextId)) shouldEqual Seq(notFound(lambdaId, 2))
    briefs(recompute(contextId)) shouldEqual Seq(notFound(lambdaId, 2))
    outputCount("host") shouldEqual 0
  }

  // I4: the untagged nodes of an unselected lambda nested in a selected one
  // do not end the continuation of the selected one's sampled call
  it should "count a selected inner lambda through a nested unselected lambda with branches" in {
    val outer =
      "row->\n        inner = v-> v * 10\n        row.map cell->\n            x = if cell > 0 then cell else 0\n            inner x"
    val program = new Program(
      s"""    rows = [[1, 2], [10, 20, 30]]
         |    result = rows.map $outer
         |    result
         |""".stripMargin,
      Seq(
        ("outer", outer, outer),
        ("inner", "inner = v-> v * 10", "v-> v * 10"),
        ("branch", "then cell else", "cell"),
        ("mainLast", "    result\n", "result")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val responses = setCallSamples(
      contextId,
      program.id("outer") -> 2,
      program.id("inner") -> 1
    )
    briefs(responses) should contain theSameElementsAs Seq(
      sampled(program.id("outer"), 2, 2),
      sampled(program.id("inner"), 1, 3)
    )
  }

  // I4: a closure that escapes the tail call is not counted once the program
  // has moved on (the expression that returned it has an id, as in the IDE)
  it should "not count an escaped closure of a sampled call invoked after its host" in {
    val outer =
      "row->\n        inner = v-> v * 10\n        @Tail_Call identity inner"
    val program = new Program(
      s"""    rows = [[1, 2], [10, 20, 30]]
         |    closures = rows.map $outer
         |    applied = closures.map c-> c 1
         |    applied
         |""".stripMargin,
      Seq(
        ("closures", s"rows.map $outer", s"rows.map $outer"),
        ("outer", outer, outer),
        ("inner", "inner = v-> v * 10", "v-> v * 10"),
        ("applied", "closures.map c-> c 1", "closures.map c-> c 1")
      ),
      trailer = "\nidentity x = x\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val responses = setCallSamples(
      contextId,
      program.id("outer") -> 2,
      program.id("inner") -> 1
    )
    briefs(responses) should contain theSameElementsAs Seq(
      sampled(program.id("outer"), 2, 2),
      notReached(program.id("inner"), 1, 0)
    )
  }

  // I5: a visualization of an untagged body expression shows only the
  // sampled call's value
  it should "not evaluate a visualization of an untagged body expression on other calls" in {
    val lambda =
      "item->\n        r = if item > 10 then item * 2 else item - 1\n        r"
    val program = lambdaProgram(
      "[12.5, 8, 20]",
      s"prices.map $lambda",
      Seq(("lambda", lambda, lambda), ("big", lambda, "item * 2"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val (visBig, _) = attachToText(contextId, program.id("big"))
    val lambdaId    = program.id("lambda")

    // call 2 (8) takes the other branch
    val second = setCallSamples(contextId, lambdaId -> 2)
    visualizationTexts(second, visBig) shouldBe empty
    unavailableIn(sampleOf(second, lambdaId), program.id("big")) shouldEqual
    Some(Api.UnavailableReason.NotExecuted())

    val third = setCallSamples(contextId, lambdaId -> 3)
    visualizationTexts(third, visBig) shouldEqual Seq("40")
  }

  // I9: an idle session does not keep the last run's values
  it should "not keep a sampled value once its selection is removed" in {
    val lambda =
      "item->\n        sb = StringBuilder.new\n        keep = Polyglot.invoke Java_System.getProperties \"put\" [\"cs-weak\", WeakReference.new sb]\n        item"
    val program = new Program(
      s"""    prices = [1, 2, 3]
         |    result = prices.map $lambda
         |    other = [1].map x-> x + 1
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("sb", "sb = StringBuilder.new", "StringBuilder.new"),
        ("other", "x-> x + 1", "x-> x + 1")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.StringBuilder\npolyglot java import java.lang.System as Java_System\npolyglot java import java.lang.ref.WeakReference\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    // the last call's builder is the sampled one and the one referenced
    setCallSamples(
      contextId,
      program.id("lambda") -> 3,
      program.id("other")  -> 1
    )
    setCallSamplesNoRun(contextId, program.id("other") -> 1)

    val reference = System.getProperties
      .get("cs-weak")
      .asInstanceOf[java.lang.ref.WeakReference[AnyRef]]
    reference should not be null
    val deadline = System.currentTimeMillis() + 20000
    while (reference.get() != null && System.currentTimeMillis() < deadline) {
      System.gc()
      Thread.sleep(100)
    }
    reference.get() shouldBe null
  }

  // E-notExecuted (real engine run 4): with an id on every node, as the IDE
  // gives, no body id stays without a value in the call that ran it
  it should "list no expression that can never have a value as unavailable" in {
    val body   = "gross = item * rate\n        gross + 1"
    val lambda = s"item->\n        $body"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        ("arg", lambda, "item"),
        ("line1", body, "gross = item * rate"),
        ("name1", "gross = item * rate", "gross"),
        ("rhs1", "gross = item * rate", "item * rate"),
        ("item", "item * rate", "item"),
        ("rate", "item * rate", "rate"),
        ("line2", "gross + 1", "gross + 1"),
        ("gross2", "gross + 1", "gross"),
        ("one", "gross + 1", "1")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val sample = sampleOf(
      setCallSamples(contextId, program.id("lambda") -> 2),
      program.id("lambda")
    )
    sample.unavailable shouldBe empty
    // the name `gross` that the binding defines is in neither list
    sample.values.map(_.expressionId) should not contain program.id("name1")
    sample.values.map(_.expressionId) should contain allOf (
      program.id("rhs1"),
      program.id("line2"),
      program.id("gross2")
    )
  }

  // E-R5 (real engine run 4): the IDE re-creates a body node's
  // visualizations after each step and keeps one on the host
  it should "run the program once per step when the body visualizations are re-created" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambda = program.id("lambda")
    // the host's default visualization
    attachServed(contextId, program.id("result"))
    setCallSamples(contextId, lambda -> 1)
    def attachBody(): Seq[UUID] =
      Seq(
        attachServed(contextId, program.id("gross"))._1,
        attachServed(
          contextId,
          program.id("gross"),
          "x -> x.to_display_text"
        )._1
      )
    def detach(visualizations: Seq[UUID]): Unit =
      visualizations.foreach { visualizationId =>
        val requestId = UUID.randomUUID()
        context.send(
          Api.Request(
            requestId,
            Api.DetachVisualization(
              contextId,
              visualizationId,
              program.id("gross")
            )
          )
        )
      }
    var slots = attachBody()
    furtherRuns(contextId)

    for (call <- Seq(2, 3, 1)) {
      context.out.reset()
      val stepped = setCallSamples(contextId, lambda -> call)
      detach(slots)
      slots = attachBody()
      val (runs, rest) = drainFor(contextId)
      runs shouldEqual 0
      bodyRuns shouldEqual 3
      sampleUpdates(stepped ++ rest).map(_.samples.map(brief)) shouldEqual Seq(
        Seq(sampled(lambda, call, 3))
      )
    }
  }

  // === Council round 2 =====================================================

  /** A program calling the named lambda `f` from a cached binding and from a
    * statement that is not a binding. The second call site has no id.
    *
    * @param secondLine the statement holding the second call site, where
    *                   `SECOND` stands for `(log "second" [100, 200]).map f`
    */
  private def nonBindingHostProgram(secondLine: String): Program = {
    val lambda = "item-> item * rate"
    val second = "(log \"second\" [100, 200]).map f"
    new Program(
      s"""    rate = 2
         |    f = $lambda
         |    first = (log "first" [1, 2]).map f
         |    ${secondLine.replace("SECOND", second)}
         |""".stripMargin,
      Seq(
        ("lambda", lambda, lambda),
        (
          "first",
          "(log \"first\" [1, 2]).map f",
          "(log \"first\" [1, 2]).map f"
        )
      ),
      trailer = "\nlog name xs =\n    IO.println name\n    xs\n"
    )
  }

  // Item 1a: a call site that is not a binding is never cached, so a stored
  // sample of the lambda can never be replayed whole
  it should "count every call again when a call site of the lambda is not a binding" in {
    for (
      secondLine <- Seq(
        "SECOND",
        "IO.println (SECOND)\n    first",
        // round 3, s6: a true alias of the lambda is still followed
        "g = f\n    (log \"second\" [100, 200]).map g"
      )
    ) {
      val program   = nonBindingHostProgram(secondLine)
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      val lambdaId = program.id("lambda")
      withClue(s"`$secondLine`: ") {
        briefs(setCallSamples(contextId, lambdaId -> 3)) shouldEqual Seq(
          sampled(lambdaId, 3, 4)
        )
        context.out.reset()
        briefs(recompute(contextId)) shouldEqual Seq(sampled(lambdaId, 3, 4))
        // the cached host ran again with the other one
        outputCount("first") shouldEqual 1
      }
    }
  }

  /** The map program with a slow binding after the host, `pause`, that
    * prints `pause` and waits.
    */
  private def pausedMapProgram: Program = {
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    pause = wait "pause"
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("pause", "pause = wait \"pause\"", "wait \"pause\"")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n",
      trailer =
        "\nwait name =\n    IO.println name\n    Thread.sleep 1500\n    name\n"
    )
  }

  /** Starts a live recompute of `pause` alone, which no selection change
    * aborts, and waits until it is paused.
    */
  private def startPausedRecompute(contextId: UUID, program: Program): Unit = {
    context.out.reset()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          Some(
            Api.InvalidatedExpressions.Expressions(
              Vector(program.id("pause")),
              "test"
            )
          ),
          Some(Api.ExecutionEnvironment.Live()),
          Seq()
        )
      )
    )
    val deadline = System.currentTimeMillis() + 60000
    while (outputCount("pause") < 1) {
      if (System.currentTimeMillis() > deadline) {
        fail("The recompute did not reach `pause`")
      }
      Thread.sleep(20)
    }
  }

  // Item 1b and item 4: a run that replays a stored sample sends the entry
  // it captured when it started, and publishes only what it may store
  it should "send the replayed entry it started with when the selections change during the run" in {
    for (change <- Seq("clear", "step")) {
      context.close()
      startContext(sequential = false)
      val program   = pausedMapProgram
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      val lambdaId      = program.id("lambda")
      val (_, revision) = sendCallSamples(contextId, lambdaId -> 2)
      receiveExecution(contextId)
      val (visGross, served) = attachServed(contextId, program.id("gross"))
      visualizationTexts(served, visGross) shouldEqual Seq("16")
      furtherRuns(contextId)

      // the recompute replays the stored sample of call 2; the client
      // changes the selections while it waits in `pause`
      startPausedRecompute(contextId, program)
      if (change == "clear") sendCallSamples(contextId)
      else sendCallSamples(contextId, lambdaId -> 3)
      val first     = receiveExecution(contextId)
      val (_, rest) = drainFor(contextId)
      withClue(s"$change: ") {
        val old = sampleUpdates(first ++ rest).filter(_.revision == revision)
        old.size shouldEqual 1
        old.head.samples.map(brief) shouldEqual Seq(sampled(lambdaId, 2, 3))
        valueIn(old.head.samples.head, program.id("gross")) should not be empty
        // the run that answers the old revision publishes nothing
        visualizationTexts(first ++ rest, visGross) should not contain "16"
        if (change == "step") {
          visualizationTexts(first ++ rest, visGross) shouldEqual Seq("40")
        }
      }
    }
  }

  // Item 9: a run that fails before the shown function answers its
  // selections as not evaluated
  it should "answer the selections of a run that fails in a lower frame" in {
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    other = helper prices
         |    other
         |""".stripMargin,
      Seq(
        ("other", "other = helper prices", "helper prices"),
        ("lambda", "item-> item * 2", "item-> item * 2"),
        ("body", "item-> item * 2", "item * 2")
      ),
      trailer = "\nhelper xs = xs.map item-> item * 2\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    push(contextId, Api.StackItem.LocalCall(program.id("other")))
    val lambdaId = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 2)) shouldEqual Seq(
      sampled(lambdaId, 2, 3)
    )
    val (visBody, served) = attachServed(contextId, program.id("body"))
    visualizationTexts(served, visBody) shouldEqual Seq("16")

    // `main` is renamed: the bottom frame fails
    val at = program.position("main =")
    editFile(at, model.Position(at.line, at.character + 4), "renamed")
    val responses = receiveExecution(contextId)
    responses.last should matchPattern {
      case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) =>
    }
    briefs(responses) shouldEqual Seq(notEvaluated(lambdaId, 2))
    // round 3, item 1a: the body visualization is told there is no value,
    // when the entry is sent and when one is attached after it
    val (_, rest) = drainFor(contextId)
    visualizationFailures(responses ++ rest, visBody) should have size 1
    val (visLater, later) = attachServed(contextId, program.id("body"))
    visualizationFailures(later, visLater) should have size 1
  }

  /** Whether a visualization was told it failed. */
  private def visualizationFailures(
    responses: Seq[Api.Response],
    visualizationId: UUID
  ): Seq[String] =
    responses.collect {
      case Api.Response(
            None,
            Api.VisualizationEvaluationFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              message,
              _
            )
          ) =>
        message
    }

  // m1: a body visualization with no value in the sampled call is told so
  it should "fail a body visualization whose expression has no value in the sampled call" in {
    val lambda =
      "item->\n        r = if item > 10 then item * 2 else item - 1\n        r"
    val program = lambdaProgram(
      "[12.5, 8, 20]",
      s"prices.map $lambda",
      Seq(("lambda", lambda, lambda), ("big", lambda, "item * 2"))
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")

    // call 2 (8) takes the other branch: attached, it is failed at once
    setCallSamples(contextId, lambdaId -> 2)
    val (visBig, attached) = attachServed(contextId, program.id("big"))
    visualizationFailures(attached, visBig) should not be empty
    furtherRuns(contextId) shouldEqual 0

    // a value, then a step to a call without one
    visualizationTexts(
      setCallSamples(contextId, lambdaId -> 3),
      visBig
    ) shouldEqual
    Seq("40")
    val back = setCallSamples(contextId, lambdaId -> 2)
    visualizationTexts(back, visBig) shouldBe empty
    visualizationFailures(back, visBig) should not be empty

    // and beyond the total: not reached
    val beyond = setCallSamples(contextId, lambdaId -> 9)
    briefs(beyond) shouldEqual Seq(notReached(lambdaId, 9, 3))
    visualizationFailures(beyond, visBig) should not be empty
  }

  // Item 6: the continuation window ends at the next expression the regular
  // binding reports (Note [The Continuation Of A Sampled Call]). Closures
  // that escape the outer lambda's calls and are invoked by a library
  // function before any expression with an id is reported are counted as
  // the inner lambda's calls within the outer's sampled call: both of them
  // here, where the answer is `notReached` with 0. A documented limit,
  // pinned here
  it should "count escaped closures invoked by a library function before the next id (documented limit)" in {
    val outer =
      "row->\n        inner = v-> v * 10\n        @Tail_Call identity inner"
    // `closures` has no id: nothing the regular binding reports comes
    // between the sampled call and the closures' calls inside `map`
    val program = new Program(
      s"""    rows = [[1, 2], [10, 20, 30]]
         |    closures = rows.map $outer
         |    applied = closures.map c-> c 1
         |    applied
         |""".stripMargin,
      Seq(
        ("outer", outer, outer),
        ("inner", "inner = v-> v * 10", "v-> v * 10"),
        ("applied", "closures.map c-> c 1", "closures.map c-> c 1")
      ),
      trailer = "\nidentity x = x\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val responses = setCallSamples(
      contextId,
      program.id("outer") -> 2,
      program.id("inner") -> 1
    )
    briefs(responses) should contain theSameElementsAs Seq(
      sampled(program.id("outer"), 2, 2),
      sampled(program.id("inner"), 1, 2)
    )
  }

  // === Council round 3 =====================================================

  // s6: a name bound to what a call taking the lambda returns is not a name
  // of the lambda, so a return line using it does not stop the replay
  it should "replay a stored sample when the return line only uses the hosts' results" in {
    val program   = twoPlacesProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    val first    = sampleOf(setCallSamples(contextId, lambdaId -> 3), lambdaId)
    context.out.reset()
    val again = sampleOf(recompute(contextId), lambdaId)
    again.snapshot shouldEqual first.snapshot
    outputCount("first") shouldEqual 0
    outputCount("second") shouldEqual 0
  }

  // item 1b: a visualization registered while the answering run goes on, on
  // an expression the sampled call does not evaluate, is told so
  it should "fail a body visualization deferred during the run when its expression has no value" in {
    context.close()
    startContext(sequential = false)
    val lambda =
      "item->\n        IO.println \"call\"\n        Thread.sleep 300\n        r = if item > 10 then item * 2 else item - 1\n        r"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(("lambda", lambda, lambda), ("big", lambda, "item * 2")),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 3)
    receiveExecution(contextId)
    furtherRuns(contextId)

    // call 2 (8) takes the other branch; the visualization comes while the
    // run that answers it is in the lambda
    context.out.reset()
    sendCallSamples(contextId, lambdaId -> 2)
    awaitBodyRuns(1)
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.AttachVisualization(
          visualizationId,
          program.id("big"),
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression
              .Text(moduleName, "x -> x.to_text", Vector()),
            moduleName
          )
        )
      )
    )
    val received  = receiveUntilVisualized(visualizationId)
    val (_, rest) = drainFor(contextId)
    visualizationTexts(received ++ rest, visualizationId) shouldBe empty
    visualizationFailures(received ++ rest, visualizationId) should have size 1
  }

  // item 2: a run that publishes an entry the client has stepped away from
  // does not feed the visualization attached for the new step
  it should "not send an old entry's value to a visualization attached for the next step" in {
    context.close()
    startContext(sequential = false)
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n",
      trailer =
        "\nslow_text x =\n    IO.println \"slow\"\n    Thread.sleep 2000\n    x.to_text\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 2)
    receiveExecution(contextId)
    // a slow visualization on the body: the publisher waits in it
    attachServed(contextId, program.id("gross"), "x -> slow_text x")
    furtherRuns(contextId)

    // a live run (not aborted) counts call 2 again and starts publishing ...
    context.out.reset()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(
          contextId,
          Some(
            Api.InvalidatedExpressions.Expressions(
              Vector(program.id("result")),
              "test"
            )
          ),
          Some(Api.ExecutionEnvironment.Live()),
          Seq()
        )
      )
    )
    val deadline = System.currentTimeMillis() + 60000
    while (outputCount("slow") < 1) {
      if (System.currentTimeMillis() > deadline) fail("No publication")
      Thread.sleep(20)
    }
    // ... when the client steps to call 3 and attaches a visualization
    sendCallSamples(contextId, lambdaId -> 3)
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.AttachVisualization(
          visualizationId,
          program.id("gross"),
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression
              .Text(moduleName, "x -> x.to_text", Vector()),
            moduleName
          )
        )
      )
    )
    val received  = receiveUntilVisualized(visualizationId)
    val (_, rest) = drainFor(contextId)
    // call 3 is 20: only its value, never call 2's 16
    visualizationTexts(received ++ rest, visualizationId) shouldEqual Seq("40")
  }

  // item 3: a one-shot InFrame evaluation is not the program's: a call of the
  // sampled lambda it makes is not counted
  it should "not count a call of the sampled lambda made by an InFrame evaluation" in {
    val program = new Program(
      s"""    prices = [1, 2, 3]
         |    b = item-> item * 10
         |    k = 0
         |    result = prices.map b
         |    result
         |""".stripMargin,
      Seq(
        ("lambda", "item-> item * 10", "item-> item * 10"),
        ("k", "k = 0", "0")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    briefs(setCallSamples(contextId, lambdaId -> 1)) shouldEqual Seq(
      sampled(lambdaId, 1, 3)
    )
    val (_, responses) = attach(
      contextId,
      program.id("k"),
      Api.VisualizationExpression.InFrame("(b 99).to_text")
    )
    briefs(responses) shouldEqual Seq(sampled(lambdaId, 1, 3))
  }

  // item 5: stepping the outer lambda makes the host run again, so the
  // inner selection is counted again within the new outer call
  it should "not replay an inner selection when the outer one's step runs the shared host" in {
    val outer = "row->\n        row.map item-> item * 2"
    val program = new Program(
      s"""    rows = [[], [10, 20, 30]]
         |    result = rows.map $outer
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"rows.map $outer", s"rows.map $outer"),
        ("outer", outer, outer),
        ("inner", "item-> item * 2", "item-> item * 2")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val outerId = program.id("outer")
    val innerId = program.id("inner")
    briefs(setCallSamples(contextId, outerId -> 2, innerId -> 1)) should
    contain theSameElementsAs Seq(
      sampled(outerId, 2, 2),
      sampled(innerId, 1, 3)
    )
    briefs(setCallSamples(contextId, outerId -> 1, innerId -> 1)) should
    contain theSameElementsAs Seq(
      sampled(outerId, 1, 2),
      notReached(innerId, 1, 0)
    )
  }

  // s3: an edit sent with `execute = false` (of `rate`, above the lambda)
  // invalidates no cache, as on develop for ordinary nodes; its id map
  // compiles the module again. The lambda's own text and its ids' places are
  // unchanged and the host is still cached, so the stored entry stays current
  // and an attach is served from it with no run. This pins develop's
  // deferred-edit caching; an executed edit of `rate` invalidates the host
  // and the run counts the selection again
  it should "serve a body value without a run after a deferred edit above the lambda (pins deferred-edit caching)" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val first =
      sampleOf(
        setCallSamples(contextId, program.id("lambda") -> 2),
        program.id("lambda")
      )
    furtherRuns(contextId)
    val at     = program.position("rate = 2")
    val rateAt = program.code.indexOf("rate = 2") + 7
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(
            model.TextEdit(
              model.Range(
                model.Position(at.line, at.character + 7),
                model.Position(at.line, at.character + 8)
              ),
              "3"
            )
          ),
          // compiled with the edit (the id map, as the IDE sends), not run
          execute = false,
          idMap = Some(
            model.IdMap(
              Vector(
                model.Span(rateAt, rateAt + 1) -> program.id("rate")
              )
            )
          )
        )
      )
    )
    furtherRuns(contextId)
    val (visGross, served) = attachServed(contextId, program.id("gross"))
    val (_, rest)          = drainFor(contextId)
    // served from the stored entry: call 2's value, no run, no new entry
    (served ++ rest).count {
      case Api.Response(_, Api.ExecutionComplete(`contextId`)) => true
      case _                                                   => false
    } shouldEqual 0
    visualizationTexts(served ++ rest, visGross) shouldEqual Seq("16")
    sampleUpdates(served ++ rest) shouldBe empty
    first.snapshot should be > 0L
  }

  // a set equal in content to the one in force updates the revision and runs
  // nothing; the next run answers under the new revision
  it should "answer an unchanged set sent with a new revision at the next run, replayed" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    val first    = sampleOf(setCallSamples(contextId, lambdaId -> 2), lambdaId)

    // (a) accepted, and no run
    setCallSamplesNoRun(contextId, lambdaId -> 2)
    val revision = nextRevision
    // (b), (c) the next run replays the kept entry under the new revision
    context.out.reset()
    val responses = recompute(contextId)
    revisionIn(responses) shouldEqual revision
    samplesIn(responses) shouldEqual Vector(first)
    bodyRuns shouldEqual 0
  }

  it should "answer an unchanged set sent with a new revision after an interrupted run" in {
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
      Seq(("lambda", lambda, lambda)),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.Thread\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    // the run answering the selection is interrupted
    context.out.reset()
    sendCallSamples(contextId, lambdaId -> 2)
    awaitBodyRuns(3)
    val interrupt = UUID.randomUUID()
    context.send(
      Api.Request(interrupt, Api.InterruptContextRequest(contextId))
    )
    briefs(receiveInterrupted(contextId, interrupt))
      .map(_.status) shouldEqual Seq("Stopped")
    furtherRuns(contextId)

    setCallSamplesNoRun(contextId, lambdaId -> 2)
    val revision  = nextRevision
    val responses = recompute(contextId)
    revisionIn(responses) shouldEqual revision
    briefs(responses) shouldEqual Seq(sampled(lambdaId, 2, 20))
  }

  // === Council round 4 =====================================================

  /** Arms an injected fault (CallSampleFaults) for a test, and clears it when
    * the test ends, whether or not the fault fired.
    */
  private def withFault(name: String)(body: => Unit): Unit = {
    val property = s"enso.callSamples.fault.$name"
    System.setProperty(property, "1")
    try body
    finally System.clearProperty(property)
  }

  /** Attaches a text visualization without waiting for anything. */
  private def sendAttach(
    contextId: UUID,
    expressionId: UUID,
    code: String
  ): UUID = {
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.AttachVisualization(
          visualizationId,
          expressionId,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(moduleName, code, Vector()),
            moduleName
          )
        )
      )
    )
    visualizationId
  }

  /** Waits until the output says `text` at least `n` times. */
  private def awaitOutput(text: String, n: Int = 1): Unit = {
    val deadline = System.currentTimeMillis() + 60000
    while (outputCount(text) < n) {
      if (System.currentTimeMillis() > deadline) fail(s"No `$text` printed")
      Thread.sleep(20)
    }
  }

  // item 2: an attach evaluating a stored value that the client steps away
  // from does not send it
  it should "not send a slow attach's value of an entry the client stepped away from" in {
    context.close()
    startContext(sequential = false)
    val program   = latchedProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 2)
    receiveExecution(contextId)
    furtherRuns(contextId)

    withLatches("cs-l6") { latches =>
      context.out.reset()
      val slow =
        sendAttach(
          contextId,
          program.id("gross"),
          "x -> await_named \"cs-l6\" x"
        )
      awaitOutput("cs-l6")
      // the attach evaluates call 2's value; the client steps to call 3, and
      // the step is applied before the attach's evaluation ends
      val received         = ListBuffer[Api.Response]()
      val (stepRequest, _) = sendCallSamples(contextId, lambdaId -> 3)
      receiveUntil(received)(
        received.contains(
          Api.Response(stepRequest, Api.SetCallSamplesResponse(contextId))
        )
      )
      latches("cs-l6").countDown()
      // the new entry's value (call 3 is 20: 40) arrives; call 2's never
      receiveUntil(received)(visualizationTexts(received.toList, slow).nonEmpty)
      val (_, rest) = drainFor(contextId)
      visualizationTexts(received.toList ++ rest, slow) shouldEqual Seq("40")
    }
  }

  // item 3: a run from before a step away and back stores nothing
  it should "not store a superseded run's entry after the client steps away and back" in {
    context.close()
    startContext(sequential = false)
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    pause = await_latch result
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("pause", "pause = await_latch result", "await_latch result")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.System as Java_System\n",
      trailer =
        "\nawait_latch x =\n    latch = Java_System.getProperties.get \"cs-latch\"\n    if latch.is_nothing then x else\n        IO.println \"pause\"\n        Polyglot.invoke latch \"await\" []\n        x\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId         = program.id("lambda")
    val (_, oldRevision) = sendCallSamples(contextId, lambdaId -> 2)
    receiveExecution(contextId)
    furtherRuns(contextId)

    val latch = new java.util.concurrent.CountDownLatch(1)
    System.getProperties.put("cs-latch", latch)
    try {
      // a live run (not aborted) counts call 2 again and waits on the latch
      context.out.reset()
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.RecomputeContextRequest(
            contextId,
            Some(
              Api.InvalidatedExpressions.Expressions(
                Vector(program.id("result")),
                "test"
              )
            ),
            Some(Api.ExecutionEnvironment.Live()),
            Seq()
          )
        )
      )
      awaitOutput("pause")
      // step away and back, each applied before the next is sent
      val early = ListBuffer[Api.Response]()
      def applied(requestId: UUID): Unit =
        while (
          !early.contains(
            Api.Response(requestId, Api.SetCallSamplesResponse(contextId))
          )
        ) {
          context.receiveWithTimeout(60) match {
            case Some(msg) => early += msg
            case None      => fail(s"Not applied; received: $early")
          }
        }
      applied(sendCallSamples(contextId, lambdaId -> 3)._1)
      val (backRequest, back) = sendCallSamples(contextId, lambdaId -> 2)
      applied(backRequest)
      latch.countDown()
      val (_, late) = drainFor(contextId)
      val received  = early.toList ++ late
      val old =
        sampleUpdates(received)
          .filter(_.revision == oldRevision)
          .flatMap(_.samples)
      old.map(brief) shouldEqual Seq(sampled(lambdaId, 2, 3))
      // a recompute answers the new selection: counted anew (or with the
      // entry of a run that started after the step back), not with the old
      // run's entry
      val answers = sampleUpdates(recompute(contextId)).flatMap(_.samples)
      sampleUpdates(received).filter(_.revision == back).foreach { update =>
        update.samples.map(_.snapshot) should not contain old.head.snapshot
      }
      answers.map(brief) shouldEqual Seq(sampled(lambdaId, 2, 3))
      answers.map(_.snapshot) should not contain old.head.snapshot
    } finally {
      latch.countDown()
      System.getProperties.remove("cs-latch")
    }
  }

  // item 4: a failure in the preparation of sampling does not fail the run
  it should "run unsampled when the preparation of the call samples fails" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    withFault("preparation") {
      val responses = setCallSamples(contextId, lambdaId -> 2)
      responses.last shouldEqual context.executionComplete(contextId)
      briefs(responses) shouldEqual Seq(notEvaluated(lambdaId, 2))
      // the next run counts again
      briefs(recompute(contextId)) shouldEqual Seq(sampled(lambdaId, 2, 3))
    }
  }

  it should "run unsampled and release the session when the sampling set-up fails" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    setCallSamples(contextId, lambdaId -> 1)
    withFault("setup") {
      val responses = setCallSamples(contextId, lambdaId -> 2)
      responses.last shouldEqual context.executionComplete(contextId)
      briefs(responses) shouldEqual Seq(notEvaluated(lambdaId, 2))
      // the kept session was stopped: the next run starts it and samples
      briefs(recompute(contextId)) shouldEqual Seq(sampled(lambdaId, 2, 3))
    }
  }

  // s1: a replayed entry is current for the present IR: attaching after an
  // edit runs nothing
  it should "serve body visualizations without a run after an edit that the host survives" in {
    val contextId         = UUID.randomUUID()
    val (program, before) = sampledHost(contextId)
    // an edit below the host; its run replays
    val at = program.position("other = 5")
    editFile(
      model.Position(at.line, at.character + 8),
      model.Position(at.line, at.character + 9),
      "6"
    )
    samplesIn(receiveExecution(contextId)) shouldEqual Seq(before)
    furtherRuns(contextId)
    for (_ <- 1 to 2) {
      val (vis, served) = attachServed(contextId, program.id("gross"))
      visualizationTexts(served, vis) shouldEqual Seq("16")
      furtherRuns(contextId) shouldEqual 0
    }
  }

  // s2: removing an outer selection changes the scope the inner one is
  // counted in: its entry is not replayed
  it should "count an inner selection again when its outer selection is removed" in {
    val outer = "row->\n        row.map item-> item * 2"
    val program = new Program(
      s"""    rows = [[1], [10, 20, 30]]
         |    result = rows.map $outer
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"rows.map $outer", s"rows.map $outer"),
        ("outer", outer, outer),
        ("inner", "item-> item * 2", "item-> item * 2")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val outerId = program.id("outer")
    val innerId = program.id("inner")
    briefs(setCallSamples(contextId, outerId -> 2, innerId -> 1)) should
    contain theSameElementsAs Seq(
      sampled(outerId, 2, 2),
      sampled(innerId, 1, 3)
    )
    setCallSamplesNoRun(contextId, innerId -> 1)
    briefs(recompute(contextId)) shouldEqual Seq(sampled(innerId, 1, 4))
  }

  // === Council round 5 =====================================================

  /** A map whose body has a value (`gross`) and an expression the second
    * call does not evaluate (`big`); `await_named` holds a visualization on
    * the latch the test put under that name, if any.
    */
  private def latchedProgram: Program = {
    val lambda =
      "item->\n        gross = item * rate\n        r = if item > 10 then item * 2 else item - 1\n        r"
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
        ("big", "then item * 2", "item * 2")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.System as Java_System\n",
      trailer =
        "\nawait_named name x =\n    latch = Java_System.getProperties.get name\n    if latch.is_nothing then x.to_text else\n        IO.println name\n        Polyglot.invoke latch \"await\" []\n        x.to_text\n"
    )
  }

  /** Runs a test with latches under the given names, always released. */
  private def withLatches[T](names: String*)(
    body: Map[String, java.util.concurrent.CountDownLatch] => T
  ): T = {
    val latches =
      names.map(n => n -> new java.util.concurrent.CountDownLatch(1)).toMap
    latches.foreach { case (n, l) => System.getProperties.put(n, l) }
    try body(latches)
    finally {
      latches.foreach { case (n, l) =>
        l.countDown()
        System.getProperties.remove(n)
      }
    }
  }

  /** Receives until a message matches, keeping everything received. */
  private def receiveUntil(
    received: ListBuffer[Api.Response]
  )(done: => Boolean): Unit =
    while (!done) {
      context.receiveWithTimeout(60) match {
        case Some(msg) => received += msg
        case None      => fail(s"Not received; got: $received")
      }
    }

  // item 1 (a) and (b): a modify while a run publishes the entry to the old
  // registration: the new configuration's outcome arrives, last, whether the
  // modify is evaluated at once or deferred to the run
  it should "end with the modified configuration's outcome when a modify comes during publication" in {
    context.close()
    startContext(sequential = false)
    val program   = latchedProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 3)
    receiveExecution(contextId)
    val (vis, served) = attachServed(
      contextId,
      program.id("gross"),
      "x -> await_named \"cs-l1\" x"
    )
    visualizationTexts(served, vis) shouldEqual Seq("40")
    furtherRuns(contextId)

    withLatches("cs-l1", "cs-l2") { latches =>
      // the run for call 1 stores its entry and blocks publishing it to the
      // old registration
      context.out.reset()
      sendCallSamples(contextId, lambdaId -> 1)
      awaitOutput("cs-l1")
      val received = ListBuffer[Api.Response]()
      val modify   = UUID.randomUUID()
      context.send(
        Api.Request(
          modify,
          Api.ModifyVisualization(
            vis,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                moduleName,
                "x -> \"new \" + (await_named \"cs-l2\" x)",
                Vector()
              ),
              moduleName
            )
          )
        )
      )
      receiveUntil(received)(
        received.contains(Api.Response(modify, Api.VisualizationModified()))
      )
      // the old registration's evaluation ends first, then the new one's
      latches("cs-l1").countDown()
      awaitOutput("cs-l2")
      latches("cs-l2").countDown()
      val (_, rest) = drainFor(contextId)
      // the old registration's outcome may come first, if it was ready while
      // that registration was still the current one; the last one is the
      // new configuration's, once
      val texts = visualizationTexts(received.toList ++ rest, vis)
      texts.lastOption shouldEqual Some("new 25.0")
      texts.count(_ == "new 25.0") shouldEqual 1
    }
  }

  // item 1: an attach answered from the stored entry, then a run that sends
  // the same entry again: the registration gets exactly one outcome
  it should "send one failure to a body visualization when an attach and a replay meet the same entry" in {
    val program   = latchedProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    // call 2 (8) does not evaluate `big`
    setCallSamples(contextId, lambdaId -> 2)
    furtherRuns(contextId)
    val (big, attached) = attachServed(contextId, program.id("big"))
    visualizationFailures(attached, big) should have size 1
    // the replay publishes the entry to every registration without an
    // outcome for it: this one has one
    val replayed  = recompute(contextId)
    val (_, rest) = drainFor(contextId)
    visualizationFailures(replayed ++ rest, big) shouldBe empty
  }

  // item 2: a run interrupted while it publishes leaves its visualizations
  // without the entry's outcome; the next run that sends the entry gives it
  it should "send a body visualization the entry's value after a publication was interrupted" in {
    var sentSnapshot = -1L
    context.close()
    startContext(sequential = false)
    val program   = latchedProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 3)
    receiveExecution(contextId)
    val (vis, served) =
      attachServed(
        contextId,
        program.id("gross"),
        "x -> await_named \"cs-l3\" x"
      )
    visualizationTexts(served, vis) shouldEqual Seq("40")
    furtherRuns(contextId)

    withLatches("cs-l3") { latches =>
      context.out.reset()
      sendCallSamples(contextId, lambdaId -> 2)
      awaitOutput("cs-l3")
      // the interrupt is acknowledged while the publication waits; it lands
      // when the visualization goes on
      val interrupt = UUID.randomUUID()
      context.send(
        Api.Request(interrupt, Api.InterruptContextRequest(contextId))
      )
      val received = ListBuffer[Api.Response]()
      receiveUntil(received)(
        received.contains(
          Api.Response(interrupt, Api.InterruptContextResponse(contextId))
        )
      )
      System.getProperties.remove("cs-l3")
      latches("cs-l3").countDown()
      receiveUntil(received)(received.exists {
        case Api.Response(_, Api.ExecutionComplete(`contextId`))  => true
        case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) => true
        case _                                                    => false
      })
      val interrupted = received.toList
      // the entry was sent before the interrupt; its value was not
      sampleUpdates(interrupted).flatMap(_.samples).map(brief) shouldEqual Seq(
        sampled(lambdaId, 2, 3)
      )
      visualizationTexts(interrupted, vis) shouldBe empty
      sentSnapshot = sampleUpdates(interrupted).flatMap(_.samples).head.snapshot
      furtherRuns(contextId)
    }
    // a cache-only recompute replays that entry (its snapshot) and gives its
    // value
    context.out.reset()
    val responses = recompute(contextId)
    val (_, rest) = drainFor(contextId)
    outputCount("cs-l3") shouldEqual 0
    samplesIn(responses).map(_.snapshot) shouldEqual Vector(sentSnapshot)
    visualizationTexts(responses ++ rest, vis) shouldEqual Seq("16")
  }

  // item 3: a visualization whose configuration fails is answered the same
  // on a body expression as on an ordinary one
  it should "answer a body visualization whose configuration fails as an ordinary one" in {
    val program   = latchedProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    setCallSamples(contextId, program.id("lambda") -> 1)
    furtherRuns(contextId)
    def kinds(expressionId: UUID, module: String, code: String): Seq[String] = {
      val visualizationId = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            expressionId,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(module, code, Vector()),
              module
            )
          )
        )
      )
      val (_, received) = drainFor(contextId)
      received.collect {
        case Api.Response(Some(`requestId`), payload) =>
          "reply " + payload.getClass.getSimpleName
        case Api.Response(None, update: Api.VisualizationUpdate)
            if update.visualizationContext.visualizationId == visualizationId =>
          "update"
        case Api.Response(_, failed: Api.VisualizationEvaluationFailed)
            if failed.ctx.visualizationId == visualizationId =>
          "evaluationFailed"
        case Api.Response(_, failed: Api.VisualizationExpressionFailed)
            if failed.ctx.visualizationId == visualizationId =>
          "expressionFailed"
        case Api.Response(_, _: Api.ModuleNotFound) => "moduleNotFound"
      }
    }
    // a missing module is a configuration error: it must be reported; an
    // expression that does not parse must at least be answered alike
    val broken = Seq(
      ("Enso_Test.Test.Nowhere", "x -> x.to_text", Some("moduleNotFound")),
      (moduleName, "x -> ) (", None)
    )
    def check(expressions: Seq[String]): Unit =
      for ((module, code, error) <- broken) {
        withClue(s"$module `$code`: ") {
          val ordinary = kinds(program.id("result"), module, code)
          error.foreach(ordinary should contain(_))
          expressions.foreach { name =>
            kinds(program.id(name), module, code) shouldEqual ordinary
          }
        }
      }
    // `gross` and `big` have values in call 1
    check(Seq("gross", "big"))
    // call 2 has none for `big`: the configuration error still comes first
    setCallSamples(contextId, program.id("lambda") -> 2)
    furtherRuns(contextId)
    check(Seq("big"))
  }

  // s3: a failure while setting up the first session (opened for the run)
  // releases it: no session stays open after the context goes
  it should "release a newly opened session when the sampling set-up fails" in {
    val program   = countedMapProgram
    val contextId = UUID.randomUUID()
    val before    = openSessions
    openAndPush(program, contextId)
    val lambdaId = program.id("lambda")
    withFault("setup") {
      briefs(setCallSamples(contextId, lambdaId -> 2)) shouldEqual Seq(
        notEvaluated(lambdaId, 2)
      )
      briefs(recompute(contextId)) shouldEqual Seq(sampled(lambdaId, 2, 3))
      val requestId = UUID.randomUUID()
      context.send(Api.Request(requestId, Api.DestroyContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.DestroyContextResponse(contextId))
      )
      openSessions shouldEqual before
    }
  }

  // === Council round 6 =====================================================

  // item 2: a run that counts a selection afresh drops its old entry when it
  // decides so; interrupted before it stores a new one, it leaves no entry,
  // and the next run samples the edited code
  it should "sample the edited code after an interrupted run, not replay the entry from before the edit" in {
    context.close()
    startContext(sequential = false)
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    pause = await_named "cs-l5" result
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.System as Java_System\n",
      trailer =
        "\nawait_named name x =\n    latch = Java_System.getProperties.get name\n    if latch.is_nothing then x.to_text else\n        IO.println name\n        Polyglot.invoke latch \"await\" []\n        x.to_text\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 2)
    val before = sampleOf(receiveExecution(contextId), lambdaId)
    furtherRuns(contextId)

    withLatches("cs-l5") { latches =>
      // an executed edit: its run evaluates the host again (and caches it),
      // then waits in `pause`, where it is interrupted
      context.out.reset()
      val at = program.position("rate = 2")
      editFile(
        model.Position(at.line, at.character + 7),
        model.Position(at.line, at.character + 8),
        "3"
      )
      awaitOutput("cs-l5")
      val interrupt = UUID.randomUUID()
      context.send(
        Api.Request(interrupt, Api.InterruptContextRequest(contextId))
      )
      val received = ListBuffer[Api.Response]()
      receiveUntil(received)(
        received.contains(
          Api.Response(interrupt, Api.InterruptContextResponse(contextId))
        )
      )
      System.getProperties.remove("cs-l5")
      latches("cs-l5").countDown()
      receiveUntil(received)(received.exists {
        case Api.Response(_, Api.ExecutionComplete(`contextId`))  => true
        case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) => true
        case _                                                    => false
      })
      // its node had its value by then
      briefs(received.toList) shouldEqual Seq(sampled(lambdaId, 2, 3))
      furtherRuns(contextId)
    }
    // a visualization attached now gets no value from before the edit
    val visualizationId =
      sendAttach(contextId, program.id("gross"), "x -> x.to_text")
    val (_, attached) = drainFor(contextId)
    visualizationTexts(attached, visualizationId) should not contain "16"
    // the recompute samples the edited code: call 2 is 8 * 3
    val responses = recompute(contextId)
    val (_, rest) = drainFor(contextId)
    val answer    = sampleOf(responses, lambdaId)
    answer.snapshot should not equal before.snapshot
    visualizationTexts(
      attached ++ responses ++ rest,
      visualizationId
    ) shouldEqual
    Seq("24")
  }

  // CodeRabbit (round 6 review): a run whose preparation failed counts
  // nothing, so it leaves no entry to replay, even when it is interrupted
  // after it ran the host again
  it should "not replay an entry from before the edit after a failed preparation and an interrupt" in {
    context.close()
    startContext(sequential = false)
    val lambda = "item->\n        gross = item * rate\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    pause = await_named "cs-l7" result
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.System as Java_System\n",
      trailer =
        "\nawait_named name x =\n    latch = Java_System.getProperties.get name\n    if latch.is_nothing then x.to_text else\n        IO.println name\n        Polyglot.invoke latch \"await\" []\n        x.to_text\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 2)
    receiveExecution(contextId)
    furtherRuns(contextId)

    withFault("preparation") {
      withLatches("cs-l7") { latches =>
        // the edit's run fails to prepare, runs unsampled (the host again,
        // with rate 3) and is interrupted in `pause`
        context.out.reset()
        val at = program.position("rate = 2")
        editFile(
          model.Position(at.line, at.character + 7),
          model.Position(at.line, at.character + 8),
          "3"
        )
        awaitOutput("cs-l7")
        val interrupt = UUID.randomUUID()
        context.send(
          Api.Request(interrupt, Api.InterruptContextRequest(contextId))
        )
        val received = ListBuffer[Api.Response]()
        receiveUntil(received)(
          received.contains(
            Api.Response(interrupt, Api.InterruptContextResponse(contextId))
          )
        )
        System.getProperties.remove("cs-l7")
        latches("cs-l7").countDown()
        receiveUntil(received)(received.exists {
          case Api.Response(_, Api.ExecutionComplete(`contextId`))  => true
          case Api.Response(_, Api.ExecutionFailed(`contextId`, _)) => true
          case _                                                    => false
        })
        // the run was interrupted, so it stored nothing: only the fallback's
        // drop removes the entry from before the edit (a run that completed
        // would answer `notEvaluated` and replace it itself)
        briefs(received.toList).map(_.status) shouldEqual Seq("Stopped")
        furtherRuns(contextId)
      }
    }
    // the recompute counts the edited code: call 2 is 8 * 3
    val visualizationId =
      sendAttach(contextId, program.id("gross"), "x -> x.to_text")
    val (_, attached) = drainFor(contextId)
    val responses     = recompute(contextId)
    val (_, rest)     = drainFor(contextId)
    visualizationTexts(
      attached ++ responses ++ rest,
      visualizationId
    ) shouldEqual
    Seq("24")
  }

  // CodeRabbit (round 6 review, architecture): an inner entry counted within
  // an outer call is not served once the outer selection is removed
  it should "not serve an inner entry counted within an outer selection that was removed" in {
    val outer = "row->\n        row.map item-> item * 2"
    val program = new Program(
      s"""    rows = [[1], [10, 20, 30]]
         |    result = rows.map $outer
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"rows.map $outer", s"rows.map $outer"),
        ("outer", outer, outer),
        ("inner", "item-> item * 2", "item-> item * 2"),
        ("body", "item-> item * 2", "item * 2")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val outerId = program.id("outer")
    val innerId = program.id("inner")
    setCallSamples(contextId, outerId -> 2, innerId -> 1)
    furtherRuns(contextId)
    // inner call 1 within outer call 2 is 10 * 2
    val (served, first) = attachServed(contextId, program.id("body"))
    visualizationTexts(first, served) shouldEqual Seq("20")
    // the outer selection is removed: the inner entry goes with it, and a
    // new visualization is not served the old scope's value (removing a
    // selection starts no run; the next run answers, #989)
    setCallSamplesNoRun(contextId, innerId -> 1)
    val later         = sendAttach(contextId, program.id("body"), "x -> x.to_text")
    val (_, attached) = drainFor(contextId)
    visualizationTexts(attached, later) shouldBe empty
    // without the outer selection, inner call 1 is 1 * 2
    val responses = recompute(contextId)
    val (_, rest) = drainFor(contextId)
    visualizationTexts(responses ++ rest, later) shouldEqual Seq("2")
  }

  // Real-engine run 7: the IDE replaces a sampled body's lines and attaches
  // body visualizations again around the edit. An attach served from the
  // stored sample evaluated its visualization while the edit's compilation
  // held the module (no compilation lock), and the compiler failed on the
  // half-compiled module ("Name occurrence with missing aliasing
  // information"). The attach takes the read compilation lock to evaluate,
  // and waits for the sample when it cannot
  it should "attach body visualizations around an edit that replaces the body without compiler errors" in {
    context.close()
    startContext(sequential = false)
    val body   = "gross = item * rate\n        gross.round"
    val lambda = s"item->\n        $body"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("round", "gross.round", "gross.round")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 2)
    receiveExecution(contextId)
    val (_, served) = attachServed(contextId, program.id("round"))
    furtherRuns(contextId)
    context.logOut.reset()

    // the body is replaced again and again; each edit is followed at once by
    // an attach on the body, as the IDE does
    var code  = program.code
    var shown = body
    val bodies = Seq(
      "g = item * rate * 3\n        g.round",
      "h = item + rate\n        h.round",
      "g = item * rate * 3\n        g.round"
    )
    var lastId = program.id("round")
    for (next <- bodies) {
      val at     = code.indexOf(shown)
      val before = code.substring(0, at)
      val start = model.Position(
        before.count(_ == '\n'),
        at - before.lastIndexOf('\n') - 1
      )
      val lines = shown.split("\n", -1)
      val end   = model.Position(start.line + lines.length - 1, lines.last.length)
      val newCode =
        code.substring(0, at) + next + code.substring(at + shown.length)
      val lastLine  = next.split("\n").last.trim
      val lastAt    = newCode.indexOf(lastLine, at)
      val nextId    = UUID.randomUUID()
      val newLambda = "item->\n        " + next
      val newHost   = "prices.map " + newLambda
      val lambdaAt  = newCode.indexOf(newLambda)
      val hostAt    = newCode.indexOf(newHost)
      context.send(
        Api.Request(
          Api.EditFileNotification(
            context.pkg.mainFile,
            Seq(model.TextEdit(model.Range(start, end), next)),
            execute = true,
            // as the IDE does: the ids of the nodes that stay, and of the new
            // line
            idMap = Some(
              model.IdMap(
                Vector(
                  model.Span(lambdaAt, lambdaAt + newLambda.length) -> lambdaId,
                  model.Span(hostAt, hostAt + newHost.length) -> program.id(
                    "result"
                  ),
                  model.Span(lastAt, lastAt + lastLine.length) -> nextId
                )
              )
            )
          )
        )
      )
      sendAttach(contextId, lastId, "x -> x.to_text")
      sendAttach(contextId, nextId, "x -> x.to_text")
      code   = newCode
      shown  = next
      lastId = nextId
    }
    val (_, rest) = drainFor(contextId)
    val log       = context.logOut.toString(StandardCharsets.UTF_8)
    log should not include "missing aliasing information"
    log should not include "CompilerError"
    // the last body: call 2 is 8 * 2 * 3
    val (vis, last) = attachServed(contextId, lastId)
    visualizationTexts(last, vis) shouldEqual Seq("48")
    served shouldNot be(null)
    rest shouldNot be(null)
  }

  // Real-engine run (#991, D4): each step ran the program twice. The IDE
  // detaches and attaches the body's visualizations (default and widget
  // slots, a new id per selection and revision) around every step, several
  // at once; an attach that found the write compilation lock taken (by
  // another attach evaluating its own visualization, or the step's
  // compilation) deferred and scheduled a run of its own
  it should "run the program once per step when body visualizations are attached around it" in {
    context.close()
    startContext(sequential = false)
    val lambda =
      "item->\n        IO.println \"call\"\n        gross = item * rate\n        r = if item > 10 then gross else 0\n        r + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 2
         |    result = prices.map $lambda
         |    result
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * rate", "item * rate"),
        ("big", "then gross", "gross"),
        ("last", "r + 1", "r + 1")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val lambdaId = program.id("lambda")
    sendCallSamples(contextId, lambdaId -> 1)
    receiveExecution(contextId)
    furtherRuns(contextId)
    val bodyIds =
      Seq(program.id("gross"), program.id("big"), program.id("last"))
    def attachAll(): Seq[(UUID, UUID)] =
      bodyIds.flatMap { id =>
        // a default visualization and a widget query per node, as the IDE
        Seq(
          id -> sendAttach(contextId, id, "x -> x.to_text"),
          id -> sendAttach(contextId, id, "x -> x.to_display_text")
        )
      }
    def detachAll(slots: Seq[(UUID, UUID)]): Unit =
      slots.foreach { case (expressionId, visualizationId) =>
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.DetachVisualization(contextId, visualizationId, expressionId)
          )
        )
      }
    var slots = attachAll()
    furtherRuns(contextId)

    for (call <- Seq(2, 3, 1)) {
      context.out.reset()
      // the step; when its answer arrives the IDE replaces the slots
      sendCallSamples(contextId, lambdaId -> call)
      val received = ListBuffer[Api.Response]()
      receiveUntil(received)(sampleUpdates(received.toList).nonEmpty)
      // the IDE writes the node metadata (its whole id map, unchanged, not
      // executed): the file is compiled again while the slots are replaced
      val lambdaAt = program.code.indexOf(lambda)
      def span(text: String, from: Int): model.Span = {
        val at = program.code.indexOf(text, from)
        model.Span(at, at + text.length)
      }
      context.send(
        Api.Request(
          Api.EditFileNotification(
            context.pkg.mainFile,
            Seq(),
            execute = false,
            idMap = Some(
              model.IdMap(
                Vector(
                  span(s"prices.map $lambda", 0) -> program.id("result"),
                  span(lambda, 0)                -> lambdaId,
                  span("item * rate", lambdaAt)  -> program.id("gross"),
                  span("gross", program.code.indexOf("then gross")) ->
                  program.id("big"),
                  span("r + 1", lambdaAt) -> program.id("last")
                )
              )
            )
          )
        )
      )
      detachAll(slots)
      slots = attachAll()
      val (_, rest) = drainFor(contextId)
      val all       = received.toList ++ rest
      withClue(s"call $call: ") {
        all.count {
          case Api.Response(_, Api.ExecutionComplete(`contextId`)) => true
          case _                                                   => false
        } shouldEqual 1
        sampleUpdates(all) should have size 1
        // one host evaluation: the body ran once per element
        bodyRuns shouldEqual 3
        // every new slot got its outcome
        slots.foreach { case (_, visualizationId) =>
          (visualizationTexts(all, visualizationId) ++
          visualizationFailures(all, visualizationId)) should not be empty
        }
      }
    }
  }

  // #992 review: an id map compiled without a text change can make an id
  // name another expression; a stored entry is then not served for it
  it should "not serve a body value after an id map makes its id name another expression" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    setCallSamples(contextId, program.id("lambda") -> 2)
    furtherRuns(contextId)
    // `gross` and `last` swap places; the text stays as it is
    val grossAt = program.code.indexOf("item * rate")
    val lastAt  = program.code.indexOf("gross + 1")
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(),
          execute = false,
          idMap = Some(
            model.IdMap(
              Vector(
                model.Span(lastAt, lastAt + "gross + 1".length) -> program.id(
                  "gross"
                ),
                model.Span(grossAt, grossAt + "item * rate".length) -> program
                  .id("last")
              )
            )
          )
        )
      )
    )
    furtherRuns(contextId)
    // the id now names `gross + 1`: call 2's value of it is 17, never the
    // old 16
    val (vis, attached) = attachServed(contextId, program.id("gross"))
    val (_, rest)       = drainFor(contextId)
    visualizationTexts(attached ++ rest, vis) shouldEqual Seq("17")
  }

  // === One run per change (#1014, #998, #1007) =============================

  /** Holds the next compilation of the main module half way, while it holds
    * the write compilation lock: the module already has its newly parsed IR,
    * and no pass has run on it. The compiler's pass manager logs before each
    * group of passes, on the compiling thread; the first such message of the
    * module blocks until `body` releases it.
    *
    * @param at the compilation stage to hold it at, instead of the first
    * @param body gets a function that waits until the compilation is held, and
    *             one that lets it go on
    */
  private def withCompilationHeld(at: String = "")(
    body: (() => Unit, () => Unit) => Unit
  ): Unit = {
    val held     = new java.util.concurrent.CountDownLatch(1)
    val released = new java.util.concurrent.CountDownLatch(1)
    observing("org.enso.compiler.pass.PassManager") { message =>
      if (message.startsWith(s"runPassesOnModule[$moduleName@$at")) {
        held.countDown()
        released.await(60, java.util.concurrent.TimeUnit.SECONDS)
        ()
      }
    } {
      try body(
        () =>
          held.await(
            60,
            java.util.concurrent.TimeUnit.SECONDS
          ) shouldBe true,
        () => released.countDown()
      )
      finally released.countDown()
    }
  }

  /** Runs `body` while `onMessage` gets every message a logger logs, on the
    * thread that logs it.
    */
  private def observing(
    name: String
  )(onMessage: String => Unit)(body: => Unit): Unit = {
    val logger = LoggerFactory.getLogger(name) match {
      case logger: ch.qos.logback.classic.Logger => logger
      case other =>
        fail(s"Expected a logback logger, got ${other.getClass}")
    }
    val previousLevel = logger.getLevel
    val handle = ObservedMessage.observe(
      logger,
      { message: ObservedMessage => onMessage(message.getFormattedMessage) }
    )
    logger.setLevel(ch.qos.logback.classic.Level.TRACE)
    try body
    finally {
      logger.setLevel(previousLevel)
      handle.close()
    }
  }

  /** Runs `send` and waits until the attaches it sends have found the write
    * compilation lock taken.
    */
  private def awaitAttachesFindCompilationLockTaken(
    count: Int
  )(send: => Unit): Unit = {
    val found = new java.util.concurrent.CountDownLatch(count)
    observing("org.enso.interpreter.instrument.job.UpsertVisualizationJob") {
      message =>
        if (message.startsWith("Could not acquire write compilation lock"))
          found.countDown()
    } {
      send
      found.await(30, java.util.concurrent.TimeUnit.SECONDS) shouldBe true
    }
  }

  /** Runs `send` and waits until the attach it sends has decided whether it
    * asks for a run.
    */
  private def awaitAttachDecides(send: => Unit): Unit = {
    val decided = new java.util.concurrent.CountDownLatch(1)
    observing(jobEngineLogger) { message =>
      if (
        message.startsWith("Job UpsertVisualizationJob") &&
        message.contains(" finished in ")
      ) decided.countDown()
    } {
      send
      decided.await(30, java.util.concurrent.TimeUnit.SECONDS) shouldBe true
    }
  }

  /** Waits until an attach waits for a compilation to let go of the lock. */
  private def awaitAttachWaitsForCompilation(): Unit = {
    def isWaiting: Boolean =
      Thread.getAllStackTraces.values.stream.anyMatch { stack =>
        val frames = stack.map(e => s"${e.getClassName}.${e.getMethodName}")
        frames.exists(_.endsWith("ReentrantReadWriteLock$ReadLock.tryLock")) &&
        frames.exists(_.contains("UpsertVisualizationJob.runImpl"))
      }
    val deadline = System.nanoTime() + 30000000000L
    while (!isWaiting) {
      if (System.nanoTime() > deadline) fail("No attach waits for the lock")
      Thread.sleep(5)
    }
  }

  private val jobEngineLogger =
    "org.enso.interpreter.instrument.execution.JobExecutionEngine"

  /** The program's whole id map, not executed: what the IDE sends when it
    * writes the nodes' metadata.
    */
  private def sendMetadataEdit(
    program: Program,
    newIds: Map[UUID, UUID] = Map()
  ): Unit =
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(),
          execute = false,
          idMap = Some(
            model.IdMap(program.spans.toVector.map { case (span, id) =>
              span -> newIds.getOrElse(id, id)
            })
          )
        )
      )
    )

  /** A `fold` of a function of two parameters, written curried, with an id on
    * the inner lambda too, as the IDE has one on every expression.
    */
  private def foldProgram: Program = {
    val inner  = "item->\n        step = acc + item\n        step * 2"
    val lambda = s"acc-> $inner"
    new Program(
      s"""    prices = [12.5, 8, 20]
         |    folded = prices.fold 0 $lambda
         |    folded
         |""".stripMargin,
      Seq(
        ("result", s"prices.fold 0 $lambda", s"prices.fold 0 $lambda"),
        ("lambda", lambda, lambda),
        ("inner", inner, inner),
        ("gross", "acc + item", "acc + item"),
        ("last", "step * 2", "step * 2")
      )
    )
  }

  /** Receives until each visualization has an outcome, then until nothing
    * comes for two seconds. An outcome that never comes fails the test; one
    * that takes long on a loaded machine does not.
    */
  private def drainWithOutcomes(
    contextId: UUID,
    received: ListBuffer[Api.Response],
    visualizations: UUID*
  ): Unit = {
    receiveUntil(received) {
      visualizations.forall { id =>
        visualizationTexts(received.toList, id).nonEmpty ||
        visualizationFailures(received.toList, id).nonEmpty
      }
    }
    received ++= drainFor(contextId)._2
  }

  private def executionsIn(responses: Seq[Api.Response]): Int =
    responses.count {
      case Api.Response(_, Api.ExecutionComplete(_))  => true
      case Api.Response(_, Api.ExecutionFailed(_, _)) => true
      case _                                          => false
    }

  for (
    (shape, theProgram, value) <- Seq(
      ("map", () => mapProgram(), "16"),
      ("fold", () => foldProgram, "33.0")
    )
  )
    it should s"run nothing for body visualizations attached while the module is being compiled (`$shape`)" in {
      context.close()
      startContext(sequential = false)
      val program   = theProgram()
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      furtherRuns(contextId)
      sendCallSamples(contextId, program.id("lambda") -> 2)
      receiveExecution(contextId)
      furtherRuns(contextId)

      withCompilationHeld() { (awaitHeld, release) =>
        sendMetadataEdit(program)
        awaitHeld()
        var attached = Seq[UUID]()
        awaitAttachesFindCompilationLockTaken(2) {
          attached = Seq(
            sendAttach(contextId, program.id("gross"), "x -> x.to_text"),
            sendAttach(contextId, program.id("gross"), "x -> x.to_text")
          )
        }
        val inFrame = UUID.randomUUID()
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.AttachVisualization(
              inFrame,
              program.id("gross"),
              Api.VisualizationConfiguration(
                contextId,
                Api.VisualizationExpression.InFrame("1"),
                moduleName
              )
            )
          )
        )
        // the attaches look the expression up while the module is half compiled
        awaitAttachWaitsForCompilation()
        release()
        val received = ListBuffer[Api.Response]()
        drainWithOutcomes(contextId, received, attached :+ inFrame: _*)
        val rest = received.toList
        executionsIn(rest) shouldEqual 0
        attached.foreach(visualizationTexts(rest, _) shouldEqual Seq(value))
        // refused, as it is when nothing is being compiled
        visualizationFailures(rest, inFrame) should have size 1
      }
    }

  for (
    (kind, fails, after) <- Seq(
      ("a call panics", "rate * item", "    total = result.length\n"),
      (
        "a call returns a dataflow error",
        "Panic.catch Any (rate * item) c-> Error.throw c.payload",
        "    total = result.length\n"
      ),
      (
        "`main` stops before a binding that uses the host",
        "item",
        "    Panic.throw \"stop\"\n    total = result.length\n"
      )
    )
  )
    it should s"run the program once per step when $kind" in {
      context.close()
      startContext(sequential = false)
      val lambda = s"item->\n        gross = item.to_text\n        $fails"
      val program = new Program(
        s"""    prices = [12.5, 'n/a', 20]
           |    rate = 2
           |    result = prices.map $lambda
           |$after    rate
           |""".stripMargin,
        Seq(
          ("result", s"prices.map $lambda", s"prices.map $lambda"),
          ("lambda", lambda, lambda),
          ("gross", "item.to_text", "item.to_text"),
          ("last", s"        $fails\n", fails),
          ("total", "result.length", "result.length")
        )
      )
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      furtherRuns(contextId)
      val lambdaId = program.id("lambda")
      for ((call, text) <- Seq(1 -> "12.5", 2 -> "n/a", 1 -> "12.5")) {
        sendCallSamples(contextId, lambdaId -> call)
        val received = ListBuffer[Api.Response]()
        receiveUntil(received)(sampleUpdates(received.toList).nonEmpty)
        // the IDE replaces the body's slots when the answer arrives ...
        val early = Seq("gross", "gross", "last", "last").map(name =>
          sendAttach(contextId, program.id(name), "x -> x.to_text")
        )
        drainWithOutcomes(contextId, received, early: _*)
        // ... and attaches more when it has their data
        val late =
          sendAttach(contextId, program.id("gross"), "x -> x.to_text")
        drainWithOutcomes(contextId, received, late)
        val all = received.toList
        withClue(s"call $call: ") {
          executionsIn(all) shouldEqual 1
          (early.take(2) :+ late).foreach(
            visualizationTexts(all, _) shouldEqual Seq(text)
          )
          early.drop(2).foreach { id =>
            (visualizationTexts(all, id) ++
            visualizationFailures(all, id)) should have size 1
          }
        }
      }
    }

  it should "run a body visualization again after an edit outside the lambda that ends a panic" in {
    val lambda = "item->\n        gross = item.to_text\n        rate * item"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    rate = 'a'
         |    result = prices.map $lambda
         |    prices
         |""".stripMargin,
      Seq(
        ("rate", "rate = 'a'", "'a'"),
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item.to_text", "item.to_text"),
        ("last", "rate * item", "rate * item")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    val first = setCallSamples(contextId, program.id("lambda") -> 1)
    briefs(first).map(_.failedCalls) shouldEqual Seq(1)
    val last           = sendAttach(contextId, program.id("last"), "x -> x.to_text")
    val (runs, before) = drainFor(contextId)
    runs shouldEqual 0
    (visualizationTexts(before, last) ++
    visualizationFailures(before, last)) should have size 1

    // as long as the old text, so that the ids stay in place
    editFile(program.position("'a'"), program.position("'a'", 3), "2.0")
    val edited    = receiveExecution(contextId)
    val (_, rest) = drainFor(contextId)
    visualizationTexts(edited ++ rest, last) shouldEqual Seq("25.0")
    executionsIn(edited ++ rest) shouldEqual 1
  }

  /** The ids of a program after a text is put into it: what holds the text
    * grows, what follows it moves.
    */
  private def idMapAfter(
    program: Program,
    at: Int,
    text: String,
    added: (model.Span, UUID)*
  ): model.IdMap =
    model.IdMap(
      program.spans.map { case (span, id) =>
        model.Span(
          if (span.start >= at) span.start + text.length else span.start,
          if (span.end > at) span.end + text.length else span.end
        ) -> id
      }.toVector ++ added
    )

  /** Sends an executed edit that adds the binding `node1` to a lambda's body,
    * and the id map after it.
    *
    * @param before the expression that follows the binding
    * @param expression what is bound
    * @return the id of `expression`, and the id map
    */
  private def addToBody(
    program: Program,
    before: String,
    expression: String
  ): (UUID, model.IdMap) = {
    val line    = s"node1 = $expression\n        "
    val at      = program.code.indexOf(before)
    val addedId = UUID.randomUUID()
    val start   = at + "node1 = ".length
    val idMap = idMapAfter(
      program,
      at,
      line,
      model.Span(start, start + expression.length) -> addedId
    )
    val position = program.position(before)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(model.TextEdit(model.Range(position, position), line)),
          execute = true,
          idMap   = Some(idMap)
        )
      )
    )
    (addedId, idMap)
  }

  /** Holds an ordinary run in `pause`, sends an attach while it is held, and
    * lets the run go on once the attach has found the module taken and has
    * decided whether it asks for a run.
    *
    * @return the visualization, and what was received until it had an outcome
    *         and then nothing came for two seconds
    */
  private def duringRun(contextId: UUID, program: Program)(
    attach: => UUID
  ): (UUID, List[Api.Response]) =
    withLatches("cs-pause") { latches =>
      context.out.reset()
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.RecomputeContextRequest(
            contextId,
            Some(
              Api.InvalidatedExpressions.Expressions(
                Vector(program.id("pause")),
                "test"
              )
            ),
            None,
            Seq()
          )
        )
      )
      awaitOutput("pause")
      var attached: UUID = null
      awaitAttachDecides {
        awaitAttachesFindCompilationLockTaken(1) { attached = attach }
      }
      latches("cs-pause").countDown()
      val received = ListBuffer[Api.Response]()
      drainWithOutcomes(contextId, received, attached)
      (attached, received.toList)
    }

  // Note [Every Attach Ends In An Outcome Or A Run] in CallSamplesOfRun: the
  // compilation of the edit waits for the run, and the attach does not. With
  // delays the edit, which is the first, is taken up after the attach.
  for {
    (parallelism, delayed) <- Seq((1, false), (8, false), (1, true))
    isSampled              <- Seq(true, false)
  } {
    val frames = if (isSampled) "with" else "without"
    val late   = if (delayed) ", the edit is held up" else ""
    it should s"run once for an edit made during a run and a visualization of what it adds ($parallelism jobs at once, $frames a frame$late)" in {
      context.close()
      startContext(
        sequential  = false,
        parallelism = parallelism,
        delayed     = delayed
      )
      val program   = pausableProgram
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      furtherRuns(contextId)
      if (isSampled) {
        sendCallSamples(contextId, program.id("lambda") -> 2)
        receiveExecution(contextId)
        furtherRuns(contextId)
      }
      val (attached, received) = duringRun(contextId, program) {
        if (isSampled)
          sendAttach(
            contextId,
            addToBody(program, "gross + 1", "gross.to_text")._1,
            "x -> x.to_text"
          )
        else {
          editFile(
            program.position("rate = 2", 7),
            program.position("rate = 2", 8),
            "3"
          )
          sendAttach(contextId, program.id("rate"), "x -> x.to_text")
        }
      }
      visualizationTexts(received, attached).last shouldEqual
      (if (isSampled) "16" else "3")
      // the run that was going, and the one of the edit
      executionsIn(received) shouldEqual 2
    }
  }

  // Note [An Attach Counts On The Run Of A Pending Edit] in CallSamplesOfRun:
  // the compilation has taken the edit, so the attach asks for a run
  it should "run once for an edit and a visualization attached while it is compiled" in {
    context.close()
    startContext(sequential = false)
    val program   = pausableProgram
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)

    val metadataHeld     = new java.util.concurrent.CountDownLatch(1)
    val metadataReleased = new java.util.concurrent.CountDownLatch(1)
    val attachAsks       = new java.util.concurrent.CountDownLatch(1)
    val received         = ListBuffer[Api.Response]()
    var attached: UUID   = null
    try withCompilationHeld() { (awaitHeld, release) =>
      val (_, idMap) = addToBody(program, "gross + 1", "gross.to_text")
      awaitHeld()
      observing(jobEngineLogger) { message =>
        if (message.startsWith("Submitting job: ExecuteJob"))
          attachAsks.countDown()
      } {
        attached = sendAttach(contextId, program.id("rate"), "x -> x.to_text")
        attachAsks.await(
          30,
          java.util.concurrent.TimeUnit.SECONDS
        ) shouldBe true
      }
      // the nodes' metadata, as the IDE writes it after the edit, keeps the
      // thread of the edits busy until the run of the attach is over
      observing("org.enso.interpreter.instrument.command.Command") { message =>
        if (
          message.startsWith("Executing command synchronously: EditFileCmd")
        ) {
          metadataHeld.countDown()
          metadataReleased.await(60, java.util.concurrent.TimeUnit.SECONDS)
          ()
        }
      } {
        context.send(
          Api.Request(
            Api.EditFileNotification(
              context.pkg.mainFile,
              Seq(),
              execute = false,
              idMap   = Some(idMap)
            )
          )
        )
        metadataHeld.await(
          30,
          java.util.concurrent.TimeUnit.SECONDS
        ) shouldBe true
        release()
        receiveUntil(received)(executionsIn(received.toList) > 0)
        metadataReleased.countDown()
      }
      drainWithOutcomes(contextId, received, attached)
    } finally metadataReleased.countDown()
    visualizationTexts(received.toList, attached) shouldEqual Seq("2")
    executionsIn(received.toList) shouldEqual 1
  }

  // Note [A Comment Runs Nothing] in EditFileCmd: this edit brings no run. The
  // run that is going has passed the expression, and its value is not cached
  it should "run for a visualization attached while a comment waits to be compiled" in {
    context.close()
    startContext(sequential = false)
    val program = new Program(
      """    rate = (1 + 1) * 3
        |    pause = await_latch rate
        |    rate
        |""".stripMargin,
      Seq(
        ("rate", "rate = (1 + 1) * 3", "(1 + 1) * 3"),
        ("sum", "1 + 1", "1 + 1"),
        ("pause", "pause = await_latch rate", "await_latch rate")
      ),
      header =
        "from Standard.Base import all\npolyglot java import java.lang.System as Java_System\n",
      trailer =
        "\nawait_latch x =\n    latch = Java_System.getProperties.get \"cs-pause\"\n    if latch.is_nothing then x else\n        IO.println \"pause\"\n        Polyglot.invoke latch \"await\" []\n        x\n"
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    val (attached, received) = duringRun(contextId, program) {
      val at      = program.code.indexOf("    rate = ")
      val comment = "    # a comment\n"
      context.send(
        Api.Request(
          Api.EditFileNotification(
            context.pkg.mainFile,
            Seq(
              model.TextEdit(
                model.Range(
                  program.position("    rate = "),
                  program.position("    rate = ")
                ),
                comment
              )
            ),
            execute = true,
            idMap   = Some(idMapAfter(program, at, comment))
          )
        )
      )
      sendAttach(contextId, program.id("sum"), "x -> x.to_text")
    }
    visualizationTexts(received, attached) shouldEqual Seq("2")
    executionsIn(received) shouldEqual 2
  }

  // the language server lets as many jobs run at once as there are processors
  for {
    shape       <- Seq("map", "fold")
    parallelism <- Seq(1, 8)
  } {
    it should s"run once for an edit that adds a body expression a visualization is attached to at once (`$shape`, $parallelism jobs at once)" in {
      context.close()
      startContext(sequential = false, parallelism = parallelism)
      val program   = if (shape == "map") mapProgram() else foldProgram
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      furtherRuns(contextId)
      sendCallSamples(contextId, program.id("lambda") -> 2)
      receiveExecution(contextId)
      furtherRuns(contextId)

      withCompilationHeld() { (awaitHeld, release) =>
        val (addedId, idMap) =
          if (shape == "map") addToBody(program, "gross + 1", "gross.to_text")
          else addToBody(program, "step * 2", "step.to_text")
        awaitHeld()
        var attached: UUID = null
        awaitAttachesFindCompilationLockTaken(1) {
          attached = sendAttach(contextId, addedId, "x -> x.to_text")
        }
        awaitAttachWaitsForCompilation()
        // the nodes' metadata, as the IDE writes it after the edit
        context.send(
          Api.Request(
            Api.EditFileNotification(
              context.pkg.mainFile,
              Seq(),
              execute = false,
              idMap   = Some(idMap)
            )
          )
        )
        release()
        val received = ListBuffer[Api.Response]()
        receiveUntil(received)(sampleUpdates(received.toList).nonEmpty)
        // the IDE asks for the new node's data once the sample has its value
        val later = sendAttach(contextId, addedId, "x -> x.to_text")
        drainWithOutcomes(contextId, received, attached, later)
        val all = received.toList
        withClue(s"$shape: ") {
          Seq(attached, later).foreach { id =>
            visualizationTexts(all, id) shouldEqual Seq(
              if (shape == "map") "16" else "33.0"
            )
          }
          executionsIn(all) shouldEqual 1
        }
      }
    }
  }

  // === When it is not certain that a sample is current (#1043 review) =======

  // the host's new id was never invalidated, but nothing is known of it either
  it should "run for a body visualization once the host has another id" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    setCallSamples(contextId, program.id("lambda") -> 2)
    furtherRuns(contextId)

    sendMetadataEdit(program, Map(program.id("result") -> UUID.randomUUID()))
    furtherRuns(contextId) shouldEqual 0
    val vis      = sendAttach(contextId, program.id("gross"), "x -> x.to_text")
    val received = ListBuffer[Api.Response]()
    drainWithOutcomes(contextId, received, vis)
    executionsIn(received.toList) shouldEqual 1
    visualizationTexts(received.toList, vis) shouldEqual Seq("16")
  }

  // the environment is of the whole runtime: whichever context changes it, a
  // value computed in the old one is not shown as one of the new; a panic
  // leaves no value to tell by
  for (
    (kind, off, failed) <- Seq(
      ("a host that failed", "Panic.throw \"off\"", 1),
      ("a host that succeeded", "0", 0)
    )
  )
    it should s"run for a body visualization after another context changed the execution environment ($kind)" in {
      val last   = s"if Output.is_enabled then item else $off"
      val lambda = s"item->\n        gross = item.to_text\n        $last"
      val program = new Program(
        s"""    prices = [12.5, 8, 20]
           |    result = prices.map $lambda
           |    prices
           |""".stripMargin,
        Seq(
          ("result", s"prices.map $lambda", s"prices.map $lambda"),
          ("lambda", lambda, lambda),
          ("last", last, last)
        ),
        header =
          "from Standard.Base import all\nfrom Standard.Base.Runtime.Context import Output\n"
      )
      val contextId = UUID.randomUUID()
      openAndPush(program, contextId)
      briefs(setCallSamples(contextId, program.id("lambda") -> 1)) shouldEqual
      Seq(
        if (failed == 1) sampled(program.id("lambda"), 1, 1, 1, Some(1))
        else sampled(program.id("lambda"), 1, 3)
      )
      furtherRuns(contextId)

      val other = UUID.randomUUID()
      createAndPush(other)
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.SetExecutionEnvironmentRequest(
            other,
            Api.ExecutionEnvironment.Live()
          )
        )
      )
      receiveExecution(other)
      furtherRuns(contextId) shouldEqual 0

      val vis      = sendAttach(contextId, program.id("last"), "x -> x.to_text")
      val received = ListBuffer[Api.Response]()
      drainWithOutcomes(contextId, received, vis)
      visualizationTexts(received.toList, vis) shouldEqual Seq("12.5")
      visualizationFailures(received.toList, vis) shouldBe empty
    }

  // === Every attach ends in an outcome or a run =============================

  it should "answer a body visualization that waited in vain for a long compilation" in {
    context.close()
    startContext(sequential = false)
    val lambda =
      "item->\n        gross = item * 2\n        Panic.throw \"stop\"\n        gross + 1"
    val program = new Program(
      s"""    prices = [12.5, 8, 20]
         |    result = prices.map $lambda
         |    prices
         |""".stripMargin,
      Seq(
        ("result", s"prices.map $lambda", s"prices.map $lambda"),
        ("lambda", lambda, lambda),
        ("gross", "item * 2", "item * 2"),
        ("last", "gross + 1", "gross + 1")
      )
    )
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    sendCallSamples(contextId, program.id("lambda") -> 1)
    receiveExecution(contextId)
    furtherRuns(contextId)

    // late in the compilation, the module's IR says all a look-up asks for
    withCompilationHeld("AFTER_STATIC_PASSES") { (awaitHeld, release) =>
      sendMetadataEdit(program)
      awaitHeld()
      val gaveUp    = new java.util.concurrent.CountDownLatch(1)
      var vis: UUID = null
      observing(jobEngineLogger) { message =>
        if (
          message.startsWith("Job UpsertVisualizationJob") &&
          message.contains("finished in")
        ) gaveUp.countDown()
      } {
        awaitAttachesFindCompilationLockTaken(1) {
          vis = sendAttach(contextId, program.id("last"), "x -> x.to_text")
        }
        awaitAttachWaitsForCompilation()
        gaveUp.await(60, java.util.concurrent.TimeUnit.SECONDS) shouldBe true
      }
      release()
      val received = ListBuffer[Api.Response]()
      drainWithOutcomes(contextId, received, vis)
      visualizationFailures(received.toList, vis) should have size 1
    }
  }

  // a run asked for together with the compilation can overtake it when more
  // than one job runs at once: it shows the old value, and the compilation then
  // drops the sample, with no run to come
  it should "ask for the run of a new value only when it is compiled" in {
    context.close()
    startContext(sequential = false, parallelism = 2)
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    sendCallSamples(contextId, program.id("lambda") -> 2)
    receiveExecution(contextId)
    furtherRuns(contextId)

    val isRunAsked = new java.util.concurrent.atomic.AtomicBoolean()
    withCompilationHeld() { (awaitHeld, release) =>
      val commandEnded = new java.util.concurrent.CountDownLatch(1)
      observing(jobEngineLogger) { message =>
        if (message.startsWith("Submitting job: ExecuteJob")) {
          isRunAsked.set(true)
        }
      } {
        observing("org.enso.interpreter.instrument.command.Command") {
          message =>
            if (
              message.contains("SetExpressionValueCmd") &&
              message.endsWith("finished.")
            ) commandEnded.countDown()
        } {
          context.send(
            Api.Request(
              Api.SetExpressionValueNotification(
                context.pkg.mainFile,
                Seq(
                  model.TextEdit(
                    model.Range(
                      program.position("gross + 1", 8),
                      program.position("gross + 1", 9)
                    ),
                    "5"
                  )
                ),
                UUID.randomUUID(),
                "5"
              )
            )
          )
          awaitHeld()
          commandEnded.await(
            60,
            java.util.concurrent.TimeUnit.SECONDS
          ) shouldBe true
        }
        isRunAsked.get shouldBe false
      }
      release()
    }
    receiveExecution(contextId)
    furtherRuns(contextId) shouldEqual 0
    val vis      = sendAttach(contextId, program.id("last"), "x -> x.to_text")
    val received = ListBuffer[Api.Response]()
    drainWithOutcomes(contextId, received, vis)
    visualizationTexts(received.toList, vis) shouldEqual Seq("21")
    executionsIn(received.toList) shouldEqual 0
  }

  // the stored sample is not current any more, as its lambda has another text;
  // no run was asked for, so the attach asks for one (#999)
  it should "answer a body visualization after a comment in the lambda" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    setCallSamples(contextId, program.id("lambda") -> 2)
    furtherRuns(contextId)

    val comment = "## why\n        "
    val at      = program.code.indexOf("gross + 1")
    val spans = program.spans.map { case (span, id) =>
      def moved(offset: Int) =
        if (offset > at) offset + comment.length else offset
      val start =
        if (span.start == at) at + comment.length else moved(span.start)
      model.Span(start, moved(span.end)) -> id
    }
    val position = program.position("gross + 1")
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(model.TextEdit(model.Range(position, position), comment)),
          execute = true,
          idMap   = Some(model.IdMap(spans.toVector))
        )
      )
    )
    furtherRuns(contextId) shouldEqual 0
    val vis      = sendAttach(contextId, program.id("last"), "x -> x.to_text")
    val received = ListBuffer[Api.Response]()
    drainWithOutcomes(contextId, received, vis)
    visualizationTexts(received.toList, vis) shouldEqual Seq("17")
    executionsIn(received.toList) shouldEqual 1
  }

  it should "answer a visualization of a body expression that only the metadata gave an id" in {
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    setCallSamples(contextId, program.id("lambda") -> 2)
    furtherRuns(contextId)

    val newId = UUID.randomUUID()
    sendMetadataEdit(program, Map(program.id("last") -> newId))
    furtherRuns(contextId) shouldEqual 0
    val vis      = sendAttach(contextId, newId, "x -> x.to_text")
    val received = ListBuffer[Api.Response]()
    drainWithOutcomes(contextId, received, vis)
    visualizationTexts(received.toList, vis) shouldEqual Seq("17")
    executionsIn(received.toList) shouldEqual 1
  }

  it should "ask for no run for an InFrame attach whose context goes while it waits" in {
    context.close()
    startContext(sequential = false)
    val program   = mapProgram()
    val contextId = UUID.randomUUID()
    openAndPush(program, contextId)
    furtherRuns(contextId)
    sendCallSamples(contextId, program.id("lambda") -> 2)
    receiveExecution(contextId)
    furtherRuns(contextId)

    val failures = new java.util.concurrent.ConcurrentLinkedQueue[String]()
    observing("org.enso.interpreter.instrument.execution.JobExecutionEngine") {
      message =>
        if (message.startsWith("Error executing")) {
          val _ = failures.add(message)
        }
    } {
      withCompilationHeld() { (awaitHeld, release) =>
        sendMetadataEdit(program)
        awaitHeld()
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.AttachVisualization(
              UUID.randomUUID(),
              program.id("result"),
              Api.VisualizationConfiguration(
                contextId,
                Api.VisualizationExpression.InFrame("1"),
                moduleName
              )
            )
          )
        )
        awaitAttachWaitsForCompilation()
        val requestId = UUID.randomUUID()
        context.send(
          Api.Request(requestId, Api.DestroyContextRequest(contextId))
        )
        val received = ListBuffer[Api.Response]()
        receiveUntil(received)(
          received.contains(
            Api.Response(requestId, Api.DestroyContextResponse(contextId))
          )
        )
        release()
        executionsIn(drainFor(contextId)._2) shouldEqual 0
      }
    }
    failures.toArray.toSeq shouldBe empty
  }

  // === Benchmark ===========================================================

  // Not a test: it runs only with ENSO_CALL_SAMPLE_BENCH set, and prints its
  // numbers, e.g.
  //   ENSO_CALL_SAMPLE_BENCH=1 sbt "runtime-integration-tests/testOnly
  //     *RuntimeCallSampleTest -- -z benchmark"
  private val benchmarkEnabled = sys.env.contains("ENSO_CALL_SAMPLE_BENCH")

  /** A map of `size` elements with a two-line body; `host_of` prints `host`
    * each time the host expression is evaluated.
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

  /** Runs an action, waits until no further run ends for two seconds, and
    * returns its wall time (up to its own end) and the runs that followed.
    */
  private def timed(contextId: UUID)(
    action: => List[Api.Response]
  ): (Double, Int) = {
    context.out.reset()
    val start = System.nanoTime()
    val _     = action
    val time  = (System.nanoTime() - start) / 1e6
    (time, furtherRuns(contextId))
  }

  /** Runs an action a few times after a warm-up and prints its median. */
  private def measure(
    contextId: UUID,
    name: String,
    warmUp: Int = 3,
    runs: Int   = 7
  )(action: => List[Api.Response]): Unit = {
    (1 to warmUp).foreach(_ => timed(contextId)(action))
    val results = (1 to runs).map { _ =>
      val (time, extra) = timed(contextId)(action)
      (time, outputCount("host"), extra)
    }
    val sorted = results.map(_._1).sorted
    println(
      f"BENCH $name%-44s median ${sorted(sorted.size / 2)}%8.1f ms  min ${sorted.head}%8.1f ms  host evaluations ${results
        .map(_._2)
        .mkString(",")}  extra runs ${results.map(_._3).sum}"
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
    furtherRuns(contextId)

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
      val responses = setCallSamples(contextId, program.id("lambda") -> call)
      samplesIn(responses).map(_.totalCalls) shouldEqual Seq(size)
      responses
    }
    // a selection sent again unchanged runs nothing, so a step alternates
    // between two neighbouring calls
    var flip = false
    def step(call: Int): List[Api.Response] = {
      flip = !flip
      select(if (flip) call else call + 1)
    }

    // the first selection after the push: nothing is compiled for it yet
    val (cold, coldExtra) = timed(contextId)(select(size / 2))
    println(
      f"BENCH cold first selection, call ${size / 2}%-17d               ${cold}%8.1f ms  host evaluations ${outputCount("host")}%d  extra runs $coldExtra%d"
    )
    setCallSamplesNoRun(contextId)
    measure(contextId, "no selection: recompute the host")(recomputeHost())
    for (call <- Seq(1, size / 2, size - 1, 2 * size)) {
      measure(contextId, s"step between calls $call and ${call + 1}")(
        step(call)
      )
    }
    select(size / 2)
    measure(contextId, s"recompute the host, call ${size / 2} selected")(
      recomputeHost()
    )
    val (visGross, _) = attachServed(contextId, program.id("gross"))
    for (call <- Seq(1, size / 2, size - 1)) {
      measure(contextId, s"step $call/${call + 1}, body visualization") {
        val responses = step(call)
        visualizationTexts(responses, visGross) should have size 1
        responses
      }
    }
    setCallSamplesNoRun(contextId)
    measure(contextId, "no selection again: recompute the host")(
      recomputeHost()
    )
  }
}
