package org.enso.interpreter.test.instrument

import org.enso.interpreter.test.Metadata
import org.enso.common.LanguageInfo
import org.enso.common.MethodNames
import org.enso.common.RuntimeOptions
import org.enso.logger.ObservedMessage
import org.enso.interpreter.runtime.EnsoContext
import org.enso.interpreter.runtime.`type`.ConstantsGen
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.{
  InvalidatedExpressions,
  MethodCall,
  MethodPointer
}
import org.enso.runtime.utils.ThreadUtils
import org.enso.text.{ContentVersion, Sha3_224VersionCalculator}
import org.enso.text.editing.model
import org.enso.testkit.{DebugSpec, FlakySpec}
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.LoggerFactory

import java.io.{ByteArrayOutputStream, File}
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.{ConcurrentLinkedQueue, CountDownLatch, TimeUnit}
import java.util.logging.Level
import scala.collection.mutable.ListBuffer

@scala.annotation.nowarn("msg=multiarg infix syntax")
class RuntimeAsyncCommandsTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach
    with DebugSpec
    with FlakySpec
    with org.enso.testkit.ReportLogsOnFailure {

  // === Test Utilities =======================================================

  var context: TestContext = _

  object Visualization {

    val metadata = new Metadata("from Standard.Base import to_text\n\n")

    val code =
      metadata.appendToCode(
        """
          |encode x = (x + 1).to_text
          |""".stripMargin.linesIterator.mkString("\n")
      )

  }

  class SynchronizedByteArrayOutputStream extends ByteArrayOutputStream {
    private val monitor = new Object
    override def write(b: Array[Byte], off: Int, len: Int): Unit = {
      monitor.synchronized {
        super.write(b, off, len)
        monitor.notifyAll()
      }
    }

    override def write(b: Int): Unit = {
      monitor.synchronized {
        super.write(b)
        monitor.notifyAll()
      }
    }

    def awaitOnText(expected: String*): Boolean = {
      awaitOnText(true, expected: _*)
    }

    def awaitOnText(exact: Boolean, expected: String*): Boolean =
      await(10, exact, expected.toList)

    /** Waits for the program to say that it has started.
      *
      * It is compiled first, and perhaps the standard library with it, which
      * takes long on a loaded machine. That line is the signal; the limit only
      * ends a test whose program never starts.
      */
    def awaitStart(exact: Boolean = true): Boolean =
      await(120, exact, List("started"))

    private def await(
      seconds: Long,
      exact: Boolean,
      expected: List[String]
    ): Boolean = {
      val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds)
      def received = {
        val out = readOutAsList()
        if (exact) out == expected else expected.forall(out.contains)
      }
      monitor.synchronized {
        var left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
        while (!received && left > 0) {
          monitor.wait(left)
          left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
        }
        val result = received
        reset()
        result
      }
    }

    def expectNoOutput(): Boolean = {
      monitor.synchronized {
        readOutAsList() == Nil
      }
    }

    private def readOutAsList(): List[String] = {
      val result = toString
      result.linesIterator.toList
    }

  }

  class TestContext(packageName: String)
      extends InstrumentTestContext(packageName) {
    val out: SynchronizedByteArrayOutputStream =
      new SynchronizedByteArrayOutputStream()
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
        .option(RuntimeOptions.ENABLE_PROJECT_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_PROGRESS_REPORT, "false")
        .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_EXECUTION_TIMER, "false")
        .option(
          RuntimeOptions.DISABLE_IR_CACHES,
          InstrumentTestContext.DISABLE_IR_CACHE
        )
        .option(RuntimeServerInfo.ENABLE_OPTION, "true")
        .option(RuntimeOptions.INTERACTIVE_MODE, "true")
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
      try {
        context.close()
      } catch {
        case e: IllegalStateException =>
          val msg = ThreadUtils.dumpAllStacktraces(
            "Thread dump on failure to close test Instrument Context:"
          )
          println(msg)
          throw e
      }
      context.out.reset()
      context = null
    }
  }

  it should "interrupt stopped execution context" in {
    val moduleName = "Enso_Test.Test.Main"
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()

    val metadata = new Metadata
    val code =
      """main = "Hello World!"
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
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, "Enso_Test.Test.Main", "main"),
      None,
      Vector()
    )
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item1))
    )
    context.receiveNIgnoreExpressionUpdates(
      2
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      context.executionComplete(contextId)
    )

    // interrupt
    context.send(
      Api.Request(requestId, Api.InterruptContextRequest(contextId))
    )
    context.receiveNIgnoreExpressionUpdates(
      1
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.InterruptContextResponse(contextId))
    )
  }

  it should "interrupt running execution context" taggedAs Flaky in {
    val moduleName = "Enso_Test.Test.Main"
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()

    val metadata = new Metadata
    val code =
      """from Standard.Base import all
        |polyglot java import java.lang.Thread
        |
        |loop n s=0 =
        |    if s > n then s else
        |        Thread.sleep 100
        |        @Tail_Call loop n s+1
        |
        |main =
        |    IO.println "started"
        |    loop 200
        |    IO.println "done"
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
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, "Enso_Test.Test.Main", "main"),
      None,
      Vector()
    )
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item1))
    )
    context.receiveNIgnoreExpressionUpdates(
      1
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId))
    )

    // wait for program to start
    val isProgramStarted = context.out.awaitStart()
    if (!isProgramStarted) {
      fail("Program start timed out")
    }

    // interrupt
    context.send(
      Api.Request(requestId, Api.InterruptContextRequest(contextId))
    )
    val responses = context.receiveNIgnoreExpressionUpdates(
      2
    )
    responses.length shouldEqual 2
    responses should contain(
      Api.Response(requestId, Api.InterruptContextResponse(contextId))
    )

    val failures =
      responses.filter(_.payload.isInstanceOf[Api.ExecutionComplete])
    failures.length shouldEqual 1

    context.out.expectNoOutput() shouldBe true
  }

  it should "recompute expression in context after interruption" in {
    val moduleName = "Enso_Test.Test.Main"
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()

    val metadata = new Metadata
    val idOut    = metadata.addItem(179, 17, "aa")

    val code =
      """from Standard.Base import all
        |from Standard.Base.Runtime.Context import Input, Output
        |polyglot java import java.lang.Thread
        |
        |main =
        |    IO.println "started"
        |    loop 10
        |    out = Output.is_enabled
        |    IO.println out
        |
        |loop n=0 s=0 =
        |    if (s > n) then s else
        |        Thread.sleep 100
        |        loop n s+1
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
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, moduleName, "main"),
      None,
      Vector()
    )
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item1))
    )
    context.receiveNIgnoreStdLib(
      3
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.update(
        contextId,
        idOut,
        ConstantsGen.BOOLEAN,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Runtime",
              "Standard.Base.Runtime.Context",
              "is_enabled"
            ),
            Vector()
          )
        )
      ),
      context.executionComplete(contextId)
    )
    context.out.awaitOnText("started", "False")

    // recompute
    context.send(
      Api.Request(
        requestId,
        Api.RecomputeContextRequest(
          contextId,
          None,
          None,
          Seq(
            Api.ExpressionConfig(idOut, Some(Api.ExecutionEnvironment.Live()))
          )
        )
      )
    )

    val responses = context.receiveNIgnorePendingExpressionUpdates(1)
    responses should contain(
      Api.Response(requestId, Api.RecomputeContextResponse(contextId))
    )

    // wait for program to start and interrupt
    val isProgramStarted = context.out.awaitStart()
    if (!isProgramStarted) {
      fail("Program start timed out")
    }
    context.out.expectNoOutput()

    // trigger re-computation
    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            model.TextEdit(
              model.Range(model.Position(10, 7), model.Position(10, 8)),
              "0"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    val responses1 = context.receiveNIgnorePendingExpressionUpdates(2)
    responses1 should contain allOf (
      TestMessages.update(
        contextId,
        idOut,
        ConstantsGen.BOOLEAN,
        fromCache   = false,
        typeChanged = false,
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Runtime",
              "Standard.Base.Runtime.Context",
              "is_enabled"
            ),
            Vector()
          )
        )
      ),
      context.executionComplete(contextId)
    )
    // It's possible that ExecutionComplete is from RecomputeContext not from EditFileNotification.
    // If that's the case, then there might be a race in the output produced by the program.
    val reallyFinished = context.out.awaitOnText(exact = false, "True")
    reallyFinished shouldBe true
  }

  it should "interrupt running execution context without sending Panic in expression updates" in {
    val moduleName = "Enso_Test.Test.Main"
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()

    val metadata = new Metadata
    val vId      = metadata.addItem(192, 7)
    val code =
      """from Standard.Base import all
        |polyglot java import java.lang.Thread
        |
        |loop n s=0 =
        |    if s > n then s else
        |        Thread.sleep 100
        |        loop n s+1
        |
        |main =
        |    IO.println "started"
        |    v = loop 50
        |    v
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
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, "Enso_Test.Test.Main", "main"),
      None,
      Vector()
    )
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item1))
    )
    context.receiveNIgnoreExpressionUpdates(
      1
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId))
    )

    // wait for program to start
    val isProgramStarted = context.out.awaitStart()
    if (!isProgramStarted) {
      fail("Program start timed out")
    }

    // recompute/interrupt
    context.send(
      Api.Request(
        requestId,
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    val responses = context.receiveNIgnoreStdLib(3)

    responses should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
      TestMessages.update(
        contextId,
        vId,
        "Standard.Base.Data.Numbers.Integer",
        methodCall = Some(
          MethodCall(
            MethodPointer("Enso_Test.Test.Main", "Enso_Test.Test.Main", "loop"),
            Vector(1)
          )
        )
      ),
      context.executionComplete(contextId)
    )
  }

  it should "not interrupt running execution context in Live mode" in {
    val moduleName = "Enso_Test.Test.Main"
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()

    val metadata = new Metadata
    val code =
      """from Standard.Base import all
        |polyglot java import java.lang.Thread
        |
        |loop n s=0 =
        |    if s > n then s else
        |        Thread.sleep 100
        |        loop n s+1
        |
        |main =
        |    IO.println "started"
        |    v = loop 50
        |    IO.println "finished"
        |    v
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
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, "Enso_Test.Test.Main", "main"),
      None,
      Vector()
    )
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item1))
    )
    context.receiveNIgnoreExpressionUpdates(
      1
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId))
    )

    // wait for program to start
    val isProgramStarted = context.out.awaitStart()
    if (!isProgramStarted) {
      fail("Program start timed out")
    }

    val responses1 = context.receiveNIgnoreExpressionUpdates(
      1
    )
    responses1 should contain theSameElementsAs Seq(
      context.executionComplete(contextId)
    )
    context.out.awaitOnText("finished") shouldBe true

    // set execution environment
    context.send(
      Api.Request(
        requestId,
        Api.RecomputeContextRequest(
          contextId,
          expressions          = None,
          executionEnvironment = Some(Api.ExecutionEnvironment.Live()),
          expressionConfigs    = Seq.empty
        )
      )
    )

    // wait for program to start
    val isProgramStarted2 = context.out.awaitStart()
    if (!isProgramStarted2) {
      fail("Second program start timed out, when in `live` mode")
    }

    context.send(
      Api.Request(
        Api.EditFileNotification(
          mainFile,
          Seq(
            model.TextEdit(
              model.Range(model.Position(9, 23), model.Position(9, 23)),
              "?"
            ),
            model.TextEdit(
              model.Range(model.Position(11, 24), model.Position(11, 24)),
              "?"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )

    // recompute
    val responses = context.receiveN(
      5
    )
    responses should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
      Api.Response(None, Api.ExecutionUpdate(contextId, Seq())),
      context.executionComplete(contextId),
      Api.Response(None, Api.ExecutionUpdate(contextId, Seq())),
      context.executionComplete(contextId)
    )
    context.out.awaitOnText(exact = true, "finished\nstarted?\nfinished?")
  }

  it should "interrupt running execution context without sending Panic in visualization updates" in {
    val contextId        = UUID.randomUUID()
    val requestId        = UUID.randomUUID()
    val visualizationId1 = UUID.randomUUID()
    val visualizationId2 = UUID.randomUUID()
    val moduleName       = "Enso_Test.Test.Main"
    val metadata         = new Metadata("import Standard.Base.Data.Numbers\n\n")

    val visualizationFile =
      context.writeInSrcDir("Visualization", Visualization.code)

    val idOp1 = metadata.addItem(203, 7)
    val idOp2 = metadata.addItem(227, 13)

    val code =
      """from Standard.Base import all
        |
        |polyglot java import java.lang.Thread
        |
        |loop n s=0 =
        |    if (s > n) then s else
        |        Thread.sleep 100
        |        loop n s+1
        |
        |main =
        |    IO.println "started"
        |    operator1 = loop 10
        |    operator2 = operator1 + 1
        |    operator2
        |
        |fun1 x = x.to_text
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // Open visualizations
    context.send(
      Api.Request(
        requestId,
        Api.OpenFileRequest(
          visualizationFile,
          Visualization.code
        )
      )
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )

    // Open the new file
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )

    // push main
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, moduleName, "main"),
      None,
      Vector()
    )
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item1))
    )
    var isProgramStarted = context.out.awaitStart()
    if (!isProgramStarted) {
      fail("Program start timed out")
    }

    // attach visualizations to both expressions
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId2,
          idOp2,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(
              "Enso_Test.Test.Visualization",
              "x -> encode x",
              Vector()
            ),
            "Enso_Test.Test.Visualization"
          )
        )
      )
    )
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId1,
          idOp1,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(
              "Enso_Test.Test.Visualization",
              "x -> encode x",
              Vector()
            ),
            "Enso_Test.Test.Visualization"
          )
        )
      )
    )

    val response1 = context.receiveNIgnoreExpressionUpdates(
      6,
      timeoutSeconds = 20
    )
    response1 should contain allOf (
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      Api.Response(requestId, Api.VisualizationAttached()),
      context.executionComplete(contextId)
    )
    response1
      .map(_.payload)
      .count(_.isInstanceOf[Api.VisualizationAttached]) should be(2)
    response1
      .map(_.payload)
      .count(_.isInstanceOf[Api.VisualizationUpdate]) should be(2)

    context.send(
      Api.Request(
        requestId,
        Api.RecomputeContextRequest(
          contextId,
          Some(InvalidatedExpressions.Expressions(Vector(idOp1, idOp2), "")),
          None,
          Seq()
        )
      )
    )
    isProgramStarted = context.out.awaitStart(exact = false)
    if (!isProgramStarted) {
      fail("Program start timed out")
    }

    // Trigger interruption
    context.send(
      Api.Request(requestId, Api.InterruptContextRequest(contextId))
    )
    val response2 = context.receiveNIgnoreExpressionUpdates(
      5,
      timeoutSeconds = 20
    )
    response2 should contain allOf (
      Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
      Api.Response(requestId, Api.InterruptContextResponse(contextId)),
      context.executionComplete(contextId)
    )

    val failure = response2.collectFirst({
      case Api.Response(None, Api.VisualizationEvaluationFailed(_, msg, _)) =>
        msg
    })
    failure should be(Symbol("empty"))
  }

  it should "execute mutliple expressions in the local scope" in {
    val contextId       = UUID.randomUUID()
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()
    val moduleName      = "Enso_Test.Test.Main"
    val metadata = new Metadata(
      "import Standard.Base.Data.Numbers\nfrom Standard.Base import to_text\n\n"
    )

    val idOp1  = metadata.addItem(23, 2)
    val idOp2  = metadata.addItem(42, 13)
    val idMain = metadata.addItem(6, 63)

    val code =
      """main =
        |    operator1 = 42
        |    operator2 = operator1 + 1
        |    operator2
        |
        |fun1 x = x.to_text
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
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer(moduleName, moduleName, "main"),
      None,
      Vector()
    )
    context.send(
      Api.Request(requestId, Api.PushContextRequest(contextId, item1))
    )
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.update(contextId, idOp1, ConstantsGen.INTEGER),
      TestMessages.update(
        contextId,
        idOp2,
        ConstantsGen.INTEGER,
        Api.MethodCall(
          Api.MethodPointer(
            "Standard.Base.Data.Numbers",
            ConstantsGen.INTEGER,
            "+"
          )
        )
      ),
      TestMessages.update(contextId, idMain, ConstantsGen.INTEGER),
      context.executionComplete(contextId)
    )

    // execute expressions
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          idOp2,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.InFrame("fun1 operator1"),
            ""
          )
        )
      )
    )
    // execute expressions
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          idMain,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.InFrame("fun1 operator1+operator2"),
            ""
          )
        )
      )
    )
    val executeExpressionResponses =
      context.receiveNIgnoreExpressionUpdates(5)

    executeExpressionResponses.collect {
      case msg @ Api.Response(_, Api.VisualizationAttached()) => msg
    } should have length 2

    val repliesData = executeExpressionResponses.collect {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(
                `visualizationId`,
                `contextId`,
                _
              ),
              data
            )
          ) =>
        data
    }
    repliesData.map(new String(_)).sorted shouldEqual List("42", "85")
  }

  // === An aborted execution compiles nothing (#1001) =======================

  /** Runs `body` while `onMessage` gets every message a logger logs, on the
    * thread that logs it: a message can hold that thread.
    */
  private def observing[T](
    name: String
  )(onMessage: String => Unit)(body: => T): T = {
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

  private def onGuestThread: Boolean =
    Thread.currentThread().getName.contains("guest-code")

  /** Waits until something holds, and says whether it did in time. */
  private def comesToHold(what: => Boolean): Boolean = {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
    while (!what && System.nanoTime() < deadline) Thread.sleep(10)
    what
  }

  private def isInThread(name: String)(
    accepts: Seq[String] => Boolean
  ): Boolean =
    Thread.getAllStackTraces.entrySet().stream().anyMatch { entry =>
      entry.getKey.getName.contains(name) && accepts(
        entry.getValue.toSeq.map(e => s"${e.getClassName}.${e.getMethodName}")
      )
    }

  /** Whether a job waits, in the given method, for a guest task. */
  private def doesJobWaitIn(method: String): Boolean =
    isInThread("job-pool") { frames =>
      frames.exists(_.endsWith("CompletableFuture.get")) &&
      frames.exists(_.contains(method))
    }

  /** Whether the guest thread waits for a task: it has none left. */
  private def isGuestIdle: Boolean = {
    def isIdleNow = isInThread("guest-code") { frames =>
      frames.exists(_.endsWith("ThreadPoolExecutor.getTask")) &&
      frames.exists(_.contains("DelayedWorkQueue.take"))
    }
    // not only on its way through the queue to the next one
    isIdleNow && { Thread.sleep(20); isIdleNow }
  }

  private val main = "Enso_Test.Test.Main"

  /** What the helpers below have received since the program was started. */
  private val received = ListBuffer[Api.Response]()

  /** Receives until a message is accepted, and says whether one was in time. */
  private def receiveUntil(accepts: Api.Response => Boolean): Boolean =
    Iterator
      .continually(context.receiveWithTimeout(30))
      .takeWhile(_.isDefined)
      .flatten
      .exists { response =>
        received += response
        accepts(response)
      }

  /** What an [[encounter]] of a compilation and the guest thread gave. */
  private case class Encounter(
    compiledOnGuest: Seq[String],
    failures: Seq[String],
    completed: Boolean
  ) {

    /** What the guest thread did comes first: a compilation there can also
      * hold up the job's, and the execution after it.
      */
    def shouldBeOfTheJobAlone(): Unit = {
      compiledOnGuest shouldBe empty
      failures shouldBe empty
      completed shouldBe true
    }
  }

  /** Aborts the execution there is, by a recompute, while the metadata of the
    * nodes waits to be compiled: that compilation then takes the lock. Stops
    * it half way, and lets the guest thread go on with the tasks it has.
    *
    * The interleaving that put both on one IR: the job stops where the guest
    * thread is to meet it (1); the guest thread parses the module too and stops
    * before it resolves the imports (2); the job runs the typing passes and
    * takes the module's IR for the passes over the method bodies (3); the guest
    * thread goes on with that IR (4); and then the job. If the guest thread
    * compiles nothing, the job goes on when that thread has no task left.
    *
    * @param parsed whether the job stops just after the module is parsed, or
    *               just before, while it still counts as compiled
    * @param release lets the guest thread go on
    */
  private def encounter(contextId: UUID, idMap: model.IdMap, parsed: Boolean)(
    release: => Unit
  ): Encounter = {
    sendMetadata(idMap)
    val jobStopped      = new CountDownLatch(1)
    val released        = new CountDownLatch(1)
    val guestParsed     = new CountDownLatch(1)
    val jobTyped        = new CountDownLatch(1)
    val guestDone       = new CountDownLatch(1)
    val compiledOnGuest = new ConcurrentLinkedQueue[String]()
    val failures        = new ConcurrentLinkedQueue[String]()
    var completed       = false
    def stopJob(): Unit =
      if (jobStopped.getCount > 0) {
        jobStopped.countDown()
        val _ = comesToHold(
          guestParsed.getCount == 0 || released.getCount == 0 && isGuestIdle
        )
      }
    observing("org.enso.interpreter.instrument.job.EnsureCompiledJob") {
      message =>
        if (message.startsWith("Error while")) {
          val _ = failures.add(message)
        }
    } {
      observing("org.enso.compiler.phase.ImportResolver") { message =>
        if (message == s"ANALYZE of $main") {
          if (onGuestThread) {
            val _ = compiledOnGuest.add(message)
            guestParsed.countDown()
            val _ = comesToHold(jobTyped.getCount == 0)
          } else if (parsed) stopJob()
        }
      } {
        observing("org.enso.compiler.pass.PassManager") { message =>
          if (message.startsWith(s"runPassesOnModule[$main@")) {
            if (onGuestThread) {
              val _ = compiledOnGuest.add(message)
              if (message.contains("AFTER_STATIC_PASSES")) {
                guestDone.countDown()
              }
            } else if (!parsed && jobStopped.getCount > 0) {
              stopJob()
            } else if (
              message.contains("AFTER_GLOBAL_TYPES") &&
              jobTyped.getCount > 0
            ) {
              jobTyped.countDown()
              if (guestParsed.getCount == 0) {
                val _ = comesToHold(guestDone.getCount == 0 || isGuestIdle)
              }
            }
          }
        } {
          recompute(contextId)
          jobStopped.await(30, TimeUnit.SECONDS) shouldBe true
          release
          released.countDown()
          completed = completes(contextId)
        }
      }
    }
    import scala.jdk.CollectionConverters._
    Encounter(
      compiledOnGuest.asScala.toSeq,
      failures.asScala.toSeq,
      completed
    )
  }

  /** Opens a program that computes `x`, prints `started` and then waits for the
    * latch `async-latch`, and pushes its `main`, whose execution waits there.
    *
    * @return the text of the program, and its id map, as the IDE sends it with
    *         the metadata: one id, of the value of `x`
    */
  private def startWaitingProgram(contextId: UUID): (String, model.IdMap) = {
    val requestId = UUID.randomUUID()
    val code =
      """from Standard.Base import all
        |polyglot java import java.lang.System as Java_System
        |
        |main =
        |    x = 1 + 1
        |    IO.println "started"
        |    await_latch
        |    x + 1
        |
        |show x = x.to_text
        |
        |await_latch =
        |    latch = Java_System.getProperties.get "async-latch"
        |    if latch.is_nothing.not then Polyglot.invoke latch "await" []
        |""".stripMargin.linesIterator.mkString("\n")
    val at       = code.indexOf("1 + 1")
    val metadata = new Metadata
    val id       = metadata.addItem(at, "1 + 1".length)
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
            Api.MethodPointer(main, main, "main"),
            None,
            Vector()
          )
        )
      )
    )
    received.clear()
    context.out.awaitStart() shouldBe true
    (contents, model.IdMap(Vector(model.Span(at, at + "1 + 1".length) -> id)))
  }

  /** Sends the metadata of the nodes, as the IDE does after an edit, and waits
    * until its compilation is in the queue. Edits and recomputes are handled on
    * different threads, so a recompute sent right after it could overtake it.
    * The new execution would then be before the compilation in the queue, and
    * keep the one job thread while the guest thread is held.
    */
  private def sendMetadata(idMap: model.IdMap): Unit = {
    val submitted = new CountDownLatch(1)
    observing("org.enso.interpreter.instrument.execution.JobExecutionEngine") {
      message =>
        if (
          message.startsWith("Submitting job: ") &&
          message.contains("EnsureCompiledJob")
        ) submitted.countDown()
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
      submitted.await(30, TimeUnit.SECONDS) shouldBe true
    }
  }

  /** Asks for a new execution, which aborts the one there is. */
  private def recompute(contextId: UUID): Unit = {
    val requestId = UUID.randomUUID()
    context.send(
      Api.Request(
        requestId,
        Api.RecomputeContextRequest(contextId, None, None, Seq())
      )
    )
    receiveUntil(
      _ == Api.Response(requestId, Api.RecomputeContextResponse(contextId))
    ) shouldBe true
  }

  /** Receives until an execution completes, and says whether one did. */
  private def completes(contextId: UUID): Boolean =
    receiveUntil(_ == context.executionComplete(contextId))

  private def withLatch(body: CountDownLatch => Unit): Unit = {
    val latch = new CountDownLatch(1)
    System.getProperties.put("async-latch", latch)
    try body(latch)
    finally {
      latch.countDown()
      System.getProperties.remove("async-latch")
    }
  }

  // #1001: two quick steps of a function frame. The step before had asked for
  // an execution that waits for the guest thread; the next step aborts it, and
  // the compilation of the nodes' metadata takes the lock the job held. When
  // the guest thread came to what the aborted execution had asked for, that
  // met the compilation half way: while the module still counted as compiled,
  // it closed the scope that was being built; after that, it compiled the
  // module as well, and both ran the passes over one IR.
  for ((when, parsed) <- Seq("being parsed" -> false, "parsed" -> true))
    it should s"not touch a module for an aborted execution while a job compiles it ($when)" in withLatch {
      latch =>
        val contextId  = UUID.randomUUID()
        val (_, idMap) = startWaitingProgram(contextId)
        // the second execution waits for the guest thread, which the first
        // holds
        val secondRuns = new CountDownLatch(1)
        observing(
          "org.enso.interpreter.instrument.execution.JobExecutionEngine"
        ) { message =>
          if (message.startsWith("Executing job: ExecuteJob")) {
            secondRuns.countDown()
          }
        } {
          recompute(contextId)
          secondRuns.await(30, TimeUnit.SECONDS) shouldBe true
        }
        comesToHold(doesJobWaitIn("executeProgram")) shouldBe true

        // the first execution ends, and the guest thread takes what is next
        encounter(contextId, idMap, parsed)(latch.countDown())
          .shouldBeOfTheJobAlone()
    }

  /** Attaches a visualization by a method of the module, while the program
    * runs: the execution sets it up at its end. Ends the program, but keeps
    * the guest thread busy, so that the set-up waits.
    *
    * @param body gets the context, the program's id map, the visualization,
    *             and a function that lets the guest thread go on
    */
  private def withWaitingSetUp(
    body: (UUID, model.IdMap, UUID, () => Unit) => Unit
  ): Unit = withLatch { latch =>
    val contextId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()
    val (_, idMap)      = startWaitingProgram(contextId)
    val deferred        = new CountDownLatch(1)
    observing("org.enso.interpreter.instrument.job.UpsertVisualizationJob") {
      message =>
        if (message.startsWith("Deferred visualization")) {
          deferred.countDown()
        }
    } {
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.AttachVisualization(
            visualizationId,
            idMap.values.head._2,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression
                .ModuleMethod(
                  Api.MethodPointer(main, main, "show"),
                  Vector()
                ),
              main
            )
          )
        )
      )
      deferred.await(30, TimeUnit.SECONDS) shouldBe true
    }
    val busy = new CountDownLatch(1)
    try {
      context.context
        .getBindings(LanguageInfo.ID)
        .invokeMember(MethodNames.TopScope.LEAK_CONTEXT)
        .asHostObject[EnsoContext]()
        .getThreadManager
        .submit(() => busy.await(60, TimeUnit.SECONDS))
      latch.countDown()
      comesToHold(doesJobWaitIn("evaluateVisualizationFunction")) shouldBe true
      body(contextId, idMap, visualizationId, () => busy.countDown())
    } finally busy.countDown()
  }

  /** Receives until a visualization has an outcome, and what comes in the two
    * seconds after that.
    *
    * @return all its outcomes since the program was started: its values, and
    *         the messages of its failures
    */
  private def outcomesOf(visualizationId: UUID): Seq[String] = {
    val outcome: PartialFunction[Api.Response, String] = {
      case Api.Response(
            _,
            Api.VisualizationUpdate(
              Api.VisualizationContext(`visualizationId`, _, _),
              data
            )
          ) =>
        new String(data)
      case Api.Response(
            _,
            Api.VisualizationExpressionFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              message,
              _
            )
          ) =>
        s"expression failed: $message"
      case Api.Response(
            _,
            Api.VisualizationEvaluationFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              message,
              _
            )
          ) =>
        s"evaluation failed: $message"
    }
    if (!received.exists(outcome.isDefinedAt)) {
      receiveUntil(outcome.isDefinedAt)
    }
    received ++= Iterator
      .continually(context.receiveWithTimeout(2))
      .takeWhile(_.isDefined)
      .flatten
    received.toSeq.collect(outcome)
  }

  // the same for a visualization the execution evaluates at its end: its
  // function is looked up in the module, as the function of an execution is
  it should "not look up a visualization's function for an aborted execution while a job compiles the module" in withWaitingSetUp {
    (contextId, idMap, visualizationId, release) =>
      encounter(contextId, idMap, parsed = true)(release())
        .shouldBeOfTheJobAlone()
      // the execution that took the place of the aborted one sets it up
      outcomesOf(visualizationId) shouldEqual Seq("2")
  }

  // a refused push asks for no execution, so it must not abort the one that
  // is setting the visualization up
  it should "answer a visualization that is being set up when a push is refused" in withWaitingSetUp {
    (contextId, _, visualizationId, release) =>
      val requestId = UUID.randomUUID()
      context.send(
        Api.Request(
          requestId,
          Api.PushContextRequest(
            contextId,
            Api.StackItem.ExplicitCall(
              Api.MethodPointer(main, main, "main"),
              None,
              Vector()
            )
          )
        )
      )
      receiveUntil(
        _ == Api.Response(requestId, Api.InvalidStackItemError(contextId))
      ) shouldBe true
      release()
      outcomesOf(visualizationId) shouldEqual Seq("2")
  }

  // the other half of #1001: the execution aborted is itself compiling its
  // module, on the guest thread, under the lock its job took
  it should "keep the compilation lock until the compilation of an aborted execution ends" in {
    val contextId         = UUID.randomUUID()
    val (contents, idMap) = startWaitingProgram(contextId)
    completes(contextId) shouldBe true

    val guestStopped = new CountDownLatch(1)
    val guestGoes    = new CountDownLatch(1)
    val besideIt     = new ConcurrentLinkedQueue[String]()
    val failures     = new ConcurrentLinkedQueue[String]()
    observing("org.enso.interpreter.instrument.job.EnsureCompiledJob") {
      message =>
        if (message.startsWith("Error while")) {
          val _ = failures.add(message)
        }
    } {
      observing("org.enso.compiler.pass.PassManager") { message =>
        if (message.startsWith(s"runPassesOnModule[$main@")) {
          if (!onGuestThread) {
            if (guestStopped.getCount == 0 && guestGoes.getCount > 0) {
              val _ = besideIt.add(message)
            }
          } else if (guestStopped.getCount > 0) {
            guestStopped.countDown()
            val _ = guestGoes.await(30, TimeUnit.SECONDS)
          }
        }
      } {
        // other text for the module, and an execution that no
        // EnsureCompiledJob goes ahead of: it compiles the module itself. The
        // request for the execution could overtake the text
        val openId = UUID.randomUUID()
        context.send(
          Api.Request(
            openId,
            Api.OpenFileRequest(
              context.pkg.mainFile,
              contents.replace("x + 1", "x + 2")
            )
          )
        )
        receiveUntil(
          _ == Api.Response(Some(openId), Api.OpenFileResponse)
        ) shouldBe true
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.SetExecutionEnvironmentRequest(
              contextId,
              Api.ExecutionEnvironment.Live()
            )
          )
        )
        guestStopped.await(30, TimeUnit.SECONDS) shouldBe true
        // the metadata of the nodes, and the abort
        sendMetadata(idMap)
        recompute(contextId)
        // the abort has come: the job waits on for the compilation, or has let
        // go of the lock and another one compiles
        comesToHold(
          doesJobWaitIn("awaitEnd") || !besideIt.isEmpty || !failures.isEmpty
        ) shouldBe true
        guestGoes.countDown()
        completes(contextId) shouldBe true
      }
    }
    besideIt.toArray.toSeq shouldBe empty
    failures.toArray.toSeq shouldBe empty
  }
}
