package org.enso.interpreter.test.instrument

import org.enso.common.{LanguageInfo, MethodNames, RuntimeOptions}
import org.enso.interpreter.runtime.EnsoContext
import org.enso.interpreter.runtime.`type`.ConstantsGen
import org.enso.interpreter.test.Metadata
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.text.editing.model
import org.enso.text.editing.model.TextEdit
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.nio.file.{Files, Path, Paths}
import java.util.UUID

/** Renaming an open project of which a module was loaded from its IR cache.
  *
  * The metadata of cached IR is read when it is first needed, and names the
  * modules it refers to. The function bodies of a module are compiled when they
  * are first called, so after a rename they read metadata with the names of
  * before. See Note [A Rename Reloads The Project's Cached Modules] in
  * `RenameProjectCmd`.
  */
class RuntimeRenameCachedModuleTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach
    with org.enso.testkit.ReportLogsOnFailure {

  private var context: TestContext = _

  class TestContext(packageName: String)
      extends InstrumentTestContext(packageName) {
    val context =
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
          "true"
        )
        .option(RuntimeOptions.ENABLE_PROJECT_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_PROGRESS_REPORT, "false")
        .option(RuntimeOptions.ENABLE_EXECUTION_TIMER, "false")
        .option(RuntimeOptions.DISABLE_IR_CACHES, "false")
        .option(RuntimeServerInfo.ENABLE_OPTION, "true")
        .option(RuntimeOptions.INTERACTIVE_MODE, "true")
        .option(
          RuntimeOptions.LANGUAGE_HOME_OVERRIDE,
          Paths.get("../../distribution/component").toFile.getAbsolutePath
        )
        .option(RuntimeOptions.EDITION_OVERRIDE, "0.0.0-dev")
        .logHandler(System.err)
        .serverTransport(runtimeServerEmulator.makeServerTransport)
        .build()

    lazy val languageContext: EnsoContext = context
      .getBindings(LanguageInfo.ID)
      .invokeMember(MethodNames.TopScope.LEAK_CONTEXT)
      .asHostObject[EnsoContext]

    def libPath: Path = pkg.sourceDir.toPath.resolve("Lib.enso")
  }

  private val metadata = new Metadata
  private val idResult = metadata.addItem(40, 11)
  private val mainCode = metadata.appendToCode(
    """import project.Lib
      |
      |main =
      |    result = Lib.first 1
      |    result
      |
      |choose x = case x of
      |    Lib.T.B -> Lib.first 1
      |    _ -> Lib.other 1
      |
      |choose_first = choose Lib.T.B
      |
      |choose_other = choose 0
      |""".stripMargin.linesIterator.mkString("\n")
  )

  /** A new comment each time: the cache is per user and keyed by the source. */
  private var libCode: String = _

  override protected def beforeEach(): Unit = {
    libCode = s"""# ${UUID.randomUUID()}
                 |type T
                 |    A v
                 |    B
                 |
                 |    get self = case self of
                 |        T.A v -> v
                 |        T.B -> 0
                 |
                 |make v = T.A v
                 |
                 |first v = v
                 |
                 |other v = (make v).get
                 |
                 |third = other 41
                 |""".stripMargin.linesIterator.mkString("\n")
  }

  override protected def afterEach(): Unit = closeContext()

  private def closeContext(): Unit =
    if (context != null) {
      context.close()
      context = null
    }

  /** Opens the project `Test` and runs its `main`. */
  private def openProject(): UUID = {
    context = new TestContext("Test")
    context.writeMain(mainCode)
    Files.writeString(context.libPath, libCode)
    context.init()
    val Some(Api.Response(_, Api.InitializedNotification())) = context.receive
    val contextId                                            = createContext()
    val requestId                                            = UUID.randomUUID()
    context.send(
      Api.Request(
        requestId,
        Api.OpenFileRequest(context.pkg.mainFile, mainCode)
      )
    )
    context.receive shouldEqual Some(
      Api.Response(Some(requestId), Api.OpenFileResponse)
    )
    resultType(push(contextId, "Test", "Main", "main")) shouldEqual integer
    contextId
  }

  /** Creates an execution context and waits until it is there: the commands
    * run asynchronously, and a push that overtakes the creation is answered
    * with `ContextNotExistError` and runs nothing.
    */
  private def createContext(): UUID = {
    val contextId = UUID.randomUUID()
    val requestId = UUID.randomUUID()
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    // what is left of the commands before it can come first
    val reply = Iterator
      .continually(context.receiveWithTimeout(60))
      .map(_.getOrElse(fail("Timed out waiting for the context")))
      .find(_.correlationId.contains(requestId))
    reply shouldEqual Some(
      Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    contextId
  }

  /** Runs the project once, so that `Lib` has an IR cache, and opens it again,
    * so that `Lib` is loaded from it.
    */
  private def openProjectWithCachedLib(): UUID = {
    openProject()
    context.send(
      Api.Request(UUID.randomUUID(), Api.StartBackgroundProcessing())
    )
    val lib      = context.languageContext.findModule("Enso_Test.Test.Lib").get
    val deadline = System.currentTimeMillis() + 30000
    while (!hasCache(lib) && System.currentTimeMillis() < deadline) {
      Thread.sleep(20)
    }
    closeContext()

    val contextId = openProject()
    withClue("Lib was loaded from its cache: ") {
      context.languageContext
        .findModule("Enso_Test.Test.Lib")
        .get
        .wasLoadedFromCache() shouldBe true
    }
    contextId
  }

  private def hasCache(
    module: org.enso.interpreter.runtime.Module
  ): Boolean = module.getCache.load(context.languageContext).isPresent

  private def rename(contextId: UUID): Unit = {
    context.pkg.rename("Foo")
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.RenameProject("Enso_Test", "Test", "Foo")
      )
    )
    resultType(untilExecuted(contextId)) shouldEqual integer
  }

  private def push(
    contextId: UUID,
    project: String,
    module: String,
    method: String
  ): List[Api.Response] = {
    val name = s"Enso_Test.$project.$module"
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.PushContextRequest(
          contextId,
          Api.StackItem
            .ExplicitCall(Api.MethodPointer(name, name, method), None, Vector())
        )
      )
    )
    untilExecuted(contextId)
  }

  /** Receives responses until the context is executed, which must succeed. */
  private def untilExecuted(contextId: UUID): List[Api.Response] = {
    val received = List.newBuilder[Api.Response]
    var done     = false
    while (!done) {
      context.receiveWithTimeout(60) match {
        case Some(Api.Response(None, Api.ExecutionComplete(`contextId`))) =>
          done = true
        case Some(
              Api.Response(None, Api.ExecutionFailed(`contextId`, failure))
            ) =>
          fail(s"The execution failed: $failure")
        case Some(r @ Api.Response(_, _: Api.Error)) =>
          fail(s"The request failed: $r")
        case Some(r) => received += r
        case None    => fail("Timed out waiting for the execution to complete")
      }
    }
    received.result()
  }

  /** The integer type of a project that does not import `Standard.Base`. */
  private val integer = Some(ConstantsGen.INTEGER_BUILTIN)

  /** The type of `result` in the last update for it, which must be a value. */
  private def resultType(responses: List[Api.Response]): Option[String] =
    responses
      .collect { case Api.Response(None, Api.ExpressionUpdates(_, updates)) =>
        updates.filter(_.expressionId == idResult)
      }
      .flatten
      .lastOption
      .map { update =>
        withClue(s"$update: ") {
          update.payload shouldBe a[Api.ExpressionUpdate.Payload.Value]
        }
        update.expressionType.get.visibleType.last
      }

  "Renaming a project" should "keep the functions of a cached module callable after an edit" in {
    val contextId = openProjectWithCachedLib()
    rename(contextId)

    // Lib.other has not run yet
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(
            TextEdit(
              model.Range(model.Position(3, 17), model.Position(3, 22)),
              "other"
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    resultType(untilExecuted(contextId)) shouldEqual integer
  }

  it should "keep the functions of a cached module callable before an edit" in {
    val contextId = openProjectWithCachedLib()
    rename(contextId)

    // Lib.third has not run yet
    val other = createContext()
    push(other, "Foo", "Lib", "third")
  }

  it should "keep the functions of a cached module callable from code that has run" in {
    val contextId = openProjectWithCachedLib()
    val other     = createContext()
    push(other, "Test", "Main", "choose_first")
    context.send(
      Api.Request(UUID.randomUUID(), Api.DestroyContextRequest(other))
    )
    rename(contextId)

    // Main.choose has run, but not its branch that calls Lib.other
    val another = createContext()
    push(another, "Foo", "Main", "choose_other")
  }
}
