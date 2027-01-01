package org.enso.interpreter.test.instrument

import org.enso.interpreter.runtime.`type`.ConstantsGen
import org.enso.interpreter.test.Metadata
import org.enso.common.{LanguageInfo, MethodNames}
import org.enso.interpreter.runtime.EnsoContext
import org.enso.common.RuntimeOptions
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.text.editing.model
import org.enso.text.editing.model.TextEdit
import org.enso.text.{ContentVersion, Sha3_224VersionCalculator}
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{ByteArrayOutputStream, File}
import java.nio.file.Files
import java.util.UUID
import java.util.logging.ConsoleHandler

@scala.annotation.nowarn("msg=multiarg infix syntax")
class RuntimeErrorsTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach
    with org.enso.testkit.ReportLogsOnFailure {

  // === Test Utilities =======================================================

  var context: TestContext = _

  class TestContext(packageName: String)
      extends InstrumentTestContext(packageName) {

    val out: ByteArrayOutputStream = new ByteArrayOutputStream()
    val logHandler                 = new ConsoleHandler()
    val defaultLogLevel            = java.util.logging.Level.WARNING;
    logHandler.setLevel(defaultLogLevel)

    val context =
      Context
        .newBuilder(LanguageInfo.ID)
        .allowExperimentalOptions(true)
        .allowAllAccess(true)
        .option(RuntimeOptions.PROJECT_ROOT, pkg.root.getAbsolutePath)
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
        .option("engine.WarnInterpreterOnly", "false")
        .option(RuntimeOptions.EDITION_OVERRIDE, "0.0.0-dev")
        .logHandler(logHandler)
        .option(RuntimeOptions.LOG_LEVEL, defaultLogLevel.getName)
        .option(RuntimeOptions.CHECK_CWD, "false")
        .out(out)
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

  def contentsVersion(content: String): ContentVersion =
    Sha3_224VersionCalculator.evalVersion(content)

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

  it should "return panic sentinels in method body" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    // foo body id
    metadata.addItem(21, 5)
    val xId       = metadata.addItem(35, 9)
    val yId       = metadata.addItem(53, 8)
    val mainResId = metadata.addItem(66, 7)

    val code =
      """main =
        |    foo a b = a + b
        |    x = undefined
        |    y = foo x 42
        |    foo y 1
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      6
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `undefined` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(2, 8), model.Position(2, 17))),
              Some(xId)
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        xId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `undefined` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `undefined` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `undefined` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
  }

  it should "return panic sentinels in method body (pretty print)" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    // foo body id
    metadata.addItem(65, 5)
    val xId       = metadata.addItem(79, 9)
    val yId       = metadata.addItem(97, 8)
    val mainResId = metadata.addItem(110, 7)

    val code =
      """from Standard.Base.Errors.Common import all
        |main =
        |    foo a b = a + b
        |    x = undefined
        |    y = foo x 42
        |    foo y 1
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      6
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `undefined` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(3, 8), model.Position(3, 17))),
              Some(xId)
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        xId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `undefined` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `undefined` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `undefined` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
  }

  it should "return panic sentinels in method calls" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val mainBodyId = metadata.addItem(28, 7)

    val code =
      """foo a b = a + b + x
        |
        |main = foo 1 2
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(mainBodyId, contents, "foo 1 2")

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `x` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(0, 18), model.Position(0, 19))),
              None
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        mainBodyId,
        Api.MethodCall(
          Api.MethodPointer("Enso_Test.Test.Main", "Enso_Test.Test.Main", "foo")
        ),
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `x` could not be found.",
          Seq(mainBodyId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
  }

  it should "return panic sentinel in type check" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val mainBodyId = metadata.addItem(73, 30)

    val code =
      """from Standard.Base import Integer
        |
        |my_func (x : Integer) = x + 1
        |
        |main = my_func (Non_Existing_Func 23)
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `Non_Existing_Func` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(4, 16), model.Position(4, 33))),
              None
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        mainBodyId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `Non_Existing_Func` could not be found.",
          Seq(mainBodyId)
        )
      ),
      context.executionComplete(contextId)
    )
  }

  it should "return panic sentinels in method calls (pretty print)" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val mainBodyId = metadata.addItem(72, 7)

    val code =
      """from Standard.Base.Errors.Common import all
        |foo a b = a + b + x
        |
        |main = foo 1 2
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `x` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(1, 18), model.Position(1, 19))),
              None
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        mainBodyId,
        Api.MethodCall(
          Api.MethodPointer("Enso_Test.Test.Main", "Enso_Test.Test.Main", "foo")
        ),
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `x` could not be found.",
          Seq(mainBodyId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
  }

  it should "return dataflow errors in method body" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    // foo body id
    metadata.addItem(79, 5)
    val xId       = metadata.addItem(83, 19)
    val yId       = metadata.addItem(111, 8)
    val mainResId = metadata.addItem(124, 7)

    val code =
      """import Standard.Base.Error.Error
        |
        |type MyError
        |
        |main =
        |    foo a b = a + b
        |    x = Error.throw MyError
        |    y = foo x 42
        |    foo y 1
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.error(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.error(
        contextId,
        mainResId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      context.executionComplete(contextId)
    )
  }

  it should "return panic sentinels continuing execution" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(46, 9)
    val yId        = metadata.addItem(64, 2)
    val mainResId  = metadata.addItem(71, 12)

    val code =
      """from Standard.Base import all
        |
        |main =
        |    x = undefined
        |    y = 42
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      6
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.warning(
              "Unused variable x.",
              Some(mainFile),
              Some(model.Range(model.Position(3, 4), model.Position(3, 5)))
            ),
            Api.ExecutionResult.Diagnostic.error(
              "The name `undefined` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(3, 8), model.Position(3, 17))),
              Some(xId)
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        xId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `undefined` could not be found.",
          Seq(xId)
        )
      ),
      TestMessages.update(contextId, yId, ConstantsGen.INTEGER),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("42")
  }

  it should "catch panic when instrumented" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val catchId    = metadata.addItem(46, 42, "aa")
    val throwId    = metadata.addItem(63, 14, "ab")

    val code =
      """from Standard.Base import all
        |
        |main =
        |    x = Panic.catch Any (Panic.throw 42) _.payload
        |    IO.println x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(
      catchId,
      contents,
      "Panic.catch Any (Panic.throw 42) _.payload"
    )
    metadata.assertInCode(throwId, contents, "Panic.throw 42")

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.panic(
        contextId,
        throwId,
        null,
        Api.ExpressionUpdate.Payload.Panic("Integer", Seq(throwId, catchId)),
        builtin = false
      ),
      TestMessages.update(
        contextId,
        catchId,
        ConstantsGen.INTEGER,
        null
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("42")
  }

  it should "return dataflow errors continuing execution" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(60, 19)
    val yId        = metadata.addItem(88, 2)
    val mainResId  = metadata.addItem(95, 12)

    val code =
      """from Standard.Base import all
        |
        |type MyError
        |
        |main =
        |    x = Error.throw MyError
        |    y = 42
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)
    metadata.assertInCode(mainResId, code, "IO.println y")

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      6
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.warning(
              "Unused variable x.",
              Some(mainFile),
              Some(model.Range(model.Position(5, 4), model.Position(5, 5)))
            )
          )
        )
      ),
      TestMessages.error(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.update(contextId, yId, ConstantsGen.INTEGER),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("42")
  }

  it should "continue execution after dataflow errors" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(60, 19, "aaaa")
    val yId        = metadata.addItem(88, 5, "bbbb")
    val mainResId  = metadata.addItem(98, 12, "ffff")

    val code =
      """from Standard.Base import all
        |
        |type MyError
        |
        |main =
        |    x = Error.throw MyError
        |    y = x - 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.error(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("(Error: MyError)")

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(5, 8), model.Position(5, 27)),
              "1234567890123456789"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      3,
      updatesOnlyFor = Set(xId, yId)
    ) should contain theSameElementsAs Seq(
      TestMessages.update(
        contextId,
        xId,
        ConstantsGen.INTEGER
      ),
      TestMessages.update(
        contextId,
        yId,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "-"
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("1234567890123456788")

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(5, 8), model.Position(5, 27)),
              "1000000000000.div 0"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      3,
      updatesOnlyFor = Set(xId, yId)
    ) should contain theSameElementsAs Seq(
      TestMessages.error(
        contextId,
        xId,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "div"
          )
        ),
        Api.ExpressionUpdate.Payload.DataflowError(Seq())
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "-"
          )
        ),
        Api.ExpressionUpdate.Payload.DataflowError(Seq())
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List(
      "(Error: (Arithmetic_Error.Error 'Cannot divide by zero.'))"
    )

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(5, 8), model.Position(5, 27)),
              "1000000000000.div 2"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      3,
      updatesOnlyFor = Set(xId, yId)
    ) should contain theSameElementsAs Seq(
      TestMessages.update(
        contextId,
        xId,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "div"
          )
        )
      ),
      TestMessages.update(
        contextId,
        yId,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "-"
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("499999999999")
  }

  it should "send updates when dataflow error changes in expression" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(75, 20)
    val yId        = metadata.addItem(104, 5)
    val mainResId  = metadata.addItem(114, 12)

    val code =
      """from Standard.Base import all
        |
        |type MyError1
        |type MyError2
        |
        |main =
        |    x = Error.throw MyError1
        |    y = x - 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.error(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("(Error: MyError1)")

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(6, 20), model.Position(6, 28)),
              "MyError2"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      TestMessages.error(
        contextId,
        xId,
        null,
        fromCache   = false,
        typeChanged = false,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId)),
        typeChanged = false
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        typeChanged = false,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("(Error: MyError2)")
  }

  it should "send updates when dataflow error changes in method" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val fooThrowId = metadata.addItem(70, 20)
    val xId        = metadata.addItem(107, 3)
    val yId        = metadata.addItem(119, 5)
    val mainResId  = metadata.addItem(129, 12)

    val code =
      """from Standard.Base import all
        |
        |type MyError1
        |type MyError2
        |
        |foo =
        |    Error.throw MyError1
        |
        |main =
        |    x = foo
        |    y = x - 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.error(
        contextId,
        xId,
        Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "foo")),
        Api.ExpressionUpdate.Payload.DataflowError(Seq(fooThrowId))
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(fooThrowId))
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("(Error: MyError1)")

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(6, 16), model.Position(6, 24)),
              "MyError2"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      TestMessages.error(
        contextId,
        xId,
        Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "foo")),
        fromCache   = false,
        typeChanged = false,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(fooThrowId))
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(fooThrowId)),
        typeChanged = false
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        typeChanged = false,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("(Error: MyError2)")
  }

  it should "return dataflow errors over warnings" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(46, 9)
    val yId        = metadata.addItem(64, 22)
    val mainResId  = metadata.addItem(91, 7)

    val code =
      """from Standard.Base import all
        |
        |main =
        |    x = [1, 2, 3]
        |    y = Warning.attach 'foo' x
        |    y.at 10
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(xId, code, "[1, 2, 3]")
    metadata.assertInCode(
      yId,
      code,
      "Warning.attach 'foo' x"
    )
    metadata.assertInCode(mainResId, code, "y.at 10")

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.update(contextId, xId, ConstantsGen.VECTOR),
      TestMessages.update(
        contextId,
        yId,
        ConstantsGen.VECTOR,
        payload = Api.ExpressionUpdate.Payload.Value(
          Some(
            Api.ExpressionUpdate.Payload.Value.Warnings(1, Some("foo"), false)
          )
        ),
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Warning",
              ConstantsGen.WARNING,
              "attach"
            )
          )
        )
      ),
      TestMessages.error(
        contextId,
        mainResId,
        methodCall = Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Vector",
            "Standard.Base.Data.Vector.Vector",
            "at"
          )
        ),
        Api.ExpressionUpdate.Payload.DataflowError(Seq(mainResId))
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()
  }

  it should "continue execution after thrown panics" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(60, 19, "aa")
    val yId        = metadata.addItem(88, 5)
    val mainResId  = metadata.addItem(98, 12)

    val code =
      """from Standard.Base import all
        |
        |type MyError
        |
        |main =
        |    x = Panic.throw MyError
        |    y = x - 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(mainResId, code, "IO.println y")

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.panic(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.Panic(
          "MyError",
          Seq(xId)
        ),
        Some("Standard.Base.Panic.Panic")
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "MyError",
          Seq(xId)
        )
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.IO",
            "Standard.Base.IO",
            "println"
          )
        ),
        Api.ExpressionUpdate.Payload.Panic(
          "MyError",
          Seq(xId)
        ),
        false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(5, 8), model.Position(5, 27)),
              "1234567890123456789"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )

    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      TestMessages.update(contextId, xId, ConstantsGen.INTEGER),
      TestMessages.update(
        contextId,
        yId,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "-"
          )
        )
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("1234567890123456788")
  }

  it should "continue execution after panics in expressions" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(46, 7)
    val yId        = metadata.addItem(62, 5)
    val mainResId  = metadata.addItem(72, 12)

    val code =
      """from Standard.Base import all
        |
        |main =
        |    x = 1 + foo
        |    y = x - 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      6
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `foo` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(3, 12), model.Position(3, 15))),
              None
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        xId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `foo` could not be found.",
          Seq(xId)
        )
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `foo` could not be found.",
          Seq(xId)
        )
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.IO",
            "Standard.Base.IO",
            "println"
          )
        ),
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `foo` could not be found.",
          Seq(xId)
        ),
        false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(3, 12), model.Position(3, 15)),
              "101"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      TestMessages.update(
        contextId,
        xId,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "+"
          )
        )
      ),
      TestMessages.update(
        contextId,
        yId,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "-"
          )
        )
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("101")
  }

  it should "continue execution after thrown exception" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(102, 40, "aa")
    val yId        = metadata.addItem(151, 11, "ab")

    val code =
      """from Standard.Base import all
        |polyglot java import java.lang.IllegalArgumentException
        |
        |main =
        |    x = Panic.throw IllegalArgumentException.new
        |    y = x.row_count
        |    y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.panic(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.Panic(
          "IllegalArgumentException",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "IllegalArgumentException",
          Seq(xId)
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()
  }

  it should "send updates when panic changes in expression" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(75, 20)
    val yId        = metadata.addItem(104, 5)
    val mainResId  = metadata.addItem(114, 12)

    val code =
      """from Standard.Base import all
        |
        |type MyError1
        |type MyError2
        |
        |main =
        |    x = Panic.throw MyError1
        |    y = x - 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.panic(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.Panic(
          "MyError1",
          Seq(xId)
        ),
        Some("Standard.Base.Panic.Panic")
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "MyError1",
          Seq(xId)
        )
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.IO",
            "Standard.Base.IO",
            "println"
          )
        ),
        Api.ExpressionUpdate.Payload.Panic(
          "MyError1",
          Seq(xId)
        ),
        false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(6, 20), model.Position(6, 28)),
              "MyError2"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      TestMessages.panic(
        contextId,
        xId,
        null,
        Api.ExpressionUpdate.Payload.Panic(
          "MyError2",
          Seq(xId)
        ),
        Some("Standard.Base.Panic.Panic")
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "MyError2",
          Seq(xId)
        ),
        builtin     = false,
        typeChanged = false
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.IO",
            "Standard.Base.IO",
            "println"
          )
        ),
        Api.ExpressionUpdate.Payload.Panic(
          "MyError2",
          Seq(xId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List()
  }

  it should "send updates when panic is resolved in method" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(71, 3)
    val yId        = metadata.addItem(83, 5)
    val mainResId  = metadata.addItem(93, 12)

    val code =
      """from Standard.Base import all
        |
        |foo =
        |    Panic.throw 9
        |
        |main =
        |    x = foo
        |    y = x + 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.panic(
        contextId,
        xId,
        Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "foo")),
        Api.ExpressionUpdate.Payload.Panic(
          "Integer",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.Panic(
          "Integer",
          Seq(xId)
        )
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.IO",
            "Standard.Base.IO",
            "println"
          )
        ),
        Api.ExpressionUpdate.Payload.Panic(
          "Integer",
          Seq(xId)
        ),
        false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(3, 4), model.Position(3, 17)),
              "10002 - 10000"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      TestMessages.update(
        contextId,
        xId,
        ConstantsGen.INTEGER,
        Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "foo")),
        fromCache   = false,
        typeChanged = true
      ),
      TestMessages
        .update(
          contextId,
          yId,
          ConstantsGen.INTEGER,
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Data.Numbers",
              ConstantsGen.INTEGER,
              "+"
            )
          ),
          false,
          typeChanged = true
        ),
      TestMessages
        .update(
          contextId,
          mainResId,
          ConstantsGen.NOTHING,
          typeChanged = true,
          methodCall = Some(
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.IO",
                "Standard.Base.IO",
                "println"
              )
            )
          )
        ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("3")
  }

  it should "send updates when NPE is resolved in method" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(146, 3, "aaa")

    val code =
      """from Standard.Base import all
        |polyglot java import java.lang.NullPointerException
        |
        |foo =
        |    Panic.throw NullPointerException.new
        |
        |main =
        |    x = foo
        |    x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(xId, code, "foo")

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      3
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.panic(
        contextId,
        xId,
        Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "foo")),
        Api.ExpressionUpdate.Payload.Panic(
          "NullPointerException",
          Seq(xId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()
  }

  it should "send updates when dataflow error is resolved in method" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val xId        = metadata.addItem(71, 3)
    val yId        = metadata.addItem(83, 5)
    val mainResId  = metadata.addItem(93, 12)

    val code =
      """from Standard.Base import all
        |
        |foo =
        |    Error.throw 9
        |
        |main =
        |    x = foo
        |    y = x + 1
        |    IO.println y
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(xId, code, "foo")
    metadata.assertInCode(yId, code, "x + 1")
    metadata.assertInCode(mainResId, code, "IO.println y")

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.error(
        contextId,
        xId,
        Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "foo")),
        Api.ExpressionUpdate.Payload.DataflowError(Seq())
      ),
      TestMessages.error(
        contextId,
        yId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq())
      ),
      TestMessages.update(
        contextId,
        mainResId,
        ConstantsGen.NOTHING,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.IO",
              "Standard.Base.IO",
              "println"
            )
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("(Error: 9)")

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(3, 4), model.Position(3, 17)),
              "10002 - 10000"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      3,
      updatesOnlyFor = Set(xId, yId)
    ) should contain theSameElementsAs Seq(
      TestMessages.update(
        contextId,
        xId,
        ConstantsGen.INTEGER,
        Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "foo")),
        fromCache   = false,
        typeChanged = true
      ),
      TestMessages
        .update(
          contextId,
          yId,
          ConstantsGen.INTEGER,
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Data.Numbers",
              ConstantsGen.INTEGER,
              "+"
            )
          ),
          false,
          typeChanged = true
        ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("3")
  }

  it should "not cache panics" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val newline    = "\n" // was: System.lineSeparator()

    val metadata   = new Metadata
    val xId        = metadata.addItem(15, 20)
    val mainResId  = metadata.addItem(40, 1)
    val x1Id       = metadata.addItem(40, 20)
    val mainRes1Id = metadata.addItem(65, 1)

    val code =
      """main =
        |    x = IO.println "MyError"
        |    x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `IO` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(1, 8), model.Position(1, 10))),
              None
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        xId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `IO` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `IO` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(0, 0), model.Position(0, 0)),
              s"import Standard.Base.IO$newline$newline"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      3
    ) should contain theSameElementsAs Seq(
      TestMessages.update(
        contextId,
        x1Id,
        ConstantsGen.NOTHING,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.IO",
            "Standard.Base.IO",
            "println"
          )
        )
      ),
      TestMessages.update(contextId, mainRes1Id, ConstantsGen.NOTHING),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("MyError")
  }

  it should "not cache panics (pretty print)" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val newline    = "\n" // was: System.lineSeparator()

    val metadata   = new Metadata
    val xId        = metadata.addItem(59, 20)
    val mainResId  = metadata.addItem(84, 1)
    val x1Id       = metadata.addItem(84, 20)
    val mainRes1Id = metadata.addItem(109, 1)

    val code =
      """from Standard.Base.Errors.Common import all
        |main =
        |    x = IO.println "MyError"
        |    x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionUpdate(
          contextId,
          Seq(
            Api.ExecutionResult.Diagnostic.error(
              "The name `IO` could not be found.",
              Some(mainFile),
              Some(model.Range(model.Position(2, 8), model.Position(2, 10))),
              None
            )
          )
        )
      ),
      TestMessages.panic(
        contextId,
        xId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `IO` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      TestMessages.panic(
        contextId,
        mainResId,
        Api.ExpressionUpdate.Payload.Panic(
          "Compile error: The name `IO` could not be found.",
          Seq(xId)
        ),
        builtin = false
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(0, 0), model.Position(0, 0)),
              s"import Standard.Base.IO$newline$newline"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      3
    ) should contain theSameElementsAs Seq(
      TestMessages.update(
        contextId,
        x1Id,
        ConstantsGen.NOTHING,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.IO",
            "Standard.Base.IO",
            "println"
          )
        )
      ),
      TestMessages.update(contextId, mainRes1Id, ConstantsGen.NOTHING),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual List("MyError")
  }

  it should "cache dataflow errors" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val newline    = "\n" // was: System.lineSeparator()

    val metadata   = new Metadata
    val xId        = metadata.addItem(111, 79)
    val mainResId  = metadata.addItem(195, 1)
    val mainRes1Id = metadata.addItem(209, 1)

    val code =
      """import Standard.Base.Error.Error
        |import Standard.Base.Errors.Illegal_Argument.Illegal_Argument
        |
        |main =
        |    x = Error.throw (Illegal_Argument.Error "The operation failed due to some reason.")
        |    x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnorePendingExpressionUpdates(
      4
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.error(
        contextId,
        xId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      TestMessages.error(
        contextId,
        mainResId,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(5, 4), model.Position(5, 5)),
              s"y = x - 1${newline}    y"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnorePendingExpressionUpdates(
      2
    ) should contain theSameElementsAs Seq(
      TestMessages.error(
        contextId,
        mainRes1Id,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(xId))
      ),
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq()
  }

  it should "not return cached method pointer when node panics" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"

    val metadata    = new Metadata
    val operator1Id = metadata.addItem(54, 17)

    val code =
      """from Standard.Base import all
        |
        |main =
        |    operator1 = Main.function1 42
        |    operator1
        |
        |function1 x = x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnoreStdLib(3) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.update(
        contextId,
        operator1Id,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(moduleName, moduleName, "function1")
        )
      ),
      context.executionComplete(contextId)
    )

    // Modify the file
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(3, 29), model.Position(3, 30)),
              "2"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnoreStdLib(3) should contain theSameElementsAs Seq(
      TestMessages.pending(contextId, operator1Id),
      TestMessages.panic(
        contextId,
        operator1Id,
        Api.ExpressionUpdate.Payload.Panic(
          "Method `function2` of type Main could not be found.",
          Seq(operator1Id)
        )
      ),
      context.executionComplete(contextId)
    )
  }

  it should "return failure result after stack overflow errors" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"

    val metadata = new Metadata

    val code =
      """from Standard.Base import all
        |
        |main =
        |    operator1 = Main.function1 0
        |    operator1
        |
        |function1 x =
        |    y = function1 x+1
        |    y-1
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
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
    context.receiveNIgnoreStdLib(2) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(
        Api.ExecutionFailed(
          contextId,
          Api.ExecutionResult.Failure("StackOverflowError", None)
        )
      )
    )
  }

  /** Runs a `main` that catches the panic of a call, and returns what the
    * caller of `Panic.catch` got.
    *
    * The panic is raised by an expression with an id, so the instrument turns
    * it into a `PanicSentinel` value; the call has to hand that value on to
    * `Panic.catch` as it is.
    *
    * @param definitions the lines of `main` before the call
    * @param call the call that panics
    */
  private def caughtPanicOf(definitions: String, call: String): List[String] = {
    val panic    = "Panic.throw \"boom\""
    val catching = s"Panic.catch Any ($call) (_-> 'caught')"
    val code =
      "from Standard.Base import all\n\nmain =\n" +
      definitions.linesIterator.map("    " + _ + "\n").mkString +
      s"    result = $catching\n" +
      "    IO.println result\n"
    runWithIds(code, Seq(panic, catching))._2 shouldEqual None
    context.consumeOut
  }

  /** Runs `main` of a program.
    *
    * @param code the program
    * @param snippets the texts to give an id, each at its first occurrence
    * @return the context, and why the run failed, if it did
    */
  private def runWithIds(
    code: String,
    snippets: Seq[String]
  ): (UUID, Option[Api.ExecutionResult]) = {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    for (snippet <- snippets) {
      metadata.addItem(code.indexOf(snippet), snippet.length)
    }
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
    (contextId, failureOfRun())
  }

  /** Waits for the end of a run and returns why it failed, if it did. */
  private def failureOfRun(): Option[Api.ExecutionResult] =
    Iterator
      .continually(context.receiveWithTimeout(60))
      .map(_.getOrElse(fail("the run did not end")))
      .collectFirst {
        case Api.Response(_, Api.ExecutionComplete(_))       => None
        case Api.Response(_, Api.ExecutionFailed(_, reason)) => Some(reason)
      }
      .flatten

  private val panickingFunction =
    """g x = if x == 1 then Panic.throw "boom" else 0
      |f = Warning.attach "w" g""".stripMargin.replace("\r\n", "\n")

  // the compiler failed on such a body, and no edit after it was ever run
  it should "run a program with a function that is only documented, and the edits after it (#1133)" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val code =
      """from Standard.Base import all
        |
        |foo =
        |    ## d
        |
        |main =
        |    IO.println foo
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
    context.receiveNIgnoreExpressionUpdates(2) should contain(
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("Nothing")

    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(4, 0), model.Position(4, 0)),
              "    42\n"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    context.receiveNIgnoreExpressionUpdates(1) should contain(
      context.executionComplete(contextId)
    )
    context.consumeOut shouldEqual Seq("42")
  }

  it should "catch a panic of a function without a warning" in {
    caughtPanicOf(panickingFunction, "g 1") shouldEqual List("caught")
  }

  it should "catch a panic of a function with a warning" in {
    caughtPanicOf(panickingFunction, "f 1") shouldEqual List("caught")
  }

  it should "catch a panic of a function with a warning called through others" in {
    val hops = "\nh x =\n    y = f x\n    y\nk x =\n    y = h x\n    y"
    caughtPanicOf(panickingFunction + hops, "k 1") shouldEqual List("caught")
  }

  it should "catch a panic of a function with a warning reached by one tail call" in {
    val hops = "\nh x = @Tail_Call f x"
    caughtPanicOf(panickingFunction + hops, "h 1") shouldEqual List("caught")
  }

  it should "catch a panic of a function with a warning reached by two tail calls" in {
    val hops = "\nh x = @Tail_Call f x\nk x = @Tail_Call h x"
    caughtPanicOf(panickingFunction + hops, "k 1") shouldEqual List("caught")
  }

  it should "catch a panic of a method called on a value with a warning" in {
    val function = "g x = if x == 1 then Panic.throw \"boom\" else 0"
    caughtPanicOf(
      function,
      "(Warning.attach \"w\" 1) |> g"
    ) shouldEqual List("caught")
  }

  it should "not cache the panic of a function with a warning" in {
    val code =
      """from Standard.Base import all
        |
        |main =
        |    g x =
        |        IO.println "called"
        |        if x == 1 then Panic.throw "boom" else 0
        |    f = Warning.attach "w" g
        |    result = f 1
        |    result""".stripMargin.replace("\r\n", "\n")
    // the right-hand side of a binding: the cache keeps its value
    val (contextId, _) =
      runWithIds(code, Seq("Panic.throw \"boom\"", "f 1"))
    context.consumeOut shouldEqual List("called")

    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    failureOfRun()
    context.consumeOut shouldEqual List("called")
  }

  it should "catch a panic in a branch of a case on a value with a warning" in {
    val function =
      """g x = case Warning.attach "w" x of
        |    1 -> Panic.throw "boom"
        |    _ -> 0""".stripMargin.replace("\r\n", "\n")
    caughtPanicOf(function, "g 1") shouldEqual List("caught")
  }

  // Note [Two Exports Of One Name] in ExportsResolution
  it should "report a conflict of two exports while an edit of another module makes one" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"

    def main(text: String) =
      s"""from Standard.Base import IO
         |from project.B import Z
         |
         |main = IO.println "$text "+Z.name
         |""".stripMargin.linesIterator.mkString("\n")
    val ownZ  = "type Z\n    name = \"Z of C\"\n"
    val sameZ = "export project.A.Z\n"
    val bCode = "export project.A.Z\nfrom project.C export Z\n"
    val files = Seq(
      "A" -> "type Z\n    name = \"Z of A\"\n",
      "B" -> bCode,
      "C" -> sameZ,
      "D" -> "type Z\n    name = \"Z of D\"\n"
    ).map { case (name, code) => context.writeInSrcDir(name, code) -> code }
    val bFile    = files(1)._1
    val cFile    = files(2)._1
    val mainFile = context.writeMain(main("0"))

    def complete(): Seq[Api.ExecutionResult.Diagnostic] = {
      val messages = Iterator
        .continually(context.receive)
        .takeWhile(_.isDefined)
        .flatten
        .map(_.payload)
      val diagnostics = Seq.newBuilder[Api.ExecutionResult.Diagnostic]
      messages.find {
        case Api.ExecutionUpdate(_, more) => diagnostics ++= more; false
        case Api.ExecutionFailed(_, why)  => fail(why.toString)
        case _: Api.ExecutionComplete     => true
        case _                            => false
      } shouldBe defined
      diagnostics.result()
    }
    def edit(file: File, from: String, to: String): Unit = {
      val lines = from.split("\n", -1)
      context.send(
        Api.Request(
          Api.EditFileNotification(
            file,
            Seq(
              TextEdit(
                model.Range(
                  model.Position(0, 0),
                  model.Position(lines.length - 1, lines.last.length)
                ),
                to
              )
            ),
            execute = true,
            idMap   = None
          )
        )
      )
    }
    // B is not compiled again, so nobody is told of its errors
    def conflictsOfB: List[String] = {
      val ensoContext = context.context
        .getBindings(LanguageInfo.ID)
        .invokeMember(MethodNames.TopScope.LEAK_CONTEXT)
        .asHostObject[EnsoContext]()
      val ir = ensoContext.findModule("Enso_Test.Test.B").get.getIr
      ir.getDiagnostics.toList.map(_.message(_ => "?"))
    }

    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive.map(_.payload) shouldEqual Some(
      Api.CreateContextResponse(contextId)
    )
    files.foreach { case (file, code) =>
      context.send(Api.Request(requestId, Api.OpenFileRequest(file, code)))
    }
    // the files are known before the module that imports them is compiled
    files.foreach { _ =>
      context.receive.map(_.payload) shouldEqual Some(Api.OpenFileResponse)
    }
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, main("0")))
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
    complete()
    context.consumeOut shouldEqual List("0 Z of A")

    // B has not changed, but its two exports are no longer the same type
    edit(cFile, sameZ, ownZ)
    complete()
    context.consumeOut
    edit(mainFile, main("0"), main("1"))
    complete()
    context.consumeOut shouldEqual List("1 Z of A")
    conflictsOfB should have length 1
    conflictsOfB.head should include(
      "the type `Enso_Test.Test.A.Z` and the type `Enso_Test.Test.C.Z`"
    )

    edit(cFile, ownZ, sameZ)
    complete()
    context.consumeOut
    edit(mainFile, main("1"), main("2"))
    complete()
    context.consumeOut shouldEqual List("2 Z of A")
    conflictsOfB shouldBe empty

    // the module with the exports itself
    val conflict = bCode + "export project.D.Z\n"
    edit(bFile, bCode, conflict)
    val diagnostics =
      complete().filter(_.message.exists(_.contains("as two things")))
    diagnostics.map(_.kind) shouldEqual Seq(Api.DiagnosticType.Error)
    diagnostics.head.location shouldEqual Some(
      model.Range(model.Position(2, 17), model.Position(2, 18))
    )
    context.consumeOut should contain("2 Z of A")
    edit(bFile, conflict, bCode)
    complete().filter(
      _.message.exists(_.contains("as two things"))
    ) shouldBe empty
    context.consumeOut shouldEqual List("2 Z of A")
  }

  it should "report on its node that only a module holds a name (#1179)" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"
    val metadata   = new Metadata
    val code =
      """from Enso_Test.Test.Mod import Mod
        |
        |main =
        |    x = Mod.Other
        |    y = x.to_text
        |    y
        |""".stripMargin.linesIterator.mkString("\n")
    val xId      = metadata.addItem(code.indexOf("Mod.Other"), 9)
    val yId      = metadata.addItem(code.indexOf("x.to_text"), 9)
    val contents = metadata.appendToCode(code)
    val modContents =
      """type Mod
        |    fixed = "mod"
        |
        |type Other
        |    sv = "other"
        |""".stripMargin.linesIterator.mkString("\n")
    val modFile  = context.writeInSrcDir("Mod", modContents)
    val mainFile = context.writeMain(contents)

    /** The last update of each expression in the messages of a run. */
    def updatesOfRun(): Map[UUID, Api.ExpressionUpdate.Payload] = {
      val responses = Iterator
        .continually(context.receiveWithTimeout(60))
        .takeWhile(response =>
          !response.contains(context.executionComplete(contextId))
        )
        .map(_.getOrElse(fail("The run did not complete")))
        .toList
      responses
        .collect { case Api.Response(_, Api.ExpressionUpdates(_, updates)) =>
          updates
        }
        .flatten
        .filterNot(_.payload.isInstanceOf[Api.ExpressionUpdate.Payload.Pending])
        .map(update => update.expressionId -> update.payload)
        .toMap
    }

    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    Seq(modFile -> modContents, mainFile -> contents).foreach {
      case (file, text) =>
        context.send(Api.Request(requestId, Api.OpenFileRequest(file, text)))
        context.receive shouldEqual Some(
          Api.Response(Some(requestId), Api.OpenFileResponse)
        )
    }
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

    val broken = updatesOfRun()
    Seq(xId, yId).foreach { id =>
      broken.get(id) match {
        case Some(panic: Api.ExpressionUpdate.Payload.Panic) =>
          panic.message should include("`Other` is not part of it")
        case other => fail(s"No compile error on the node: $other")
      }
    }

    // Correct the name: `x = Mod.Other` becomes `x = Mod.fixed`.
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(3, 12), model.Position(3, 17)),
              "fixed"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )

    val corrected = updatesOfRun()
    Seq(xId, yId).foreach { id =>
      corrected.get(id) match {
        case Some(_: Api.ExpressionUpdate.Payload.Value) =>
        case other =>
          fail(s"The error was not cleared from the node: $other")
      }
    }
  }

}
