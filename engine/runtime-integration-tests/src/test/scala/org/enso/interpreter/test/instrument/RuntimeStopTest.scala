package org.enso.interpreter.test.instrument

import org.apache.commons.io.output.TeeOutputStream
import org.enso.common.{LanguageInfo, RuntimeOptions}
import org.enso.compiler.core.EnsoParser
import org.enso.interpreter.test.Metadata
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.{Api, ApiRequest}
import org.enso.text.editing.model
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.UUID
import scala.collection.mutable
import scala.collection.mutable.ListBuffer

/** The user's Stop (`InterruptContextRequest`): what ends, what the client is
  * told, and what runs afterwards (the Notes in `StoppedExpressions` and
  * `InterruptContextCmd`).
  */
class RuntimeStopTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  private val moduleName = "Enso_Test.Test.Main"

  /** The call of `work` of this name goes on until it is interrupted. */
  private val holdProperty = "stop-hold"

  private var context: TestContext = _
  private var directory: Path      = _

  class TestContext(parallelism: Int, reportsProgress: Boolean)
      extends InstrumentTestContext("Test") {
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
        // as the language server has it
        .option(
          RuntimeOptions.ENABLE_PROGRESS_REPORT,
          reportsProgress.toString
        )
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
        .serverTransport(runtimeServerEmulator.makeServerTransport)
        .build()
  }

  override protected def beforeEach(): Unit =
    directory = Files.createTempDirectory("stop-test")

  override protected def afterEach(): Unit = {
    System.getProperties.remove(holdProperty)
    if (context != null) {
      context.close()
      context = null
    }
    Files.list(directory).forEach(file => Files.delete(file))
    Files.delete(directory)
  }

  /** A program: the bindings of `main`, each a name and what is bound. The last
    * line of `main` is the name of the last one.
    *
    * @param parts what has a name in the test, and is part of something else
    */
  private class Program(
    bindings: Seq[(String, String)],
    definitions: String  = "",
    imports: Seq[String] = Seq(),
    parts: Seq[String]   = Seq()
  ) {
    private val code: String =
      (Seq(
        "from Standard.Base import all",
        "from Standard.Base.Runtime.Context import Output",
        "polyglot java import java.lang.System as Java_System",
        "polyglot java import java.lang.Thread"
      ) ++ imports ++ Seq("", "main =") ++
        bindings.map { case (name, value) =>
          if (isBare(name)) s"    $value" else s"    $name = $value"
        } ++ Seq(
          s"    ${bindings.last._1}",
          "",
          "work name value =",
          "    IO.println name+(if Output.is_enabled then ':live' else ':design')",
          "    hold name",
          "    value",
          "",
          "hold name =",
          s"    if Java_System.getProperties.get '$holdProperty' == name then",
          "        Thread.sleep 10",
          "        @Tail_Call hold name",
          "",
          definitions
        )).mkString("\n")
    private val metadata = new Metadata
    private val spans    = mutable.Map[(Int, Int), UUID]()
    // one for each place, as in the IDE
    private def identify(start: Int, length: Int): UUID =
      spans.getOrElseUpdate((start, length), metadata.addItem(start, length))
    val ids: Map[String, UUID] = bindings.map { case (name, value) =>
      val at =
        if (isBare(name)) code.indexOf(s"\n    $value\n") + 5
        else code.indexOf(s"    $name = $value\n") + name.length + 7
      name -> identify(at, value.length)
    }.toMap

    /** Whether it is a line of its own, and not a binding. */
    private def isBare(name: String): Boolean = name.startsWith("bare")
    val inner: Map[String, UUID] = definitions.linesIterator
      .filter(_.matches("    [a-z_]+ = .*"))
      .map { line =>
        val name = line.trim.takeWhile(_ != ' ')
        val at   = code.indexOf(line) + name.length + 7
        name -> identify(at, line.length - name.length - 7)
      }
      .toMap ++ parts.map(text =>
      text -> identify(code.indexOf(text), text.length)
    )

    // The IDE gives an id to every part of the code: also to assignments,
    // parameters, default arguments and what is in an expression
    EnsoParser
      .compile(code)
      .preorder()
      .flatMap(ir => Option(ir.identifiedLocation))
      .map(location => (location.start, location.length))
      .filter { case (start, length) =>
        start >= 0 && length > 0 && start + length <= code.length
      }
      .foreach { case (start, length) => identify(start, length) }

    val contents: String          = metadata.appendToCode(code)
    val names: Map[UUID, String]  = (ids ++ inner).map(_.swap)
    def apply(name: String): UUID = ids.getOrElse(name, inner(name))
    def positionOf(text: String): model.Position = {
      val before = code.substring(0, code.indexOf(text))
      model.Position(
        before.count(_ == '\n'),
        before.length - before.lastIndexOf('\n') - 1
      )
    }
  }

  private var program: Program = _

  private def request(payload: ApiRequest): Unit =
    context.send(Api.Request(UUID.randomUUID(), payload))

  /** What a message says, short. */
  private def describe(contextId: UUID)(message: Api.Response): Seq[String] =
    message.payload match {
      case Api.ExecutionStarted(`contextId`, false)  => Seq("started")
      case Api.ExecutionStarted(`contextId`, true)   => Seq("started, writes")
      case Api.ExecutionEnded(`contextId`, false)    => Seq("ended")
      case Api.ExecutionEnded(`contextId`, true)     => Seq("ended, stopped")
      case Api.ExecutionComplete(`contextId`)        => Seq("complete")
      case Api.ExecutionFailed(`contextId`, failure) => Seq(s"failed $failure")
      case Api.ExpressionUpdates(`contextId`, updates) =>
        updates.toSeq.flatMap { update =>
          program.names.get(update.expressionId).map { name =>
            name + (update.payload match {
              case Api.ExpressionUpdate.Payload.Pending(_, _) => " pending"
              case Api.ExpressionUpdate.Payload
                    .Stopped(wasRunning, written, canWrite) =>
                s" stopped ${if (wasRunning) "running" else "waiting"} " +
                s"written=${written.fold("unknown")(_.toString)}" +
                (if (canWrite) " writes" else "")
              case Api.ExpressionUpdate.Payload.Panic(text, _) =>
                s" failed $text"
              case _: Api.ExpressionUpdate.Payload.DataflowError =>
                " failed"
              case _ => " valued"
            })
          }
        }.sorted
      case Api.VisualizationUpdate(context, data) =>
        Seq(
          s"shown ${program.names(context.expressionId)} " +
          new String(data, StandardCharsets.UTF_8)
        )
      case Api.VisualizationEvaluationFailed(context, text, _) =>
        Seq(s"not shown ${program.names(context.expressionId)} $text")
      case Api.CallSamplesUpdate(`contextId`, _, samples) =>
        samples.map(sample =>
          s"sample ${sample.status.getClass.getSimpleName} " +
          s"${sample.totalCalls} " +
          sample.values
            .map(v => program.names(v.expressionId))
            .sorted
            .mkString(",") + " | " + sample.unavailable
            .map(u =>
              program.names(u.expressionId) + "=" +
              u.reason.getClass.getSimpleName
            )
            .sorted
            .mkString(",")
        )
      case _ => Seq()
    }

  /** What comes until `done`, and then until nothing comes for a while. */
  private def receive(
    contextId: UUID
  )(done: Seq[String] => Boolean): Seq[String] = {
    val received = ListBuffer[String]()
    while (!done(received.toSeq)) {
      context.receiveWithTimeout(60) match {
        case Some(message) => received ++= describe(contextId)(message)
        case None          => fail(s"Not received; got: $received")
      }
    }
    var next = context.receiveWithTimeout(1)
    while (next.isDefined) {
      received ++= next.toSeq.flatMap(describe(contextId))
      next = context.receiveWithTimeout(1)
    }
    received.toSeq
  }

  private def runEnds(events: Seq[String]): Boolean =
    events.exists(_.startsWith("ended"))

  private def awaitOutput(line: String): Unit = {
    val deadline = System.nanoTime() + 60000000000L
    while (!output.contains(line)) {
      if (System.nanoTime() > deadline) fail(s"No $line in $output")
      Thread.sleep(5)
    }
  }

  private def output: Seq[String] =
    context.out.toString(StandardCharsets.UTF_8).linesIterator.toSeq

  private def start(
    p: Program,
    parallelism: Int         = 1,
    reportsProgress: Boolean = true
  ): UUID = {
    context = new TestContext(parallelism, reportsProgress)
    context.keepRunEvents()
    context.init()
    program = p
    val mainFile = context.writeMain(program.contents)
    request(Api.OpenFileRequest(mainFile, program.contents))
    push()
  }

  private def push(): UUID = {
    val contextId = UUID.randomUUID()
    request(Api.CreateContextRequest(contextId))
    while (
      !context
        .receiveWithTimeout(60)
        .map(_.payload)
        .contains(Api.CreateContextResponse(contextId))
    ) {}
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
    contextId
  }

  private def hold(name: String): Unit =
    System.getProperties.put(holdProperty, name): Unit

  private def letGo(): Unit = System.getProperties.remove(holdProperty): Unit

  private def writeAll(contextId: UUID): Unit =
    request(
      Api.RecomputeContextRequest(
        contextId,
        Some(Api.InvalidatedExpressions.All()),
        Some(Api.ExecutionEnvironment.Live()),
        Seq()
      )
    )

  private def refresh(contextId: UUID): Unit =
    request(
      Api.RecomputeContextRequest(
        contextId,
        Some(Api.InvalidatedExpressions.All()),
        None,
        Seq()
      )
    )

  private def runOnce(contextId: UUID, name: String): Unit =
    request(
      Api.RecomputeContextRequest(
        contextId,
        None,
        None,
        Seq(
          Api.ExpressionConfig(
            program(name),
            Some(Api.ExecutionEnvironment.Live())
          )
        )
      )
    )

  private def stop(contextId: UUID): Unit =
    request(Api.InterruptContextRequest(contextId))

  private def edit(text: String, replacement: String): Unit = {
    val from = program.positionOf(text)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(
            model.TextEdit(
              model.Range(
                from,
                model.Position(from.line, from.character + text.length)
              ),
              replacement
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
  }

  private def attach(
    contextId: UUID,
    name: String,
    expression: Api.VisualizationExpression
  ): UUID = {
    val id = UUID.randomUUID()
    request(
      Api.AttachVisualization(
        id,
        program(name),
        Api.VisualizationConfiguration(contextId, expression, moduleName)
      )
    )
    id
  }

  private def show(contextId: UUID, name: String): UUID =
    attach(
      contextId,
      name,
      Api.VisualizationExpression.Text(moduleName, "x -> x.to_text", Vector())
    )

  private def evaluate(contextId: UUID, name: String, code: String): UUID =
    attach(contextId, name, Api.VisualizationExpression.InFrame(code))

  private def simple = new Program(
    Seq(
      "first"  -> "work 'first' 1",
      "second" -> "work 'second' first+1",
      "third"  -> "work 'third' second+1",
      "last"   -> "work 'last' 9"
    )
  )

  // each node of it has asked whether it may write
  private val stoppedInSecond = Seq(
    "last stopped waiting written=false writes",
    "second stopped running written=false writes",
    "third stopped waiting written=false writes"
  )

  for (parallelism <- Seq(1, 8)) {
    it should s"tell what is stopped and when the run has ended, and run nothing until asked ($parallelism jobs at once)" in {
      val contextId = start(simple, parallelism)
      receive(contextId)(runEnds).filterNot(_.endsWith("pending")) shouldEqual
      Seq(
        "started",
        "first valued",
        "second valued",
        "third valued",
        "last valued",
        "complete",
        "ended"
      )

      hold("second")
      context.out.reset()
      refresh(contextId)
      awaitOutput("second:design")
      stop(contextId)
      val stopped = receive(contextId)(runEnds)
      stopped.filterNot(_.endsWith("pending")) shouldEqual
      Seq("started", "first valued") ++ stoppedInSecond ++
      Seq("complete", "ended, stopped")
      letGo()
      output shouldEqual Seq("first:design", "second:design")

      // what the IDE does by itself runs nothing that was stopped
      show(contextId, "first")
      receive(contextId)(_.nonEmpty) shouldEqual Seq("shown first 1")
      show(contextId, "third")
      evaluate(contextId, "first", "(1+10).to_text")
      evaluate(contextId, "last", "(first+10).to_text")
      val asked =
        receive(contextId)(_.exists(_.startsWith("not shown last")))
      asked.filter(_.contains("shown")).distinct.sorted shouldEqual Seq(
        s"not shown last ${Api.ExecutionStoppedMessage}",
        s"not shown third ${Api.ExecutionStoppedMessage}",
        "shown first 11"
      )
      asked.filter(_.contains("valued")) shouldBe empty
      // asking again would bring no more
      asked.filter(_.startsWith("ended")).distinct shouldEqual
      Seq("ended, stopped")
      output shouldEqual Seq("first:design", "second:design")

      // an edit of anything runs all of it
      edit("'last' 9", "'last' 8")
      val edited = receive(contextId)(_.count(_ == "ended") >= 1)
      // a value that the client has can be sent once more
      edited
        .filter(_.endsWith("valued"))
        .filterNot(_ == "first valued") shouldEqual
      Seq("second valued", "third valued", "last valued")
      edited.filter(_.startsWith("shown")) shouldEqual Seq("shown third 3")
      edited.last shouldEqual "ended"
      output.drop(2) shouldEqual Seq(
        "second:design",
        "third:design",
        "last:design"
      )
    }
  }

  it should "answer a Stop at once when nothing runs, and change nothing" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    stop(contextId)
    receive(contextId)(runEnds) shouldEqual Seq("ended, stopped")
    evaluate(contextId, "last", "(third+7).to_text")
    val evaluated = receive(contextId)(runEnds)
    evaluated.filter(_.startsWith("shown")) shouldEqual Seq("shown last 10")
    evaluated.filter(_.contains("stopped")) shouldBe empty
  }

  it should "tell of the nodes that were never run" in {
    hold("second")
    val contextId = start(simple)
    awaitOutput("second:design")
    stop(contextId)
    receive(contextId)(runEnds)
      .filter(_.contains("stopped")) shouldEqual
    Seq(
      "last stopped waiting written=false",
      "second stopped running written=false writes",
      "third stopped waiting written=false",
      "ended, stopped"
    )
  }

  // the observer of its progress listened on, and heard that of every later node
  it should "not take the progress of later nodes for that of a stopped one" in {
    val contextId = start(
      new Program(
        Seq("first" -> "nap 'first' 3000", "last" -> "nap 'last' 300"),
        definitions = Seq(
          "nap name ms =",
          "    IO.println name",
          "    sleep ms",
          "    name",
          ""
        ).mkString("\n"),
        imports = Seq("from Standard.Base.Runtime import sleep")
      )
    )
    awaitOutput("first")
    Thread.sleep(300)
    stop(contextId)
    receive(contextId)(runEnds)
    refresh(contextId)
    val events = receive(contextId)(runEnds)
    for (name <- Seq("first", "last"))
      events.filter(_.startsWith(name)).last shouldEqual s"$name valued"
  }

  it should "say of each run whether it may write" in {
    val contextId                   = start(simple)
    def starts(events: Seq[String]) = events.filter(_.startsWith("started"))
    starts(receive(contextId)(runEnds)) shouldEqual Seq("started")
    writeAll(contextId)
    starts(receive(contextId)(runEnds)) shouldEqual Seq("started, writes")
    runOnce(contextId, "second")
    starts(receive(contextId)(runEnds)).last shouldEqual "started, writes"
    refresh(contextId)
    starts(receive(contextId)(runEnds)) shouldEqual Seq("started")
  }

  it should "not write after a Stop that comes while two runs wait" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    hold("second")
    context.out.reset()
    writeAll(contextId)
    awaitOutput("second:live")
    writeAll(contextId)
    runOnce(contextId, "last")
    Thread.sleep(300)
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    // a run that waited ends at the first stopped node, and says so too
    stopped.filter(_.startsWith("ended")).distinct shouldEqual
    Seq("ended, stopped")
    stopped
      .filter(_.startsWith("second stopped"))
      .distinct shouldEqual Seq("second stopped running written=unknown writes")
    // the runs that waited end too, for the client that waits for them
    receive(contextId)(_ => true)
    output.filter(_.endsWith(":live")) shouldEqual Seq(
      "first:live",
      "second:live"
    )
    output.count(_.startsWith("second")) shouldEqual 1

    // asked for again, it writes
    context.out.reset()
    writeAll(contextId)
    receive(contextId)(_.count(_.startsWith("ended")) >= 1)
    output shouldEqual Seq(
      "first:live",
      "second:live",
      "third:live",
      "last:live"
    )
  }

  it should "run nothing for an edit whose compilation is under way at the Stop" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    hold("second")
    context.out.reset()
    refresh(contextId)
    awaitOutput("second:design")
    // it waits for the run, and then compiles
    edit("'third' second+1", "'third' second+2")
    Thread.sleep(300)
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    // a run that waited ends at the first stopped node, and says so too
    stopped.filter(_.startsWith("ended")).distinct shouldEqual
    Seq("ended, stopped")
    val after = receive(contextId)(_ => true)
    (stopped ++ after).filter(_.endsWith("third valued")) shouldBe empty
    output shouldEqual Seq("first:design", "second:design")
    (stopped ++ after)
      .filter(_.startsWith("third"))
      .last shouldEqual "third stopped waiting written=false writes"

    refresh(contextId)
    receive(contextId)(runEnds)
    output.drop(2) shouldEqual Seq(
      "first:design",
      "second:design",
      "third:design",
      "last:design"
    )
  }

  it should "stop a run inside an entered function" in {
    val contextId = start(
      new Program(
        Seq("outer" -> "work 'outer' 1", "call" -> "helper outer"),
        definitions =
          "helper x =\n    inner_one = work 'one' x\n    inner_two = work 'two' inner_one\n    inner_three = work 'three' 5\n    inner_two + inner_three\n"
      )
    )
    receive(contextId)(runEnds)
    context.out.reset()
    hold("two")
    request(
      Api.PushContextRequest(
        contextId,
        Api.StackItem.LocalCall(program("call"))
      )
    )
    awaitOutput("two:design")
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    stopped
      .filter(_.startsWith("inner"))
      .filterNot(_.endsWith("pending")) shouldEqual
    Seq(
      "inner_one valued",
      "inner_three stopped waiting written=false",
      "inner_two stopped running written=false writes"
    )

    // leaving the function shows the caller, which has its values
    context.out.reset()
    request(Api.PopContextRequest(contextId))
    receive(contextId)(runEnds).filter(_.contains("stopped")) shouldBe empty
  }

  it should "stop only the context that it is for" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    val other = push()
    receive(other)(runEnds)
    hold("second")
    context.out.reset()
    refresh(other)
    awaitOutput("second:design")
    stop(contextId)
    receive(contextId)(runEnds) shouldEqual Seq("ended, stopped")
    letGo()
    val events = receive(other)(runEnds)
    events.filter(_.contains("stopped")) shouldBe empty
    events.count(_.endsWith("valued")) should be >= 3

    hold("second")
    context.out.reset()
    refresh(other)
    awaitOutput("second:design")
    stop(other)
    receive(other)(runEnds).filter(_.contains("stopped")) shouldEqual
    stoppedInSecond :+ "ended, stopped"
  }

  it should "end only an evaluation that its client gives up" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    context.out.reset()
    hold("evaluation")
    val evaluation =
      evaluate(contextId, "second", "work 'evaluation' '1'")
    awaitOutput("evaluation:design")
    request(
      Api.DetachVisualization(contextId, evaluation, program("second"))
    )
    val events = receive(contextId)(runEnds)
    events.filter(e =>
      e.contains(" stopped ") || e.startsWith("shown") || e.endsWith("stopped")
    ) shouldBe empty
    events.filter(_.startsWith("not shown")) should have size 1
    events.takeRight(2) shouldEqual Seq("complete", "ended")
    letGo()

    // the next one is not held up, and the nodes are as they were
    evaluate(contextId, "second", "(first+2).to_text")
    receive(contextId)(runEnds)
      .filter(_.startsWith("shown")) shouldEqual Seq("shown second 3")
  }

  private def enter(contextId: UUID, name: String, execute: Boolean): Unit =
    request(
      Api.PushContextRequest(
        contextId,
        Api.StackItem.LocalCall(program(name)),
        execute
      )
    )

  /** What comes while nothing ends, for a while. */
  private def receiveForAWhile(contextId: UUID): Seq[String] = {
    val received = ListBuffer[String]()
    var next     = context.receiveWithTimeout(1)
    while (next.isDefined) {
      received ++= next.toSeq.flatMap(describe(contextId))
      next = context.receiveWithTimeout(1)
    }
    received.toSeq
  }

  private def withFunction = new Program(
    Seq(
      "outer"   -> "work 'outer' 1",
      "call"    -> "helper outer",
      "written" -> "work 'written' 2",
      "last"    -> "work 'last' 9"
    ),
    definitions =
      "helper x =\n    inner_one = work 'one' x\n    inner_two = work 'two' inner_one\n    inner_two\n"
  )

  // the job of a run that is given up ends at once, and its program goes on
  for (
    (what, next) <- Seq[(String, UUID => Unit)](
      ("another node is run", id => runOnce(id, "last")),
      ("a function is entered", id => enter(id, "call", execute = false))
    )
  )
    it should s"know of a node that still writes when $what that it is stopped, and when it ends" in {
      val contextId = start(withFunction)
      receive(contextId)(runEnds)
      hold("written")
      context.out.reset()
      runOnce(contextId, "written")
      awaitOutput("written:live")
      next(contextId)
      val before = receiveForAWhile(contextId)
      before.filter(_.startsWith("ended")) shouldBe empty
      stop(contextId)
      val stopped = receive(contextId)(runEnds)
      letGo()
      stopped.filter(_.startsWith("written")).distinct shouldEqual Seq(
        "written stopped running written=unknown writes"
      )
      stopped.filter(_.startsWith("ended")) shouldEqual Seq("ended, stopped")
      stopped.last shouldEqual "ended, stopped"
      output.filter(_.endsWith(":live")) shouldEqual Seq("written:live")
    }

  it should "say that a run ends only when its program does" in {
    val contextId = start(withFunction)
    receive(contextId)(runEnds)
    hold("written")
    context.out.reset()
    runOnce(contextId, "written")
    awaitOutput("written:live")
    runOnce(contextId, "last")
    receiveForAWhile(contextId).filter(_.startsWith("ended")) shouldBe empty
    letGo()
    val events = receive(contextId)(runEnds)
    events.filter(_.startsWith("ended")) shouldEqual Seq("ended")
    events.last shouldEqual "ended"
    output.filter(_.endsWith(":live")) shouldEqual Seq(
      "written:live",
      "last:live"
    )
  }

  it should "know of a node that writes when the shown function changes" in {
    val contextId = start(withFunction)
    receive(contextId)(runEnds)
    hold("written")
    context.out.reset()
    writeAll(contextId)
    awaitOutput("written:live")
    enter(contextId, "call", execute = false)
    receiveForAWhile(contextId)
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    stopped.filter(_.startsWith("written")).distinct shouldEqual Seq(
      "written stopped running written=unknown writes"
    )
    stopped.last shouldEqual "ended, stopped"
  }

  it should "run nothing of the callers after a Stop inside an entered function" in {
    val contextId = start(withFunction)
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    hold("outer")
    context.out.reset()
    refresh(contextId)
    awaitOutput("outer:design")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    show(contextId, "inner_one")
    val asked = receive(contextId)(_.exists(_.startsWith("not shown")))
    output shouldEqual Seq("outer:design")
    // or the client would ask again, for ever
    asked.filter(_.startsWith("ended")).distinct shouldEqual
    Seq("ended, stopped")

    refresh(contextId)
    receive(contextId)(runEnds) should contain("shown inner_one 1")
  }

  it should "show a value of an entered function after a Stop, and run nothing of the caller" in {
    val contextId = start(withFunction)
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    hold("two")
    context.out.reset()
    runOnce(contextId, "inner_two")
    awaitOutput("two:live")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    val before = output
    evaluate(contextId, "inner_one", "(x+10).to_text")
    receive(contextId)(_.exists(_.contains("shown"))) should contain(
      "shown inner_one 11"
    )
    output shouldEqual before
  }

  for (
    (what, ask) <- Seq[(String, UUID => Unit)](
      ("a Write All", writeAll),
      ("a Refresh", refresh)
    )
  )
    it should s"keep the values although $what waited when everything was stopped" in {
      val contextId = start(simple, parallelism = 8)
      receive(contextId)(runEnds)
      val other = push()
      receive(other)(runEnds)
      hold("third")
      context.out.reset()
      writeAll(contextId)
      awaitOutput("third:live")
      receiveForAWhile(contextId)
      // a Write All from after another Stop is another one, and waits for its
      // turn
      stop(other)
      receive(other)(runEnds)
      ask(contextId)
      Thread.sleep(300)
      stop(contextId)
      val stopped = receive(contextId)(runEnds)
      letGo()
      (stopped ++ receiveForAWhile(contextId))
        .filter(e => e.startsWith("first ") || e.startsWith("second "))
        .filter(e => e.endsWith("pending") || e.contains("stopped"))
        .distinct shouldBe empty
      context.out.reset()
      evaluate(contextId, "second", "(first+20).to_text")
      receive(contextId)(_.exists(_.contains("shown"))) should contain(
        "shown second 21"
      )
      output shouldBe empty
    }

  it should "know what was written although another context runs next" in {
    val contextId = start(simple, parallelism = 8)
    receive(contextId)(runEnds)
    val other = push()
    receive(other)(runEnds)
    for (_ <- 1 to 5) {
      hold("second")
      context.out.reset()
      writeAll(contextId)
      awaitOutput("second:live")
      refresh(other)
      Thread.sleep(200)
      stop(contextId)
      receive(contextId)(runEnds) should contain(
        "second stopped running written=unknown writes"
      )
      letGo()
      receive(other)(runEnds)
    }
  }

  /** Two chains, one in the other, each with a node that writes. */
  private def twoChains = new Program(
    Seq(
      "base"      -> "work 'base' 1",
      "other"     -> "work 'other' 5",
      "bare_line" -> "work 'bare' other",
      "mid"       -> "work 'mid' base+1",
      "other_end" -> "work 'other_end' other+1",
      "top"       -> "work 'top' ([1].map _-> mid+1)",
      "last"      -> "work 'last' 9"
    )
  )

  private def live(contextId: UUID): Seq[String] = {
    request(
      Api.SetExecutionEnvironmentRequest(
        contextId,
        Api.ExecutionEnvironment.Live()
      )
    )
    receive(contextId)(runEnds)
  }

  private def once(
    contextId: UUID,
    name: String,
    environment: Api.ExecutionEnvironment
  ): Unit =
    request(
      Api.RecomputeContextRequest(
        contextId,
        None,
        None,
        Seq(Api.ExpressionConfig(program(name), Some(environment)))
      )
    )

  /** Stops everything in `name`, in a project that is live. */
  private def stoppedLive(p: Program, name: String): UUID = {
    val contextId = start(p)
    receive(contextId)(runEnds)
    live(contextId)
    hold(name)
    context.out.reset()
    refresh(contextId)
    awaitOutput(s"$name:live")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    contextId
  }

  /** What the client knows of each node at the end. */
  private def lastOf(events: Seq[String]): Map[String, String] =
    events.collect {
      case event if program.ids.contains(event.takeWhile(_ != ' ')) =>
        val (name, state) = event.span(_ != ' ')
        name -> state.trim
    }.toMap

  it should "write one of two stopped writers in a live project, and leave the other" in {
    val contextId = stoppedLive(
      new Program(
        Seq(
          "one"  -> "work 'one' 1",
          "two"  -> "work 'two' 2",
          "last" -> "one"
        )
      ),
      "one"
    )
    once(contextId, "two", Api.ExecutionEnvironment.Live())
    val events = receive(contextId)(runEnds)
    output shouldEqual Seq("two:live")
    val known = lastOf(events)
    known("two") shouldEqual "valued"
    // and what is known of it stays
    known("one") shouldEqual "stopped running written=unknown writes"
    known("last") shouldEqual "stopped waiting written=false"
    events.last shouldEqual "ended"

    // it is still stopped: nothing but the user starts it
    show(contextId, "two")
    receive(contextId)(_.nonEmpty) shouldEqual Seq("shown two 2")
    output shouldEqual Seq("two:live")
    once(contextId, "one", Api.ExecutionEnvironment.Live())
    lastOf(receive(contextId)(runEnds))("one") shouldEqual "valued"
    output shouldEqual Seq("two:live", "one:live")
  }

  it should "run what a stopped component needs, and nothing else" in {
    val contextId = stoppedLive(twoChains, "base")
    once(contextId, "top", Api.ExecutionEnvironment.Live())
    val events = receive(contextId)(runEnds)
    output shouldEqual Seq("base:live", "mid:live", "top:live")
    val known = lastOf(events)
    Seq("base", "mid", "top").map(known) shouldEqual Seq.fill(3)("valued")
    // the bare line has the value of the run before
    Seq("other", "other_end", "last")
      .map(known)
      .distinct shouldEqual Seq("stopped waiting written=false writes")

    // an edit starts the rest, as ever
    edit("'last' 9", "'last' 8")
    receive(contextId)(runEnds)
    output.drop(3) shouldEqual Seq(
      "other:live",
      "bare:live",
      "other_end:live",
      "last:live"
    )
  }

  // "Run" on a stopped component asks for design mode, "Write" for live
  it should "write nothing for a component that is run in design mode, nor for what it needs" in {
    val contextId = stoppedLive(twoChains, "base")
    once(contextId, "top", Api.ExecutionEnvironment.Design())
    receive(contextId)(runEnds)
    output shouldEqual Seq("base:design", "mid:design", "top:design")
  }

  it should "compute again what depends on a component that is run, unless it is stopped" in {
    val contextId = stoppedLive(twoChains, "other_end")
    // these have their values: base, other, mid
    once(contextId, "base", Api.ExecutionEnvironment.Live())
    val known = lastOf(receive(contextId)(runEnds))
    output shouldEqual Seq("base:live", "mid:live")
    known("mid") shouldEqual "valued"
    known("top") should startWith("stopped")
    known("other_end") shouldEqual "stopped running written=unknown writes"
  }

  it should "run a component of an entered function, and of the caller what the call needs" in {
    val contextId = start(withFunction)
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    hold("outer")
    context.out.reset()
    refresh(contextId)
    awaitOutput("outer:design")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    once(contextId, "inner_one", Api.ExecutionEnvironment.Live())
    val events = receive(contextId)(runEnds)
    output shouldEqual Seq("outer:design", "one:live")
    events.filter(_.startsWith("inner_one")).last shouldEqual "inner_one valued"
    events
      .filter(_.startsWith("inner_two"))
      .last shouldEqual "inner_two stopped waiting written=false writes"
    events.last shouldEqual "ended"
  }

  it should "answer an evaluation at a stopped component when another one is run" in {
    val contextId = stoppedLive(twoChains, "base")
    hold("top")
    once(contextId, "top", Api.ExecutionEnvironment.Live())
    awaitOutput("top:live")
    show(contextId, "last")
    receiveForAWhile(contextId)
    letGo()
    val events = receive(contextId)(_.exists(_.contains("shown last")))
    events.filter(_.contains("shown")).distinct shouldEqual Seq(
      s"not shown last ${Api.ExecutionStoppedMessage}"
    )
    output shouldEqual Seq("base:live", "mid:live", "top:live")
  }

  // the value of the lambda does not depend on it, but the call evaluates it
  it should "run what only a line inside a component needs" in {
    val contextId = stoppedLive(
      new Program(
        Seq(
          "used"   -> "work 'used' 1",
          "other"  -> "work 'other' 5",
          "helper" -> "x->\n        IO.println 'line '+used.to_text\n        x+1",
          "result" -> "[1].map helper",
          "last"   -> "work 'last' 9"
        )
      ),
      "used"
    )
    once(contextId, "result", Api.ExecutionEnvironment.Live())
    val known = lastOf(receive(contextId)(runEnds))
    output shouldEqual Seq("used:live", "line 1")
    known("result") shouldEqual "valued"
  }

  it should "leave what depends on a component stopped when that is run again" in {
    // the argument of `mid` had its value, and `mid` has not
    hold("mid")
    val contextId = start(twoChains)
    awaitOutput("mid:design")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    live(contextId)
    hold("mid")
    context.out.reset()
    refresh(contextId)
    awaitOutput("mid:live")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    once(contextId, "base", Api.ExecutionEnvironment.Live())
    val known = lastOf(receive(contextId)(runEnds))
    output shouldEqual Seq("base:live")
    known("mid") shouldEqual "stopped running written=unknown writes"
    known("top") should startWith("stopped")
  }

  it should "not run a stopped component for the sake of what it depends on, if nothing was run before" in {
    hold("mid")
    val contextId = start(twoChains)
    awaitOutput("mid:design")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    once(contextId, "base", Api.ExecutionEnvironment.Design())
    receive(contextId)(runEnds)
    output shouldEqual Seq("base:design")
  }

  // it had been run before the Stop, as the project has it
  it should "compute what had a value again as the project does, also for a run in design mode" in {
    val contextId = stoppedLive(twoChains, "other_end")
    once(contextId, "base", Api.ExecutionEnvironment.Design())
    receive(contextId)(runEnds)
    output shouldEqual Seq("base:design", "mid:live")
  }

  it should "write nothing in design mode, whatever had a value" in {
    val contextId = stoppedLive(twoChains, "top")
    refresh(contextId)
    receive(contextId)(runEnds)
    hold("mid")
    context.out.reset()
    refresh(contextId)
    awaitOutput("mid:live")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    once(contextId, "top", Api.ExecutionEnvironment.Design())
    receive(contextId)(runEnds)
    output shouldEqual Seq("mid:design", "top:design")
  }

  it should "write nothing for what the IDE does by itself in a live project" in {
    val contextId = stoppedLive(
      new Program(
        Seq(
          "first"     -> "work 'first' 1",
          "bare_line" -> "work 'bare' first",
          "failing"   -> "Panic.throw (work 'failing' 2)",
          "slow"      -> "work 'slow' 3",
          "last"      -> "first"
        )
      ),
      "slow"
    )
    evaluate(contextId, "bare_line", "(first+10).to_text")
    val events = receive(contextId)(_.exists(_.contains("shown")))
    events should contain("shown bare_line 11")
    output.distinct shouldEqual Seq("bare:design")
  }

  private def nested = new Program(
    Seq(
      "outer"      -> "work 'outer' 5",
      "call"       -> "middle outer",
      "bare_after" -> "work 'after' 3",
      "last"       -> "work 'last' 9"
    ),
    definitions = Seq(
      "middle x =",
      "    inner_mid = work 'mid' x+1",
      "    inner_call = helper inner_mid",
      "    work 'middle_end' inner_call",
      "",
      "helper x (y = 7) =",
      "    inner_one = work 'one' x",
      "    inner_two = work 'two' y",
      "    inner_one+inner_two",
      ""
    ).mkString("\n")
  )

  private def enterNested(contextId: UUID): Unit = {
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    enter(contextId, "inner_call", execute = true)
    receive(contextId)(runEnds)
  }

  it should "give a component of an entered function the arguments of the call" in {
    val contextId = start(nested)
    enterNested(contextId)
    hold("outer")
    context.out.reset()
    refresh(contextId)
    awaitOutput("outer:design")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    once(contextId, "inner_one", Api.ExecutionEnvironment.Live())
    receive(contextId)(runEnds)
    output shouldEqual Seq("outer:design", "mid:design", "one:live")
    show(contextId, "inner_one")
    receive(contextId)(_.exists(_.contains("shown"))) should contain(
      "shown inner_one 6"
    )
    once(contextId, "inner_two", Api.ExecutionEnvironment.Live())
    receive(contextId)(runEnds)
    show(contextId, "inner_two")
    receive(contextId)(_.exists(_.contains("shown"))) should contain(
      "shown inner_two 7"
    )
  }

  it should "run nothing of the callers that comes after the entered call" in {
    val contextId = start(nested)
    enterNested(contextId)
    hold("one")
    context.out.reset()
    runOnce(contextId, "inner_one")
    awaitOutput("one:live")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    // the callers have the values of the calls
    once(contextId, "inner_one", Api.ExecutionEnvironment.Live())
    receive(contextId)(runEnds)
    output shouldEqual Seq("one:live")
  }

  // what is passed over at its end is not what it says that it returns
  it should "not fail an entered function that checks what it returns" in {
    val contextId = start(
      new Program(
        Seq("call" -> "helper 5", "last" -> "work 'last' 9"),
        definitions = Seq(
          "helper x:Integer -> Integer =",
          "    inner_one = work 'one' x",
          "    inner_two = work 'two' 2",
          "    inner_one+inner_two",
          ""
        ).mkString("\n")
      )
    )
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    hold("one")
    context.out.reset()
    refresh(contextId)
    awaitOutput("one:design")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    once(contextId, "inner_two", Api.ExecutionEnvironment.Live())
    val events = receive(contextId)(runEnds)
    output shouldEqual Seq("two:live")
    events.filter(_.startsWith("failed")) shouldBe empty
    events should contain("complete")
  }

  it should "write a line that binds nothing once, although another component is asked for meanwhile" in {
    val contextId = stoppedLive(twoChains, "base")
    hold("bare")
    once(contextId, "bare_line", Api.ExecutionEnvironment.Live())
    awaitOutput("bare:live")
    once(contextId, "last", Api.ExecutionEnvironment.Live())
    receiveForAWhile(contextId)
    letGo()
    val known = lastOf(receive(contextId)(runEnds))
    output shouldEqual Seq("other:live", "bare:live", "last:live")
    known("bare_line") shouldEqual "valued"
    known("last") shouldEqual "valued"
  }

  it should "evaluate at a component that has its value while another one is run" in {
    val contextId = stoppedLive(
      new Program(
        Seq(
          "base"  -> "work 'base' 1",
          "other" -> "work 'other' base+1",
          "slow"  -> "work 'slow' 3",
          "last"  -> "work 'last' 9"
        ),
        parts = Seq("base+1")
      ),
      "slow"
    )
    hold("slow")
    once(contextId, "slow", Api.ExecutionEnvironment.Live())
    awaitOutput("slow:live")
    evaluate(contextId, "other", "(base+10).to_text")
    receiveForAWhile(contextId)
    letGo()
    receive(contextId)(_.exists(_.contains("shown"))) should contain(
      "shown other 11"
    )
    // it stops the run that waits for its turn at `slow`, which is done
    hold("last")
    once(contextId, "last", Api.ExecutionEnvironment.Live())
    awaitOutput("last:live")
    show(contextId, "base+1")
    receiveForAWhile(contextId)
    letGo()
    receive(contextId)(_.exists(_.contains("shown"))) should contain(
      "shown base+1 2"
    )
    output.count(_ == "slow:live") shouldEqual 1
    output.count(_ == "last:live") shouldEqual 1
  }

  for (
    (what, call, one, two) <- Seq(
      ("a method of a type", "Foo.Value 1 . make 5", "Foo.make self x", "Bar"),
      ("a static method", "Foo.make 5", "Foo.make x", "Bar"),
      ("a method of a module", "make 5", "make x", "Foo")
    )
  )
    it should s"run a component of $what, and no other of the same name" in {
      val contextId = start(
        new Program(
          Seq("call" -> call, "last" -> "work 'last' 9"),
          definitions = Seq(
            "type Foo",
            "    Value x",
            "type Bar",
            "    Value x",
            "",
            s"$two.make x =",
            "    other = work 'other' x",
            "    other",
            "",
            s"$one =",
            "    inner_one = work 'one' x",
            "    inner_two = work 'two' 2",
            "    inner_one+inner_two",
            ""
          ).mkString("\n")
        )
      )
      receive(contextId)(runEnds)
      enter(contextId, "call", execute = true)
      receive(contextId)(runEnds)
      hold("one")
      context.out.reset()
      refresh(contextId)
      awaitOutput("one:design")
      stop(contextId)
      val stopped = receive(contextId)(runEnds)
      letGo()
      stopped should contain(
        "inner_two stopped waiting written=false writes"
      )
      context.out.reset()
      once(contextId, "inner_two", Api.ExecutionEnvironment.Live())
      val events = receive(contextId)(runEnds)
      output shouldEqual Seq("two:live")
      events
        .filter(_.startsWith("inner_two"))
        .last shouldEqual "inner_two valued"
    }

  it should "run a component of one of two conversions of a type" in {
    val contextId = start(
      new Program(
        Seq("call" -> "Foo.from 5", "last" -> "work 'last' 9"),
        definitions = Seq(
          "type Foo",
          "    Value x",
          "",
          "Foo.from (that : Text) =",
          "    text_one = work 'text_one' that",
          "    Foo.Value text_one",
          "",
          "Foo.from (that : Integer) =",
          "    int_one = work 'int_one' that",
          "    int_two = work 'int_two' 2",
          "    Foo.Value int_one+int_two",
          ""
        ).mkString("\n")
      )
    )
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    hold("int_one")
    context.out.reset()
    refresh(contextId)
    awaitOutput("int_one:design")
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    stopped should contain(
      "int_two stopped waiting written=false writes"
    )
    context.out.reset()
    once(contextId, "int_two", Api.ExecutionEnvironment.Live())
    val events = receive(contextId)(runEnds)
    output shouldEqual Seq("int_two:live")
    events.filter(_.startsWith("int_two")).last shouldEqual "int_two valued"
  }

  it should "run nothing for a component that the shown function does not have" in {
    val contextId = stoppedLive(withFunction, "outer")
    once(contextId, "inner_one", Api.ExecutionEnvironment.Live())
    val events = receive(contextId)(runEnds)
    output shouldBe empty
    lastOf(events)("outer") shouldEqual
    "stopped running written=unknown writes"
    events.last shouldEqual "ended, stopped"

    // and does not write it later
    request(
      Api.SetExecutionEnvironmentRequest(
        contextId,
        Api.ExecutionEnvironment.Design()
      )
    )
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    output.filter(_.endsWith(":live")) shouldBe empty
  }

  it should "not take what a run that was given up computes for the values of the next one" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    hold("second")
    refresh(contextId)
    context.out.reset()
    awaitOutput("second:design")
    // the program goes on, and the run of this request waits for it
    refresh(contextId)
    receiveForAWhile(contextId)
    context.out.reset()
    hold("first")
    awaitOutput("first:design")
    stop(contextId)
    val known = lastOf(receive(contextId)(runEnds))
    letGo()
    known("first") should startWith("stopped running")
    Seq("second", "third", "last")
      .map(known)
      .distinct shouldEqual Seq("stopped waiting written=false writes")
    context.out.reset()
    once(contextId, "second", Api.ExecutionEnvironment.Design())
    receive(contextId)(runEnds)
    output shouldEqual Seq("first:design", "second:design")
  }

  it should "not run what is stopped in a caller for a component of an entered function" in {
    val contextId = start(withFunction)
    receive(contextId)(runEnds)
    enter(contextId, "call", execute = true)
    receive(contextId)(runEnds)
    live(contextId)
    hold("written")
    context.out.reset()
    edit("'written' 2", "'written' 3")
    awaitOutput("written:live")
    stop(contextId)
    receive(contextId)(runEnds)
    letGo()
    context.out.reset()
    // all components of the function have their values
    once(contextId, "inner_two", Api.ExecutionEnvironment.Live())
    receive(contextId)(runEnds)
    output shouldEqual Seq("two:live")
  }

  it should "run both of two components that are asked for one after the other" in {
    val contextId = stoppedLive(twoChains, "base")
    hold("base")
    once(contextId, "mid", Api.ExecutionEnvironment.Live())
    awaitOutput("base:live")
    once(contextId, "other_end", Api.ExecutionEnvironment.Live())
    receiveForAWhile(contextId)
    letGo()
    val events = receive(contextId)(runEnds)
    lastOf(events)("top") should startWith("stopped")
    output.distinct.sorted shouldEqual Seq(
      "base:live",
      "mid:live",
      "other:live",
      "other_end:live"
    )
    // what they write, they write once
    output.count(_ == "mid:live") shouldEqual 1
    output.count(_ == "other_end:live") shouldEqual 1
  }

  it should "stop a component that is run alone, and leave the others stopped" in {
    val contextId = stoppedLive(twoChains, "base")
    hold("mid")
    once(contextId, "top", Api.ExecutionEnvironment.Live())
    awaitOutput("mid:live")
    stop(contextId)
    val events = receive(contextId)(runEnds)
    letGo()
    val known = lastOf(events)
    known("base") shouldEqual "valued"
    known("mid") shouldEqual "stopped running written=unknown writes"
    known("top") should startWith("stopped waiting")
    known("other") should startWith("stopped waiting")
    receiveForAWhile(contextId)
    output shouldEqual Seq("base:live", "mid:live")
    events.last shouldEqual "ended, stopped"
  }

  private def literal(path: Path): String =
    "'" + path.toString.replace('\\', '/') + "'"

  /** Runs a node in Live until it is `ready`, and stops it there. */
  private def stopHalfWay(
    contextId: UUID,
    ready: => Unit = awaitOutput("half:live"),
    name: String   = "written"
  ): Seq[String] = {
    receive(contextId)(runEnds)
    context.out.reset()
    hold("half")
    runOnce(contextId, name)
    ready
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    stopped.filter(_.contains("stopped"))
  }

  for ((what, exists) <- Seq(("an existing file", true), ("a new file", false)))
    it should s"leave $what as it was when its write is stopped, and say so" in {
      val target = directory.resolve("target.txt")
      if (exists) Files.writeString(target, "old")
      val contextId = start(
        new Program(
          Seq(
            "file"    -> s"File.new ${literal(target)}",
            "written" -> "save file",
            "last"    -> "work 'last' 9"
          ),
          definitions = Seq(
            "save file =",
            "    Write_Strategy.instance.write_handling_dry_run file Existing_File_Behavior.Backup _-> stream->",
            "        stream.write_bytes [104, 97, 108, 102]",
            "        work 'half' 1",
            "        stream.write_bytes [33]",
            ""
          ).mkString("\n"),
          imports = Seq(
            "import Standard.Base.System.File.Local_File_Write_Strategy as Write_Strategy"
          )
        )
      )
      stopHalfWay(contextId) shouldEqual Seq(
        "written stopped running written=false writes",
        "ended, stopped"
      )
      Files.list(directory).count() shouldEqual (if (exists) 1 else 0)
      if (exists) Files.readString(target) shouldEqual "old"

      // the next run does not write, and the next write does
      refresh(contextId)
      receive(contextId)(runEnds)
      Files.list(directory).count() shouldEqual (if (exists) 1 else 0)
      runOnce(contextId, "written")
      receive(contextId)(runEnds)
      Files.readString(target) shouldEqual "half!"
    }

  it should "not promise that an appended file is as it was" in {
    val target = directory.resolve("target.txt")
    Files.writeString(target, "old")
    val contextId = start(
      new Program(
        Seq(
          "file"    -> s"File.new ${literal(target)}",
          "written" -> "save file"
        ),
        definitions = Seq(
          "save file =",
          "    Write_Strategy.instance.write_handling_dry_run file Existing_File_Behavior.Append _-> stream->",
          "        stream.write_bytes [104, 97, 108, 102]",
          "        work 'half' 1",
          ""
        ).mkString("\n"),
        imports = Seq(
          "import Standard.Base.System.File.Local_File_Write_Strategy as Write_Strategy"
        )
      )
    )
    stopHalfWay(
      contextId
    ).head shouldEqual "written stopped running written=unknown writes"
    Files.readString(target) shouldEqual "oldhalf"
  }

  // the interrupt can come when the file is there and nobody has been told yet
  it should "not leave an empty file when its write is stopped as it is created" in {
    val target = directory.resolve("target.txt")
    val contextId = start(
      new Program(
        Seq(
          "written" -> s"save (Slow_File.Value (File.new ${literal(target)}))"
        ),
        definitions = Seq(
          "save file =",
          "    if Output.is_enabled.not then 0 else",
          "        Write_Strategy.instance.write_handling_dry_run file Existing_File_Behavior.Error _-> stream->",
          "            stream.write_bytes [104]",
          "type Slow_File",
          "    Value file",
          "    exists self = self.file.exists",
          "    size self = self.file.size",
          "    delete_if_exists self = self.file.delete_if_exists",
          "    with_output_stream self options action = self.file.with_output_stream options stream->",
          "        work 'half' 1",
          "        action stream",
          ""
        ).mkString("\n"),
        imports = Seq(
          "import Standard.Base.System.File.Local_File_Write_Strategy as Write_Strategy"
        )
      )
    )
    val stopped = stopHalfWay(contextId)
    Files.exists(target) shouldEqual false
    stopped.head should startWith("written stopped running")
  }

  it should "say that a node has written what it finished before it was stopped" in {
    val target = directory.resolve("target.txt")
    val contextId = start(
      new Program(
        Seq("written" -> s"save (File.new ${literal(target)})"),
        definitions = Seq(
          "save file =",
          "    'all'.write file",
          "    work 'half' 1",
          ""
        ).mkString("\n")
      )
    )
    stopHalfWay(
      contextId
    ).head shouldEqual "written stopped running written=true writes"
    Files.readString(target) shouldEqual "all"
  }

  it should "not promise anything of a node that enables its writes itself" in {
    val contextId = start(
      new Program(
        Seq("written" -> "save 1", "last" -> "work 'last' 9"),
        definitions = Seq(
          "save value = Output.with_enabled <|",
          "    IO.println 'half'",
          "    hold 'half'",
          "    value",
          ""
        ).mkString("\n")
      )
    )
    receive(contextId)(runEnds)
    hold("half")
    context.out.reset()
    refresh(contextId)
    awaitOutput("half")
    stop(contextId)
    receive(contextId)(runEnds).filter(_.contains("stopped")) shouldEqual Seq(
      "last stopped waiting written=false writes",
      "written stopped running written=unknown writes",
      "ended, stopped"
    )
  }

  private val tableImports = Seq("from Standard.Table import Table")

  for (name <- Seq("target.csv", "target.xlsx"))
    it should s"undo what `table.write` has written of $name, and say so" in {
      val target = directory.resolve(name)
      val contextId = start(
        new Program(
          Seq("written" -> s"save (File.new ${literal(target)})"),
          definitions = Seq(
            "save file =",
            "    Table.new [['x', [1, Slow.Value]]] . write file",
            "type Slow",
            "    Value",
            "    to_text self = work 'half' 'slow'",
            ""
          ).mkString("\n"),
          imports = tableImports
        )
      )
      stopHalfWay(contextId) shouldEqual Seq(
        "written stopped running written=false writes",
        "ended, stopped"
      )
      Files.list(directory).count() shouldEqual 0
    }

  // in one context, as SQLite can be loaded only once in a JVM
  it should "undo what was written to SQLite when it is stopped, and say so" in {
    val database = directory.resolve("data.db")
    val contextId = start(
      new Program(
        Seq(
          "connection" -> s"Database.connect (SQLite.From_File (File.new ${literal(database)}))",
          "made"       -> "make connection",
          "table"      -> "Table.new [['x', 0.up_to 3000000 . to_vector]]",
          "written"    -> "save connection made",
          "count"      -> "count_rows connection written",
          "uploaded"   -> "upload table connection count",
          "tables"     -> "show_tables connection uploaded"
        ),
        definitions = Seq(
          "make connection = Output.with_enabled <|",
          "    connection.execute_update 'CREATE TABLE IF NOT EXISTS t (x INTEGER)'",
          "save connection made =",
          "    undoable_write <|",
          "        if Output.is_enabled.not then made else",
          "            connection.jdbc_connection.run_within_transaction <|",
          "                connection.execute_update 'INSERT INTO t VALUES (1)'",
          "                work 'half' 1",
          "                connection.execute_update 'INSERT INTO t VALUES (2)'",
          "count_rows connection written =",
          "    IO.println 'rows '+(connection.read 't' . row_count . to_text)",
          "    written",
          "upload table connection count =",
          "    IO.println 'begins'",
          "    if count.is_nothing then count else",
          "        table.select_into_database_table connection 'target'",
          "show_tables connection uploaded =",
          "    IO.println 'tables '+(connection.tables.at 'Name' . to_vector . filter (_=='target') . to_text)",
          "    uploaded",
          ""
        ).mkString("\n"),
        imports = Seq(
          "from Standard.Base.Runtime import undoable_write",
          "from Standard.Table import Table",
          "from Standard.Database import all",
          "from Standard.SQLite import SQLite"
        )
      ),
      // a nested progress fails an assertion if the outer one is complete
      reportsProgress = false
    )
    def waiting(name: String) =
      s"$name stopped waiting written=false"
    stopHalfWay(contextId) shouldEqual Seq(
      waiting("count"),
      waiting("tables"),
      waiting("uploaded") + " writes",
      "written stopped running written=false writes",
      "ended, stopped"
    )
    context.out.reset()
    refresh(contextId)

    // some of the rows are in the file, which the journal is to undo
    def someRowsAreWritten(): Unit = {
      awaitOutput("begins")
      val deadline = System.nanoTime() + 60000000000L
      while (Files.size(database) < 1000000) {
        if (System.nanoTime() > deadline) fail("No rows arrive")
        Thread.sleep(1)
      }
    }
    stopHalfWay(
      contextId,
      someRowsAreWritten(),
      "uploaded"
    ) shouldEqual Seq(
      waiting("tables"),
      "uploaded stopped running written=false writes",
      "ended, stopped"
    )
    context.out.reset()
    refresh(contextId)
    receive(contextId)(runEnds)
    output should contain allOf ("rows 0", "tables []")
  }

  // none of these is one that writes, though a table asks for the mode and a
  // download for a file of its own
  it should "not take what reads and computes for something that writes" in {
    val source = directory.resolve("source.csv")
    Files.writeString(source, "x\n1\n2\n")
    val contextId = start(
      new Program(
        Seq(
          "table"  -> "Table.new [['x', [1, 2, 3]]]",
          "file"   -> s"read_copy (File.new ${literal(source)})",
          "joined" -> "quiet 'half' (table.join file)",
          "saved"  -> s"joined.write (File.new ${literal(directory.resolve("out.csv"))})",
          "after"  -> "saved"
        ),
        definitions = Seq(
          "read_copy file =",
          "    temporary = file.with_input_stream [File_Access.Read] stream->",
          "        Temporary_File.from_stream stream",
          "    temporary.with_file f-> f.read (..Delimited ',')",
          "quiet name value =",
          "    IO.println name",
          "    hold name",
          "    value",
          ""
        ).mkString("\n"),
        imports = tableImports ++ Seq(
          "import Standard.Base.System.File.Advanced.Temporary_File.Temporary_File"
        )
      )
    )
    receive(contextId)(runEnds)
    hold("half")
    context.out.reset()
    writeAll(contextId)
    awaitOutput("half")
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    stopped.filter(_.contains("stopped")) shouldEqual Seq(
      "after stopped waiting written=false",
      "joined stopped running written=false",
      // it has made its dry run before
      "saved stopped waiting written=false writes",
      "ended, stopped"
    )
  }

  // Note [A Stop Answers Every Visualization] in ProgramExecutionSupport
  it should "tell each visualization that it was stopped, and evaluate none after it" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    show(contextId, "first")
    receive(contextId)(_.nonEmpty) shouldEqual Seq("shown first 1")
    // the one that came last is evaluated first
    attach(
      contextId,
      "first",
      Api.VisualizationExpression.Text(
        moduleName,
        "x -> work 'shown' x.to_text+'!'",
        Vector()
      )
    )
    receive(contextId)(_.nonEmpty) shouldEqual Seq("shown first 1!")

    hold("shown")
    context.out.reset()
    refresh(contextId)
    awaitOutput("shown:design")
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    letGo()
    // both, each once
    stopped.filter(_.contains("shown")) shouldEqual Seq.fill(2)(
      s"not shown first ${Api.ExecutionStoppedMessage}"
    )
    stopped.last shouldEqual "ended, stopped"
    stopped should contain("first valued")
    output shouldEqual Seq("first:design", "shown:design")

    // the next run answers them
    refresh(contextId)
    receive(contextId)(runEnds).filter(_.contains("shown")) shouldEqual
    Seq("shown first 1!", "shown first 1")
  }

  it should "tell a visualization that is evaluated without a run that it was stopped" in {
    val contextId = start(simple)
    receive(contextId)(runEnds)
    hold("shown")
    context.out.reset()
    attach(
      contextId,
      "first",
      Api.VisualizationExpression.Text(
        moduleName,
        "x -> work 'shown' x.to_text",
        Vector()
      )
    )
    awaitOutput("shown:design")
    stop(contextId)
    receive(contextId)(_.size >= 2).sorted shouldEqual Seq(
      "ended, stopped",
      s"not shown first ${Api.ExecutionStoppedMessage}"
    )
    letGo()
    refresh(contextId)
    receive(contextId)(runEnds).filter(_.contains("shown")) shouldEqual
    Seq("shown first 1")
  }

  it should "stop a slow read, which has written nothing" in {
    val source = directory.resolve("source.csv")
    val rows   = new StringBuilder("x,y\n")
    (1 to 2000000).foreach(i =>
      rows.append(i).append(",text ").append(i).append('\n')
    )
    Files.writeString(source, rows)
    val contextId = start(
      new Program(
        Seq(
          "start" -> "1",
          "table" -> s"begin (start.to_text+'') . read_rows (File.new ${literal(source)})",
          "count" -> "table.row_count"
        ),
        definitions = Seq(
          "begin text =",
          "    IO.println 'begins'",
          "    text",
          "Text.read_rows self file = file.read (..Delimited ',')",
          ""
        ).mkString("\n"),
        imports = tableImports
      )
    )
    receive(contextId)(runEnds)
    context.out.reset()
    writeAll(contextId)
    awaitOutput("begins")
    // it is in the reader by then
    Thread.sleep(300)
    val from = System.nanoTime()
    stop(contextId)
    val stopped = receive(contextId)(runEnds)
    info(s"ended after ${(System.nanoTime() - from) / 1000000 - 1000} ms")
    stopped.filter(_.contains("stopped")) shouldEqual Seq(
      "count stopped waiting written=false",
      "table stopped running written=false",
      "ended, stopped"
    )
  }
}
