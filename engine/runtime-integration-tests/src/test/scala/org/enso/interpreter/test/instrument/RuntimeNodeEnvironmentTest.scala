package org.enso.interpreter.test.instrument

import org.apache.commons.io.output.TeeOutputStream
import org.enso.common.{LanguageInfo, RuntimeOptions}
import org.enso.interpreter.test.Metadata
import org.enso.logger.ObservedMessage
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.{Api, ApiRequest}
import org.enso.polyglot.runtime.serde.ApiSerde
import org.enso.text.editing.model
import org.graalvm.polyglot.Context
import org.graalvm.polyglot.io.{MessageEndpoint, MessageTransport}
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.LoggerFactory

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.{CountDownLatch, TimeUnit}
import scala.util.Success

/** A node that is to run once in an execution environment of its own leaves no
  * trace of it, however it ends (Note [A Node's Execution Environment Ends With
  * It] in IdExecutionInstrument). Every function of the programs prints the
  * environment it runs in.
  */
class RuntimeNodeEnvironmentTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  private val moduleName = "Enso_Test.Test.Main"

  /** While this is set, `hold` runs until it is interrupted. */
  private val holdProperty = "node-environment-hold"

  private var context: TestContext = _

  class TestContext(parallelism: Int) extends InstrumentTestContext("Test") {
    val out: ByteArrayOutputStream = new ByteArrayOutputStream()
    protected val context: Context =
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
          "false"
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
        .out(new TeeOutputStream(out, System.err))
        .serverTransport(observedTransport)
        .build()

    /** Called with each message of the engine, on the thread that sends it. */
    @volatile var onResponse: Api.Response => Unit = _ => ()

    private def observedTransport: MessageTransport = { (uri, peer) =>
      val endpoint = runtimeServerEmulator.makeServerTransport.open(uri, peer)
      if (endpoint == null) null
      else
        new MessageEndpoint {
          override def sendText(text: String): Unit = endpoint.sendText(text)
          override def sendBinary(data: ByteBuffer): Unit = {
            ApiSerde.deserializeApiEnvelope(data.duplicate()) match {
              case Success(response: Api.Response) => onResponse(response)
              case _                               =>
            }
            endpoint.sendBinary(data)
          }
          override def sendPing(data: ByteBuffer): Unit =
            endpoint.sendPing(data)
          override def sendPong(data: ByteBuffer): Unit =
            endpoint.sendPong(data)
          override def sendClose(): Unit = endpoint.sendClose()
        }
    }
  }

  override protected def afterEach(): Unit = {
    System.getProperties.remove(holdProperty)
    if (context != null) {
      context.close()
      context = null
    }
  }

  /** A program with a `main` of the given lines. */
  private class Program(main: Seq[String]) {
    private val code: String =
      (Seq(
        "from Standard.Base import all",
        "from Standard.Base.Runtime.Context import Output",
        "polyglot java import java.lang.System as Java_System",
        "polyglot java import java.lang.Thread",
        "",
        "main ="
      ) ++ main.map("    " + _) ++ Seq(
        "",
        "say name =",
        "    environment = if Output.is_enabled then 'live' else 'design'",
        "    IO.println name+':'+environment",
        "    name",
        "",
        "entered =",
        "    inside = say 'inside'",
        "    beside = say 'beside'",
        "    inside + beside",
        "",
        "fail name = Error.throw (say name)",
        "",
        "crash name = Panic.throw (say name)",
        "",
        "deep n = 1 + (deep n+1)",
        "",
        "overflow name =",
        "    _ = say name",
        "    deep 1",
        "",
        "last name = say name",
        "",
        "after name = name",
        "",
        "hold name =",
        "    _ = say name",
        s"    if (Java_System.getProperties.get '$holdProperty').is_nothing then name else",
        "        Thread.sleep 10",
        "        @Tail_Call wait_on name",
        "",
        "wait_on name =",
        s"    if (Java_System.getProperties.get '$holdProperty').is_nothing then name else",
        "        Thread.sleep 10",
        "        @Tail_Call wait_on name",
        ""
      )).mkString("\n")
    private val metadata = new Metadata

    /** The id of the first occurrence of an expression. */
    private val ids: Map[String, UUID] =
      (main ++ Seq("say 'inside'", "say 'beside'"))
        .flatMap(Program.expressionsOf)
        .distinct
        .map(text => text -> metadata.addItem(code.indexOf(text), text.length))
        .toMap

    val contents: String = metadata.appendToCode(code)

    def id(expression: String): UUID = ids(expression)

    /** The edit of a text in `main`, which is on a line of its own. */
    def edit(from: String, to: String): model.TextEdit = {
      val lines  = code.linesIterator.toSeq
      val line   = lines.indexWhere(_.contains(from))
      val column = lines(line).indexOf(from)
      model.TextEdit(
        model.Range(
          model.Position(line, column),
          model.Position(line, column + from.length)
        ),
        to
      )
    }
  }

  private object Program {

    /** What a line binds, or the line unless it is a name, and the calls in
      * parentheses and the lambda in it.
      */
    def expressionsOf(line: String): Seq[String] = {
      val value = line.replaceFirst("^[a-z]+ = ", "")
      val inner = "[(]((say|overflow|crash) '[a-z]+')[)]".r
        .findAllMatchIn(value)
        .map(_.group(1))
        .toSeq
      val isName = value == line && !line.contains(" ")
      (if (isName) Seq() else Seq(value)) ++ inner ++
      "item-> .*".r.findFirstIn(value)
    }
  }

  private def request(payload: ApiRequest): Unit =
    context.send(Api.Request(UUID.randomUUID(), payload))

  /** What comes, until nothing does for a minute. */
  private def received: Iterator[Api.Response] =
    Iterator
      .continually(context.receiveWithTimeout(60))
      .takeWhile(_.isDefined)
      .flatten

  /** Receives until an execution has ended, and then until nothing comes for two
    * seconds, and says what was printed since the last time.
    */
  private def printed(): Seq[String] = {
    def hasEnded(response: Api.Response): Boolean =
      response.payload match {
        case _: Api.ExecutionComplete | _: Api.ExecutionFailed => true
        case _                                                 => false
      }
    received.exists(hasEnded) shouldBe true
    while (context.receiveWithTimeout(2).isDefined) {}
    val lines = context.out.toString(StandardCharsets.UTF_8).linesIterator.toSeq
    context.out.reset()
    lines
  }

  /** Opens the program and runs it in the project's environment, design. */
  private def start(program: Program, parallelism: Int): UUID = {
    context = new TestContext(parallelism)
    context.init()
    context.receive shouldEqual Some(
      Api.Response(None, Api.InitializedNotification())
    )
    val contextId = UUID.randomUUID()
    val mainFile  = context.writeMain(program.contents)
    // one by one: a request can overtake the one before it
    for (
      (payload, answer) <- Seq[(ApiRequest, Api.Response => Boolean)](
        (
          Api.CreateContextRequest(contextId),
          _.payload == Api.CreateContextResponse(contextId)
        ),
        (
          Api.OpenFileRequest(mainFile, program.contents),
          _.payload == Api.OpenFileResponse
        )
      )
    ) {
      request(payload)
      received.exists(answer) shouldBe true
    }
    push(contextId)
    val lines = printed()
    lines should not be empty
    all(lines) should endWith(":design")
    contextId
  }

  private def push(contextId: UUID): Unit =
    request(
      Api.PushContextRequest(
        contextId,
        Api.StackItem.ExplicitCall(
          Api.MethodPointer(moduleName, moduleName, "main"),
          None,
          Vector()
        )
      )
    )

  /** Runs expressions once in Live, as the button of a node does. */
  private def runInLive(contextId: UUID, expressions: UUID*): Unit =
    request(
      Api.RecomputeContextRequest(
        contextId,
        None,
        None,
        expressions.map(
          Api.ExpressionConfig(_, Some(Api.ExecutionEnvironment.Live()))
        )
      )
    )

  /** The environment of the project applies to every later run, also once it
    * is another one.
    */
  private def theProjectDecides(contextId: UUID): Unit = {
    request(
      Api.RecomputeContextRequest(
        contextId,
        Some(Api.InvalidatedExpressions.All()),
        None,
        Seq()
      )
    )
    withClue("the next run: ") {
      val lines = printed()
      lines should not be empty
      all(lines) should endWith(":design")
    }
    for (
      environment <-
        Seq(Api.ExecutionEnvironment.Live(), Api.ExecutionEnvironment.Design())
    ) {
      request(Api.SetExecutionEnvironmentRequest(contextId, environment))
      withClue(s"the project in ${environment.name}: ") {
        val lines = printed()
        lines should not be empty
        all(lines) should endWith(":" + environment.name)
      }
    }
  }

  private def awaitPrinted(line: String): Unit = {
    val deadline = System.nanoTime() + 60000000000L
    def isPrinted =
      context.out
        .toString(StandardCharsets.UTF_8)
        .linesIterator
        .contains(line)
    while (!isPrinted && System.nanoTime() < deadline) Thread.sleep(10)
    isPrinted shouldBe true
  }

  /** Interrupts the program, which `hold` keeps going. */
  private def interrupt(contextId: UUID): Unit = {
    request(Api.InterruptContextRequest(contextId))
    printed()
    val _ = System.getProperties.remove(holdProperty)
  }

  // the language server lets as many jobs run at once as there are processors
  for (parallelism <- Seq(1, 8)) {
    val jobs = s"$parallelism jobs at once"

    for (
      (ending, node) <- Seq(
        "a value"          -> "say 'node'",
        "a dataflow error" -> "fail 'node'",
        "a panic"          -> "crash 'node'"
      )
    )
      it should s"put the environment back after a node that ends in $ending ($jobs)" in {
        val program =
          new Program(Seq(s"node = $node", "after = say 'after'", "after"))
        val contextId = start(program, parallelism)
        // `after` runs again, too, in the run of the node
        runInLive(contextId, program.id(node))
        printed() should contain("node:live")
        theProjectDecides(contextId)
      }

    it should s"put the environment back after a node that ends in a tail call ($jobs)" in {
      val program   = new Program(Seq("before = say 'before'", "last 'node'"))
      val contextId = start(program, parallelism)
      runInLive(contextId, program.id("last 'node'"))
      printed() shouldEqual Seq("node:live")
      theProjectDecides(contextId)
    }

    // as an interrupt, this is no exception of the guest, and ends the run
    it should s"put the environment back after a node that ends in a stack overflow ($jobs)" in {
      val node = "overflow 'node'"
      val program =
        new Program(Seq("before = say 'before'", s"node = $node", "before"))
      val contextId = start(program, parallelism)
      runInLive(contextId, program.id(node))
      printed() shouldEqual Seq("node:live")
      theProjectDecides(contextId)
    }

    it should s"put the environment back after a node that is interrupted ($jobs)" in {
      val program =
        new Program(
          Seq("node = hold 'node'", "after = say 'after'", "after")
        )
      val contextId = start(program, parallelism)
      System.getProperties.put(holdProperty, "")
      runInLive(contextId, program.id("hold 'node'"))
      awaitPrinted("node:live")
      interrupt(contextId)
      theProjectDecides(contextId)
    }

    it should s"put the environment back after a node of an entered function that is interrupted ($jobs)" in {
      val program =
        new Program(Seq("node = entered", "after = hold 'after'", "after"))
      val contextId = start(program, parallelism)
      request(
        Api.PushContextRequest(
          contextId,
          Api.StackItem.LocalCall(program.id("entered"))
        )
      )
      printed()
      runInLive(contextId, program.id("say 'inside'"))
      printed() shouldEqual Seq("inside:live")

      // the run of `main` below the entered function is interrupted
      System.getProperties.put(holdProperty, "")
      runInLive(
        contextId,
        program.id("hold 'after'"),
        program.id("say 'inside'")
      )
      awaitPrinted("after:live")
      interrupt(contextId)
      theProjectDecides(contextId)
    }
  }

  /** Asks for a node to run once while the program is kept by another one. */
  private def whileAnotherNodeRuns(
    body: (Program, UUID) => Unit
  ): Unit = {
    val program = new Program(
      Seq(
        "busy = hold 'busy'",
        "node = say 'node'",
        "other = say 'other'",
        "other"
      )
    )
    val contextId = start(program, parallelism = 1)
    System.getProperties.put(holdProperty, "")
    request(
      Api.RecomputeContextRequest(
        contextId,
        Some(
          Api.InvalidatedExpressions
            .Expressions(Vector(program.id("hold 'busy'")), "test")
        ),
        None,
        Seq()
      )
    )
    awaitPrinted("busy:design")
    runInLive(contextId, program.id("say 'node'"))
    Thread.sleep(500)
    body(program, contextId)
  }

  private def edit(edit: model.TextEdit): Unit =
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(edit),
          execute = true,
          idMap   = None
        )
      )
    )

  private def release(): Unit = {
    val _ = System.getProperties.remove(holdProperty)
  }

  it should "forget a node that waits to run once when the program is interrupted" in
  whileAnotherNodeRuns { (_, contextId) =>
    request(Api.InterruptContextRequest(contextId))
    // released before that, the node would write before the interrupt
    received.exists(
      _.payload == Api.InterruptContextResponse(contextId)
    ) shouldBe true
    release()
    printed() should not contain "node:live"
    theProjectDecides(contextId)
  }

  // the user still waits for it to write
  it should "run a node once although an edit aborts the run it waits for" in
  whileAnotherNodeRuns { (program, contextId) =>
    edit(program.edit("'other'", "'OTHER'"))
    Thread.sleep(500)
    release()
    val lines = printed()
    // the program that held it up, which is of before the request, comes to the
    // node as well: it must neither write nor be the last
    lines
      .filter(_.startsWith("node:"))
      .dropWhile(_ == "node:design") shouldEqual
    Seq("node:live")
    lines should contain("OTHER:design")
    theProjectDecides(contextId)
  }

  /** Runs `body` while the first thread that logs a message which `holdsAt`
    * accepts is held there, and then lets it go on.
    */
  private def whileHeld(logger: String)(holdsAt: String => Boolean)(
    body: (() => Unit) => Unit
  ): Unit = {
    val held     = new CountDownLatch(1)
    val released = new CountDownLatch(1)
    val log = LoggerFactory.getLogger(logger) match {
      case log: ch.qos.logback.classic.Logger => log
      case other                              => fail(s"Expected a logback logger, got ${other.getClass}")
    }
    val previousLevel = log.getLevel
    val observing = ObservedMessage.observe(
      log,
      { message: ObservedMessage =>
        if (held.getCount > 0 && holdsAt(message.getFormattedMessage)) {
          held.countDown()
          released.await(60, TimeUnit.SECONDS)
          ()
        }
      }
    )
    log.setLevel(ch.qos.logback.classic.Level.TRACE)
    try body(() => held.await(60, TimeUnit.SECONDS) shouldBe true: Unit)
    finally {
      released.countDown()
      log.setLevel(previousLevel)
      observing.close()
    }
  }

  // A hook is there until it has run, for the runs of all contexts. The run of
  // the other context takes both hooks, its own and that of the node, and is
  // held after the first. The run of the node does all of them meanwhile.
  it should "run a node once although the run of another context has taken its hook" in {
    val program   = new Program(Seq("node = say 'node'", "node"))
    val node      = program.id("say 'node'")
    val contextId = start(program, parallelism = 2)
    val other     = UUID.randomUUID()
    request(Api.CreateContextRequest(other))
    received.exists(
      _.payload == Api.CreateContextResponse(other)
    ) shouldBe true
    push(other)
    printed() shouldEqual Seq("node:design")

    val inFirstHook = new CountDownLatch(1)
    val goOn        = new CountDownLatch(1)
    context.onResponse = {
      case Api.Response(_, Api.ExpressionUpdates(`other`, _))
          if inFirstHook.getCount > 0 =>
        inFirstHook.countDown()
        goOn.await(60, TimeUnit.SECONDS): Unit
      case _ =>
    }
    try {
      // no run starts while this compiles, so both hooks are there by then
      whileHeld("org.enso.interpreter.instrument.CacheInvalidation")(
        _.contains("clear set preferences")
      ) { awaitHeld =>
        request(
          Api.RecomputeContextRequest(
            other,
            Some(Api.InvalidatedExpressions.Expressions(Vector(node), "test")),
            None,
            Seq()
          )
        )
        awaitHeld()
        runInLive(contextId, node)
        received.exists(
          _.payload == Api.RecomputeContextResponse(contextId)
        ) shouldBe true
      }
      inFirstHook.await(60, TimeUnit.SECONDS) shouldBe true
      awaitPrinted("node:live")
    } finally goOn.countDown()
    printed() shouldEqual Seq("node:live", "node:design")
    theProjectDecides(contextId)
  }

  it should "run a node once although an edit aborts the run while it is in the node" in {
    val program = new Program(
      Seq("node = hold 'node'", "other = say 'other'", "other")
    )
    val contextId = start(program, parallelism = 1)
    System.getProperties.put(holdProperty, "")
    runInLive(contextId, program.id("hold 'node'"))
    awaitPrinted("node:live")
    edit(program.edit("'other'", "'OTHER'"))
    Thread.sleep(500)
    release()
    val lines = printed()
    lines.filter(_.startsWith("node:")) shouldEqual Seq("node:live")
    lines should contain("OTHER:design")
    theProjectDecides(contextId)
  }

  // an expression in a node that runs on
  for (
    (ending, inner) <- Seq(
      "a value" -> "say 'inner'",
      "a panic" -> "crash 'inner'"
    )
  )
    it should s"put the environment back in a node after an expression in it that ends in $ending" in {
      val node =
        s"(Panic.catch Any ($inner) _->0) . to_text + (say 'beside')"
      val program   = new Program(Seq(s"node = $node", "node"))
      val contextId = start(program, parallelism = 1)
      runInLive(contextId, program.id(inner))
      printed() shouldEqual Seq("inner:live", "beside:design")
      // and the whole node, with the expression in it
      runInLive(contextId, program.id(node), program.id(inner))
      printed() shouldEqual Seq("inner:live", "beside:live")
      theProjectDecides(contextId)
    }

  // the builtin puts back the environment that applied, also if none was set
  it should "follow the project after a program that enables a context" in {
    val program = new Program(
      Seq("loud = Output.with_enabled (after 'loud')", "last 'node'")
    )
    val contextId = start(program, parallelism = 1)
    for (
      environment <-
        Seq(Api.ExecutionEnvironment.Live(), Api.ExecutionEnvironment.Design())
    ) {
      request(Api.SetExecutionEnvironmentRequest(contextId, environment))
      printed() shouldEqual Seq(s"node:${environment.name}")
    }
  }

  it should "put the environment back after a host of a sampled call that is interrupted" in {
    val lambda    = "item-> hold item.to_text"
    val node      = s"[1, 2, 3].map $lambda"
    val program   = new Program(Seq(s"node = $node", "node"))
    val contextId = start(program, parallelism = 1)
    request(
      Api.SetCallSamplesRequest(
        contextId,
        1,
        Vector(Api.CallSampleSelection(program.id(lambda), 2))
      )
    )
    printed()
    System.getProperties.put(holdProperty, "")
    runInLive(contextId, program.id(node))
    awaitPrinted("1:live")
    interrupt(contextId)
    theProjectDecides(contextId)
  }
}
