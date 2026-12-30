package org.enso.interpreter.test.instrument

import org.enso.interpreter.runtime.`type`.ConstantsGen
import org.enso.interpreter.test.Metadata
import org.enso.common.LanguageInfo
import org.enso.common.RuntimeOptions
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.{Api, ApiRequest}
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.concurrent.Eventually.{eventually, timeout}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{ByteArrayOutputStream, PipedInputStream, PipedOutputStream}
import java.util.UUID
import scala.concurrent.duration._

/** Identified calls in tail position of the function the IDE shows: the
  * program must run them once, and the IDE must still get their values
  * (Note [An Identified Tail Call Runs In Place] in `IdExecutionInstrument`).
  */
class RuntimeTailCallTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  // === Test Utilities =======================================================

  private val moduleName = "Enso_Test.Test.Main"

  var context: TestContext = _

  /** @param parallelism how many runs may go on at once */
  class TestContext(packageName: String, parallelism: Int = 1)
      extends InstrumentTestContext(packageName) {
    val out: ByteArrayOutputStream = new ByteArrayOutputStream()
    // what is written here is the program's standard input
    val in: PipedOutputStream = new PipedOutputStream()
    val context: Context =
      Context
        .newBuilder(LanguageInfo.ID)
        .allowExperimentalOptions(true)
        .allowAllAccess(true)
        .option(RuntimeOptions.PROJECT_ROOT, pkg.root.getAbsolutePath)
        .option(RuntimeOptions.LOG_LEVEL, "WARNING")
        .option(RuntimeOptions.CHECK_CWD, "false")
        .option(RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION, "true")
        .option(RuntimeOptions.ENABLE_PROJECT_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_PROGRESS_REPORT, "false")
        .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
        // the tests check the reported execution times
        .option(RuntimeOptions.ENABLE_EXECUTION_TIMER, "true")
        .option(
          RuntimeOptions.DISABLE_IR_CACHES,
          InstrumentTestContext.DISABLE_IR_CACHE
        )
        .option(RuntimeOptions.JOB_PARALLELISM, parallelism.toString)
        .option(RuntimeOptions.GUEST_PARALLELISM, parallelism.toString)
        .option(RuntimeServerInfo.ENABLE_OPTION, "true")
        .option(RuntimeOptions.INTERACTIVE_MODE, "true")
        .option(RuntimeOptions.EDITION_OVERRIDE, "0.0.0-dev")
        .out(out)
        .in(new PipedInputStream(in))
        .logHandler(System.err)
        .serverTransport(runtimeServerEmulator.makeServerTransport)
        .build()

    def consumeOut: List[String] = {
      val result = out.toString
      out.reset()
      result.linesIterator.toList
    }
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

  /** What one run printed and reported. */
  private class Run(
    val contextId: UUID,
    val out: List[String],
    val responses: List[Api.Response],
    val ids: Map[String, UUID]
  ) {

    /** The updates of an expression that carry a value, in order. */
    def updatesOf(snippet: String): List[Api.ExpressionUpdate] =
      for {
        Api.Response(_, Api.ExpressionUpdates(_, updates)) <- responses
        update                                             <- updates.toList
        if update.expressionId == ids(snippet)
        if !update.payload.isInstanceOf[Api.ExpressionUpdate.Payload.Pending]
      } yield update

    /** The only update of an expression. */
    def updateOf(snippet: String): Api.ExpressionUpdate = {
      val updates = updatesOf(snippet)
      withClue(s"updates of `$snippet` in $responses: ") {
        updates should have length 1
      }
      updates.head
    }

    def typeOf(snippet: String): Option[Vector[String]] =
      updateOf(snippet).expressionType.map(_.visibleType)

    def millisOf(snippet: String): Long =
      updateOf(snippet).profilingInfo.collectFirst {
        case Api.ProfilingInfo.ExecutionTime(nanos) => nanos / 1000000
      }.get
  }

  /** Runs `main` of a program, with an id on each of the given snippets.
    *
    * @param program the code; line ends are made `\n`
    * @param snippets the texts to give an id, each at its last occurrence
    * @param entered the call in `main` to enter after that, as the IDE does to
    *                show a component's body: the result is that of this run
    */
  private def run(
    program: String,
    snippets: Seq[String],
    entered: Option[String] = None
  ): Run = {
    val contextId = UUID.randomUUID()
    val requestId = UUID.randomUUID()
    val code      = program.replace("\r\n", "\n")
    val metadata  = new Metadata
    val ids = (snippets ++ entered).map { snippet =>
      val start = code.lastIndexOf(snippet)
      withClue(s"`$snippet` in the program: ") { start should be >= 0 }
      snippet -> metadata.addItem(start, snippet.length)
    }.toMap
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )
    val main = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, moduleName, "main"),
      None,
      Vector()
    )
    val ofMain = push(contextId, main)
    val responses = entered.fold(ofMain) { call =>
      context.consumeOut
      push(contextId, Api.StackItem.LocalCall(ids(call)))
    }
    new Run(contextId, context.consumeOut, responses, ids)
  }

  /** Pushes a stack item and returns the responses of the run it starts. */
  private def push(
    contextId: UUID,
    item: Api.StackItem
  ): List[Api.Response] =
    responsesTo(Api.PushContextRequest(contextId, item))

  /** Runs the program of a run again, with the values that run cached. */
  private def runAgain(run: Run): Run = {
    val responses = responsesTo(
      Api.RecomputeContextRequest(run.contextId, None, None, Seq())
    )
    new Run(run.contextId, context.consumeOut, responses, run.ids)
  }

  /** Sends a request and returns the responses of the run it starts. */
  private def responsesTo(request: ApiRequest): List[Api.Response] = {
    context.send(Api.Request(UUID.randomUUID(), request))
    untilRunEnds()
  }

  /** The responses up to the end of a run. */
  private def untilRunEnds(): List[Api.Response] =
    Iterator
      .continually(context.receiveWithTimeout(60))
      .map(_.getOrElse(fail("the run did not end")))
      .takeWhile {
        case Api.Response(_, Api.ExecutionComplete(_))  => false
        case Api.Response(_, Api.ExecutionFailed(_, _)) => false
        case _                                          => true
      }
      .toList

  private def times(n: Int, line: String): List[String] = List.fill(n)(line)

  // === Tests ================================================================

  // the program of #986
  it should "run a call in tail position of main once" in {
    val result = run(
      """from Standard.Base import all
        |
        |f x =
        |    IO.println "called"
        |    x + 1
        |
        |main =
        |    [1, 2].map f
        |""".stripMargin,
      Seq("[1, 2].map f")
    )
    result.out shouldEqual times(2, "called")
    result.typeOf("[1, 2].map f") shouldEqual Some(
      Vector(ConstantsGen.VECTOR)
    )
  }

  it should "run a @Tail_Call in tail position of main once" in {
    val call = "@Tail_Call work 20"
    val result = run(
      s"""from Standard.Base import all
         |
         |work x =
         |    IO.println "called"
         |    Runtime.sleep 200
         |    x + 1
         |
         |main =
         |    $call
         |""".stripMargin,
      Seq(call)
    )
    result.out shouldEqual times(1, "called")
    result.typeOf(call) shouldEqual Some(Vector(ConstantsGen.INTEGER))
    result.updateOf(call).payload shouldEqual
    Api.ExpressionUpdate.Payload.Value()
    result.millisOf(call) should be >= 190L
  }

  it should "run a tail call once when the expressions around it have ids too" in {
    val call = "@Tail_Call work 20"
    val cond = s"if 1 == 1 then $call else 0"
    val result = run(
      s"""from Standard.Base import all
         |
         |work x =
         |    IO.println "called"
         |    x + 1
         |
         |main =
         |    $cond
         |""".stripMargin,
      Seq(cond, call)
    )
    result.out shouldEqual times(1, "called")
    result.typeOf(call) shouldEqual Some(Vector(ConstantsGen.INTEGER))
    result.typeOf(cond) shouldEqual Some(Vector(ConstantsGen.INTEGER))
  }

  it should "run every iteration of a tail-recursive entered function once" in {
    val call = "@Tail_Call go n-1 acc+n"
    val result = run(
      s"""from Standard.Base import all
         |
         |go n acc =
         |    IO.println "called"
         |    if n <= 0 then acc else
         |        $call
         |
         |main =
         |    result = go 8 0
         |    result
         |""".stripMargin,
      Seq(call),
      entered = Some("go 8 0")
    )
    result.out shouldEqual times(9, "called")
    result.typeOf(call) shouldEqual Some(Vector(ConstantsGen.INTEGER))
  }

  it should "report the time of a tail-recursive call whole" in {
    val call = "@Tail_Call go n-1"
    val result = run(
      s"""from Standard.Base import all
         |
         |go n =
         |    Runtime.sleep 50
         |    if n <= 0 then "end" else
         |        $call
         |
         |main =
         |    result = go 5
         |    result
         |""".stripMargin,
      Seq(call),
      entered = Some("go 5")
    )
    result.typeOf(call) shouldEqual Some(Vector(ConstantsGen.TEXT))
    // 5 of the 6 iterations run in the call
    result.millisOf(call) should be >= 240L
    result.millisOf(call) should be < 60000L
  }

  it should "run deep tail recursion of the entered function in constant stack" in {
    val call = "@Tail_Call go n-1 acc+1"
    val cond = s"if n <= 0 then acc else $call"
    val result = run(
      s"""from Standard.Base import all
         |
         |go n acc = $cond
         |
         |main =
         |    result = go 50000 0
         |    result
         |""".stripMargin,
      Seq(cond, call),
      entered = Some("go 50000 0")
    )
    result.typeOf(call) shouldEqual Some(Vector(ConstantsGen.INTEGER))
    result.typeOf(cond) shouldEqual Some(Vector(ConstantsGen.INTEGER))
  }

  it should "run deep tail recursion of a function defined in main in constant stack" in {
    val call   = "@Tail_Call go n-1 acc+1"
    val cond   = s"if n <= 0 then acc else $call"
    val launch = "@Tail_Call go 50000 0"
    val result = run(
      s"""from Standard.Base import all
         |
         |main =
         |    go n acc =
         |        $cond
         |    $launch
         |""".stripMargin,
      Seq(cond, call, launch)
    )
    result.typeOf(launch) shouldEqual Some(Vector(ConstantsGen.INTEGER))
  }

  it should "run mutual tail recursion of functions defined in main once" in {
    val toPong = "@Tail_Call pong ping n-1"
    val toPing = "@Tail_Call other n-1"
    val launch = "@Tail_Call ping 7"
    val result = run(
      s"""from Standard.Base import all
         |
         |main =
         |    pong other n =
         |        IO.println "called"
         |        if n <= 0 then "end" else $toPing
         |    ping n =
         |        IO.println "called"
         |        if n <= 0 then "end" else $toPong
         |    $launch
         |""".stripMargin,
      Seq(toPing, toPong, launch)
    )
    result.out shouldEqual times(8, "called")
    result.typeOf(launch) shouldEqual Some(Vector(ConstantsGen.TEXT))
  }

  it should "run a tail call that panics once and report the panic" in {
    val call = "@Tail_Call work 20"
    val result = run(
      s"""from Standard.Base import all
         |
         |work x =
         |    IO.println "called"
         |    Panic.throw "boom "+x.to_text
         |
         |main =
         |    $call
         |""".stripMargin,
      Seq(call)
    )
    result.out shouldEqual times(1, "called")
    result.updateOf(call).payload shouldBe a[
      Api.ExpressionUpdate.Payload.Panic
    ]
  }

  it should "report the warnings of the function a tail call calls" in {
    val call = "@Tail_Call f 20"
    val result = run(
      s"""from Standard.Base import all
         |
         |main =
         |    f = Warning.attach "warn" (x-> x + 1)
         |    $call
         |""".stripMargin,
      Seq(call)
    )
    result.updateOf(call).payload match {
      case Api.ExpressionUpdate.Payload.Value(Some(warnings), _) =>
        warnings.count shouldEqual 1
      case other => fail(s"expected a value with a warning, got $other")
    }
  }

  it should "report the panic of a tail-called function with a warning, not cached" in {
    val call = "@Tail_Call f 1"
    // the panic leaves `g` as an exception; with an id, as a panic sentinel
    for (panicId <- Seq(Seq(), Seq("Panic.throw 'boom'"))) {
      val first = run(
        s"""from Standard.Base import all
           |
           |main =
           |    g x =
           |        IO.println "called"
           |        if x == 1 then Panic.throw 'boom' else 0
           |    f = Warning.attach "warn" g
           |    $call
           |""".stripMargin,
        call +: panicId
      )
      first.out shouldEqual times(1, "called")
      first.updateOf(call).payload shouldBe a[
        Api.ExpressionUpdate.Payload.Panic
      ]
      val second = runAgain(first)
      second.out shouldEqual times(1, "called")
      second.updateOf(call).payload shouldBe a[
        Api.ExpressionUpdate.Payload.Panic
      ]
    }
  }

  it should "catch the panic of a tail call in a case on a value with a warning" in {
    val call   = "@Tail_Call fail x"
    val caught = "Panic.catch Any (g 1) (_-> 'caught')"
    val result = run(
      s"""from Standard.Base import all
         |
         |fail x = Panic.throw "boom "+x.to_text
         |
         |main =
         |    g x = case Warning.attach "warn" x of
         |        1 -> $call
         |        _ -> 0
         |    result = $caught
         |    IO.println result
         |""".stripMargin,
      Seq(call, caught)
    )
    result.out shouldEqual times(1, "caught")
    result.updateOf(call).payload shouldBe a[
      Api.ExpressionUpdate.Payload.Panic
    ]
    result.typeOf(caught) shouldEqual Some(Vector(ConstantsGen.TEXT))
  }

  // the two runs share the code, so the binding of each sees the events of both
  it should "run a tail call once per run when two contexts run main at once" in {
    context.close()
    context = new TestContext("Test", parallelism = 2)
    context.init()
    val Some(Api.Response(_, Api.InitializedNotification())) = context.receive

    val call     = "@Tail_Call work 20"
    val metadata = new Metadata
    val code =
      s"""from Standard.Base import all
         |
         |work x =
         |    IO.println "called"
         |    x + 1
         |
         |main =
         |    IO.println "started"
         |    IO.readln
         |    $call
         |""".stripMargin.replace("\r\n", "\n")
    val callId   = metadata.addItem(code.lastIndexOf(call), call.length)
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)
    val contexts = Seq(UUID.randomUUID(), UUID.randomUUID())
    for (contextId <- contexts) {
      context.send(
        Api.Request(UUID.randomUUID(), Api.CreateContextRequest(contextId))
      )
    }
    context.send(
      Api.Request(UUID.randomUUID(), Api.OpenFileRequest(mainFile, contents))
    )
    val main = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, moduleName, "main"),
      None,
      Vector()
    )
    for (contextId <- contexts) {
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.PushContextRequest(contextId, main)
        )
      )
    }
    // both runs are in `main` before either makes the call
    eventually(timeout(60.seconds)) {
      context.out.toString.linesIterator.toList shouldEqual times(2, "started")
    }

    val responses = contexts.flatMap { _ =>
      // lets one run go on, and waits for its end
      context.in.write("\n".getBytes)
      context.in.flush()
      untilRunEnds()
    }
    context.consumeOut shouldEqual times(2, "started") ++ times(2, "called")
    for (contextId <- contexts) {
      val types = for {
        Api.Response(_, Api.ExpressionUpdates(`contextId`, updates)) <-
          responses
        update <- updates
        if update.expressionId == callId
        expressionType <- update.expressionType
      } yield expressionType.visibleType
      types should contain(Vector(ConstantsGen.INTEGER))
    }
  }

  it should "give a tail call that needs it the caller's frame" in {
    val call = "@Tail_Call Debug.eval \"item * 2\""
    val result = run(
      s"""from Standard.Base import all
         |import Standard.Base.Runtime.Debug
         |
         |main =
         |    item = 21
         |    $call
         |""".stripMargin,
      Seq(call)
    )
    result.typeOf(call) shouldEqual Some(Vector(ConstantsGen.INTEGER))
  }
}
