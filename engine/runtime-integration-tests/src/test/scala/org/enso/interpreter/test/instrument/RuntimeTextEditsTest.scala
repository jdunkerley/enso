package org.enso.interpreter.test.instrument

import org.enso.interpreter.runtime.`type`.ConstantsGen
import org.enso.common.LanguageInfo
import org.enso.common.RuntimeOptions
import org.enso.interpreter.test.Metadata
import org.enso.polyglot.{
  ExportedSymbol,
  ModuleExports,
  RuntimeServerInfo,
  Suggestion
}
import org.enso.polyglot.data.Tree
import org.enso.polyglot.runtime.Runtime.{Api, ApiRequest}
import org.enso.text.editing.model
import org.enso.text.editing.model.TextEdit
import org.enso.logger.ObservedMessage
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.LoggerFactory

import java.io.{ByteArrayOutputStream, File}
import java.nio.file.{Files, Paths}
import java.util.UUID
import java.util.logging.Level

import scala.collection.immutable.ListSet

@scala.annotation.nowarn("msg=multiarg infix syntax")
class RuntimeTextEditsTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  var context: TestContext = _

  class TestContext(packageName: String)
      extends InstrumentTestContext(packageName) {

    val out: ByteArrayOutputStream = new ByteArrayOutputStream()
    val context =
      Context
        .newBuilder(LanguageInfo.ID)
        .allowExperimentalOptions(true)
        .allowAllAccess(true)
        .option(RuntimeOptions.PROJECT_ROOT, pkg.root.getAbsolutePath)
        .option(RuntimeOptions.LOG_LEVEL, Level.WARNING.getName)
        .option(RuntimeOptions.CHECK_CWD, "false")
        .option(
          RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION,
          "false"
        )
        .option(
          RuntimeOptions.INTERPRETER_RANDOM_DELAYED_COMMAND_EXECUTION,
          "true"
        )
        .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
        .option(
          RuntimeOptions.DISABLE_IR_CACHES,
          InstrumentTestContext.DISABLE_IR_CACHE
        )
        .option(RuntimeServerInfo.ENABLE_OPTION, "true")
        .option(RuntimeOptions.INTERACTIVE_MODE, "true")
        .option(
          RuntimeOptions.LANGUAGE_HOME_OVERRIDE,
          Paths
            .get("../../distribution/component")
            .toFile
            .getAbsolutePath
        )
        .option(RuntimeOptions.EDITION_OVERRIDE, "0.0.0-dev")
        .out(out)
        .logHandler(System.err)
        .serverTransport(runtimeServerEmulator.makeServerTransport)
        .build()

    def writeFile(file: File, contents: String): File =
      Files.write(file.toPath, contents.getBytes).toFile

    def writeInSrcDir(moduleName: String, contents: String): File = {
      val file = new File(pkg.sourceDir, s"$moduleName.enso")
      Files.write(file.toPath, contents.getBytes).toFile
    }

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

    context.send(
      Api.Request(UUID.randomUUID(), Api.StartBackgroundProcessing())
    )
    context.receive shouldEqual Some(
      Api.Response(Api.BackgroundJobsStartedNotification())
    )
  }

  override protected def afterEach(): Unit = {
    if (context != null) {
      context.close()
      context.out.reset()
      context = null
    }
  }

  it should "send accept multiple file modification" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"

    val code =
      """from Standard.Base import all
        |
        |main = IO.println "Hello World!"
        |""".stripMargin.linesIterator.mkString("\n")
    val mainFile = context.writeMain(code)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // open file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, code))
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )

    // push main
    context.send(
      Api.Request(
        requestId,
        Api.PushContextRequest(
          contextId,
          Api.StackItem.ExplicitCall(
            Api.MethodPointer(moduleName, "Enso_Test.Test.Main", "main"),
            None,
            Vector()
          )
        )
      )
    )
    context.receiveNIgnoreExpressionUpdates(
      3
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.SuggestionsDatabaseModuleUpdateNotification(
          module  = moduleName,
          actions = Vector(Api.SuggestionsDatabaseAction.Clean(moduleName)),
          exports = Vector(
            Api.ExportsUpdate(
              ModuleExports(
                moduleName,
                ListSet(ExportedSymbol.Method(moduleName, "main"))
              ),
              Api.ExportsAction.Add()
            )
          ),
          updates = Tree.Root(
            Vector(
              Tree.Node(
                Api.SuggestionUpdate(
                  Suggestion.Module(
                    moduleName,
                    None
                  ),
                  Api.SuggestionAction.Add()
                ),
                Vector()
              ),
              Tree.Node(
                Api.SuggestionUpdate(
                  Suggestion.DefinedMethod(
                    None,
                    moduleName,
                    "main",
                    List(),
                    moduleName,
                    ConstantsGen.ANY,
                    true,
                    None,
                    Seq()
                  ),
                  Api.SuggestionAction.Add()
                ),
                Vector()
              )
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("Hello World!")

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(2, 19), model.Position(2, 31)),
              "Meh"
            )
          ),
          execute = false,
          idMap   = None
        )
      )
    )
    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(2, 19), model.Position(2, 22)),
              "Welcome!"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnoreExpressionUpdates(
      1
    ) should contain theSameElementsAs Seq(
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("Welcome!")
  }

  // the second edit is made to the text that the first one has left; in the text
  // before, its line is another one, which is shorter
  it should "apply an edit that waits with one that adds a line above it" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val code =
      """from Standard.Base import all
        |
        |main =
        |    IO.println "Hello World!"
        |    1
        |""".stripMargin.linesIterator.mkString("\n")
    val mainFile = context.writeMain(code)

    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    context.send(Api.Request(requestId, Api.OpenFileRequest(mainFile, code)))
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
    def awaitCompletion(): Unit = {
      var response = context.receiveWithTimeout(60)
      while (!response.contains(context.executionComplete(contextId))) {
        response should not be empty
        response = context.receiveWithTimeout(60)
      }
    }
    def edit(
      from: model.Position,
      to: model.Position,
      text: String,
      execute: Boolean
    ): Unit =
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(TextEdit(model.Range(from, to), text)),
            execute = execute,
            idMap   = None
          )
        )
      )
    awaitCompletion()
    context.consumeOut shouldEqual List("Hello World!")

    val line = "    # why\n"
    edit(model.Position(3, 0), model.Position(3, 0), line, execute    = false)
    edit(model.Position(4, 16), model.Position(4, 28), "Meh", execute = true)
    awaitCompletion()
    context.consumeOut shouldEqual List("Meh")

    // the text of the engine is still that of the client
    edit(model.Position(4, 16), model.Position(4, 19), "Bye", execute = true)
    awaitCompletion()
    context.consumeOut shouldEqual List("Bye")
  }

  /** Runs `body` while each edit is handled two seconds late. */
  private def withLateEdits(body: => Unit): Unit = {
    val name =
      "org.enso.interpreter.instrument.execution.CommandExecutionEngine"
    val logger = LoggerFactory.getLogger(name) match {
      case logger: ch.qos.logback.classic.Logger => logger
      case other =>
        fail(s"Expected a logback logger, got ${other.getClass}")
    }
    val previousLevel = logger.getLevel
    val observing = ObservedMessage.observe(
      logger,
      { message: ObservedMessage =>
        if (message.getFormattedMessage == "Handling EditFileCmd") {
          Thread.sleep(2000)
        }
      }
    )
    logger.setLevel(ch.qos.logback.classic.Level.TRACE)
    try body
    finally {
      logger.setLevel(previousLevel)
      observing.close()
    }
  }

  // Note [A Run With Effects Follows The Edits Before It] in
  // CommandExecutionEngine
  for (
    (what, request) <- Seq[(String, (UUID, UUID) => ApiRequest)](
      (
        "every node in Live",
        (contextId, _) =>
          Api.RecomputeContextRequest(
            contextId,
            Some(Api.InvalidatedExpressions.All()),
            Some(Api.ExecutionEnvironment.Live()),
            Seq()
          )
      ),
      (
        "one node in Live",
        (contextId, node) =>
          Api.RecomputeContextRequest(
            contextId,
            None,
            None,
            Seq(
              Api.ExpressionConfig(node, Some(Api.ExecutionEnvironment.Live()))
            )
          )
      )
    )
  )
    it should s"write the new value once when a run of $what is asked for right after an edit" in {
      val contextId  = UUID.randomUUID()
      val moduleName = "Enso_Test.Test.Main"
      val directory  = Files.createTempDirectory("text-edits")
      val target     = directory.resolve("written.txt")
      val path       = target.toString.replace('\\', '/')
      val code =
        s"""from Standard.Base import all
           |
           |main =
           |    value = 1
           |    written = save value
           |    written
           |
           |save v =
           |    v.to_text.write (File.new '$path') on_existing_file=Existing_File_Behavior.Append
           |    v
           |""".stripMargin.linesIterator.mkString("\n")
      val metadata = new Metadata
      val written =
        metadata.addItem(code.indexOf("save value"), "save value".length)
      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)
      def send(payload: ApiRequest): Unit =
        context.send(Api.Request(UUID.randomUUID(), payload))
      def received: Iterator[Api.Response] =
        Iterator
          .continually(context.receiveWithTimeout(60))
          .takeWhile(_.isDefined)
          .flatten
      // what comes, until there is nothing for longer than an edit is held up
      def settle(): Unit =
        while (context.receiveWithTimeout(5).isDefined) {}

      try withLateEdits {
        send(Api.CreateContextRequest(contextId))
        received.exists(
          _.payload == Api.CreateContextResponse(contextId)
        ) shouldBe true
        send(Api.OpenFileRequest(mainFile, contents))
        received.exists(_.payload == Api.OpenFileResponse) shouldBe true
        send(
          Api.PushContextRequest(
            contextId,
            Api.StackItem.ExplicitCall(
              Api.MethodPointer(moduleName, moduleName, "main"),
              None,
              Vector()
            )
          )
        )
        received.exists(
          _.payload == Api.ExecutionComplete(contextId)
        ) shouldBe true
        settle()
        Files.exists(target) shouldBe false

        context.send(
          Api.Request(
            Api.EditFileNotification(
              mainFile,
              Seq(
                TextEdit(
                  model.Range(model.Position(3, 12), model.Position(3, 13)),
                  "2"
                )
              ),
              execute = true,
              idMap   = None
            )
          )
        )
        send(request(contextId, written))
        settle()
        Files.exists(target) shouldBe true
        Files.readString(target) shouldEqual "2"
      } finally {
        Files.deleteIfExists(target)
        Files.deleteIfExists(directory)
      }
    }
}
