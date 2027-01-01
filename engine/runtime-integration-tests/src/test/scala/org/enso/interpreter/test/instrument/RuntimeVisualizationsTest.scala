package org.enso.interpreter.test.instrument

import org.enso.interpreter.runtime.`type`.ConstantsGen
import org.enso.interpreter.test.Metadata

import org.enso.pkg.QualifiedName
import org.enso.common.RuntimeOptions
import org.enso.polyglot._
import org.enso.logger.ObservedMessage
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.serde.ApiSerde
import org.enso.text.editing.model
import org.graalvm.polyglot.Context
import org.graalvm.polyglot.io.{MessageEndpoint, MessageTransport}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.LoggerFactory

import java.io.{ByteArrayOutputStream, File}
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Paths}
import java.util.UUID
import java.util.concurrent.{CountDownLatch, TimeUnit}
import java.util.logging.Level
import scala.util.Success

@scala.annotation.nowarn("msg=multiarg infix syntax")
class RuntimeVisualizationsTest
    extends AnyFlatSpec
    with Matchers
    with org.enso.testkit.ReportLogsOnFailure {

  // === Test Utilities =======================================================

  /** Stops the runtime's thread that sends the next response it is armed for
    * (by default `ExecutionComplete`) until the test releases it.
    *
    * The runtime sends its responses from the `ExecuteJob`'s own thread, while
    * the job holds its locks and is still registered as running. Holding
    * `ExecutionComplete`, which comes after the end-of-run pass over deferred
    * visualizations, gives a test the window between that pass and the end of
    * the job; holding an expression's pending update (with progress reporting
    * on), the window just before that expression is computed. Either way,
    * deterministically.
    */
  final class ExecutionGate {
    @volatile private var armed                           = false
    @volatile private var holdAt: Api.Response => Boolean = isExecutionComplete
    private val reachedLatch                              = new CountDownLatch(1)
    private val releasedLatch                             = new CountDownLatch(1)
    private val interruptedLatch                          = new CountDownLatch(1)

    /** Holds the next `ExecutionComplete`, or the next response `at`
      * accepts. A gate holds once: its latches stay counted down.
      */
    def arm(at: Api.Response => Boolean = isExecutionComplete): Unit = {
      require(
        reachedLatch.getCount > 0,
        "This gate has held a response already"
      )
      holdAt = at
      armed  = true
    }

    /** Waits until the response armed for is held. */
    def awaitReached(): Boolean = reachedLatch.await(30, TimeUnit.SECONDS)

    /** Lets the held response (and anything after it) through. */
    def release(): Unit = releasedLatch.countDown()

    /** Waits until the held job was interrupted, i.e. aborted. */
    def awaitInterrupted(): Boolean =
      interruptedLatch.await(30, TimeUnit.SECONDS)

    private[RuntimeVisualizationsTest] def onResponse(data: ByteBuffer): Unit =
      if (armed) {
        ApiSerde.deserializeApiEnvelope(data.duplicate()) match {
          case Success(response: Api.Response) if holdAt(response) =>
            armed = false
            reachedLatch.countDown()
            try releasedLatch.await(60, TimeUnit.SECONDS)
            catch {
              case e: InterruptedException =>
                interruptedLatch.countDown()
                throw e
            }
          case _ =>
        }
      }
  }

  private def isExecutionComplete(response: Api.Response): Boolean =
    response match {
      case Api.Response(_, Api.ExecutionComplete(_)) => true
      case _                                         => false
    }

  class TestContext(
    packageName: String,
    sequentialExecution: Boolean,
    progressReport: Boolean = false
  ) extends InstrumentTestContext(packageName) {

    val out: ByteArrayOutputStream = new ByteArrayOutputStream()

    var _context: Context = null

    override def context(): Context = {
      if (_context == null) {
        _context = Context
          .newBuilder()
          .allowExperimentalOptions(true)
          .allowAllAccess(true)
          .environment("NO_COLOR", "true")
          .option(RuntimeOptions.PROJECT_ROOT, pkg.root.getAbsolutePath)
          .option(RuntimeOptions.LOG_LEVEL, Level.WARNING.getName())
          .option(RuntimeOptions.CHECK_CWD, "false")
          .option(
            RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION,
            sequentialExecution.toString
          )
          .option(
            RuntimeOptions.INTERPRETER_RANDOM_DELAYED_COMMAND_EXECUTION,
            (!sequentialExecution).toString
          )
          .option(RuntimeOptions.ENABLE_PROJECT_SUGGESTIONS, "false")
          .option(
            RuntimeOptions.ENABLE_PROGRESS_REPORT,
            progressReport.toString
          )
          .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
          .option(RuntimeOptions.ENABLE_EXECUTION_TIMER, "false")
          .option(RuntimeServerInfo.ENABLE_OPTION, "true")
          .option(RuntimeOptions.INTERACTIVE_MODE, "true")
          .option(
            RuntimeOptions.DISABLE_IR_CACHES,
            InstrumentTestContext.DISABLE_IR_CACHE
          )
          .option("engine.WarnInterpreterOnly", "false")
          .option(
            RuntimeOptions.LANGUAGE_HOME_OVERRIDE,
            Paths.get("../../distribution/component").toFile.getAbsolutePath
          )
          .logHandler(System.err)
          .out(out)
          .serverTransport(gatedServerTransport)
          .build()
      }
      _context
    }

    /** Holds the runtime's next `ExecutionComplete` while armed. */
    val executionGate = new ExecutionGate

    /** The emulator's transport, with the runtime's responses passing
      * through [[executionGate]] first.
      */
    private def gatedServerTransport: MessageTransport = { (uri, peer) =>
      val endpoint =
        runtimeServerEmulator.makeServerTransport.open(uri, peer)
      if (endpoint == null) null
      else
        new MessageEndpoint {
          override def sendText(text: String): Unit =
            endpoint.sendText(text)
          override def sendBinary(data: ByteBuffer): Unit = {
            executionGate.onResponse(data)
            endpoint.sendBinary(data)
          }
          override def sendPing(data: ByteBuffer): Unit =
            endpoint.sendPing(data)
          override def sendPong(data: ByteBuffer): Unit =
            endpoint.sendPong(data)
          override def sendClose(): Unit = endpoint.sendClose()
        }
    }

    override def close(): Unit = {
      super.close()
      if (_context != null) {
        _context.close()
        _context = null
      }
    }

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

    // === The Tests ==========================================================

    object Main { context =>

      val metadata = new Metadata

      val idMainX = metadata.addItem(63, 1, "aa")
      val idMainY = metadata.addItem(73, 7, "ab")
      val idMainZ = metadata.addItem(89, 5, "ac")
      val idFooY  = metadata.addItem(133, 8, "ad")
      val idFooZ  = metadata.addItem(150, 5, "ae")

      /** The source of [[code]], without its metadata. */
      val text: String =
        """
          |from Standard.Base.Data.Numbers import Number
          |
          |main =
          |    x = 6
          |    y = x.foo 5
          |    z = y + 5
          |    z
          |
          |Number.foo self = x ->
          |    y = self + 3
          |    z = y * x
          |    z
          |""".stripMargin.linesIterator.mkString("\n")

      def code = metadata.appendToCode(text)

      object Update {

        def mainX(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            Main.idMainX,
            ConstantsGen.INTEGER,
            fromCache,
            typeChanged,
            methodCall = None
          )

        def mainY(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            Main.idMainY,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Enso_Test.Test.Main",
                ConstantsGen.NUMBER,
                "foo"
              )
            ),
            fromCache,
            typeChanged
          )

        def mainZ(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            Main.idMainZ,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "+"
              )
            ),
            fromCache,
            typeChanged
          )

        def fooY(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            Main.idFooY,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "+"
              )
            ),
            fromCache,
            typeChanged
          )

        def fooZ(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            Main.idFooZ,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "*"
              )
            ),
            fromCache,
            typeChanged
          )
      }
    }

    object MainAll { context =>

      val metadata = new Metadata(
        "from Standard.Base import all hiding Number\n\n"
      )

      val idMainX = metadata.addItem(63, 1, "aa")
      val idMainY = metadata.addItem(73, 7, "ab")
      val idMainZ = metadata.addItem(89, 5, "ac")
      val idFooY  = metadata.addItem(133, 8, "ad")
      val idFooZ  = metadata.addItem(150, 5, "ae")

      def code =
        metadata.appendToCode(
          """
            |from Standard.Base.Data.Numbers import Number
            |
            |main =
            |    x = 6
            |    y = x.foo 5
            |    z = y + 5
            |    z
            |
            |Number.foo self = x ->
            |    y = self + 3
            |    z = y * x
            |    z
            |""".stripMargin.linesIterator.mkString("\n")
        )

      object Update {

        def mainX(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            MainAll.idMainX,
            ConstantsGen.INTEGER,
            fromCache,
            typeChanged,
            methodCall = None
          )

        def mainY(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            MainAll.idMainY,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Enso_Test.Test.Main",
                ConstantsGen.NUMBER,
                "foo"
              )
            ),
            fromCache,
            typeChanged
          )

        def mainZ(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            MainAll.idMainZ,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "+"
              )
            ),
            fromCache,
            typeChanged
          )

        def fooY(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            MainAll.idFooY,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "+"
              )
            ),
            fromCache,
            typeChanged
          )

        def fooZ(
          contextId: UUID,
          fromCache: Boolean   = false,
          typeChanged: Boolean = true
        ): Api.Response =
          TestMessages.update(
            contextId,
            MainAll.idFooZ,
            ConstantsGen.INTEGER,
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "*"
              )
            ),
            fromCache,
            typeChanged
          )
      }
    }

    object Visualization {

      val metadata = new Metadata("from Standard.Base import to_text\n\n")

      val code =
        metadata.appendToCode(
          """
            |encode x = x.to_text
            |
            |incAndEncode x =
            |    y = x + 1
            |    encode y
            |
            |""".stripMargin.linesIterator.mkString("\n")
        )

    }

    object AnnotatedVisualization {
      val importOffset = 14
      val metadata     = new Metadata
      val idIncY       = metadata.addItem(importOffset + 111, 7)
      val idIncRes     = metadata.addItem(importOffset + 129, 8)
      val idIncMethod  = metadata.addItem(importOffset + 102, 43)

      val code =
        metadata.appendToCode(
          """from Standard.Base import IO, to_text
            |
            |encode x =
            |   IO.println "encoding..."
            |   x.to_text
            |
            |incAndEncode x a=1 b=1 =
            |    y = a*x + b
            |    res = encode y
            |    res
            |""".stripMargin.linesIterator.mkString("\n")
        )

      metadata.assertInCode(idIncRes, code, "encode y")
      metadata.assertInCode(idIncY, code, "a*x + b")
    }

  }

  def withContext(
    sequentialExecution: Boolean = true,
    progressReport: Boolean      = false
  )(f: TestContext => Unit): Unit = {
    val context = new TestContext("Test", sequentialExecution, progressReport)
    try {
      context.init()
      val Some(Api.Response(_, Api.InitializedNotification())) = context.receive
      f(context)
    } finally {
      if (context != null) {
        context.close()
        context.out.reset()
      }
    }
  }

  it should "emit visualization update when expression is computed" in withContext() {
    context =>
      val idMainRes  = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMainRes, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMainRes,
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
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("50".getBytes) shouldBe true

      // recompute
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )

      val recomputeResponses = context.receiveNIgnoreExpressionUpdates(3)
      recomputeResponses should contain allOf (
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )
      val Some(data2) = recomputeResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data2.sameElements("50".getBytes) shouldBe true
  }

  it should "emit visualization update when expression is cached" in withContext() {
    context =>
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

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
        Api.MethodPointer(moduleName, "Main", "main"),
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
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            context.Main.idMainX,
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
      val attachVisualizationResponses = context.receiveN(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val expectedExpressionId = context.Main.idMainX
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("6".getBytes) shouldBe true

      // recompute
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )
      context.receiveNIgnoreExpressionUpdates(2) should contain allOf (
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )

      // recompute invalidating x
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(
            contextId,
            Some(
              Api.InvalidatedExpressions.Expressions(
                Vector(context.Main.idMainX),
                ""
              )
            ),
            None,
            Seq()
          )
        )
      )
      val recomputeResponses2 = context.receiveNIgnoreExpressionUpdates(3)
      recomputeResponses2 should contain allOf (
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )
      val Some(data2) = recomputeResponses2.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      data2.sameElements("6".getBytes) shouldBe true
  }

  it should "emit visualization update when expression is modified" in withContext() {
    context =>
      val contents   = context.Main.code
      val moduleName = "Enso_Test.Test.Main"
      val mainFile   = context.writeMain(contents)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      // open files
      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )
      context.send(
        Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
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

      context.receiveNIgnorePendingExpressionUpdates(
        5
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            context.Main.idMainX,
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
      val attachVisualizationResponses = context.receiveN(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val expectedExpressionId = context.Main.idMainX
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("6".getBytes) shouldBe true

      // Modify the file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(4, 8), model.Position(4, 9)),
                "5"
              )
            ),
            execute = true,
            idMap   = None
          )
        )
      )

      val editFileResponse = context.receiveNIgnoreExpressionUpdates(2)
      editFileResponse should contain(
        context.executionComplete(contextId)
      )
      val Some(data1) = editFileResponse.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      data1.sameElements("5".getBytes) shouldBe true
  }

  it should "emit visualization update when transitive expression is modified" in withContext() {
    context =>
      val contents   = context.Main.code
      val moduleName = "Enso_Test.Test.Main"
      val mainFile   = context.writeMain(contents)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      // open files
      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )
      context.send(
        Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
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

      context.receiveNIgnorePendingExpressionUpdates(
        5
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            context.Main.idMainZ,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Visualization",
                "encode",
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses = context.receiveN(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val expectedExpressionId = context.Main.idMainZ
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("50".getBytes) shouldBe true

      // Modify the file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(4, 8), model.Position(4, 9)),
                "5"
              )
            ),
            execute = true,
            idMap   = None
          )
        )
      )

      val editFileResponse = context.receiveNIgnoreExpressionUpdates(2)
      editFileResponse should contain(
        context.executionComplete(contextId)
      )
      val Some(data1) = editFileResponse.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      data1.sameElements("45".getBytes) shouldBe true
  }

  it should "emit visualization update when frame popped" in withContext() {
    context =>
      val contents   = context.Main.code
      val moduleName = "Enso_Test.Test.Main"
      val mainFile   = context.writeMain(contents)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      // open files
      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )
      context.send(
        Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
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

      context.receiveNIgnorePendingExpressionUpdates(
        5
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            context.Main.idMainZ,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Visualization",
                "encode",
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses = context.receiveN(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val expectedExpressionId = context.Main.idMainZ
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "50"

      // push foo call
      val item2 = Api.StackItem.LocalCall(context.Main.idMainY)
      context.send(
        Api.Request(requestId, Api.PushContextRequest(contextId, item2))
      )
      context.receiveNIgnorePendingExpressionUpdates(
        4
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.fooY(contextId),
        context.Main.Update.fooZ(contextId),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            context.Main.idFooZ,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Visualization",
                "encode",
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses2 = context.receiveN(2)
      attachVisualizationResponses2 should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val expectedExpressionId2 = context.Main.idFooZ
      val Some(data2) = attachVisualizationResponses2.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId2`
                ),
                data
              )
            ) =>
          data
      }
      new String(data2) shouldEqual "45"

      // Modify the file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(10, 15), model.Position(10, 16)),
                "5"
              )
            ),
            execute = true,
            idMap   = None
          )
        )
      )

      val editFileResponse = context.receiveNIgnorePendingExpressionUpdates(4)
      editFileResponse should contain allOf (
        TestMessages.update(
          contextId,
          context.Main.idFooY,
          ConstantsGen.INTEGER,
          methodCall = Some(
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "+"
              )
            )
          ),
          typeChanged = false
        ),
        TestMessages.update(
          contextId,
          context.Main.idFooZ,
          ConstantsGen.INTEGER,
          methodCall = Some(
            Api.MethodCall(
              Api.MethodPointer(
                "Standard.Base.Data.Numbers",
                "Standard.Base.Data.Numbers.Integer",
                "*"
              )
            )
          ),
          typeChanged = false
        ),
        context.executionComplete(contextId)
      )
      val Some(data3) = editFileResponse.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId2`
                ),
                data
              )
            ) =>
          data
      }
      new String(data3) shouldEqual "55"

      // pop foo call
      context.send(Api.Request(requestId, Api.PopContextRequest(contextId)))
      val popContextResponses = context.receiveNIgnorePendingExpressionUpdates(
        5
      )
      popContextResponses should contain allOf (
        Api.Response(requestId, Api.PopContextResponse(contextId)),
        context.Main.Update.mainY(contextId, typeChanged = false),
        context.Main.Update.mainZ(contextId, typeChanged = false),
        context.executionComplete(contextId)
      )

      val Some(data4) = popContextResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      new String(data4) shouldEqual "60"
  }

  it should "be able to modify visualizations" in withContext() { context =>
    val contents = context.Main.code
    val mainFile = context.writeMain(contents)
    val visualizationFile =
      context.writeInSrcDir("Visualization", context.Visualization.code)

    val contextId       = UUID.randomUUID()
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()

    // open files
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
    )

    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )
    context.send(
      Api.Request(
        requestId,
        Api.OpenFileRequest(
          visualizationFile,
          context.Visualization.code
        )
      )
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // push main
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer("Enso_Test.Test.Main", "Enso_Test.Test.Main", "main"),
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
      context.Main.Update.mainX(contextId),
      context.Main.Update.mainY(contextId),
      context.Main.Update.mainZ(contextId),
      context.executionComplete(contextId)
    )

    // attach visualization
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          context.Main.idMainX,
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

    val attachVisualizationResponses = context.receiveN(2)
    attachVisualizationResponses should contain(
      Api.Response(requestId, Api.VisualizationAttached())
    )
    val expectedExpressionId = context.Main.idMainX
    val Some(data) = attachVisualizationResponses.collectFirst {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(
                `visualizationId`,
                `contextId`,
                `expectedExpressionId`
              ),
              data
            )
          ) =>
        data
    }
    data.sameElements("6".getBytes) shouldBe true

    // modify visualization
    context.send(
      Api.Request(
        requestId,
        Api.ModifyVisualization(
          visualizationId,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(
              "Enso_Test.Test.Visualization",
              "x -> incAndEncode x",
              Vector()
            ),
            "Enso_Test.Test.Visualization"
          )
        )
      )
    )
    // The attach may still hold the compilation lock. The modification is then
    // evaluated by a run, which may send the value as it was once more first.
    val modifyVisualizationResponses = receiveUntil(context) { response =>
      visualizationUpdates(Seq(response), visualizationId).contains("7")
    }
    modifyVisualizationResponses should contain(
      Api.Response(requestId, Api.VisualizationModified())
    )
    visualizationUpdates(
      modifyVisualizationResponses,
      visualizationId
    ).dropWhile(_ == "6") shouldEqual Seq("7")
  }

  it should "not emit visualization update when visualization is detached" in withContext() {
    context =>
      val contents = context.Main.code
      val mainFile = context.writeMain(contents)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      // open files
      context.send(
        Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )
      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            context.Main.idMainX,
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
      context.receiveNIgnoreExpressionUpdates(
        2
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.VisualizationAttached()),
        Api.Response(
          Api.ExecutionFailed(
            contextId,
            Api.ExecutionResult.Failure("Execution stack is empty.", None)
          )
        )
      )

      // push main
      val item1 = Api.StackItem.ExplicitCall(
        Api.MethodPointer("Enso_Test.Test.Main", "Enso_Test.Test.Main", "main"),
        None,
        Vector()
      )
      context.send(
        Api.Request(requestId, Api.PushContextRequest(contextId, item1))
      )
      val pushResponses = context.receiveNIgnorePendingExpressionUpdates(6)
      pushResponses should contain allOf (
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        context.executionComplete(contextId)
      )
      val expectedExpressionId = context.Main.idMainX
      val Some(data) =
        pushResponses.collectFirst {
          case Api.Response(
                None,
                Api.VisualizationUpdate(
                  Api.VisualizationContext(
                    `visualizationId`,
                    `contextId`,
                    `expectedExpressionId`
                  ),
                  data
                )
              ) =>
            data
        }
      data.sameElements("6".getBytes) shouldBe true

      // detach visualization
      context.send(
        Api.Request(
          requestId,
          Api.DetachVisualization(
            contextId,
            visualizationId,
            context.Main.idMainX
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.VisualizationDetached())
      )

      // recompute
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )
      context.receiveNIgnoreExpressionUpdates(
        2
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )

      // recompute invalidating x
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(
            contextId,
            Some(
              Api.InvalidatedExpressions.Expressions(
                Vector(context.Main.idMainX),
                ""
              )
            ),
            None,
            Seq()
          )
        )
      )
      context.receiveNIgnoreExpressionUpdates(
        2
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )
  }

  it should "not emit visualization update when expression is not affected by the change" in withContext() {
    context =>
      val contents   = context.Main.code
      val moduleName = "Enso_Test.Test.Main"
      val mainFile   = context.writeMain(contents)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      // open files
      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )
      context.send(
        Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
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

      context.receiveNIgnorePendingExpressionUpdates(
        5
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            context.Main.idMainX,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Visualization",
                "encode",
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses = context.receiveN(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val expectedExpressionId = context.Main.idMainX
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `expectedExpressionId`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("6".getBytes) shouldBe true

      // Modify the file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(6, 12), model.Position(6, 13)),
                "6"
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
  }

  it should "not reorder visualization commands" in withContext(
    sequentialExecution = false
  ) { context =>
    val contents = context.Main.code
    val mainFile = context.writeMain(contents)
    val visualizationFile =
      context.writeInSrcDir("Visualization", context.Visualization.code)

    val contextId       = UUID.randomUUID()
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()

    // open files
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
    )

    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )
    context.send(
      Api.Request(
        requestId,
        Api.OpenFileRequest(
          visualizationFile,
          context.Visualization.code
        )
      )
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )

    // create context
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    context.receive shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )

    // push main
    val item1 = Api.StackItem.ExplicitCall(
      Api.MethodPointer("Enso_Test.Test.Main", "Enso_Test.Test.Main", "main"),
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
      context.Main.Update.mainX(contextId),
      context.Main.Update.mainY(contextId),
      context.Main.Update.mainZ(contextId),
      context.executionComplete(contextId)
    )

    // attach visualization
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          context.Main.idMainX,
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

    val attachVisualizationResponses = context.receiveN(2)
    attachVisualizationResponses should contain(
      Api.Response(requestId, Api.VisualizationAttached())
    )
    val expectedExpressionId = context.Main.idMainX
    val Some(data) = attachVisualizationResponses.collectFirst {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(
                `visualizationId`,
                `contextId`,
                `expectedExpressionId`
              ),
              data
            )
          ) =>
        data
    }
    data.sameElements("6".getBytes) shouldBe true

    // modify visualization
    context.send(
      Api.Request(
        requestId,
        Api.ModifyVisualization(
          visualizationId,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(
              "Enso_Test.Test.Visualization",
              "x -> incAndEncode x",
              Vector()
            ),
            "Enso_Test.Test.Visualization"
          )
        )
      )
    )
    // detach visualization
    context.send(
      Api.Request(
        requestId,
        Api.DetachVisualization(
          contextId,
          visualizationId,
          context.Main.idMainX
        )
      )
    )
    val modifyVisualizationResponses = receiveUntilQuiet(context, 5)
    modifyVisualizationResponses should contain allOf (
      Api.Response(requestId, Api.VisualizationModified()),
      Api.Response(requestId, Api.VisualizationDetached())
    )
    // The modified visualization sends an update only if it is evaluated
    // before the detach takes effect. If it does, it is the modified one; a run
    // that evaluates it may send the value as it was once more first.
    visualizationUpdates(
      modifyVisualizationResponses,
      visualizationId
    ).dropWhile(_ == "6").filterNot(_ == "7") shouldBe empty

    // The detach came last, so the visualization is gone (Note [Visualization
    // Requests Take Effect In The Order They Arrived] in
    // `VisualizationHolder`): recomputing `x` sends no update.
    context.send(
      Api.Request(
        requestId,
        Api.RecomputeContextRequest(
          contextId,
          Some(
            Api.InvalidatedExpressions.Expressions(
              Vector(context.Main.idMainX),
              ""
            )
          ),
          None,
          Seq()
        )
      )
    )
    val recomputed = receiveUntilQuiet(context, 5)
    recomputed should contain(
      Api.Response(requestId, Api.RecomputeContextResponse(contextId))
    )
    visualizationUpdates(recomputed, visualizationId) shouldBe empty
  }

  it should "return ModuleNotFound error when attaching visualization" in withContext() {
    context =>
      val idMain     = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMain, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Test.Undefined",
                "x -> x",
                Vector()
              ),
              "Test.Undefined"
            )
          )
        )
      )
      context.receiveN(2) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.VisualizationAttached()),
        Api.Response(Api.ModuleNotFound("Test.Undefined"))
      )
      // A module looked up by name is not an import: no library is reported.
      // Note [A Failed Library Is Remembered] in `DefaultPackageRepository`.
      context.receiveNone shouldEqual None
  }

  it should "be able to use external libraries if they are needed by the visualization" in withContext() {
    context =>
      val idMain     = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMain, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Standard.Visualization.Id",
                "x -> (Id.from x).to_text",
                Vector()
              ),
              "Standard.Visualization.Id"
            )
          )
        )
      )

      val attachVisualizationResponses =
        receiveUntil(context)(isExecutionComplete)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )

      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }

      new String(data) shouldEqual "(Builtin 'Table')"

      val loadedLibraries = attachVisualizationResponses
        .collect {
          case Api.Response(None, Api.LibraryLoaded(namespace, name, _, _)) =>
            Some((namespace, name))
          case _ => None
        }
        .filter(_.isDefined)
        .flatten

      loadedLibraries should contain(("Standard", "Visualization"))
  }

  it should "return VisualizationExpressionFailed error when attaching visualization" in withContext() {
    context =>
      val idMain     = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMain, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Main",
                "Main.does_not_exist",
                Vector()
              ),
              "Enso_Test.Test.Main"
            )
          )
        )
      )
      context.receiveN(2) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.VisualizationAttached()),
        Api.Response(
          Api.VisualizationExpressionFailed(
            Api.VisualizationContext(visualizationId, contextId, idMain),
            "Method `does_not_exist` of type Main could not be found.",
            Some(
              Api.ExecutionResult.Diagnostic.error(
                message =
                  "Method `does_not_exist` of type Main could not be found.",
                stack = Vector(
// empty stack for now
//                Api.StackTraceElement("<eval>", None, None, None),
//                Api.StackTraceElement("Debug.eval", None, None, None)
                )
              )
            )
          )
        )
      )
  }

  it should "return visualization evaluation errors with diagnostic info" in withContext() {
    context =>
      val idMain     = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMain, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                moduleName,
                "x -> x.visualise_me",
                Vector()
              ),
              moduleName
            )
          )
        )
      )
      context.receiveNIgnoreExpressionUpdates(
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.VisualizationAttached()),
        Api.Response(
          Api.VisualizationEvaluationFailed(
            Api.VisualizationContext(
              visualizationId,
              contextId,
              idMain
            ),
            "Method `visualise_me` of type Integer could not be found.",
            Some(
              Api.ExecutionResult.Diagnostic.error(
                "Method `visualise_me` of type Integer could not be found.",
                None,
                Some(model.Range(model.Position(0, 5), model.Position(0, 19))),
                None,
                Vector(
                  Api.StackTraceElement(
                    "<inline_source>.Enso_Test.Test.Main",
                    None,
                    Some(
                      model.Range(model.Position(0, 5), model.Position(0, 19))
                    ),
                    None
                  )
                )
              )
            )
          )
        ),
        context.executionComplete(contextId)
      )
  }

  it should "return visualization error with a stack trace" in withContext() {
    context =>
      val idMain     = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"
      val visualizationCode =
        """
          |encode x = x.visualise_me
          |
          |inc_and_encode x = encode x+1
          |""".stripMargin.linesIterator.mkString("\n")

      val visualizationFile =
        context.writeInSrcDir("Visualization", visualizationCode)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            visualizationCode
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMain, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Visualization",
                "inc_and_encode",
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      context.receiveNIgnoreExpressionUpdates(
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.VisualizationAttached()),
        Api.Response(
          Api.VisualizationEvaluationFailed(
            Api.VisualizationContext(
              visualizationId,
              contextId,
              idMain
            ),
            "Method `visualise_me` of type Integer could not be found.",
            Some(
              Api.ExecutionResult.Diagnostic.error(
                "Method `visualise_me` of type Integer could not be found.",
                Some(visualizationFile),
                Some(model.Range(model.Position(1, 11), model.Position(1, 25))),
                None,
                Vector(
                  Api.StackTraceElement(
                    "Visualization.encode",
                    Some(visualizationFile),
                    Some(
                      model.Range(model.Position(1, 11), model.Position(1, 25))
                    ),
                    None
                  ),
                  Api.StackTraceElement(
                    "Visualization.inc_and_encode",
                    Some(visualizationFile),
                    Some(
                      model.Range(model.Position(3, 19), model.Position(3, 29))
                    ),
                    None
                  )
                )
              )
            )
          )
        ),
        context.executionComplete(contextId)
      )
  }

  it should "run visualization expression catching error" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val idMain = metadata.addItem(42, 14)

      val code =
        """from Standard.Base import all
          |
          |main =
          |    Error.throw 42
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
      context.receiveNIgnoreStdLib(3) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.error(
          contextId,
          idMain,
          Api.ExpressionUpdate.Payload.DataflowError(Seq(idMain))
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                moduleName,
                "x -> x.catch Any _.to_text",
                Vector()
              ),
              moduleName
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveN(4, timeoutSeconds = 60)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("42".getBytes) shouldBe true
  }

  it should "run visualization expression propagating panic" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val idMain = metadata.addItem(42, 14)

      val code =
        """from Standard.Base import all
          |
          |main =
          |    Panic.throw 42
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
      context.receiveNIgnorePendingExpressionUpdates(
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.panic(
          contextId,
          idMain,
          null,
          Api.ExpressionUpdate.Payload.Panic("Integer", Seq(idMain)),
          Some("Standard.Base.Panic.Panic")
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                moduleName,
                "x -> Panic.catch Any x caught_panic-> caught_panic.payload.to_text",
                Vector()
              ),
              moduleName
            )
          )
        )
      )
      context.receiveNIgnorePendingExpressionUpdates(
        4
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.VisualizationAttached()),
        TestMessages.panic(
          contextId,
          idMain,
          null,
          Api.ExpressionUpdate.Payload.Panic("Integer", Seq(idMain)),
          builtin = false
        ),
        Api.Response(
          Api.VisualizationEvaluationFailed(
            Api.VisualizationContext(
              visualizationId,
              contextId,
              idMain
            ),
            "42",
            Some(
              Api.ExecutionResult.Diagnostic.error(
                message = "42",
                file    = Some(mainFile),
                location = Some(
                  model.Range(model.Position(3, 4), model.Position(3, 18))
                ),
                expressionId = Some(idMain),
                stack = Vector(
                  Api.StackTraceElement(
                    "Main.main",
                    Some(mainFile),
                    Some(
                      model.Range(model.Position(3, 4), model.Position(3, 18))
                    ),
                    Some(idMain)
                  )
                )
              )
            )
          )
        ),
        context.executionComplete(contextId)
      )
  }

  it should "run visualization error preprocessor" in withContext() { context =>
    val contextId       = UUID.randomUUID()
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()
    val moduleName      = "Enso_Test.Test.Main"
    val metadata        = new Metadata

    val idMain = metadata.addItem(158, 36)

    val code =
      """import Standard.Base.Data.List
        |import Standard.Visualization
        |import Standard.Base.Error.Error
        |import Standard.Base.Errors.Empty_Error.Empty_Error
        |
        |main =
        |    Error.throw (Empty_Error.Error List)
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    // NOTE: below values need to be kept in sync with what is used internally by Rust IDE code
    val visualizationModule   = "Standard.Visualization.Preprocessor"
    val visualizationFunction = "error_preprocessor"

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
    context.receiveNIgnoreStdLib(3) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.error(
        contextId,
        idMain,
        null,
        Api.ExpressionUpdate.Payload.DataflowError(Seq(idMain))
      ),
      context.executionComplete(contextId)
    )

    // attach visualization
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          idMain,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.ModuleMethod(
              Api.MethodPointer(
                visualizationModule,
                visualizationModule,
                visualizationFunction
              ),
              Vector()
            ),
            visualizationModule
          )
        )
      )
    )
    val attachVisualizationResponses =
      context.receiveNIgnoreExpressionUpdates(3)
    attachVisualizationResponses should contain allOf (
      Api.Response(requestId, Api.VisualizationAttached()),
      context.executionComplete(contextId)
    )
    val Some(data) = attachVisualizationResponses.collectFirst {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(
                `visualizationId`,
                `contextId`,
                `idMain`
              ),
              data
            )
          ) =>
        data
    }
    val stringified = new String(data)
    stringified shouldEqual """{"kind":"Dataflow","message":"The List is empty. (at <enso> Main.main(Enso_Test.Test.Main:7:5-40))"}"""
  }

  it should "run visualization default preprocessor" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val idMain = metadata.addItem(47, 6)

      val code =
        """import Standard.Visualization
          |
          |main =
          |    fn = x -> x
          |    fn
          |""".stripMargin.linesIterator.mkString("\n")
      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)

      val visualizationModule   = "Standard.Visualization.Preprocessor"
      val visualizationFunction = "default_preprocessor"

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
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idMain,
          ConstantsGen.FUNCTION
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.ModuleMethod(
                Api.MethodPointer(
                  visualizationModule,
                  visualizationModule,
                  visualizationFunction
                ),
                Vector()
              ),
              visualizationModule
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }
      val stringified = new String(data)
      stringified should include("""{"value":"Function"""")
  }

  it should "attach text visualization with arguments" in withContext() {
    context =>
      val idMainRes  = context.MainAll.metadata.addItem(99, 1)
      val contents   = context.MainAll.code
      val mainFile   = context.writeMain(context.MainAll.code)
      val moduleName = "Enso_Test.Test.Main"

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.MainAll.Update.mainX(contextId),
        context.MainAll.Update.mainY(contextId),
        context.MainAll.Update.mainZ(contextId),
        TestMessages.update(contextId, idMainRes, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )
      context.consumeOut shouldEqual List()

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMainRes,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Main",
                "x -> suffix -> x.to_text + suffix",
                Vector("'_bar'")
              ),
              "Enso_Test.Test.Main"
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "50_bar"

      // recompute
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )

      val recomputeResponses = context.receiveNIgnoreExpressionUpdates(3)
      recomputeResponses should contain allOf (
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )
      val Some(data2) = recomputeResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      new String(data2) shouldEqual "50_bar"
      context.consumeOut shouldEqual List()

      // modify visualization
      context.send(
        Api.Request(
          requestId,
          Api.ModifyVisualization(
            visualizationId,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Main",
                "x -> suffix -> x.to_text + suffix",
                Vector("'_quux'")
              ),
              "Enso_Test.Test.Main"
            )
          )
        )
      )
      val modifyVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(2)
      modifyVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationModified())
      )
      val Some(data3) =
        modifyVisualizationResponses.collectFirst {
          case Api.Response(
                None,
                Api.VisualizationUpdate(
                  Api.VisualizationContext(
                    `visualizationId`,
                    `contextId`,
                    `idMainRes`
                  ),
                  data
                )
              ) =>
            data
        }
      new String(data3) shouldEqual "50_quux"
  }

  it should "attach method pointer visualization without arguments" in withContext() {
    context =>
      val idMainRes = context.Main.metadata.addItem(99, 1)
      val contents  = context.Main.code
      val mainFile  = context.writeMain(context.Main.code)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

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
        Api.MethodPointer("Enso_Test.Test.Main", "Enso_Test.Test.Main", "main"),
        None,
        Vector()
      )
      context.send(
        Api.Request(requestId, Api.PushContextRequest(contextId, item1))
      )
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMainRes, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMainRes,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.ModuleMethod(
                Api.MethodPointer(
                  "Enso_Test.Test.Visualization",
                  "Enso_Test.Test.Visualization",
                  "incAndEncode"
                ),
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("51".getBytes) shouldBe true

      // recompute
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )

      val recomputeResponses = context.receiveNIgnoreExpressionUpdates(3)
      recomputeResponses should contain allOf (
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )
      val Some(data2) = recomputeResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data2.sameElements("51".getBytes) shouldBe true
  }

  it should "attach method pointer visualization with arguments" in withContext() {
    context =>
      val idMainRes  = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"
      val visualizationFile =
        context.writeInSrcDir(
          "Visualization",
          context.AnnotatedVisualization.code
        )

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.AnnotatedVisualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMainRes, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )
      context.consumeOut shouldEqual List()

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMainRes,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.ModuleMethod(
                Api.MethodPointer(
                  "Enso_Test.Test.Visualization",
                  "Enso_Test.Test.Visualization",
                  "incAndEncode"
                ),
                Vector("2", "3")
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("103".getBytes) shouldBe true
      context.consumeOut shouldEqual List("encoding...")

      // recompute
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )

      val recomputeResponses = context.receiveNIgnoreExpressionUpdates(3)
      recomputeResponses should contain allOf (
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )
      val Some(data2) = recomputeResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data2.sameElements("103".getBytes) shouldBe true
      context.consumeOut shouldEqual List()

      // modify visualization
      context.send(
        Api.Request(
          requestId,
          Api.ModifyVisualization(
            visualizationId,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.ModuleMethod(
                Api.MethodPointer(
                  "Enso_Test.Test.Visualization",
                  "Enso_Test.Test.Visualization",
                  "incAndEncode"
                ),
                Vector("2", "4")
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val modifyVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(2)
      modifyVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationModified())
      )
      val Some(data3) =
        modifyVisualizationResponses.collectFirst {
          case Api.Response(
                None,
                Api.VisualizationUpdate(
                  Api.VisualizationContext(
                    `visualizationId`,
                    `contextId`,
                    `idMainRes`
                  ),
                  data
                )
              ) =>
            data
        }
      data3.sameElements("104".getBytes) shouldBe true
      context.consumeOut shouldEqual List("encoding...")
  }

  it should "cache intermediate visualization expressions" in withContext() {
    context =>
      val idMainRes  = context.Main.metadata.addItem(99, 1)
      val contents   = context.Main.code
      val mainFile   = context.writeMain(context.Main.code)
      val moduleName = "Enso_Test.Test.Main"
      val visualizationFile =
        context.writeInSrcDir(
          "Visualization",
          context.AnnotatedVisualization.code
        )

      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()

      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.AnnotatedVisualization.code
          )
        )
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )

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
      context.receiveNIgnorePendingExpressionUpdates(
        6
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        context.Main.Update.mainX(contextId),
        context.Main.Update.mainY(contextId),
        context.Main.Update.mainZ(contextId),
        TestMessages.update(contextId, idMainRes, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )
      context.consumeOut shouldEqual List()

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMainRes,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.ModuleMethod(
                Api.MethodPointer(
                  "Enso_Test.Test.Visualization",
                  "Enso_Test.Test.Visualization",
                  "incAndEncode"
                ),
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data.sameElements("51".getBytes) shouldBe true
      context.consumeOut shouldEqual List("encoding...")

      // recompute
      context.send(
        Api.Request(
          requestId,
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )

      val recomputeResponses = context.receiveNIgnoreExpressionUpdates(3)
      recomputeResponses should contain allOf (
        Api.Response(requestId, Api.RecomputeContextResponse(contextId)),
        context.executionComplete(contextId)
      )
      val Some(data2) = recomputeResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data2.sameElements("51".getBytes) shouldBe true
      context.consumeOut shouldEqual List()

      // Modify the visualization file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            visualizationFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(6, 21), model.Position(6, 22)),
                "2"
              )
            ),
            execute = true,
            idMap   = None
          )
        )
      )

      val editFileResponse = context.receiveNIgnoreExpressionUpdates(2)
      editFileResponse should contain(
        context.executionComplete(contextId)
      )
      val Some(data3) = editFileResponse.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMainRes`
                ),
                data
              )
            ) =>
          data
      }
      data3.sameElements("52".getBytes) shouldBe true
      context.consumeOut shouldEqual List("encoding...")
  }

  it should "emit visualization update for values annotated with warnings" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val idMain = metadata.addItem(37, 26)

      val code =
        """from Standard.Base import all
          |
          |main =
          |    Warning.attach "y" 42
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
      context.receiveNIgnorePendingExpressionUpdates(
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idMain,
          ConstantsGen.INTEGER,
          payload = Api.ExpressionUpdate.Payload.Value(
            Some(
              Api.ExpressionUpdate.Payload.Value.Warnings(1, Some("y"), false)
            )
          )
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Main",
                "x -> x.to_text",
                Vector()
              ),
              "Enso_Test.Test.Main"
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }
      new String(data, StandardCharsets.UTF_8) shouldEqual "42"
  }

  it should "emit visualization update for values in array annotated with warnings" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val idMain = metadata.addItem(37, 28)

      val code =
        """from Standard.Base import all
          |
          |main =
          |    [Warning.attach "y" 42]
          |""".stripMargin.linesIterator.mkString("\n")

      metadata.assertInCode(idMain, code, "\n    [Warning.attach \"y\" 42]")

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
      context.receiveNIgnorePendingExpressionUpdates(
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idMain,
          ConstantsGen.VECTOR,
          payload = Api.ExpressionUpdate.Payload.Value(
            Some(
              Api.ExpressionUpdate.Payload.Value.Warnings(1, Some("y"), false)
            )
          )
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Main",
                "x -> x.to_text",
                Vector()
              ),
              "Enso_Test.Test.Main"
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }
      new String(data, StandardCharsets.UTF_8) shouldEqual "[42]"
  }

  it should "emit visualization update for values in atom annotated with warnings" in withContext() {
    context =>
      val contextId         = UUID.randomUUID()
      val requestId         = UUID.randomUUID()
      val visualizationId   = UUID.randomUUID()
      val moduleName        = "Enso_Test.Test.Main"
      val warningTypeName   = QualifiedName.fromString(ConstantsGen.WARNING)
      val warningModuleName = warningTypeName.getParent.get
      val metadata          = new Metadata

      val idX   = metadata.addItem(81, 21)
      val idRes = metadata.addItem(107, 20)

      val code =
        """from Standard.Base import all
          |
          |type Newtype
          |    Mk_Newtype value
          |
          |main =
          |    x = Warning.attach "x" 42
          |    Newtype.Mk_Newtype x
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
      context.receiveNIgnorePendingExpressionUpdates(
        4
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idX,
          ConstantsGen.INTEGER,
          methodCall = Some(
            Api.MethodCall(
              Api.MethodPointer(
                warningModuleName.toString,
                warningTypeName.toString,
                "attach"
              )
            )
          ),
          payload = Api.ExpressionUpdate.Payload.Value(
            Some(
              Api.ExpressionUpdate.Payload.Value.Warnings(1, Some("x"), false)
            )
          )
        ),
        TestMessages.update(
          contextId,
          idRes,
          s"$moduleName.Newtype",
          methodCall = Some(
            Api.MethodCall(
              Api
                .MethodPointer(moduleName, s"$moduleName.Newtype", "Mk_Newtype")
            )
          ),
          payload = Api.ExpressionUpdate.Payload.Value(
            Some(
              Api.ExpressionUpdate.Payload.Value.Warnings(1, Some("x"), false)
            )
          )
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idRes,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Main",
                "x -> x.to_text",
                Vector()
              ),
              "Enso_Test.Test.Main"
            )
          )
        )
      )
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idRes`
                ),
                data
              )
            ) =>
          data
      }
      new String(data, StandardCharsets.UTF_8) shouldEqual "(Mk_Newtype 42)"
  }

  it should "visualize normal atomconstructor" in withContext() { context =>
    val contextId       = UUID.randomUUID()
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()
    val moduleName      = "Enso_Test.Test.Main"
    val metadata        = new Metadata

    val idX    = metadata.addItem(103, 35, "aaaa")
    val idCons = metadata.addItem(116, 21, "cccc")
    val idRes  = metadata.addItem(143, 1, "eeee")

    val code =
      """from Standard.Base import all
        |
        |type Newtype
        |    Mk_Newtype value
        |
        |    fix t:Newtype = t
        |main =
        |    x = Newtype.fix (Newtype.Mk_Newtype 42)
        |    x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(idX, code, "Newtype.fix (Newtype.Mk_Newtype 42)")
    metadata.assertInCode(idCons, code, "Newtype.Mk_Newtype 42")
    metadata.assertInCode(idRes, code, "x")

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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.update(
        contextId,
        idCons,
        s"$moduleName.Newtype",
        methodCall = Some(
          Api.MethodCall(
            Api.MethodPointer(
              s"$moduleName",
              s"$moduleName.Newtype",
              "Mk_Newtype"
            )
          )
        ),
        payload = Api.ExpressionUpdate.Payload.Value(None)
      ),
      TestMessages.update(
        contextId,
        idX,
        s"$moduleName.Newtype",
        methodCall = Some(
          Api.MethodCall(
            Api
              .MethodPointer(moduleName, s"$moduleName.Newtype", "fix")
          )
        ),
        payload = Api.ExpressionUpdate.Payload.Value(None)
      ),
      TestMessages.update(
        contextId,
        idRes,
        s"$moduleName.Newtype",
        methodCall = None,
        payload    = Api.ExpressionUpdate.Payload.Value(None)
      ),
      context.executionComplete(contextId)
    )

    // attach visualization
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          idRes,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(
              "Enso_Test.Test.Main",
              "x -> x.to_text",
              Vector()
            ),
            "Enso_Test.Test.Main"
          )
        )
      )
    )
    val attachVisualizationResponses =
      context.receiveNIgnoreExpressionUpdates(3)
    attachVisualizationResponses should contain allOf (
      Api.Response(requestId, Api.VisualizationAttached()),
      context.executionComplete(contextId)
    )
    val Some(data) = attachVisualizationResponses.collectFirst {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(
                `visualizationId`,
                `contextId`,
                `idRes`
              ),
              data
            )
          ) =>
        data
    }
    new String(data, StandardCharsets.UTF_8) shouldEqual "(Mk_Newtype 42)"
  }

  it should "visualize autoscoped atomconstructor" in withContext() { context =>
    val contextId       = UUID.randomUUID()
    val requestId       = UUID.randomUUID()
    val visualizationId = UUID.randomUUID()
    val moduleName      = "Enso_Test.Test.Main"
    val metadata        = new Metadata

    val idX    = metadata.addItem(103, 29, "aaaa")
    val idCons = metadata.addItem(116, 15, "cccc")
    val idRes  = metadata.addItem(137, 1, "eeee")

    val code =
      """from Standard.Base import all
        |
        |type Newtype
        |    Mk_Newtype value
        |
        |    fix t:Newtype = t
        |main =
        |    x = Newtype.fix (..Mk_Newtype 42)
        |    x
        |""".stripMargin.linesIterator.mkString("\n")
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    metadata.assertInCode(idX, code, "Newtype.fix (..Mk_Newtype 42)")
    metadata.assertInCode(idCons, code, "..Mk_Newtype 42")
    metadata.assertInCode(idRes, code, "x")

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
    context.receiveNIgnorePendingExpressionUpdates(
      5
    ) should contain theSameElementsAs Seq(
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      TestMessages.update(
        contextId,
        idCons,
        s"$moduleName.Newtype",
        methodCall = Some(
          Api.MethodCall(
            Api
              .MethodPointer(moduleName, s"$moduleName.Newtype", "Mk_Newtype")
          )
        ),
        payload = Api.ExpressionUpdate.Payload.Value(None)
      ),
      TestMessages.update(
        contextId,
        idX,
        s"$moduleName.Newtype",
        methodCall = Some(
          Api.MethodCall(
            Api
              .MethodPointer(moduleName, s"$moduleName.Newtype", "fix")
          )
        ),
        payload = Api.ExpressionUpdate.Payload.Value(None)
      ),
      TestMessages.update(
        contextId,
        idRes,
        s"$moduleName.Newtype",
        methodCall = None,
        payload    = Api.ExpressionUpdate.Payload.Value(None)
      ),
      context.executionComplete(contextId)
    )

    // attach visualization
    context.send(
      Api.Request(
        requestId,
        Api.AttachVisualization(
          visualizationId,
          idRes,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression.Text(
              "Enso_Test.Test.Main",
              "x -> x.to_text",
              Vector()
            ),
            "Enso_Test.Test.Main"
          )
        )
      )
    )
    val attachVisualizationResponses =
      context.receiveNIgnoreExpressionUpdates(3)
    attachVisualizationResponses should contain allOf (
      Api.Response(requestId, Api.VisualizationAttached()),
      context.executionComplete(contextId)
    )
    val Some(data) = attachVisualizationResponses.collectFirst {
      case Api.Response(
            None,
            Api.VisualizationUpdate(
              Api.VisualizationContext(
                `visualizationId`,
                `contextId`,
                `idRes`
              ),
              data
            )
          ) =>
        data
    }
    new String(data, StandardCharsets.UTF_8) shouldEqual "(Mk_Newtype 42)"
  }

  it should "resolve multiple autoscoped atomconstructor" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val moduleNameLib   = "Enso_Test.Test.Lib"
      val metadata        = new Metadata

      val idS    = metadata.addItem(80, 13, "eeee")
      val idX    = metadata.addItem(102, 14, "aaaa")
      val idAArg = UUID.randomUUID()
      val idBArg = UUID.randomUUID()
      val idRes  = metadata.addItem(121, 1, "dddd")

      val typesMetadata = new Metadata
      val codeTypes = typesMetadata.appendToCode(
        """from Standard.Base import all
          |type Foo
          |    A
          |
          |type Bar
          |    B
          |""".stripMargin.linesIterator.mkString("\n")
      )
      val typesFile = context.writeInSrcDir("Types", codeTypes)

      val libMetadata = new Metadata
      val codeLib = libMetadata.appendToCode(
        """from project.Types import Foo, Bar
          |from Standard.Base import all
          |
          |type Singleton
          |    S value
          |
          |    test : Foo -> Bar -> Number
          |    test self (x : Foo = ..A) (y : Bar = ..B) =
          |        Singleton.from_test x y
          |
          |    from_test : Foo -> Bar -> Number
          |    from_test (x : Foo = ..A) (y : Bar = ..B) =
          |        _ = x
          |        _ = y
          |        42
          |""".stripMargin.linesIterator.mkString("\n")
      )

      val libFile = context.writeInSrcDir("Lib", codeLib)

      val code =
        """from project.Lib import Singleton
          |from Standard.Base import all
          |
          |main =
          |    s = Singleton.S 1
          |    x = s.test ..A ..B
          |    x
          |""".stripMargin.linesIterator.mkString("\n")
      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)

      metadata.assertInCode(idS, code, "Singleton.S 1")
      metadata.assertInCode(idX, code, "s.test ..A ..B")
      metadata.assertInCode(idRes, code, "x")

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
      )

      // Open files
      context.send(
        Api.Request(requestId, Api.OpenFileRequest(typesFile, codeTypes))
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )
      context.send(
        Api.Request(requestId, Api.OpenFileRequest(libFile, codeLib))
      )
      context.receive shouldEqual Some(
        Api.Response(Some(requestId), Api.OpenFileResponse)
      )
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
      context.receiveNIgnorePendingExpressionUpdates(
        5
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idS,
          s"$moduleNameLib.Singleton",
          methodCall = Some(
            Api.MethodCall(
              Api
                .MethodPointer(moduleNameLib, s"$moduleNameLib.Singleton", "S")
            )
          ),
          payload = Api.ExpressionUpdate.Payload.Value(None)
        ),
        TestMessages.update(
          contextId,
          idX,
          s"Standard.Base.Data.Numbers.Integer",
          methodCall = Some(
            Api.MethodCall(
              Api
                .MethodPointer(
                  moduleNameLib,
                  s"$moduleNameLib.Singleton",
                  "test"
                )
            )
          ),
          payload = Api.ExpressionUpdate.Payload.Value(None)
        ),
        TestMessages.update(
          contextId,
          idRes,
          s"Standard.Base.Data.Numbers.Integer",
          payload = Api.ExpressionUpdate.Payload.Value(None)
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idRes,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Main",
                "x -> x.to_text",
                Vector()
              ),
              "Enso_Test.Test.Main"
            )
          )
        )
      )

      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idRes`
                ),
                data
              )
            ) =>
          data
      }
      new String(data, StandardCharsets.UTF_8) shouldEqual "42"

      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(),
            execute = true,
            idMap = Some(
              model.IdMap(
                Vector(
                  model.Span(79, 82) -> idAArg,
                  model.Span(83, 86) -> idBArg
                )
              )
            )
          )
        )
      )
      val afterIdMapUpdate = context.receiveNIgnorePendingExpressionUpdates(3)

      // Can't do comparison directly because of Arrays https://github.com/scalatest/scalatest/issues/491
      afterIdMapUpdate should contain allOf (
        TestMessages.update(
          contextId,
          idRes,
          s"Standard.Base.Data.Numbers.Integer",
          typeChanged = false,
          payload     = Api.ExpressionUpdate.Payload.Value(None)
        ),
        context.executionComplete(contextId)
      )

      val Some(data2) = afterIdMapUpdate.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idRes`
                ),
                data
              )
            ) =>
          data
      }

      new String(data2, StandardCharsets.UTF_8) shouldEqual "42"

  }

  it should "emit visualization update for the target of a method call (subexpression)" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata("from Standard.Base import all\n\n")

      val idYX     = metadata.addItem(65, 1, "aa")
      val idY      = metadata.addItem(65, 7, "ab")
      val idS      = metadata.addItem(81, 1)
      val idZ      = metadata.addItem(91, 5, "ad")
      val idZexprS = metadata.addItem(93, 1)
      val idZexpr1 = metadata.addItem(95, 1)

      val code =
        """type T
          |    C
          |
          |    inc self x = x + 1
          |
          |main =
          |    x = T.C
          |    y = x.inc 7
          |    s = 1
          |    z = p y s
          |    z
          |
          |p x y = x + y
          |""".stripMargin.linesIterator.mkString("\n")
      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)

      metadata.assertInCode(idZ, code, "p y s")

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
      context.receiveNIgnorePendingExpressionUpdates(
        8
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(contextId, idYX, s"$moduleName.T"),
        TestMessages.update(
          contextId,
          idY,
          ConstantsGen.INTEGER,
          Api.MethodCall(Api.MethodPointer(moduleName, s"$moduleName.T", "inc"))
        ),
        TestMessages.update(contextId, idS, ConstantsGen.INTEGER),
        TestMessages.update(
          contextId,
          idZ,
          ConstantsGen.INTEGER,
          Api.MethodCall(Api.MethodPointer(moduleName, moduleName, "p"))
        ),
        TestMessages.update(contextId, idZexprS, ConstantsGen.INTEGER),
        TestMessages.update(contextId, idZexpr1, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // attach visualization to `x` in `x.inc 7`
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idYX,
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
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(2)
      attachVisualizationResponses.size should be(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      attachVisualizationResponses should not contain context.executionComplete(
        contextId
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idYX`
                ),
                data
              )
            ) =>
          data
      }
      new String(data, StandardCharsets.UTF_8) shouldEqual "C"

      // Modify the file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(9, 8), model.Position(9, 9)),
                "x"
              )
            ),
            execute = true,
            idMap   = None
          )
        )
      )

      val editFileResponse = context.receiveNIgnoreExpressionUpdates(2)
      editFileResponse should contain(
        context.executionComplete(contextId)
      )
      val Some(data1) = editFileResponse.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idYX`
                ),
                data
              )
            ) =>
          data
      }
      new String(data1, StandardCharsets.UTF_8) shouldEqual "C"
  }

  it should "emit visualization update for the target of a method call (subexpression) with IdMap" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata("from Standard.Base import all\n\n")

      val idY = metadata.addItem(65, 7, "ab")

      val code =
        """type T
          |    C
          |
          |    inc self x = x + 1
          |
          |main =
          |    x = T.C
          |    y = x.inc 7
          |    y
          |""".stripMargin.linesIterator.mkString("\n")
      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)
      val span     = 96
      contents.substring(span, span + 1) shouldEqual "x"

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
      context.receiveNIgnorePendingExpressionUpdates(
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idY,
          ConstantsGen.INTEGER,
          Api.MethodCall(Api.MethodPointer(moduleName, s"$moduleName.T", "inc"))
        ),
        context.executionComplete(contextId)
      )

      // Send IdMap with execute = true to ensure the IdMap is compiled into
      // the module IR before attaching the visualization. Without this, there
      // is a race between the EnsureCompiledJob (applying the IdMap) and the
      // UpsertVisualizationJob (which needs the IdMap to find the parent
      // expression for cache invalidation via flyby).
      val idYX = new UUID(0, 1)
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(),
            execute = true,
            idMap = Some(
              model.IdMap(Vector(model.Span(span, span + 1) -> idYX))
            )
          )
        )
      )
      context.receiveNIgnoreExpressionUpdates(
        1
      ) should contain(
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idYX,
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
      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      attachVisualizationResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idYX`
                ),
                data
              )
            ) =>
          data
      }
      new String(data, StandardCharsets.UTF_8) shouldEqual "C"

      // Modify the file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(9, 8), model.Position(9, 9)),
                "x"
              )
            ),
            execute = true,
            idMap   = None
          )
        )
      )

      val editFileResponse = context.receiveNIgnoreExpressionUpdates(2)
      editFileResponse should contain(
        context.executionComplete(contextId)
      )
      val Some(data1) = editFileResponse.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idYX`
                ),
                data
              )
            ) =>
          data
      }
      new String(data1, StandardCharsets.UTF_8) shouldEqual "C"
  }

  it should "execute expression in the scope of local expression cached" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata("from Standard.Base import all\n\n")

      val idOp1 = metadata.addItem(23, 2)
      val idOp2 = metadata.addItem(42, 13)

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

      metadata.assertInCode(idOp1, code, "42")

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
        4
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
        context.executionComplete(contextId)
      )

      // execute expression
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
      val executeExpressionResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      executeExpressionResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = executeExpressionResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idOp2`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "42"
  }

  it should "execute expression in the scope of local expression not cached" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata("from Standard.Base import all\n\n")

      val idOp1 = metadata.addItem(23, 2)
      val idOp2 = metadata.addItem(42, 13)
      val idRes = metadata.addItem(60, 9)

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

      metadata.assertInCode(idOp1, code, "42")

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
        TestMessages.update(contextId, idRes, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // execute expression
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idRes,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.InFrame("fun1 operator1"),
              ""
            )
          )
        )
      )
      val executeExpressionResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      executeExpressionResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = executeExpressionResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idRes`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "42"
  }

  it should "execute expression in the scope of local binding" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata("from Standard.Base import all\n\n")

      val idOp1        = metadata.addItem(23, 2)
      val idOp2        = metadata.addItem(42, 13)
      val idOp2Binding = metadata.addItem(30, 25)
      val idRes        = metadata.addItem(60, 9)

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

      metadata.assertInCode(idOp1, code, "42")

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
        6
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
        TestMessages
          .update(contextId, idOp2Binding, ConstantsGen.NOTHING),
        TestMessages.update(contextId, idRes, ConstantsGen.INTEGER),
        context.executionComplete(contextId)
      )

      // execute expression
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idOp2Binding,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.InFrame(
                "fun1 operator1+operator2"
              ),
              ""
            )
          )
        )
      )
      val executeExpressionResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      executeExpressionResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = executeExpressionResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idOp2Binding`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "85"
  }

  it should "execute expression in the scope of main method" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata("from Standard.Base import all\n\n")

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

      metadata.assertInCode(idOp1, code, "42")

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

      // execute expression
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.InFrame(
                "fun1 operator1+operator2"
              ),
              ""
            )
          )
        )
      )
      val executeExpressionResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      executeExpressionResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = executeExpressionResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "85"
  }

  it should "execute default visualization preprocessor" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val idMain = metadata.addItem(60, 6)

      val code =
        """import Standard.Visualization.Preprocessor
          |
          |main =
          |    fn = x -> x
          |    fn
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
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idMain,
          ConstantsGen.FUNCTION
        ),
        context.executionComplete(contextId)
      )

      // execute expression
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.InFrame(
                "Preprocessor.default_preprocessor 85"
              ),
              ""
            )
          )
        )
      )
      val executeExpressionResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      executeExpressionResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = executeExpressionResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "85"
  }

  it should "execute default visualization preprocessor with a FQN" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val idMain = metadata.addItem(90, 6)

      val code =
        """import Standard.Visualization
          |import Standard.Visualization.Preprocessor
          |
          |main =
          |    fn = x -> x
          |    fn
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
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idMain,
          ConstantsGen.FUNCTION
        ),
        context.executionComplete(contextId)
      )

      // execute expression
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idMain,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.InFrame(
                "Standard.Visualization.Preprocessor.default_preprocessor 85"
              ),
              ""
            )
          )
        )
      )
      val executeExpressionResponses =
        context.receiveNIgnoreExpressionUpdates(3)
      executeExpressionResponses should contain allOf (
        Api.Response(requestId, Api.VisualizationAttached()),
        context.executionComplete(contextId)
      )
      val Some(data) = executeExpressionResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idMain`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "85"
  }

  it should "emit visualization update when attached to a function parameter" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val code =
        """
          |from Standard.Base.Data.Numbers import Number
          |
          |collapsed a =
          |    x = a + 20
          |    x
          |
          |main =
          |    v = collapsed 22
          |    v
          |""".stripMargin.linesIterator.mkString("\n")
      val idMainCollapsed = metadata.addItem(99, 12)
      val idCollapsedA    = metadata.addItem(58, 1)
      val idCollapsedX    = metadata.addItem(70, 6)

      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
      )

      // open files
      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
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
      context.receiveNIgnorePendingExpressionUpdates(
        3
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idMainCollapsed,
          ConstantsGen.INTEGER,
          methodCall = Api.MethodCall(
            Api.MethodPointer(
              "Enso_Test.Test.Main",
              "Enso_Test.Test.Main",
              "collapsed"
            )
          )
        ),
        context.executionComplete(contextId)
      )

      // push `collapsed` call
      val item2 = Api.StackItem.LocalCall(idMainCollapsed)
      context.send(
        Api.Request(requestId, Api.PushContextRequest(contextId, item2))
      )
      context.receiveNIgnorePendingExpressionUpdates(
        4,
        timeoutSeconds = 20
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idCollapsedA,
          ConstantsGen.INTEGER
        ),
        TestMessages.update(
          contextId,
          idCollapsedX,
          ConstantsGen.INTEGER,
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Data.Numbers",
              ConstantsGen.INTEGER,
              "+"
            )
          ),
          false,
          true
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idCollapsedA,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Visualization",
                "encode",
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses2 = context.receiveN(3)
      attachVisualizationResponses2 should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val Some(data2) = attachVisualizationResponses2.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idCollapsedA`
                ),
                data
              )
            ) =>
          data
      }
      new String(data2) shouldEqual "22"
  }

  it should "emit visualization update of ascribed expression" in withContext() {
    context =>
      val contextId       = UUID.randomUUID()
      val requestId       = UUID.randomUUID()
      val visualizationId = UUID.randomUUID()
      val moduleName      = "Enso_Test.Test.Main"
      val metadata        = new Metadata

      val code =
        """from Standard.Base.Data.Numbers import Number
          |
          |main =
          |    v = 22 : Number
          |    v
          |""".stripMargin.linesIterator.mkString("\n")
      val idV = metadata.addItem(62, 11)
      val idR = metadata.addItem(78, 1)

      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)
      val visualizationFile =
        context.writeInSrcDir("Visualization", context.Visualization.code)

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
      )

      // open files
      context.send(
        Api.Request(
          requestId,
          Api.OpenFileRequest(
            visualizationFile,
            context.Visualization.code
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
      context.receiveNIgnorePendingExpressionUpdates(
        4
      ) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        TestMessages.update(
          contextId,
          idV,
          ConstantsGen.INTEGER
        ),
        TestMessages.update(
          contextId,
          idR,
          ConstantsGen.INTEGER
        ),
        context.executionComplete(contextId)
      )

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idV,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.Text(
                "Enso_Test.Test.Visualization",
                "encode",
                Vector()
              ),
              "Enso_Test.Test.Visualization"
            )
          )
        )
      )
      val attachVisualizationResponses = context.receiveN(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idV`
                ),
                data
              )
            ) =>
          data
      }
      new String(data) shouldEqual "22"
  }

  it should "update the value when self argument changes" in withContext() {
    context =>
      val contextId  = UUID.randomUUID()
      val requestId  = UUID.randomUUID()
      val moduleName = "Enso_Test.Test.Main"

      val metadata      = new Metadata
      val idVector1     = metadata.addItem(52, 12, "aa")
      val idVector2     = metadata.addItem(79, 12, "ab")
      val idVector3     = metadata.addItem(106, 25, "ac")
      val idVector3Self = metadata.addItem(106, 7, "ad")

      val code =
        """from Standard.Base import all
          |
          |main =
          |    vector1 = [4, 2, 1, 3]
          |    vector2 = vector1.sort
          |    vector3 = vector2.filter (..Less 2)
          |""".stripMargin.linesIterator.mkString("\n")
      val contents = metadata.appendToCode(code)
      val mainFile = context.writeMain(contents)

      // create context
      context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
      context.receive shouldEqual Some(
        Api.Response(requestId, Api.CreateContextResponse(contextId))
      )

      // open file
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
              Api.MethodPointer(moduleName, moduleName, "main"),
              None,
              Vector()
            )
          )
        )
      )
      context.receiveNIgnoreStdLib(7) should contain theSameElementsAs Seq(
        Api.Response(requestId, Api.PushContextResponse(contextId)),
        Api.Response(
          Api.ExecutionUpdate(
            contextId,
            Seq(
              Api.ExecutionResult.Diagnostic.warning(
                "Unused variable vector3.",
                Some(mainFile),
                Some(model.Range(model.Position(5, 4), model.Position(5, 11)))
              )
            )
          )
        ),
        TestMessages.update(
          contextId,
          idVector1,
          ConstantsGen.VECTOR
        ),
        TestMessages.update(
          contextId,
          idVector2,
          ConstantsGen.VECTOR,
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Data.Vector",
              ConstantsGen.VECTOR,
              "sort"
            ),
            Vector(1, 2, 3, 4)
          )
        ),
        TestMessages.update(
          contextId,
          idVector3Self,
          ConstantsGen.VECTOR
        ),
        TestMessages.update(
          contextId,
          idVector3,
          ConstantsGen.VECTOR,
          Api.MethodCall(
            Api.MethodPointer(
              "Standard.Base.Data.Vector",
              ConstantsGen.VECTOR,
              "filter"
            )
          )
        ),
        context.executionComplete(contextId)
      )
      context.consumeOut shouldEqual List(
        "Enso_Test.Test.Main:6:5: warning: Unused variable vector3.",
        "    6 |     vector3 = vector2.filter (..Less 2)",
        "      |     ^~~~~~~"
      )

      val visualizationId = UUID.randomUUID()

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idVector3,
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

      val attachVisualizationResponses =
        context.receiveNIgnoreExpressionUpdates(2)
      attachVisualizationResponses should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val Some(data) = attachVisualizationResponses.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idVector3`
                ),
                data
              )
            ) =>
          data
      }
      new String(data, StandardCharsets.UTF_8) shouldEqual "[1]"

      // attach visualization
      context.send(
        Api.Request(
          requestId,
          Api.AttachVisualization(
            visualizationId,
            idVector3Self,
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

      // The first attach may still hold the compilation lock. This one is then
      // evaluated by a run, which sends more than the two messages.
      val attachVisualizationResponses3 = receiveUntilQuiet(context, 2)
      attachVisualizationResponses3 should contain(
        Api.Response(requestId, Api.VisualizationAttached())
      )
      val Some(data3) = attachVisualizationResponses3.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idVector3Self`
                ),
                data
              )
            ) =>
          data
      }
      new String(data3, StandardCharsets.UTF_8) shouldEqual "[1, 2, 3, 4]"

      val idVector4     = UUID.randomUUID()
      val idVector4Self = UUID.randomUUID()
      // Modify the file
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(6, 0), model.Position(6, 0)),
                "    vector4 = vector2.filter (..Greater 3)\n"
              ),
              model.TextEdit(
                model.Range(model.Position(10, 1), model.Position(10, 1)),
                s"""[{"index": {"value": 146}, "size": {"value": 28}}, "$idVector4"],"""
              )
            ),
            execute = true,
            idMap = Some(
              model.IdMap(
                Vector(
                  (model.Span(106, 131), idVector3),
                  (model.Span(106, 113), idVector3Self),
                  (model.Span(146, 174), idVector4),
                  (model.Span(146, 153), idVector4Self)
                )
              )
            )
          )
        )
      )

      // Includes a warning about unused variable
      val editFileResponse = context.receiveNIgnoreExpressionUpdates(2)
      editFileResponse should contain(
        context.executionComplete(contextId)
      )

      val Some(data4) = attachVisualizationResponses3.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idVector3Self`
                ),
                data
              )
            ) =>
          data
      }

      new String(data4, StandardCharsets.UTF_8) shouldEqual "[1, 2, 3, 4]"

      // Modify the file by providing the smallest possible edits.
      // There are more efficient ways to do it but this mimics GUI requests and
      // is the root of the problem for #12957
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(
              model.TextEdit(
                model.Range(model.Position(5, 10), model.Position(5, 11)),
                "4"
              ),
              model.TextEdit(
                model.Range(model.Position(5, 32), model.Position(5, 38)),
                "Greater 3"
              ),
              model.TextEdit(
                model.Range(model.Position(6, 10), model.Position(6, 11)),
                "3"
              ),
              model.TextEdit(
                model.Range(model.Position(6, 20), model.Position(6, 21)),
                "4"
              ),
              model.TextEdit(
                model.Range(model.Position(6, 32), model.Position(6, 41)),
                "Less 2"
              ),
              model.TextEdit(
                model.Range(model.Position(10, 22), model.Position(10, 25)),
                "106"
              ),
              model.TextEdit(
                model.Range(model.Position(10, 113), model.Position(10, 116)),
                "149"
              ),
              model.TextEdit(
                model.Range(model.Position(10, 203), model.Position(10, 206)),
                "149"
              )
            ),
            execute = true,
            idMap = Some(
              model.IdMap(
                Vector(
                  (model.Span(106, 134), idVector4),
                  (model.Span(106, 113), idVector4Self),
                  (model.Span(149, 174), idVector3),
                  (model.Span(149, 156), idVector3Self)
                )
              )
            )
          )
        )
      )

      // Includes a warning about unused variable
      val editFileResponse2 = context.receiveNIgnoreExpressionUpdates(4)
      editFileResponse2 should contain allOf (
        Api.Response(
          Api.ExecutionUpdate(
            contextId,
            Seq(
              Api.ExecutionResult.Diagnostic.warning(
                "Unused variable vector3.",
                Some(mainFile),
                Some(model.Range(model.Position(6, 4), model.Position(6, 11)))
              )
            )
          )
        ),
        context.executionComplete(contextId)
      )

      // will fail in #12957
      val Some(dataSelf) = editFileResponse2.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idVector3Self`
                ),
                data
              )
            ) =>
          data
      }

      val Some(dataUpdated) = editFileResponse2.collectFirst {
        case Api.Response(
              None,
              Api.VisualizationUpdate(
                Api.VisualizationContext(
                  `visualizationId`,
                  `contextId`,
                  `idVector3`
                ),
                data
              )
            ) =>
          data
      }

      new String(dataSelf, StandardCharsets.UTF_8) shouldEqual "[4]"
      new String(dataUpdated, StandardCharsets.UTF_8) shouldEqual "[]"
  }

  /** Pushes `main` with its execution held at `holdAt` (by default its
    * `ExecutionComplete`, so after its end-of-run pass; in any case while it
    * still runs and holds its locks), attaches one
    * visualization per expression in `on`, and waits until the scheduler has
    * decided what to do with each `ExecuteJob` the attaches ask for. The held
    * execution is not released.
    *
    * @param module the source of `main`'s module, by default `Main.code`
    * @param holdAt the response to hold the execution at, by default its
    *               `ExecutionComplete`
    * @return the context id, the request id and the visualization ids
    */
  private def attachWhileTheFirstExecutionIsHeld(
    context: TestContext,
    on: Seq[UUID],
    module: Option[String]          = None,
    holdAt: Api.Response => Boolean = isExecutionComplete,
    inFrame: Seq[String]            = Seq(),
    ids: Option[Seq[UUID]]          = None
  ): (UUID, UUID, Seq[UUID]) = {
    val contents   = module.getOrElse(context.Main.code)
    val mainFile   = context.writeMain(contents)
    val moduleName = "Enso_Test.Test.Main"
    val visualizationFile =
      context.writeInSrcDir("Visualization", context.Visualization.code)

    val contextId        = UUID.randomUUID()
    val requestId        = UUID.randomUUID()
    val visualizationIds = ids.getOrElse(on.map(_ => UUID.randomUUID()))
    // one-shot expressions where `inFrame` gives them
    val expressions = on.indices.map { i =>
      inFrame
        .lift(i)
        .map(Api.VisualizationExpression.InFrame(_))
        .getOrElse(
          Api.VisualizationExpression.Text(
            "Enso_Test.Test.Visualization",
            "x -> encode x",
            Vector()
          )
        )
    }

    context.send(
      Api.Request(
        requestId,
        Api.OpenFileRequest(visualizationFile, context.Visualization.code)
      )
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )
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

    // Hold the first execution at `holdAt` (by default its ExecutionComplete,
    // after its end-of-run pass): it still holds its locks and is still
    // running.
    context.executionGate.arm(holdAt)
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
    context.executionGate.awaitReached() shouldBe true

    awaitScheduled(Seq.fill(on.size)(decidedOnExecuteJob)) {
      on.zip(visualizationIds).zip(expressions).foreach {
        case ((expressionId, visualizationId), expression) =>
          context.send(
            Api.Request(
              requestId,
              Api.AttachVisualization(
                visualizationId,
                expressionId,
                Api.VisualizationConfiguration(
                  contextId,
                  expression,
                  "Enso_Test.Test.Visualization"
                )
              )
            )
          )
      }
    }
    (contextId, requestId, visualizationIds)
  }

  /** Whether the scheduler's message says what it did with the ExecuteJob an
    * attach asks for: submitted it, or found a duplicate of it running.
    */
  private def decidedOnExecuteJob(message: String): Boolean =
    message.contains("duplicate job [ExecuteJob") ||
    message.startsWith("Submitting job: ExecuteJob")

  /** Runs `send` and waits until the scheduler has logged, for each of
    * `expected`, a message it accepts.
    *
    * The scheduler logs these at trace level. The log sites in
    * JobExecutionEngine say that this test relies on them.
    */
  private def awaitScheduled(expected: Seq[String => Boolean])(
    send: => Unit
  ): Unit = {
    val schedulerLogger = LoggerFactory.getLogger(
      "org.enso.interpreter.instrument.execution.JobExecutionEngine"
    ) match {
      case logger: ch.qos.logback.classic.Logger => logger
      case other =>
        fail(s"Expected a logback logger, got ${other.getClass}")
    }
    val previousLevel = schedulerLogger.getLevel
    val remaining     = new java.util.ArrayList[String => Boolean]()
    expected.foreach(remaining.add)
    val scheduled = new CountDownLatch(expected.size)
    val observing = ObservedMessage.observe(
      schedulerLogger,
      { message: ObservedMessage =>
        val text = message.getFormattedMessage
        remaining.synchronized {
          val index = (0 until remaining.size()).find(remaining.get(_)(text))
          index.foreach { i =>
            remaining.remove(i)
            scheduled.countDown()
          }
        }
      }
    )
    schedulerLogger.setLevel(ch.qos.logback.classic.Level.TRACE)
    try {
      send
      scheduled.await(30, TimeUnit.SECONDS) shouldBe true
    } finally {
      schedulerLogger.setLevel(previousLevel)
      observing.close()
    }
  }

  /** The responses up to the first that `isLast` accepts. */
  private def receiveUntil(
    context: TestContext
  )(isLast: Api.Response => Boolean): List[Api.Response] =
    context.receiveWithTimeout(60) match {
      case Some(response) if !isLast(response) =>
        response :: receiveUntil(context)(isLast)
      case last => last.toList
    }

  /** Every response until none arrives for `quietSeconds`. */
  private def receiveUntilQuiet(
    context: TestContext,
    quietSeconds: Long
  ): List[Api.Response] =
    Iterator
      .continually(context.receiveWithTimeout(quietSeconds))
      .takeWhile(_.isDefined)
      .flatten
      .toList

  private def visualizationUpdates(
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

  it should "evaluate a visualization attached while an execution is finishing" in withContext(
    sequentialExecution = false
  ) { context =>
    // #510: a visualization attached after the execution's end-of-run pass,
    // but before that execution has ended, is deferred and asks for an
    // ExecuteJob. That job must run, although an equal one is still running.
    val (_, _, Seq(visualizationId)) =
      try attachWhileTheFirstExecutionIsHeld(context, Seq(context.Main.idMainX))
      finally context.executionGate.release()

    val update = Iterator
      .continually(context.receiveWithTimeout(20))
      .takeWhile(_.isDefined)
      .flatten
      .flatMap(response => visualizationUpdates(Seq(response), visualizationId))
      .nextOption()
    update shouldEqual Some("6")
  }

  it should "evaluate a deferred visualization of an expression whose value is not cached" in withContext(
    sequentialExecution = false
  ) { context =>
    // #546: a deferred visualization was evaluated only once its expression's
    // value was in the cache, which keeps the values of bindings only. One on
    // `main`'s last line, which is not a binding, was never evaluated.
    val metadata     = new Metadata
    val idMainResult = metadata.addItem(99, 1, "af")
    metadata.assertInCode(idMainResult, context.Main.text, "z")

    val (_, _, Seq(visualizationId)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainResult),
        Some(metadata.appendToCode(context.Main.text))
      )
      finally context.executionGate.release()

    val update = Iterator
      .continually(context.receiveWithTimeout(20))
      .takeWhile(_.isDefined)
      .flatten
      .flatMap(response => visualizationUpdates(Seq(response), visualizationId))
      .nextOption()
    update shouldEqual Some("50")
  }

  it should "evaluate a deferred visualization from its expression's value, not its progress report" in withContext(
    sequentialExecution = false,
    progressReport      = true
  ) { context =>
    // #611: with progress reporting on, as in the language server, a binding
    // reports its (pending) progress before it is computed, through the
    // callback that also receives computed values. A visualization deferred
    // before then was evaluated on that report's missing value, failed, and
    // the failure was logged as a NullPointerException.
    val idMainX = context.Main.idMainX
    val (contextId, _, Seq(visualizationId)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainX),
        // Hold the first execution as `x` is about to be computed.
        holdAt = {
          case Api.Response(_, Api.ExpressionUpdates(_, updates)) =>
            updates.exists(update =>
              update.expressionId == idMainX &&
              update.payload.isInstanceOf[Api.ExpressionUpdate.Payload.Pending]
            )
          case _ => false
        }
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    responses.collect {
      case Api.Response(
            _,
            failure @ Api.VisualizationExpressionFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              _,
              _
            )
          ) =>
        failure
      case Api.Response(
            _,
            failure @ Api.VisualizationEvaluationFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              _,
              _
            )
          ) =>
        failure
    } shouldBe empty
    visualizationUpdates(responses, visualizationId) shouldEqual Seq("6")
    responses should contain(context.executionComplete(contextId))
  }

  it should "run one execution for all visualizations attached while an execution is finishing" in withContext(
    sequentialExecution = false
  ) { context =>
    val (contextId, _, visualizationIds) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(context.Main.idMainX, context.Main.idMainZ)
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    visualizationUpdates(responses, visualizationIds(0)) shouldEqual Seq("6")
    visualizationUpdates(responses, visualizationIds(1)) shouldEqual Seq("50")
    // The held execution's ExecutionComplete, and one for the single
    // execution that ran after it.
    responses.count(
      _ == context.executionComplete(contextId)
    ) shouldEqual 2
  }

  it should "not run the execution a deferred visualization asked for after the context is pushed" in withContext(
    sequentialExecution = false
  ) { context =>
    val (contextId, requestId, Seq(visualizationId)) =
      attachWhileTheFirstExecutionIsHeld(context, Seq(context.Main.idMainX))
    try {
      // Entering `foo` aborts the held execution of `main`.
      context.send(
        Api.Request(
          requestId,
          Api.PushContextRequest(
            contextId,
            Api.StackItem.LocalCall(context.Main.idMainY)
          )
        )
      )
      context.executionGate.awaitInterrupted() shouldBe true
    } finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    responses should contain(
      Api.Response(requestId, Api.PushContextResponse(contextId))
    )
    // An execution of the stack the user left would evaluate it.
    visualizationUpdates(responses, visualizationId) shouldBe empty
  }

  it should "not run the execution a deferred visualization asked for after the context is destroyed" in withContext(
    sequentialExecution = false
  ) { context =>
    val (contextId, requestId, Seq(visualizationId)) =
      attachWhileTheFirstExecutionIsHeld(context, Seq(context.Main.idMainX))
    try {
      context.send(
        Api.Request(requestId, Api.DestroyContextRequest(contextId))
      )
      context.executionGate.awaitInterrupted() shouldBe true
    } finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    val destroyed = responses.indexOf(
      Api.Response(requestId, Api.DestroyContextResponse(contextId))
    )
    destroyed should be >= 0
    // An execution of the destroyed context would evaluate it, report on the
    // context, and re-create its lock (`getOrCreateContextLock`).
    visualizationUpdates(responses, visualizationId) shouldBe empty
    // (The aborted execution may still report its failure after the response.)
    responses.drop(destroyed + 1).filter {
      case Api.Response(_, Api.ExecutionComplete(`contextId`))    => true
      case Api.Response(_, Api.ExpressionUpdates(`contextId`, _)) => true
      case _                                                      => false
    } shouldBe empty
  }

  it should "keep a visualization that is detached and attached again while an execution runs" in withContext(
    sequentialExecution = false
  ) { context =>
    // #715: the detach waited for the running execution (on the regular job
    // pool), while the attach's upsert, a high-priority job, deferred the
    // visualization at once. The detach then removed what the later attach
    // had set up, and the visualization was never evaluated.
    val idMainX = context.Main.idMainX
    val (contextId, requestId, Seq(visualizationId)) =
      attachWhileTheFirstExecutionIsHeld(context, Seq(idMainX))
    try {
      // Wait until both jobs are scheduled while the execution is held, so
      // the detach is still waiting when the upsert has run.
      awaitScheduled(
        Seq(
          _.startsWith("Submitting job: DetachVisualizationJob"),
          decidedOnExecuteJob
        )
      ) {
        context.send(
          Api.Request(
            requestId,
            Api.DetachVisualization(contextId, visualizationId, idMainX)
          )
        )
        context.send(
          Api.Request(
            requestId,
            Api.AttachVisualization(
              visualizationId,
              idMainX,
              Api.VisualizationConfiguration(
                contextId,
                Api.VisualizationExpression.Text(
                  "Enso_Test.Test.Visualization",
                  "x -> incAndEncode x",
                  Vector()
                ),
                "Enso_Test.Test.Visualization"
              )
            )
          )
        )
      }
    } finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    responses should contain(
      Api.Response(requestId, Api.VisualizationDetached())
    )
    // The update comes from the second attach's expression.
    visualizationUpdates(responses, visualizationId) shouldEqual Seq("7")

    // It is still attached: recomputing `x` updates it again.
    context.send(
      Api.Request(
        requestId,
        Api.RecomputeContextRequest(
          contextId,
          Some(
            Api.InvalidatedExpressions.Expressions(Vector(idMainX), "")
          ),
          None,
          Seq()
        )
      )
    )
    val recomputed = receiveUntilQuiet(context, 5)
    recomputed should contain(
      Api.Response(requestId, Api.RecomputeContextResponse(contextId))
    )
    visualizationUpdates(recomputed, visualizationId) shouldEqual Seq("7")
  }

  /** What answered the one-shot requests of a visualization id: the data, or
    * the failure's message.
    */
  private def oneShotAnswers(
    responses: Seq[Api.Response],
    visualizationId: UUID
  ): Seq[Either[String, String]] =
    responses.collect {
      case Api.Response(
            _,
            Api.VisualizationUpdate(
              Api.VisualizationContext(`visualizationId`, _, _),
              data
            )
          ) =>
        Right(new String(data, StandardCharsets.UTF_8))
      case Api.Response(
            _,
            Api.VisualizationEvaluationFailed(
              Api.VisualizationContext(`visualizationId`, _, _),
              message,
              _
            )
          ) =>
        Left(message)
    }

  /** One-shot expressions that give a text without importing anything. */
  private val isSix    = "if x == 6 then 'six' else 'other'"
  private val isTwelve = "if x * 2 == 12 then 'twelve' else 'other'"

  it should "answer each of two one-shot expressions for one node (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val idMainZ = context.Main.idMainZ
    val (_, _, Seq(first, second)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainZ, idMainZ),
        inFrame = Seq(isSix, isTwelve)
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, first) shouldEqual Seq(Right("six"))
    oneShotAnswers(responses, second) shouldEqual Seq(Right("twelve"))
  }

  it should "answer the one-shot expressions of two nodes that one run reaches (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val (_, _, Seq(first, second)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(context.Main.idMainY, context.Main.idMainZ),
        inFrame = Seq(isSix, isTwelve)
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, first) shouldEqual Seq(Right("six"))
    oneShotAnswers(responses, second) shouldEqual Seq(Right("twelve"))
  }

  it should "answer both one-shot expressions that share a visualization id (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val idMainZ = context.Main.idMainZ
    val shared  = UUID.randomUUID()
    try attachWhileTheFirstExecutionIsHeld(
      context,
      Seq(idMainZ, idMainZ),
      inFrame = Seq(isSix, isTwelve),
      ids     = Some(Seq(shared, shared))
    )
    finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    // in the order they were registered, which need not be the order sent
    oneShotAnswers(responses, shared) should contain theSameElementsAs Seq(
      Right("six"),
      Right("twelve")
    )
  }

  it should "answer a one-shot expression that fails (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val idMainZ = context.Main.idMainZ
    val (_, _, Seq(first, second)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainZ, idMainZ),
        // not imported in the module
        inFrame = Seq("x.to_text", isSix)
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, first) shouldEqual Seq(
      Left("Method `to_text` of type Integer could not be found.")
    )
    oneShotAnswers(responses, second) shouldEqual Seq(Right("six"))
  }

  it should "answer a one-shot expression whose node a run does not reach (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    // as a node that has since been removed
    val gone = UUID.randomUUID()
    val (_, _, Seq(visualizationId)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(gone),
        inFrame = Seq("x.to_text")
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, visualizationId) shouldEqual Seq(
      Left(
        "The expression was not evaluated: the run did not reach its node."
      )
    )
  }

  /** Sends a request with an id of its own, and receives until its response is
    * there.
    *
    * @return all that was received
    */
  private def sendAndAwaitResponse(
    context: TestContext,
    request: org.enso.polyglot.runtime.Runtime.ApiRequest
  ): List[Api.Response] = {
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, request))
    var received = List.empty[Api.Response]
    while (!received.exists(_.correlationId.contains(requestId))) {
      val response = context.receiveWithTimeout(30)
      response shouldBe defined
      received = received ++ response
    }
    received
  }

  it should "answer the one-shot expressions waiting in a destroyed context (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val idMainZ = context.Main.idMainZ
    val (contextId, _, visualizationIds) =
      attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainZ, idMainZ),
        inFrame = Seq(isSix, isTwelve)
      )
    // the destroy ends the held run, so it takes effect while it is held
    val destroyed =
      try sendAndAwaitResponse(context, Api.DestroyContextRequest(contextId))
      finally context.executionGate.release()

    val responses = destroyed ++ receiveUntilQuiet(context, 5)
    visualizationIds.foreach { id =>
      oneShotAnswers(responses, id) shouldEqual Seq(
        Left("The execution context was destroyed.")
      )
    }
  }

  it should "answer the one-shot expressions waiting when the last frame is popped (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val idMainZ = context.Main.idMainZ
    val (contextId, _, visualizationIds) =
      attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainZ, idMainZ),
        inFrame = Seq(isSix, isTwelve)
      )
    val popped =
      try sendAndAwaitResponse(context, Api.PopContextRequest(contextId))
      finally context.executionGate.release()

    val responses = popped ++ receiveUntilQuiet(context, 5)
    visualizationIds.foreach { id =>
      oneShotAnswers(responses, id) shouldEqual Seq(
        Left("The execution stack is empty.")
      )
    }
  }

  it should "leave the one-shot expressions to a queued run when interrupted (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val idMainZ = context.Main.idMainZ
    val (contextId, _, Seq(first, second)) =
      attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainZ, idMainZ),
        inFrame = Seq(isSix, isTwelve)
      )
    val interrupted =
      try sendAndAwaitResponse(context, Api.InterruptContextRequest(contextId))
      finally context.executionGate.release()

    val responses = interrupted ++ receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, first) shouldEqual Seq(Right("six"))
    oneShotAnswers(responses, second) shouldEqual Seq(Right("twelve"))
  }

  /** Runs `start`, holds the run it asks for before that one has started the
    * program, and runs `whileHeld`.
    */
  private def holdingTheNextRunAtItsStart(
    start: => Unit
  )(whileHeld: => Unit): Unit = {
    val logger = LoggerFactory.getLogger(
      "org.enso.interpreter.instrument.job.ExecuteJob"
    ) match {
      case logger: ch.qos.logback.classic.Logger => logger
      case other =>
        fail(s"Expected a logback logger, got ${other.getClass}")
    }
    val previousLevel = logger.getLevel
    val armed         = new java.util.concurrent.atomic.AtomicBoolean(true)
    val held          = new CountDownLatch(1)
    val released      = new CountDownLatch(1)
    val observing = ObservedMessage.observe(
      logger,
      { message: ObservedMessage =>
        if (
          message.getFormattedMessage.startsWith("Hooks are run") &&
          armed.compareAndSet(true, false)
        ) {
          held.countDown()
          val _ = released.await(60, TimeUnit.SECONDS)
        }
      }
    )
    logger.setLevel(ch.qos.logback.classic.Level.TRACE)
    try {
      start
      held.await(30, TimeUnit.SECONDS) shouldBe true
      whileHeld
    } finally {
      released.countDown()
      logger.setLevel(previousLevel)
      observing.close()
    }
  }

  /** Attaches a one-shot expression to a run, interrupts a context while that
    * run computes, and gives the answers.
    *
    * @param other whether to interrupt a context other than the run's
    * @param queued whether to attach a second one while the run computes, whose
    *               execution is then queued behind it
    */
  private def answersWhenInterrupted(
    context: TestContext,
    other: Boolean  = false,
    queued: Boolean = false
  ): Seq[Either[String, String]] = {
    val metadata = new Metadata
    val code =
      """main =
        |    x = 6
        |    y = Main.count x
        |    y
        |
        |count n = if n == 0 then 0 else Main.count n-1
        |""".stripMargin.linesIterator.mkString("\n")
    val idMainX  = metadata.addItem(code.indexOf("6"), 1)
    val idMainY  = metadata.addItem(code.indexOf("Main.count x"), 12)
    val contents = metadata.appendToCode(code)
    val mainFile = context.writeMain(contents)

    val contextId      = UUID.randomUUID()
    val otherContextId = UUID.randomUUID()
    sendAndAwaitResponse(context, Api.CreateContextRequest(contextId))
    sendAndAwaitResponse(context, Api.CreateContextRequest(otherContextId))
    sendAndAwaitResponse(context, Api.OpenFileRequest(mainFile, contents))

    val visualizationId = UUID.randomUUID()
    val queuedId        = UUID.randomUUID()
    def attach(id: UUID): Unit =
      awaitScheduled(Seq(decidedOnExecuteJob)) {
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.AttachVisualization(
              id,
              idMainY,
              Api.VisualizationConfiguration(
                contextId,
                Api.VisualizationExpression.InFrame(isSix),
                "Enso_Test.Test.Main"
              )
            )
          )
        )
      }
    holdingTheNextRunAtItsStart {
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.PushContextRequest(
            contextId,
            Api.StackItem.ExplicitCall(
              Api.MethodPointer(
                "Enso_Test.Test.Main",
                "Enso_Test.Test.Main",
                "main"
              ),
              None,
              Vector()
            )
          )
        )
      )
    } {
      // the held run covers this one: it queues no execution
      attach(visualizationId)
      context.executionGate.arm {
        case Api.Response(_, Api.ExpressionUpdates(_, updates)) =>
          updates.exists(_.expressionId == idMainX)
        case _ => false
      }
    }
    val interrupted =
      try {
        context.executionGate.awaitReached() shouldBe true
        if (queued) attach(queuedId)
        sendAndAwaitResponse(
          context,
          Api.InterruptContextRequest(
            if (other) otherContextId else contextId
          )
        )
      } finally context.executionGate.release()

    val responses = interrupted ++ receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, visualizationId) ++
    (if (queued) oneShotAnswers(responses, queuedId) else Nil)
  }

  it should "answer the one-shot expressions of a run that is interrupted with none queued (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    answersWhenInterrupted(context) shouldEqual Seq(
      Left(Api.ExecutionStoppedMessage)
    )
  }

  // the queued run evaluates nothing that the interrupt has stopped
  it should "answer the one-shot expressions of a run that is interrupted with one queued, each once (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    answersWhenInterrupted(context, queued = true) shouldEqual Seq(
      Left(Api.ExecutionStoppedMessage),
      Left(Api.ExecutionStoppedMessage)
    )
  }

  it should "evaluate the one-shot expressions of a run although another context is interrupted (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    answersWhenInterrupted(context, other = true) shouldEqual Seq(
      Right("six")
    )
  }

  it should "not answer a one-shot expression from a Live run of frames not shown (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val (contextId, _, _) =
      try attachWhileTheFirstExecutionIsHeld(context, Seq())
      finally context.executionGate.release()
    receiveUntilQuiet(context, 5)

    val visualizationId = UUID.randomUUID()
    var received        = List.empty[Api.Response]
    holdingTheNextRunAtItsStart {
      received = sendAndAwaitResponse(
        context,
        Api.RecomputeContextRequest(
          contextId,
          None,
          Some(Api.ExecutionEnvironment.Live()),
          Seq()
        )
      )
    } {
      // the run of the entered function waits for the held Live run of `main`
      awaitScheduled(Seq(decidedOnExecuteJob)) {
        received ++= sendAndAwaitResponse(
          context,
          Api.PushContextRequest(
            contextId,
            Api.StackItem.LocalCall(context.Main.idMainY)
          )
        )
      }
      awaitScheduled(Seq(decidedOnExecuteJob)) {
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.AttachVisualization(
              visualizationId,
              context.Main.idFooZ,
              Api.VisualizationConfiguration(
                contextId,
                Api.VisualizationExpression
                  .InFrame("if x == 5 then 'five' else 'other'"),
                "Enso_Test.Test.Main"
              )
            )
          )
        )
      }
    }

    val responses = received ++ receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, visualizationId) shouldEqual Seq(Right("five"))
  }

  /** Attaches a one-shot expression in the context, and waits until the
    * scheduler has decided on the execution it asks for.
    */
  private def attachOneshot(
    context: TestContext,
    contextId: UUID,
    visualizationId: UUID,
    on: UUID,
    expression: String
  ): Unit =
    awaitScheduled(Seq(decidedOnExecuteJob)) {
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.AttachVisualization(
            visualizationId,
            on,
            Api.VisualizationConfiguration(
              contextId,
              Api.VisualizationExpression.InFrame(expression),
              "Enso_Test.Test.Main"
            )
          )
        )
      )
    }

  /** Enters `foo` without asking for an execution, as the IDE does. */
  private def enterWithoutExecution(
    context: TestContext,
    contextId: UUID
  ): List[Api.Response] =
    sendAndAwaitResponse(
      context,
      Api.PushContextRequest(
        contextId,
        Api.StackItem.LocalCall(context.Main.idMainY),
        false
      )
    )

  private val notShown =
    "The expression was not evaluated: its frame is not shown any more."

  it should "answer the one-shot expressions of the frames a push without execution leaves (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val idMainZ = context.Main.idMainZ
    val (contextId, _, Seq(first, second)) =
      attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainZ, idMainZ),
        inFrame = Seq(isSix, isTwelve)
      )
    val pushed =
      try enterWithoutExecution(context, contextId)
      finally context.executionGate.release()

    // answered before anything asks for another execution
    val responses = pushed ++ receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, first) shouldEqual Seq(Left(notShown))
    oneShotAnswers(responses, second) shouldEqual Seq(Left(notShown))

    // asked for after the push: it is for the entered function
    val entered = UUID.randomUUID()
    attachOneshot(
      context,
      contextId,
      entered,
      context.Main.idFooZ,
      "if x == 5 then 'five' else 'other'"
    )
    oneShotAnswers(
      receiveUntilQuiet(context, 5),
      entered
    ) shouldEqual Seq(Right("five"))
  }

  it should "answer the one-shot expressions that a push without execution leaves during a Live run (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val (contextId, _, _) =
      try attachWhileTheFirstExecutionIsHeld(context, Seq())
      finally context.executionGate.release()
    receiveUntilQuiet(context, 5)

    val visualizationId = UUID.randomUUID()
    var received        = List.empty[Api.Response]
    holdingTheNextRunAtItsStart {
      received = sendAndAwaitResponse(
        context,
        Api.RecomputeContextRequest(
          contextId,
          None,
          Some(Api.ExecutionEnvironment.Live()),
          Seq()
        )
      )
    } {
      // on a node no run reaches, as one that has since been removed
      attachOneshot(
        context,
        contextId,
        visualizationId,
        UUID.randomUUID(),
        isSix
      )
      received ++= enterWithoutExecution(context, contextId)
    }

    val responses = received ++ receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, visualizationId) shouldEqual Seq(Left(notShown))
  }

  it should "answer the one-shot expressions of a frame that is popped (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val (contextId, _, _) =
      try attachWhileTheFirstExecutionIsHeld(context, Seq())
      finally context.executionGate.release()
    receiveUntilQuiet(context, 5)
    sendAndAwaitResponse(
      context,
      Api.PushContextRequest(
        contextId,
        Api.StackItem.LocalCall(context.Main.idMainY)
      )
    )
    receiveUntilQuiet(context, 5)

    val visualizationId = UUID.randomUUID()
    var popped          = List.empty[Api.Response]
    // the recompute's run is held and then finds its frame gone, which leaves
    // the answer to the run that the pop asks for
    holdingTheNextRunAtItsStart {
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.RecomputeContextRequest(contextId, None, None, Seq())
        )
      )
    } {
      attachOneshot(
        context,
        contextId,
        visualizationId,
        context.Main.idFooZ,
        isSix
      )
      popped = sendAndAwaitResponse(context, Api.PopContextRequest(contextId))
    }

    val responses = popped ++ receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, visualizationId) shouldEqual Seq(
      Left("The expression was not evaluated: the run did not reach its node.")
    )
  }

  it should "answer a one-shot expression that overflows the stack (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val metadata = new Metadata
    val code =
      """main =
        |    x = 6
        |    y = x + 1
        |    y
        |
        |deep n = 1 + Main.deep n
        |""".stripMargin.linesIterator.mkString("\n")
    val idMainY = metadata.addItem(code.indexOf("x + 1"), 5)
    val (_, _, Seq(first, second)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainY, idMainY),
        Some(metadata.appendToCode(code)),
        inFrame = Seq("Main.deep x", isSix)
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, first) shouldEqual Seq(
      Left("StackOverflowError")
    )
    oneShotAnswers(responses, second) shouldEqual Seq(Right("six"))
  }

  it should "answer the one-shot expressions of a node whose value is an error (#1135)" in withContext(
    sequentialExecution = false
  ) { context =>
    val metadata = new Metadata
    val code =
      """from Standard.Base import all
        |
        |main =
        |    x = 6
        |    y = Panic.throw "boom"
        |    y
        |""".stripMargin.linesIterator.mkString("\n")
    val idMainY =
      metadata.addItem(
        code.indexOf("Panic.throw"),
        "Panic.throw \"boom\"".length
      )
    val (_, _, Seq(first, second)) =
      try attachWhileTheFirstExecutionIsHeld(
        context,
        Seq(idMainY, idMainY),
        Some(metadata.appendToCode(code)),
        inFrame = Seq("x.to_text", "(x * 2).to_text")
      )
      finally context.executionGate.release()

    val responses = receiveUntilQuiet(context, 5)
    oneShotAnswers(responses, first) shouldEqual Seq(Right("6"))
    oneShotAnswers(responses, second) shouldEqual Seq(Right("12"))
  }

}
