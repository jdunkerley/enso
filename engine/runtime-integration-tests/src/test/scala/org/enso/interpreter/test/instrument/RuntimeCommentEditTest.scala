package org.enso.interpreter.test.instrument

import org.enso.common.{LanguageInfo, RuntimeOptions}
import org.enso.logger.ObservedMessage
import org.enso.polyglot.RuntimeServerInfo
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.text.editing.model
import org.graalvm.polyglot.Context
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.LoggerFactory

import java.io.{ByteArrayOutputStream, File}
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.{CountDownLatch, TimeUnit}
import java.util.logging.Level
import scala.collection.mutable.ListBuffer

/** Edits that change only comments run nothing (#999; Note [A Comment Runs
  * Nothing] in EditFileCmd).
  */
class RuntimeCommentEditTest
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  private val moduleName = "Enso_Test.Test.Main"

  /** @param strict whether an error in the code makes a compilation fail, as
    *                in no language server
    */
  class TestContext(strict: Boolean = false)
      extends InstrumentTestContext("Test") {
    val out: ByteArrayOutputStream = new ByteArrayOutputStream()

    def writeInSrcDir(moduleName: String, contents: String): File =
      Files
        .writeString(
          pkg.sourceDir.toPath.resolve(s"$moduleName.enso"),
          contents
        )
        .toFile

    protected val context: Context =
      Context
        .newBuilder(LanguageInfo.ID)
        .allowExperimentalOptions(true)
        .allowAllAccess(true)
        .option(RuntimeOptions.PROJECT_ROOT, pkg.root.getAbsolutePath)
        .option(RuntimeOptions.LOG_LEVEL, Level.WARNING.getName)
        .option(RuntimeOptions.CHECK_CWD, "false")
        // as in the language server: an edit does not wait for a run
        .option(
          RuntimeOptions.INTERPRETER_SEQUENTIAL_COMMAND_EXECUTION,
          "false"
        )
        .option(RuntimeOptions.JOB_PARALLELISM, "4")
        .option(RuntimeOptions.ENABLE_PROJECT_SUGGESTIONS, "true")
        .option(RuntimeOptions.ENABLE_PROGRESS_REPORT, "false")
        .option(RuntimeOptions.ENABLE_GLOBAL_SUGGESTIONS, "false")
        .option(RuntimeOptions.ENABLE_EXECUTION_TIMER, "false")
        .option(RuntimeOptions.STRICT_ERRORS, strict.toString)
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
  }

  private var context: TestContext = _
  private val contextId            = UUID.randomUUID()

  /** Everything received since the program was opened. */
  private val received = ListBuffer[Api.Response]()

  override protected def beforeEach(): Unit = startContext()

  private def startContext(strict: Boolean = false): Unit = {
    received.clear()
    context = new TestContext(strict)
    context.init()
    val Some(Api.Response(_, Api.InitializedNotification())) = context.receive
  }

  override protected def afterEach(): Unit =
    if (context != null) {
      context.close()
      context = null
    }

  // === The client ===========================================================

  /** The text of the module as the client has it, and what its ids are on:
    * each on the first occurrence of a text that no comment has.
    */
  private var code: String               = _
  private var nodes: Seq[(String, UUID)] = _

  private def id(text: String): UUID = nodes.collectFirst { case (`text`, id) =>
    id
  }.get

  private val program =
    """from Standard.Base import all
      |polyglot java import java.lang.System as Java_System
      |
      |## Adds one.
      |plus_one n =
      |    n + 1
      |
      |main =
      |    IO.println "started"
      |    x = 3
      |    unused = 7
      |    await_latch x
      |    y = plus_one x
      |    IO.println "ended"
      |    y
      |
      |await_latch n =
      |    latch = Java_System.getProperties.get "comment-latch"
      |    if latch.is_nothing then n else Polyglot.invoke latch "await" []
      |""".stripMargin.replace("\r\n", "\n")

  /** A program whose nodes are each computed from the one before. */
  private val chain =
    """from Standard.Base import all
      |polyglot java import java.lang.System as Java_System
      |
      |main =
      |    IO.println "started"
      |    a = 3
      |    b = a + 1
      |    await_latch b
      |    c = b * 2
      |    d = c + 3
      |    IO.println "ended"
      |    d
      |
      |await_latch n =
      |    latch = Java_System.getProperties.get "comment-latch"
      |    if latch.is_nothing then n else Polyglot.invoke latch "await" []
      |""".stripMargin.replace("\r\n", "\n")

  private val chainNodes = Seq("3", "a + 1", "b * 2", "c + 3")

  /** The values of the nodes of `chain` when `a` is a number. */
  private def chainValues(a: Int): Seq[String] =
    Seq(a, a + 1, (a + 1) * 2, (a + 1) * 2 + 3).map(_.toString)

  /** The code with the ids in its metadata. */
  private def withMetadata: String = {
    val ids = idMap.values.map { case (span, id) =>
      s"""[{"index":{"value":${span.start}},"size":{"value":${span.length}}},"$id"]"""
    }
    s"$code\n\n\n#### METADATA ####\n${ids.mkString("[", ",", "]")}\n{}\n"
  }

  /** Opens the program and runs `main`.
    *
    * @param idsInText whether the text has the ids, instead of an id map
    * @param text the program
    * @param withIds the expressions that have an id
    */
  private def openAndRun(
    idsInText: Boolean   = false,
    text: String         = program,
    withIds: Seq[String] = Seq("3", "plus_one x")
  ): Unit = {
    code  = text
    nodes = withIds.map(_ -> UUID.randomUUID())
    val requestId = UUID.randomUUID()
    val contents  = if (idsInText) withMetadata else code
    val mainFile  = context.writeMain(contents)
    // the commands do not wait for each other
    context.send(Api.Request(requestId, Api.CreateContextRequest(contextId)))
    receiveUntil(
      _ == Api.Response(requestId, Api.CreateContextResponse(contextId))
    )
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(mainFile, contents))
    )
    receiveUntil(_ == Api.Response(Some(requestId), Api.OpenFileResponse))
    context.send(Api.Request(requestId, Api.StartBackgroundProcessing()))
    if (!idsInText) {
      context.send(
        Api.Request(
          Api.EditFileNotification(
            mainFile,
            Seq(),
            execute = false,
            idMap   = Some(idMap)
          )
        )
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
  }

  private def idMap: model.IdMap =
    model.IdMap(nodes.toVector.map { case (text, id) =>
      val at = code.indexOf(text, code.indexOf("main ="))
      model.Span(at, at + text.length) -> id
    })

  private def positionOf(at: Int): model.Position = {
    val before = code.substring(0, at)
    model.Position(before.count(_ == '\n'), at - before.lastIndexOf('\n') - 1)
  }

  /** Replaces a part of the code, as the IDE does: with the new id map. */
  private def edit(
    at: Int,
    length: Int,
    text: String,
    withIds: Boolean = true,
    execute: Boolean = true
  ): Unit = {
    val range = model.Range(positionOf(at), positionOf(at + length))
    code = code.patch(at, text, length)
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(model.TextEdit(range, text)),
          execute = execute,
          idMap   = Option.when(withIds)(idMap)
        )
      )
    )
  }

  private def replace(from: String, to: String): Unit =
    edit(code.indexOf(from), from.length, to)

  /** Gives `x` the value 5 in the code, without sending it. */
  private def withOtherValue(code: String): String = {
    nodes = nodes.map {
      case ("3", id) => "5" -> id
      case node      => node
    }
    code.replace("x = 3", "x = 5")
  }

  /** The same as an edit that is not to be executed. */
  private def sendOtherValueUnexecuted(): Unit = {
    val at      = code.indexOf("x = 3") + "x = ".length
    val updated = withOtherValue(code)
    val range   = model.Range(positionOf(at), positionOf(at + 1))
    code = updated
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(model.TextEdit(range, "5")),
          execute = false,
          idMap   = Some(idMap)
        )
      )
    )
  }

  private def open(text: String): Unit = {
    val requestId = UUID.randomUUID()
    context.send(
      Api.Request(requestId, Api.OpenFileRequest(context.pkg.mainFile, text))
    )
    receiveUntil(_ == Api.Response(Some(requestId), Api.OpenFileResponse))
  }

  private def insertBefore(anchor: String, text: String): Unit =
    edit(code.indexOf(anchor), 0, text)

  /** Types a text at a place, one edit per key.
    *
    * @return the number of edits
    */
  private def typeAt(at: Int, text: String): Int = {
    text.zipWithIndex.foreach { case (key, i) => edit(at + i, 0, key.toString) }
    text.length
  }

  private def attach(expressionId: UUID): UUID = {
    val visualizationId = UUID.randomUUID()
    context.send(
      Api.Request(
        UUID.randomUUID(),
        Api.AttachVisualization(
          visualizationId,
          expressionId,
          Api.VisualizationConfiguration(
            contextId,
            Api.VisualizationExpression
              .Text(moduleName, "x -> x.to_text", Vector()),
            moduleName
          )
        )
      )
    )
    visualizationId
  }

  // === What comes back ======================================================

  private def receiveUntil(accepts: Api.Response => Boolean): Unit = {
    var isDone = false
    while (!isDone) {
      context.receiveWithTimeout(60) match {
        case Some(response) =>
          received += response
          isDone = accepts(response)
        case None => fail(s"Not received; got: ${received.mkString("\n")}")
      }
    }
  }

  /** Receives until nothing comes for some seconds. */
  private def drain(seconds: Long = 2): Seq[Api.Response] = {
    val rest = Iterator
      .continually(context.receiveWithTimeout(seconds))
      .takeWhile(_.isDefined)
      .flatten
      .toSeq
    received ++= rest
    rest
  }

  private def isCompletion(response: Api.Response): Boolean =
    response match {
      case Api.Response(_, Api.ExecutionComplete(_))  => true
      case Api.Response(_, Api.ExecutionFailed(_, _)) => true
      case _                                          => false
    }

  private def runsIn(responses: Iterable[Api.Response]): Int =
    responses.count(isCompletion)

  private def printed(line: String): Int =
    context.out
      .toString(StandardCharsets.UTF_8)
      .linesIterator
      .count(_ == line)

  private def valuesOf(visualizationId: UUID): Seq[String] =
    received.toSeq.collect {
      case Api.Response(
            _,
            Api.VisualizationUpdate(
              Api.VisualizationContext(`visualizationId`, _, _),
              data
            )
          ) =>
        new String(data, StandardCharsets.UTF_8)
    }

  private def awaitValue(visualizationId: UUID): Seq[String] = {
    if (valuesOf(visualizationId).isEmpty) {
      receiveUntil(_ => valuesOf(visualizationId).nonEmpty)
    }
    drain()
    valuesOf(visualizationId)
  }

  private def updatesIn(
    responses: Iterable[Api.Response]
  ): Iterable[Api.ExpressionUpdate] =
    responses.flatMap {
      case Api.Response(_, Api.ExpressionUpdates(_, updates)) => updates
      case _                                                  => Set()
    }

  /** Runs a test with a latch that a run of the program waits for. */
  private def withLatch(body: CountDownLatch => Unit): Unit = {
    val latch = new CountDownLatch(1)
    System.getProperties.put("comment-latch", latch)
    try body(latch)
    finally {
      latch.countDown()
      System.getProperties.remove("comment-latch")
    }
  }

  private def awaitPrinted(line: String, times: Int): Unit = {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(60)
    while (printed(line) < times) {
      if (System.nanoTime() > deadline) fail(s"`$line` was not printed")
      Thread.sleep(10)
    }
  }

  /** Runs `body` while `onMessage` gets every message a logger logs, on the
    * thread that logs it.
    */
  private def observing(
    name: String
  )(onMessage: String => Unit)(body: => Unit): Unit = {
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

  /** Waits until so many edits have been taken in: it is decided then whether
    * each stops the program.
    */
  private def awaitEditsHandled(count: Int, seconds: Long = 60)(
    send: => Unit
  ): Unit = {
    val handled = new CountDownLatch(count)
    observing("org.enso.interpreter.instrument.command.Command") { message =>
      if (message.startsWith("Command") && message.contains("EditFileCmd")) {
        handled.countDown()
      }
    } {
      send
      handled.await(seconds, TimeUnit.SECONDS) shouldBe true
    }
  }

  private def runOnce(): Unit = {
    openAndRun()
    receiveUntil(isCompletion)
    drain()
    context.out.reset()
  }

  // === Tests ================================================================

  private def lineOf(anchor: String): Int =
    code.lastIndexOf('\n', code.indexOf(anchor)) + 1

  for (
    (kind, start, typed, at) <- Seq(
      ("documentation", "    ## \n", "Twelve chars", 7),
      ("a comment on a line of its own", "    # \n", "Twelve chars", 6)
    )
  )
    it should s"run nothing while $kind is typed" in {
      runOnce()
      val vis = attach(id("plus_one x"))
      awaitValue(vis) shouldEqual Seq("4")
      // it can have needed a run, whose end comes after the value
      drain()
      context.out.reset()
      val line = lineOf("y = plus_one x")
      edit(line, 0, start)
      1 + typeAt(line + at, typed) shouldEqual 13
      val rest = drain()
      runsIn(rest) shouldEqual 0
      printed("started") shouldEqual 0
      // no node is told that it is computed again
      updatesIn(rest) shouldBe empty

      // the ids are where the code is now
      replace("x = 3", "x = 5")
      receiveUntil(isCompletion)
      runsIn(drain()) shouldEqual 0
      printed("ended") shouldEqual 1
      valuesOf(vis) shouldEqual Seq("4", "6")
    }

  it should "run nothing for a comment at the end of a line, a blank line, or a comment that goes" in {
    runOnce()
    replace("x = 3\n", "x = 3 # why\n")
    insertBefore("main =", "\n\n")
    replace("x = 3 # why\n", "x = 3\n")
    replace("## Adds one.\n", "")
    runsIn(drain()) shouldEqual 0

    replace("x = 3", "x = 5")
    receiveUntil(isCompletion)
    val updated = updatesIn(received).map(_.expressionId).toSet
    updated should contain(id("plus_one x"))
  }

  it should "run once for a line that is disabled, and for one that is enabled" in {
    runOnce()
    replace("    unused = 7\n", "    # unused = 7\n")
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
    replace("    # unused = 7\n", "    unused = 7\n")
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
  }

  // as when another program changes the file: the whole text at once, with the
  // ids in its metadata
  it should "run nothing for a comment in a text that says itself where the ids are" in {
    openAndRun(idsInText = true)
    receiveUntil(isCompletion)
    drain()
    val before = withMetadata
    code = code.replace("    x = 3\n", "    # why\n    x = 3\n")
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(
            model.TextEdit(
              model.Range(
                model.Position(0, 0),
                model.Position(before.count(_ == '\n'), 0)
              ),
              withMetadata
            )
          ),
          execute = true,
          idMap   = None
        )
      )
    )
    runsIn(drain()) shouldEqual 0
    awaitValue(attach(id("plus_one x"))) shouldEqual Seq("4")
  }

  it should "run once for a comment that comes with other ids" in {
    runOnce()
    nodes = nodes.map { case (text, _) => text -> UUID.randomUUID() }
    replace("x = 3\n", "x = 3 # why\n")
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
    updatesIn(received).map(_.expressionId).toSet should contain(
      id("plus_one x")
    )
  }

  it should "run once for a comment that comes with an id on another expression" in {
    runOnce()
    // the neighbours have no id: the ids are the same ones, in the same order
    nodes = nodes.map {
      case ("3", id) => "7" -> id
      case node      => node
    }
    replace("x = 3\n", "x = 3 # why\n")
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
    updatesIn(received).map(_.expressionId).toSet should contain(id("7"))
  }

  it should "run once for a comment after an edit that was not executed" in {
    runOnce()
    val vis = attach(id("plus_one x"))
    awaitValue(vis) shouldEqual Seq("4")
    sendOtherValueUnexecuted()
    runsIn(drain()) shouldEqual 0
    replace("unused = 7\n", "unused = 7 # w\n")
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
    valuesOf(vis).last shouldEqual "6"
    // that execution was for both
    replace("unused = 7 # w\n", "unused = 7 # why\n")
    runsIn(drain()) shouldEqual 0
  }

  for (
    (kind, sendBoth) <- Seq[(String, () => Unit)](
      (
        "then a comment",
        () => {
          sendOtherValueUnexecuted()
          replace("unused = 7\n", "unused = 7 # w\n")
        }
      ),
      (
        "after a comment",
        () => {
          replace("unused = 7\n", "unused = 7 # w\n")
          sendOtherValueUnexecuted()
        }
      )
    )
  )
    it should s"run an edit that is not executed, $kind, while the program runs" in {
      runOnce()
      val vis = attach(id("plus_one x"))
      awaitValue(vis) shouldEqual Seq("4")
      withLatch { latch =>
        context.send(
          Api.Request(
            UUID.randomUUID(),
            Api.RecomputeContextRequest(contextId, None, None, Seq())
          )
        )
        awaitPrinted("started", 1)
        awaitEditsHandled(2)(sendBoth())
        latch.countDown()
        receiveUntil(_ => valuesOf(vis).lastOption.contains("6"))
        drain()
      }
      replace("unused = 7 # w\n", "unused = 7 # why\n")
      runsIn(drain()) shouldEqual 0
    }

  for (closes <- Seq(false, true))
    it should s"run once for a comment after the file is opened with another text (closed before: $closes)" in {
      runOnce()
      val vis = attach(id("plus_one x"))
      awaitValue(vis) shouldEqual Seq("4")
      if (closes) {
        context.send(
          Api.Request(Api.CloseFileNotification(context.pkg.mainFile))
        )
      }
      code = withOtherValue(code)
      open(code)
      runsIn(drain()) shouldEqual 0
      replace("unused = 7\n", "unused = 7 # w\n")
      receiveUntil(isCompletion)
      runsIn(drain()) shouldEqual 0
      valuesOf(vis).last shouldEqual "6"
      replace("unused = 7 # w\n", "unused = 7 # why\n")
      runsIn(drain()) shouldEqual 0
    }

  it should "run nothing for a comment after the file is opened again with the same text" in {
    runOnce()
    context.send(Api.Request(Api.CloseFileNotification(context.pkg.mainFile)))
    open(code)
    replace("unused = 7\n", "unused = 7 # why\n")
    runsIn(drain()) shouldEqual 0
  }

  // the IDE sends the place of a moved node so
  it should "run nothing for a comment after an edit of the metadata" in {
    openAndRun(idsInText = true)
    receiveUntil(isCompletion)
    drain()
    val text = withMetadata
    val line = text.count(_ == '\n') - 1
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(
            model.TextEdit(
              model.Range(model.Position(line, 1), model.Position(line, 1)),
              "\"moved\": 1"
            )
          ),
          execute = false,
          idMap   = None
        )
      )
    )
    replace("unused = 7\n", "unused = 7 # why\n")
    runsIn(drain()) shouldEqual 0
  }

  // nothing is known of the ids then
  it should "run once for a comment whose compilation fails" in {
    context.close()
    startContext(strict = true)
    runOnce()
    replace("    unused = 7\n", "    unused = no_such_name\n")
    receiveUntil(isCompletion)
    drain()
    replace("no_such_name\n", "no_such_name # why\n")
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
  }

  it should "run once for a change of the spaces in the code" in {
    runOnce()
    replace("n + 1", "n+1")
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
  }

  it should "run once for a comment that leaves the ids behind" in {
    runOnce()
    // the client does not say where the ids are now
    edit(lineOf("x = 3"), 0, "    # why\n", withIds = false)
    receiveUntil(isCompletion)
    runsIn(drain()) shouldEqual 0
  }

  it should "not stop a program that runs while a comment is typed" in withLatch {
    latch =>
      openAndRun()
      awaitPrinted("started", 1)
      val line = lineOf("y = plus_one x")
      awaitEditsHandled(13) {
        edit(line, 0, "    ## \n")
        typeAt(line + 7, "Twelve chars")
      }
      runsIn(received ++ drain()) shouldEqual 0
      latch.countDown()
      receiveUntil(isCompletion)
      drain()
      runsIn(received) shouldEqual 1
      printed("started") shouldEqual 1
      printed("ended") shouldEqual 1

      // the text of the comment has arrived all the same
      val vis = attach(id("plus_one x"))
      awaitValue(vis) shouldEqual Seq("4")
      replace("x = 3", "x = 5")
      receiveUntil(isCompletion)
      drain()
      valuesOf(vis) shouldEqual Seq("4", "6")
  }

  it should "run a real edit that a comment follows at once" in withLatch {
    latch =>
      openAndRun()
      awaitPrinted("started", 1)
      awaitEditsHandled(3) {
        replace("x = 3", "x = 5")
        nodes = nodes.map {
          case ("3", id) => "5" -> id
          case node      => node
        }
        replace("x = 5\n", "x = 5 # w\n")
        replace("x = 5 # w\n", "x = 5 # why\n")
      }
      latch.countDown()
      receiveUntil(_ => printed("ended") > 0)
      drain()
      val vis = attach(id("plus_one x"))
      awaitValue(vis).last shouldEqual "6"
  }

  it should "answer a visualization attached while a comment is typed" in {
    runOnce()
    val line = lineOf("y = plus_one x")
    edit(line, 0, "    ## \n")
    val attached = "Twelve chars".zipWithIndex.map { case (key, i) =>
      edit(line + 7 + i, 0, key.toString)
      attach(id("plus_one x"))
    }
    attached.foreach(awaitValue(_).last shouldEqual "4")
  }

  it should "move the diagnostics and send the new documentation" in {
    runOnce()
    def unusedAt(responses: Iterable[Api.Response]): Seq[Int] =
      responses.toSeq.flatMap {
        case Api.Response(_, Api.ExecutionUpdate(_, diagnostics)) =>
          diagnostics
            .filter(_.message.exists(_.contains("unused")))
            .flatMap(_.location)
            .map(_.start.line)
        case _ => Seq()
      }
    val before = positionOf(code.indexOf("unused")).line
    unusedAt(received).last shouldEqual before

    replace("## Adds one.\n", "## Adds one\n\n   to a number.\n")
    val rest = drain()
    runsIn(rest) shouldEqual 0
    unusedAt(rest).last shouldEqual before + 2
    rest.collect {
      case Api.Response(
            _,
            update: Api.SuggestionsDatabaseModuleUpdateNotification
          ) =>
        update.updates.toString
    }.mkString should include("to a number.")
  }

  /** Sends ids alone. */
  private def sendIds(execute: Boolean): Unit =
    context.send(
      Api.Request(
        Api.EditFileNotification(
          context.pkg.mainFile,
          Seq(),
          execute = execute,
          idMap   = Some(idMap)
        )
      )
    )

  for (
    (kind, change) <- Seq[(String, () => Unit)](
      (
        "the file is opened with another text",
        () => {
          code = withOtherValue(code)
          open(code)
        }
      ),
      ("an edit that was not executed", () => sendOtherValueUnexecuted())
    )
  )
    it should s"show no old value when ids are sent for an execution after $kind" in {
      runOnce()
      val vis = attach(id("plus_one x"))
      awaitValue(vis) shouldEqual Seq("4")
      change()
      drain()
      sendIds(execute = true)
      receiveUntil(isCompletion)
      drain()
      valuesOf(vis).last shouldEqual "6"
      replace("unused = 7\n", "unused = 7 # why\n")
      runsIn(drain()) shouldEqual 0
    }

  it should "show the right values after a comment is typed above them while the program runs" in withLatch {
    latch =>
      // `b * 2` has none: another id must not stay where it is now
      val withIds = chainNodes.filterNot(_ == "b * 2")
      openAndRun(text = chain, withIds = withIds)
      awaitPrinted("started", 1)
      val line = lineOf("a = 3")
      awaitEditsHandled(23) {
        edit(line, 0, "    # \n")
        typeAt(line + 6, "Twenty-two characters.")
      }
      latch.countDown()
      receiveUntil(isCompletion)
      drain()
      val shown = withIds.map(node => attach(id(node)))
      shown.map(awaitValue(_).last) shouldEqual Seq("3", "4", "11")
  }

  it should "show each value at its node when a comment comes with ids that change places" in {
    openAndRun(text = chain, withIds = chainNodes)
    receiveUntil(isCompletion)
    drain()
    val (first, second) = (id("a + 1"), id("b * 2"))
    val shown           = Seq(first, second).map(attach)
    shown.map(awaitValue(_).last) shouldEqual Seq("4", "8")
    nodes = nodes.map {
      case ("a + 1", _) => "a + 1" -> second
      case ("b * 2", _) => "b * 2" -> first
      case node         => node
    }
    insertBefore("await_latch n =", "# why\n")
    receiveUntil(isCompletion)
    drain()
    shown.map(valuesOf(_).last) shouldEqual Seq("8", "4")
  }

  for (
    (kind, request) <- Seq[(String, File => Api.Request)](
      "closed" -> (file => Api.Request(Api.CloseFileNotification(file))),
      "opened with another text" -> (file =>
        Api.Request(
          UUID.randomUUID(),
          Api.OpenFileRequest(file, "other = 2\n")
        )
      )
    )
  )
    it should s"take in an edit while a comment waits for the program and a file is $kind" in withLatch {
      latch =>
        val other =
          context.writeInSrcDir("Other", "other = 1\n")
        openAndRun()
        awaitPrinted("started", 1)
        awaitEditsHandled(1)(replace("unused = 7\n", "unused = 7 # why\n"))
        // the compilation of the comment waits for the program now
        Thread.sleep(500)
        context.send(request(other))
        awaitEditsHandled(1, seconds = 20)(replace("x = 3", "x = 5"))
        latch.countDown()
        receiveUntil(_ => printed("ended") > 0)
    }

  it should "show no old value of a real edit after the file is opened with a comment more" in {
    runOnce()
    val vis = attach(id("plus_one x"))
    awaitValue(vis) shouldEqual Seq("4")
    code = code.replace("    x = 3\n", "    # why\n    x = 3\n")
    open(code)
    replace("x = 3", "x = 5")
    receiveUntil(isCompletion)
    drain()
    valuesOf(vis).last shouldEqual "6"
  }

  it should "drop the edits that wait when the file is opened with another text" in withLatch {
    latch =>
      openAndRun()
      awaitPrinted("started", 1)
      awaitEditsHandled(1)(replace("unused = 7\n", "unused = 7 # why\n"))
      Thread.sleep(500)
      code = withOtherValue(code.replace(" # why", ""))
      open(code)
      latch.countDown()
      receiveUntil(isCompletion)
      drain()
      val vis = attach(id("plus_one x"))
      replace("unused = 7\n", "unused = 7 # because\n")
      drain()
      valuesOf(vis).last shouldEqual "6"
  }

  // the program of an aborted execution goes on to its end (#996)
  it should "not show a value that the program of an aborted execution computed after the edit" in {
    context.close()
    System.setProperty("enso.jobs.forceInterruptTimeout", "500")
    try startContext()
    finally System.clearProperty("enso.jobs.forceInterruptTimeout")
    openAndRun(text = chain, withIds = chainNodes)
    receiveUntil(isCompletion)
    drain()
    val shown = nodes.map { case (_, id) => attach(id) }
    shown.map(awaitValue(_).last) shouldEqual chainValues(3)
    withLatch { latch =>
      context.out.reset()
      context.send(
        Api.Request(
          UUID.randomUUID(),
          Api.RecomputeContextRequest(
            contextId,
            Some(Api.InvalidatedExpressions.All()),
            None,
            Seq()
          )
        )
      )
      // `a` and `b` are computed, `c` and `d` are not
      awaitPrinted("started", 1)
      nodes = nodes.map {
        case ("3", id) => "5" -> id
        case node      => node
      }
      awaitEditsHandled(1)(replace("a = 3", "a = 5"))
      // the execution is aborted, and the edit is compiled
      drain()
      latch.countDown()
      receiveUntil(isCompletion)
      drain()
    }
    shown.map(valuesOf(_).last) shouldEqual chainValues(5)
  }

  /* Edits of all kinds in a random order. Whatever was left without an
   * execution, the comment at the end asks for it, so each node has to show the
   * value of the program as it is then. A step that asks for an execution itself
   * waits for it; all others follow each other at once, so that they meet
   * compilations, executions and background jobs at work.
   *
   * COMMENT_EDIT_SEQUENCES and SEED make it look further. A fault can need a few
   * hundred sequences to show: the race of #1218 (a text put back over the one
   * just opened) came once in about 100.
   */
  it should "show the values of the program after edits in a random order" in {
    def fromEnv(name: String, otherwise: Int): Int =
      sys.env.get(name).fold(otherwise)(_.toInt)
    val firstSeed = fromEnv("SEED", 0)

    openAndRun(text = chain, withIds = chainNodes)
    receiveUntil(isCompletion)
    drain()
    var value = 3
    val shown = nodes.map { case (_, id) => id -> attach(id) }.toMap
    shown.values.foreach(awaitValue)

    for (
      seed <- firstSeed until firstSeed + fromEnv("COMMENT_EDIT_SEQUENCES", 12)
    ) {
      val random = new scala.util.Random(seed)
      val steps  = ListBuffer[String]()

      def word(): String =
        random.alphanumeric
          .filter(_.isLetter)
          .take(1 + random.nextInt(9))
          .mkString
      def lines: Vector[String] = code.linesWithSeparators.toVector

      /** The start of a line in the body of `main`. */
      def anyLine(): Int = {
        val from = lines.indexWhere(_.contains("started"))
        val to   = lines.indexWhere(_.contains("ended"))
        lines.take(from + random.nextInt(to - from + 1)).map(_.length).sum
      }
      def awaitRun(): Unit = {
        receiveUntil(isCompletion)
        drain(1)
      }

      /** Gives `a` another number in the text of the client. */
      def setValue(): (Int, Int) = {
        val old = value.toString
        val at  = code.indexOf(s"a = $old") + "a = ".length
        value = 10 + (value - 9 + random.nextInt(89)) % 90
        nodes = nodes.map {
          case (`old`, id) => value.toString -> id
          case node        => node
        }
        (at, old.length)
      }
      def editValue(execute: Boolean): Unit = {
        val at    = code.indexOf(s"a = $value") + "a = ".length
        val old   = value.toString.length
        val range = model.Range(positionOf(at), positionOf(at + old))
        setValue()
        code = code.patch(at, value.toString, old)
        context.send(
          Api.Request(
            Api.EditFileNotification(
              context.pkg.mainFile,
              Seq(model.TextEdit(range, value.toString)),
              execute = execute,
              idMap   = Some(idMap)
            )
          )
        )
      }
      def typeComment(): Unit = {
        val line = anyLine()
        edit(line, 0, "    # \n")
        typeAt(line + 6, word())
      }
      def withoutComments: String =
        lines.filterNot(_.trim.startsWith("#")).mkString
      def openOther(): Unit = {
        code = withoutComments
        if (random.nextBoolean()) {
          val (at, length) = setValue()
          code = code.patch(at, value.toString, length)
        }
        if (random.nextBoolean()) code = code.patch(anyLine(), "    # w\n", 0)
        open(code)
        if (random.nextBoolean()) sendIds(execute = false)
      }

      for (_ <- 0 until 3 + random.nextInt(7)) {
        val (name, step) = random.nextInt(10) match {
          case 0 | 1 | 2 => "type a comment" -> (() => typeComment())
          case 3 =>
            "comment at the end of a line" -> { () =>
              val line = anyLine()
              edit(code.indexOf('\n', line), 0, " # " + word())
            }
          case 4 =>
            "remove the comments" -> { () =>
              lines.zipWithIndex.reverse.foreach { case (line, i) =>
                if (line.trim.startsWith("#")) {
                  edit(lines.take(i).map(_.length).sum, line.length, "")
                }
              }
            }
          case 5 =>
            "another value" -> { () =>
              editValue(execute = true)
              awaitRun()
            }
          case 6 =>
            "another value, not executed" -> (() => editValue(execute = false))
          case 7 =>
            "ids for an execution" -> { () =>
              sendIds(execute = true)
              awaitRun()
            }
          case 8 =>
            "open with another text" -> (() => openOther())
          case _ =>
            "close and open" -> { () =>
              context.send(
                Api.Request(Api.CloseFileNotification(context.pkg.mainFile))
              )
              openOther()
            }
        }
        steps += name
        step()
      }
      typeComment()
      drain()
      val values = nodes.map { case (_, id) => valuesOf(shown(id)).last }
      withClue(s"seed $seed: ${steps.mkString(", ")}\n$code\n") {
        values shouldEqual chainValues(value)
      }
      received.clear()
      // every node is shown again in the next sequence
      editValue(execute = true)
      awaitRun()
    }
  }
}
