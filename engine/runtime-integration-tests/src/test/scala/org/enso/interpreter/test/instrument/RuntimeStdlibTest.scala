package org.enso.interpreter.test.instrument

import org.enso.interpreter.test.Metadata
import org.enso.pkg.{Package, PackageManager, QualifiedName}
import org.enso.common.LanguageInfo
import org.enso.common.RuntimeOptions
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.Suggestion
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.testkit.OsSpec
import org.graalvm.polyglot.Context
import org.scalatest.concurrent.{TimeLimitedTests, TimeLimits}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.io.{ByteArrayOutputStream, File}
import java.nio.file.{Files, Paths}
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.logging.Level
import scala.collection.mutable
import scala.concurrent.duration._

@scala.annotation.nowarn("msg=multiarg infix syntax")
class RuntimeStdlibTest
    extends AnyFlatSpec
    with TimeLimitedTests
    with TimeLimits
    with Matchers
    with BeforeAndAfterEach
    with BeforeAndAfterAll
    with OsSpec {

  import RuntimeStdlibTest._

  override val timeLimit = 5.minutes

  final val ContextPathSeparator: String = File.pathSeparator

  var context: TestContext = _

  class TestContext(packageName: String)
      extends InstrumentTestContext(packageName) {
    val distributionHome: File =
      Paths.get("../../distribution/component").toFile.getAbsoluteFile
    val editionHome: File =
      Paths.get("../../distribution/lib").toRealPath().toFile.getAbsoluteFile
    val edition = TestEdition.readStdlib(editionHome)

    override val pkg: Package[File] =
      PackageManager.Default.create(
        tmpDir.toFile,
        packageName,
        "Enso_Test",
        edition = Some(edition)
      )
    val out: ByteArrayOutputStream = new ByteArrayOutputStream()
    val context =
      Context
        .newBuilder(LanguageInfo.ID)
        .allowExperimentalOptions(true)
        .allowAllAccess(true)
        .option(RuntimeOptions.PROJECT_ROOT, pkg.root.getAbsolutePath)
        .option(
          RuntimeOptions.LANGUAGE_HOME_OVERRIDE,
          distributionHome.toString
        )
        .option(RuntimeOptions.LOG_LEVEL, Level.WARNING.getName)
        .option(RuntimeOptions.CHECK_CWD, "false")
        .option(RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION, "true")
        .option(RuntimeServerInfo.ENABLE_OPTION, "true")
        .option(RuntimeOptions.INTERACTIVE_MODE, "true")
        .option(
          RuntimeOptions.DISABLE_IR_CACHES,
          InstrumentTestContext.DISABLE_IR_CACHE
        )
        .out(out)
        .logHandler(System.err)
        .serverTransport(runtimeServerEmulator.makeServerTransport)
        .build()

    def toPackagesPath(paths: String*): String =
      paths.mkString(File.pathSeparator)

    def writeFile(file: File, contents: String): File =
      Files.write(file.toPath, contents.getBytes).toFile

    def writeInSrcDir(moduleName: String, contents: String): File = {
      val file = new File(pkg.sourceDir, s"$moduleName.enso")
      Files.write(file.toPath, contents.getBytes).toFile
    }

    override def receive: Option[Api.Response] = {
      Option(messageQueue.poll(3, TimeUnit.SECONDS))
    }

    def receive(timeout: Long): Option[Api.Response] = {
      Option(messageQueue.poll(timeout, TimeUnit.SECONDS))
    }

    def receiveN(n: Int): List[Api.Response] = {
      Iterator.continually(receive).take(n).flatten.toList
    }

    /** Receives messages until every one of `conditions` has been satisfied by
      * at least one received message, in any order, or until no message
      * arrives within `timeout` seconds.
      *
      * @return all the messages received, in arrival order
      */
    def receiveAllUntil(
      conditions: Seq[Api.Response => Boolean],
      timeout: Long
    ): List[Api.Response] = {
      val pending  = mutable.ArrayBuffer.from(conditions)
      val received = mutable.ListBuffer[Api.Response]()
      var timedOut = false
      while (pending.nonEmpty && !timedOut) {
        receive(timeout) match {
          case Some(response) =>
            received += response
            pending.filterInPlace(condition => !condition(response))
          case None =>
            timedOut = true
        }
      }
      received.toList
    }

    def consumeOut: List[String] = {
      val result = out.toString
      out.reset()
      result.linesIterator.toList
    }

  }

  def extractTypes(suggestion: Suggestion): Seq[QualifiedName] = {
    val arguments  = Suggestion.Arguments(suggestion)
    val argTypes   = arguments.map(_.reprType)
    val selfType   = Suggestion.SelfType(suggestion)
    val returnType = suggestion.returnType

    (argTypes ++ selfType :+ returnType).map(QualifiedName.fromString)
  }

  /** Checks if a given type name has been resolved.
    *
    * If a type in the type signature has not been resolved, its name will
    * consist only of one segment. Every resolved type name will be mapped to its
    * qualified type name which must have at least 3 parts (as the project name
    * itself is two parts minimum).
    */
  def isResolved(name: QualifiedName): Boolean =
    name.path.size > 1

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

  it should "import Base modules" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"

    val metadata = new Metadata

    val imports = context.edition.libraries.keys
      .filter(_.name != "Base")
      .map(lib => s"import ${lib.namespace}.${lib.name}")
      .mkString(System.lineSeparator())

    val code =
      s"""from Standard.Base import all
         |
         |$imports
         |
         |main = IO.println "Hello World!"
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
            Api.MethodPointer(moduleName, "Main", "main"),
            None,
            Vector()
          )
        )
      )
    )
    // The suggestions for `Main` are sent by an `AnalyzeModuleJob`, which
    // `EnsureCompiledJob` hands to the background job pool. It runs
    // concurrently with the `ExecuteJob` that sends `ExecutionComplete`, so
    // nothing orders the two: wait for both rather than stopping at
    // `ExecutionComplete`. The standard library's own suggestions come from
    // further background jobs and are not waited for.
    val responses =
      context.receiveAllUntil(
        Seq(
          _ == context.executionComplete(contextId),
          {
            case Api.Response(
                  None,
                  Api.SuggestionsDatabaseModuleUpdateNotification(
                    `moduleName`,
                    _,
                    _,
                    _
                  )
                ) =>
              true
            case _ => false
          }
        ),
        timeout = 180
      )
    // sanity check
    responses should contain allOf (
      Api.Response(requestId, Api.PushContextResponse(contextId)),
      context.executionComplete(contextId),
    )

    // check that the suggestion notifications are received
    val errors: mutable.Map[String, Vector[ErrorEntry]] =
      mutable.Map()
    val suggestions = responses.collect {
      case Api.Response(
            None,
            Api.SuggestionsDatabaseModuleUpdateNotification(
              module,
              actions,
              _,
              updates
            )
          ) =>
        (actions.nonEmpty || updates.nonEmpty) shouldBe true
        updates.toVector.foreach { update =>
          val types           = extractTypes(update.suggestion).toSet
          val unresolvedTypes = types.filterNot(isResolved)
          if (unresolvedTypes.nonEmpty) {
            errors.updateWith(module) {
              case Some(values) =>
                Some(values :+ ErrorEntry(update.suggestion, unresolvedTypes))
              case None =>
                Some(Vector(ErrorEntry(update.suggestion, unresolvedTypes)))
            }
          }
        }
    }
    withClue(
      s"No suggestions update for $moduleName. Received: " +
      responses.map(_.payload.getClass.getSimpleName).mkString(", ")
    ) {
      suggestions.isEmpty shouldBe false
    }

    // check that types are qualified
    if (errors.nonEmpty) {
      val numberOfErrors = errors.size
      val report =
        errors
          .map { case (module, entries) =>
            val suggestions = entries.map(entry =>
              s"${entry.suggestion.name}(${entry.unresolvedTypes.mkString(",")})"
            )
            s"$module: ${suggestions.mkString(",")}"
          }
          .mkString("\n")
      fail(
        s"Found $numberOfErrors modules with unresolved types in method signatures:\n$report"
      )
    }

    // check LibraryLoaded notifications
    val contentRootNotifications = responses.collect {
      case Api.Response(
            None,
            Api.LibraryLoaded(namespace, name, version, _)
          ) =>
        (namespace, name, version)
    }

    val expectedLibraries = context.edition.libraries.keys.map { lib =>
      (lib.namespace, lib.name, TestEdition.testLibraryVersion.toString)
    }
    contentRootNotifications should contain theSameElementsAs expectedLibraries

    context.consumeOut shouldEqual List("Hello World!")
  }

  it should "send an error for the node of a list with an error in it" in {
    val contextId  = UUID.randomUUID()
    val requestId  = UUID.randomUUID()
    val moduleName = "Enso_Test.Test.Main"

    val nodes = Seq(
      "literal"        -> "[1, failing, 3]",
      "map"            -> "[1, 2, 3].map (fail_at 2)",
      "map_with_index" -> "[1, 2, 3].map_with_index (_-> x-> fail_at 2 x)",
      "Vector.new"     -> "Vector.new 3 (fail_at 1)",
      "zip"            -> "[1, 2, 3].zip [1, 2, 3] (x-> _-> fail_at 2 x)",
      "Vector.build"   -> "Vector.build (b-> [1, 2, 3].each (x-> b.append (fail_at 2 x)))"
    )
    val metadata = new Metadata
    val code     = new StringBuilder
    code ++= "from Standard.Base import all\n\n"
    code ++= "fail_at n x = if x == n then Error.throw \"failed\" else x\n\n"
    code ++= "main =\n    failing = fail_at 1 1\n"
    val ids = nodes.zipWithIndex.map { case ((name, expression), i) =>
      code ++= s"    node_$i = "
      val id = metadata.addItem(code.length, expression.length)
      code ++= s"$expression\n"
      name -> id
    }
    code ++= "    IO.println \"done\"\n"
    val contents = metadata.appendToCode(code.toString)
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
            Api.MethodPointer(moduleName, "Main", "main"),
            None,
            Vector()
          )
        )
      )
    )
    val responses = context.receiveAllUntil(
      Seq(_ == context.executionComplete(contextId)),
      timeout = 180
    )
    val payloads = responses
      .collect {
        case Api.Response(None, Api.ExpressionUpdates(`contextId`, updates)) =>
          updates.toSeq.map(update => update.expressionId -> update.payload)
      }
      .flatten
      .toMap
    for ((name, id) <- ids) withClue(s"$name: ") {
      payloads.get(id) should matchPattern {
        case Some(Api.ExpressionUpdate.Payload.DataflowError(_)) =>
      }
    }
    context.consumeOut should contain("done")
  }

}

object RuntimeStdlibTest {

  case class ErrorEntry(
    suggestion: Suggestion,
    unresolvedTypes: Set[QualifiedName] = Set()
  )
}
