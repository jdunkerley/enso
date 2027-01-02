package org.enso.interpreter.test.instrument

import org.enso.common.{LanguageInfo, RuntimeOptions}
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.{Api, ApiRequest}
import org.enso.text.editing.model
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.UUID
import scala.collection.mutable

/** What an entered function shows after an edit: Note [A Frame Keeps The Values Of
  * One Call] in EnteredCall, and Note [An Entered Function Is Run As It Is Now] in
  * ExecutionService.
  */
class RuntimeEnteredCallTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  private val moduleName = "Enso_Test.Test.Main"

  private var context: TestContext = _

  private class TestContext extends InstrumentTestContext("Test") {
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
        .option(RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION, "true")
        .option(RuntimeOptions.ENABLE_PROJECT_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_EXECUTION_TIMER, "false")
        .option(RuntimeOptions.STRICT_ERRORS, "false")
        .option(
          RuntimeOptions.DISABLE_IR_CACHES,
          InstrumentTestContext.DISABLE_IR_CACHE
        )
        .option(RuntimeServerInfo.ENABLE_OPTION, "true")
        .option(RuntimeOptions.INTERACTIVE_MODE, "true")
        .out(out)
        .serverTransport(runtimeServerEmulator.makeServerTransport)
        .build()
  }

  override protected def beforeEach(): Unit = {
    context = new TestContext
    context.init()
    val Some(Api.Response(_, Api.InitializedNotification())) = context.receive
  }

  override protected def afterEach(): Unit =
    if (context != null) {
      context.close()
      context = null
    }

  /** The ids by what has them. They stay the same over an edit. */
  private val ids = mutable.Map[String, UUID]()

  private def id(text: String): UUID =
    ids.getOrElseUpdate(text, UUID.randomUUID())

  /** @param parts each with its place, and the name of its id */
  private class Program(code: String, parts: (String, String, String)*) {
    val text: String = code
    val idMap: model.IdMap = model.IdMap(parts.toVector.map {
      case (line, part, name) =>
        val start = code.indexOf(line) + line.indexOf(part)
        model.Span(start, start + part.length) -> id(name)
    })
    def positionOf(offset: Int): model.Position = {
      val before = code.substring(0, offset)
      model.Position(
        before.count(_ == '\n'),
        before.length - before.lastIndexOf('\n') - 1
      )
    }
  }

  private def program(argument: String, lines: String*): Program = {
    val code = Seq(
      "from Standard.Base import all",
      "",
      "main =",
      "    outer = 1",
      s"    call = helper $argument",
      "    call",
      "",
      "helper x ="
    ).concat(lines.map("    " + _)).mkString("", "\n", "\n")
    val ofLines = lines.filter(_.contains(" = ")).map { line =>
      val Array(name, value) = line.split(" = ")
      (line, value, name)
    }
    new Program(
      code,
      Seq(
        ("outer = 1", "1", "outer"),
        (s"helper $argument", s"helper $argument", "call"),
        (s"helper $argument", argument, argument)
      ) ++ ofLines: _*
    )
  }

  private def edit(before: Program, after: Program): Unit = {
    val (old, code) = (before.text, after.text)
    val start       = old.zip(code).takeWhile { case (a, b) => a == b }.length
    val end = old.reverse
      .zip(code.reverse)
      .takeWhile { case (a, b) => a == b }
      .length
      .min(old.length - start)
      .min(code.length - start)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(
            model.TextEdit(
              model.Range(
                before.positionOf(start),
                before.positionOf(old.length - end)
              ),
              code.substring(start, code.length - end)
            )
          ),
          execute = true,
          idMap   = Some(after.idMap)
        )
      )
    )
  }

  private def until(last: Api): Unit = {
    val received = mutable.ListBuffer[Api.Response]()
    while (!received.lastOption.exists(_.payload == last))
      received += context
        .receiveWithTimeout(60)
        .getOrElse(fail(s"No $last in $received"))
  }

  private def untilComplete(contextId: UUID): Unit =
    until(Api.ExecutionComplete(contextId))

  private def request(payload: ApiRequest): Unit =
    context.send(Api.Request(UUID.randomUUID(), payload))

  /** Opens the program, runs it and enters `call`. */
  private def entered(p: Program): UUID = {
    val contextId = UUID.randomUUID()
    val mainFile  = context.writeMain(p.text)
    request(Api.OpenFileRequest(mainFile, p.text))
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(),
          execute = false,
          idMap   = Some(p.idMap)
        )
      )
    )
    request(Api.CreateContextRequest(contextId))
    until(Api.CreateContextResponse(contextId))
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
    untilComplete(contextId)
    request(
      Api.PushContextRequest(contextId, Api.StackItem.LocalCall(id("call")))
    )
    untilComplete(contextId)
    contextId
  }

  private def shown(contextId: UUID, name: String): String = {
    request(
      Api.AttachVisualization(
        UUID.randomUUID(),
        id(name),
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
    Iterator
      .continually(
        context
          .receiveWithTimeout(60)
          .getOrElse(fail("No visualization"))
          .payload
      )
      .collectFirst { case Api.VisualizationUpdate(_, data) =>
        new String(data, StandardCharsets.UTF_8)
      }
      .get
  }

  it should "have the values of the argument that it is called with now" in {
    val lines     = Seq("one = x+1", "two = 5", "two")
    val before    = program("outer", lines: _*)
    val after     = program("outer+10", lines: _*)
    val contextId = entered(before)
    shown(contextId, "one") shouldEqual "2"
    edit(before, after)
    untilComplete(contextId)
    shown(contextId, "one") shouldEqual "12"
  }

  it should "not run a line that an edit has taken out" in {
    val before    = program("outer", "gone = IO.println 'gone'", "two = 5", "two")
    val after     = program("outer", "two = 5", "two")
    val contextId = entered(before)
    context.out.reset()
    edit(before, after)
    untilComplete(contextId)
    context.out.toString(StandardCharsets.UTF_8) shouldEqual ""
    shown(contextId, "two") shouldEqual "5"
  }

  it should "run a line that an edit has added" in {
    val before    = program("outer", "two = 5", "two")
    val after     = program("outer", "new = IO.println 'new'", "two = 5", "two")
    val contextId = entered(before)
    context.out.reset()
    edit(before, after)
    untilComplete(contextId)
    context.out.toString(StandardCharsets.UTF_8) should include("new")
  }
}
