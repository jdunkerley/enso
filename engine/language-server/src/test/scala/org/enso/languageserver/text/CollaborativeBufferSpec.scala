package org.enso.languageserver.text

import akka.actor.{
  Actor,
  ActorIdentity,
  ActorRef,
  ActorSystem,
  Identify,
  PoisonPill,
  Props
}
import akka.testkit.{ImplicitSender, TestKit, TestProbe}
import org.apache.commons.io.FileUtils
import org.enso.languageserver.boot.{StartupConfig, TimingsConfig}
import org.enso.languageserver.capability.CapabilityProtocol._
import org.enso.languageserver.data._
import org.enso.languageserver.effect.{ExecutionContextRuntime, ZioExec}
import org.enso.languageserver.event.JsonSessionTerminated
import org.enso.languageserver.filemanager.{FileEvent => DiskFileEvent, _}
import org.enso.languageserver.session.JsonSession
import org.enso.filewatcher.{Watcher, WatcherFactory}
import org.enso.languageserver.text.TextProtocol._
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.runner.common.ProfilingConfig
import org.enso.testkit.ReportLogsOnFailure
import org.enso.text.Sha3_224VersionCalculator
import org.enso.text.editing.model.{Position, Range, TextEdit}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.matchers.should.Matchers
import org.scalatest.wordspec.AnyWordSpecLike
import org.slf4j.LoggerFactory

import java.nio.file.attribute.FileTime
import java.nio.file.{Files, Path => JPath}
import java.util.UUID
import java.util.concurrent.{CompletableFuture, Executor, Executors, TimeUnit}
import java.util.function.Consumer
import scala.concurrent.ExecutionContext
import scala.concurrent.duration._

/** What a buffer does with its edits when its file changes outside Enso. */
class CollaborativeBufferSpec
    extends TestKit(ActorSystem("CollaborativeBufferSpec"))
    with ImplicitSender
    with AnyWordSpecLike
    with Matchers
    with BeforeAndAfterAll
    with ReportLogsOnFailure {

  private val threadPool = Executors.newFixedThreadPool(4)
  private val zioRuntime =
    new ExecutionContextRuntime(ExecutionContext.fromExecutor(threadPool))
  zioRuntime.init()
  private val zioExec    = ZioExec(zioRuntime)
  private val fileSystem = new FileSystem(LoggerFactory.getLogger(getClass))

  override def afterAll(): Unit = {
    TestKit.shutdownActorSystem(system, verifySystemShutdown = true)
    threadPool.shutdown()
    super.afterAll()
  }

  "A file changed outside" should {

    "be taken in, for the clients and the runtime" in withFile { t =>
      t.changeOutside("outside")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.read() shouldEqual Some("outside")
      t.runtimeEdits() shouldEqual List("outside")
    }

    "be merged with edits that are not saved yet, and those are saved" in withFile {
      t =>
        t.blockWrites = true
        t.edit(t.client, "typed\n")
        t.changeOutside("original\noutside")
        t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
        t.onDisk shouldEqual "original\noutside"
        t.unblockWrites()
        t.read() shouldEqual Some("typed\noriginal\noutside")
        t.controller(t.client).expectMsg(FileAutoSaved(t.path))
        t.onDisk shouldEqual "typed\noriginal\noutside"
    }

    "reject edits of the version before it" in withFile { t =>
      t.changeOutside("outside")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.tryEdit(t.client, "typed\n") shouldBe a[TextEditInvalidVersion]
      t.text = t.read().get
      t.edit(t.client, "typed\n")
      t.close(t.client)
      t.onDisk shouldEqual "typed\noutside"
    }

    "not be written over by an auto-save when the watcher is late" in withFile {
      t =>
        t.writeOutside("original\noutside")
        t.edit(t.client, "typed\n")
        t.autoSave(t.client)
        t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
        t.text = t.read().get
        t.text shouldEqual "typed\noriginal\noutside"
        t.controller(t.client).expectMsg(FileAutoSaved(t.path))
        t.onDisk shouldEqual "typed\noriginal\noutside"
        // the event comes at last
        t.publishChange()
        t.read() shouldEqual Some(t.text)
        t.controller(t.client).expectNoMessage(300.millis)
    }

    "not be written over by a save on request, which fails" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.writeOutside("original\noutside")
      t.requestSave(t.client) shouldEqual SaveFailedFileModifiedOnDisk
      t.text = t.read().get
      t.requestSave(t.client) shouldEqual FileSaved
      t.onDisk shouldEqual "typed\noriginal\noutside"
    }

    "leave edits alone when only its time changed" in withFile { t =>
      t.edit(t.client, "typed\n")
      Files.setLastModifiedTime(
        t.file,
        FileTime.fromMillis(System.currentTimeMillis() + 5000)
      )
      t.publishChange()
      t.read() shouldEqual Some("typed\noriginal")
      t.runtimeEdits() shouldEqual Nil
      t.controller(t.client).expectMsg(FileAutoSaved(t.path))
      t.onDisk shouldEqual "typed\noriginal"
    }

    "be noticed when its time did not change, or went back" in withFile { t =>
      val time = Files.getLastModifiedTime(t.file)
      Files.writeString(t.file, "original\noutside")
      Files.setLastModifiedTime(
        t.file,
        FileTime.fromMillis(time.toMillis - 5000)
      )
      t.edit(t.client, "typed\n")
      t.close(t.client)
      t.onDisk shouldEqual "typed\noriginal\noutside"
    }

    "be merged with Windows line ends, which it keeps" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.changeOutside("original\r\noutside\r\n")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.read() shouldEqual Some("typed\noriginal\noutside\n")
      t.runtimeEdits() shouldEqual List("typed\noriginal\noutside\n")
      t.controller(t.client).expectMsg(FileAutoSaved(t.path))
      t.onDisk shouldEqual "typed\r\noriginal\r\noutside\r\n"
    }

    "be no change when only its line ends are others" in withFile { t =>
      t.changeOutside("original\noutside")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.changeOutside("original\r\noutside")
      t.expectNoTakeIn()
      t.read() shouldEqual Some("original\noutside")
      t.onDisk shouldEqual "original\r\noutside"
    }

    "be found when the watcher lost its event" in withFile { t =>
      t.writeOutside("outside")
      t.loseWatcherEvents()
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.read() shouldEqual Some("outside")
    }

    "be read again when it is still being written" in withFile { t =>
      t.changeOutside("")
      t.expectNoTakeIn()
      t.changeOutside("original\noutside")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.read() shouldEqual Some("original\noutside")
      t.runtimeEdits() shouldEqual List("original\noutside")
    }

    "leave the buffer as it is when it was deleted" in withFile { t =>
      t.edit(t.client, "typed\n")
      Files.delete(t.file)
      t.publishChange()
      t.read() shouldEqual Some("typed\noriginal")
      t.close(t.client)
      Files.exists(t.file) shouldBe false
    }

    "be taken in when it comes back after it was deleted" in withFile { t =>
      t.edit(t.client, "typed\n")
      Files.delete(t.file)
      t.autoSave(t.client)
      t.read() shouldEqual Some("typed\noriginal")
      t.changeOutside("original\noutside")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.read() shouldEqual Some("typed\noriginal\noutside")
      t.controller(t.client).expectMsg(FileAutoSaved(t.path))
    }
  }

  "Closing a file with edits that are not saved yet" should {

    "save them" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.close(t.client)
      t.onDisk shouldEqual "typed\noriginal"
    }

    "keep both when the file was changed outside" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.writeOutside("original\noutside")
      t.close(t.client)
      t.onDisk shouldEqual "typed\noriginal\noutside"
    }

    "keep both when it was changed before the edit, and the event comes last" in withFile {
      t =>
        t.writeOutside("original\noutside")
        t.edit(t.client, "typed\n")
        t.publishChange()
        t.close(t.client)
        t.onDisk shouldEqual "typed\noriginal\noutside"
    }

    "keep both when the event comes after the close began" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.writeOutside("original\noutside")
      t.registry ! CloseFile(t.client.clientId, t.path)
      t.publishChange()
      expectMsg(8.seconds, FileClosed)
      t.onDisk shouldEqual "typed\noriginal\noutside"
    }

    "keep both when the session ends" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.writeOutside("original\noutside")
      system.eventStream.publish(JsonSessionTerminated(t.client))
      t.awaitStopped()
      t.onDisk shouldEqual "typed\noriginal\noutside"
    }

    "let it be opened again at once" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.writeOutside("original\noutside")
      t.close(t.client)
      t.open(t.client) shouldEqual "typed\noriginal\noutside"
    }

    "let another client open it meanwhile" in withFile { t =>
      t.edit(t.client, "typed\n")
      t.writeOutside("original\noutside")
      t.registry ! CloseFile(t.client.clientId, t.path)
      val opening = TestProbe()
      t.registry.tell(OpenFile(t.newClient(), t.path), opening.ref)
      expectMsg(8.seconds, FileClosed)
      t.confirmOpening()
      opening.expectMsgPF(5.seconds) { case OpenFileResponse(Right(result)) =>
        result.buffer.contents.toString shouldEqual "typed\noriginal\noutside"
      }
    }

    "keep both after a save on request and a second outside change" in withFile {
      t =>
        t.edit(t.client, "one\n")
        t.changeOutside("original\noutside")
        t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
        t.text = t.read().get
        t.requestSave(t.client) shouldEqual FileSaved
        t.edit(t.client, "two\n")
        t.writeOutside("one\noriginal\nagain")
        t.close(t.client)
        t.onDisk shouldEqual "two\none\noriginal\nagain"
    }

    "keep both while another client has the file open" in withFile { t =>
      val other = t.newClient()
      t.open(other)
      t.edit(t.client, "typed\n")
      t.writeOutside("original\noutside")
      t.close(t.client)
      t.onDisk shouldEqual "typed\noriginal\noutside"
      t.controller(other).fishForSpecificMessage(5.seconds) {
        case it if it == FileModifiedOnDisk(t.path) => ()
      }
      t.read() shouldEqual Some("typed\noriginal\noutside")
    }

    "save them later when that fails and another client stays" in withFile {
      t =>
        val other = t.newClient()
        t.open(other)
        t.edit(t.client, "typed\n")
        t.failWrite(leaving = None)
        t.close(t.client)
        t.onDisk shouldEqual "original"
        awaitAssert(t.onDisk shouldEqual "typed\noriginal")
        t.close(other)
    }

    "not make a deleted file again for another client that stays" in withFile {
      t =>
        val other = t.newClient()
        t.open(other)
        t.edit(t.client, "typed\n")
        Files.delete(t.file)
        t.close(t.client)
        Thread.sleep(2000)
        Files.exists(t.file) shouldBe false
        t.read() shouldEqual Some("typed\noriginal")
        t.close(other)
        Files.exists(t.file) shouldBe false
    }

    "not take its own write for an outside change of the next client's file" in withFile {
      t =>
        val other = t.newClient()
        t.open(other)
        t.edit(t.client, "one\n")
        t.close(t.client)
        t.acquireWriteLock(other)
        t.edit(other, "two\n")
        // the watcher's event for the write of the first client's close
        t.publishChange()
        t.read() shouldEqual Some("two\none\noriginal")
        t.controller(other).fishForSpecificMessage(5.seconds) {
          case it if it == FileAutoSaved(t.path) => ()
        }
        t.onDisk shouldEqual "two\none\noriginal"
        t.runtimeEdits() shouldEqual Nil
    }

    "answer when the client lost its write lock, and save the edits" in withFile {
      t =>
        val other = t.newClient()
        t.open(other)
        t.edit(t.client, "typed\n")
        t.acquireWriteLock(other)
        t.close(t.client)
        t.onDisk shouldEqual "typed\noriginal"
    }
  }

  "A file with Windows line ends" should {

    "be open with others, and keep them" in withFile { t =>
      t.close(t.client)
      t.writeOutside("original\r\nsecond")
      t.open(t.client) shouldEqual "original\nsecond"
      t.text = "original\nsecond"
      t.edit(t.client, "typed\n")
      t.close(t.client)
      t.onDisk shouldEqual "typed\r\noriginal\r\nsecond"
    }
  }

  "A request that reaches a buffer after it stopped" should {

    "go back to the registry" in withFile { t =>
      val registry = TestProbe()
      val buffer   = registry.childActorOf(t.bufferProps)
      registry.send(buffer, OpenFile(t.client, t.path))
      t.confirmOpening()
      registry.expectMsgType[OpenFileResponse](5.seconds)
      registry.send(buffer, CloseFile(t.client.clientId, t.path))
      registry.expectMsg(CollaborativeBuffer.BufferStopped)
      registry.expectMsg(FileClosed)
      val request = OpenFile(t.newClient(), t.path)
      val asker   = TestProbe()
      buffer.tell(request, asker.ref)
      registry.expectMsg(request)
      registry.lastSender shouldEqual asker.ref
      registry.watch(buffer)
      registry.send(buffer, PoisonPill)
      registry.expectTerminated(buffer)
    }
  }

  "A write that fails after it wrote a part" should {

    "not be taken for an outside change when it cut a character in two" in withFile {
      t =>
        t.edit(t.client, "a\u00e9\n")
        t.failNextWrite(leaving =
          Some("a\u00e9".getBytes("UTF-8").dropRight(1))
        )
        t.read() shouldEqual Some("a\u00e9\noriginal")
        t.publishChange()
        t.read() shouldEqual Some("a\u00e9\noriginal")
        t.close(t.client)
        t.onDisk shouldEqual "a\u00e9\noriginal"
    }

    "not be taken for an outside change after another one failed" in withFile {
      t =>
        t.edit(t.client, "one\n")
        t.failNextWrite(leaving = Some("on".getBytes("UTF-8")))
        t.edit(t.client, "zero\n")
        t.failNextWrite(leaving = None)
        t.onDisk shouldEqual "on"
        t.publishChange()
        t.read() shouldEqual Some("zero\none\noriginal")
        t.close(t.client)
        t.onDisk shouldEqual "zero\none\noriginal"
    }

    "not be taken for an outside change when the file was away meanwhile" in withFile {
      t =>
        t.edit(t.client, "one\n")
        t.failNextWrite(leaving = Some("on".getBytes("UTF-8")))
        Files.delete(t.file)
        t.autoSave(t.client)
        t.read() shouldEqual Some("one\noriginal")
        t.edit(t.client, "zero\n")
        t.changeOutside("on")
        t.read() shouldEqual Some("zero\none\noriginal")
        t.close(t.client)
        t.onDisk shouldEqual "zero\none\noriginal"
    }

    "count as its own only until the file is changed outside" in withFile { t =>
      t.edit(t.client, "one\n")
      t.failNextWrite(leaving = Some("on".getBytes("UTF-8")))
      t.changeOutside("one\noriginal\noutside")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.changeOutside("one")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.read() shouldEqual Some("one")
    }
  }

  "A write that did not begin before a later one" should {

    "not begin any more" in withFile { t =>
      t.edit(t.client, "one\n")
      t.blockWrites = true
      t.autoSave(t.client)
      awaitAssert(t.blockedWrite should not be empty)
      val first = t.blockedWrite.get
      first.replace(Some("original")) shouldEqual Some("one\noriginal")
      Thread.sleep(1200)
      t.blockWrites = false
      t.edit(t.client, "two\n")
      t.close(t.client)
      t.onDisk shouldEqual "two\none\noriginal"
      first.replace(Some("original")) shouldEqual None
    }
  }

  "A write that was given up" should {

    "not bring its text back when it ends after a later one" in withFile { t =>
      val other = t.newClient()
      t.open(other)
      t.edit(t.client, "one\n")
      t.blockWrites = true
      t.autoSave(t.client)
      awaitAssert(t.blockedWrite should not be empty)
      Thread.sleep(1200)
      t.blockWrites = false
      t.edit(t.client, "two\n")
      t.close(t.client)
      t.onDisk shouldEqual "two\none\noriginal"
      // the first one was held up inside of the write
      t.changeOutside("one\noriginal")
      t.read() shouldEqual Some("two\none\noriginal")
      t.runtimeEdits() shouldEqual Nil
      awaitAssert(t.onDisk shouldEqual "two\none\noriginal")
    }
  }

  "A write whose answer comes too late" should {

    "not be taken for the next one, which waits for it" in withFile { t =>
      t.edit(t.client, "one\n")
      t.holdWrites = true
      t.autoSave(t.client)
      awaitAssert(t.onDisk shouldEqual "one\noriginal")
      // the buffer gives up waiting
      t.edit(t.client, "two\n")
      t.requestSave(t.client) shouldEqual SaveFailed(OperationTimeout)
      t.onDisk shouldEqual "one\noriginal"
      t.releaseWrites()
      t.controller(t.client).expectMsg(FileAutoSaved(t.path))
      t.onDisk shouldEqual "two\none\noriginal"
      t.runtimeEdits() shouldEqual Nil
    }

    "end the time in which a part of it counts as its own" in withFile { t =>
      t.edit(t.client, "one\n")
      t.holdWrites = true
      t.autoSave(t.client)
      awaitAssert(t.onDisk shouldEqual "one\noriginal")
      Thread.sleep(1200)
      t.releaseWrites()
      t.read() shouldEqual Some("one\noriginal")
      t.changeOutside("one")
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
      t.read() shouldEqual Some("one")
    }
  }

  "A write whose answer does not come" should {

    "not be taken for an outside change" in withFile { t =>
      t.edit(t.client, "one\n")
      t.holdWrites = true
      t.autoSave(t.client)
      awaitAssert(t.onDisk shouldEqual "one\noriginal")
      // the buffer gives up waiting
      t.edit(t.client, "two\n")
      t.holdWrites = false
      t.publishChange()
      t.read() shouldEqual Some("two\none\noriginal")
      t.runtimeEdits() shouldEqual Nil
      t.close(t.client)
      t.onDisk shouldEqual "two\none\noriginal"
    }

    "not cost any text when only a part of it was written" in withFile { t =>
      t.edit(t.client, "one\n")
      t.holdWrites = true
      t.autoSave(t.client)
      awaitAssert(t.onDisk shouldEqual "one\noriginal")
      Files.writeString(t.file, "one\nor")
      t.holdWrites = false
      t.publishChange()
      t.read() shouldEqual Some("one\noriginal")
      t.close(t.client)
      t.onDisk shouldEqual "one\noriginal"
    }
  }

  private case object ReleaseWrites

  private class Fixture(root: JPath) {
    private val rootId = UUID.randomUUID()
    private val config = Config(
      ContentRootWithFile(ContentRoot.Project(rootId), root.toFile),
      FileManagerConfig(timeout = 3.seconds),
      PathWatcherConfig(),
      ExecutionContextConfig(requestTimeout = 3.seconds),
      ProjectDirectoriesConfig(root.toFile),
      ProfilingConfig.none(),
      StartupConfig()
    )
    private val roots = new ContentRootManagerWrapper(
      config,
      system.actorOf(ContentRootManagerActor.props(config))
    )
    private val runtime = TestProbe()
    private val realFileManager = system.actorOf(
      FileManager.props(
        config.fileManager,
        roots,
        fileSystem,
        zioExec
      )
    )

    /** The answers of writes are not passed on while set. */
    @volatile var holdWrites = false

    /** Writes do not begin while set. */
    @volatile var blockWrites = false

    /** The last write that did not begin. */
    @volatile var blockedWrite
      : Option[FileManagerProtocol.WriteFileIfUnchanged] = None

    /** What is left in the file by a write that fails, if it touches the file. */
    @volatile private var failure: Option[Option[Array[Byte]]] = None

    /** Lets the next write fail. */
    def failWrite(leaving: Option[Array[Byte]]): Unit = failure = Some(leaving)

    /** Has the buffer save now, which fails. */
    def failNextWrite(leaving: Option[Array[Byte]]): Unit = {
      failWrite(leaving)
      autoSave(client)
      awaitAssert(failure shouldEqual None): Unit
    }

    /** Between the buffer and the file manager. */
    private val fileManager = system.actorOf(Props(new Actor {
      private var asker: ActorRef      = _
      private var held: Vector[Any]    = Vector.empty
      private var blocked: Vector[Any] = Vector.empty
      override def receive: Receive = {
        case ReleaseWrites =>
          held.foreach(asker ! _)
          held = Vector.empty
          blocked.foreach(realFileManager ! _)
          blocked = Vector.empty
        case it: FileManagerProtocol.WriteFileIfUnchangedResult if holdWrites =>
          held :+= it
        case it: FileManagerProtocol.WriteFileIfUnchanged if blockWrites =>
          asker = sender()
          blocked :+= it
          blockedWrite = Some(it)
        case it: FileManagerProtocol.WriteFileIfUnchanged
            if failure.isDefined =>
          failure.flatten.foreach(Files.write(file, _))
          failure = None
          sender() ! FileManagerProtocol.WriteFileIfUnchangedResult(
            it.id,
            Left(GenericFileSystemFailure("disk full"))
          )
        case it if sender() == realFileManager => asker ! it
        case it =>
          asker = sender()
          realFileManager ! it
      }
    }))

    /** Passes the held answers on. */
    def releaseWrites(): Unit = {
      holdWrites = false
      fileManager ! ReleaseWrites
    }

    def unblockWrites(): Unit = {
      blockWrites = false
      fileManager ! ReleaseWrites
    }

    val path: Path  = Path(rootId, Vector("foo.txt"))
    val file: JPath = root.resolve("foo.txt")
    Files.writeString(file, "original")

    private val timings =
      new TimingsConfig(1.second).withAutoSave(700.millis)

    val registry: ActorRef = system.actorOf(
      BufferRegistry.props(
        fileManager,
        runtime.ref,
        roots,
        timings
      )(Sha3_224VersionCalculator)
    )

    /** A buffer without this registry. */
    def bufferProps: Props =
      CollaborativeBuffer.props(path, fileManager, runtime.ref, timings)(
        Sha3_224VersionCalculator
      )

    /** The text of the buffer, as the client knows it. */
    var text: String = "original"

    private var controllers: Map[UUID, TestProbe] = Map.empty

    def newClient(): JsonSession = {
      val controller = TestProbe()
      val id         = UUID.randomUUID()
      controllers += id -> controller
      JsonSession(id, controller.ref)
    }

    def controller(client: JsonSession): TestProbe = controllers(
      client.clientId
    )

    val client: JsonSession = newClient()

    def open(client: JsonSession): String = {
      registry ! OpenFile(client, path)
      receiveOne(200.millis) match {
        case OpenFileResponse(Right(result)) =>
          result.buffer.contents.toString
        case null =>
          confirmOpening()
          expectMsgPF(5.seconds) { case OpenFileResponse(Right(result)) =>
            result.buffer.contents.toString
          }
        case other => fail(s"Unexpected answer to an open: $other")
      }
    }

    /** Answers a new buffer, as the runtime does. */
    def confirmOpening(): Unit = {
      val request = runtime.fishForSpecificMessage(5.seconds) {
        case Api.Request(Some(id), _: Api.OpenFileRequest) => id
      }
      runtime.reply(Api.Response(Some(request), Api.OpenFileResponse))
    }

    /** Inserts `prefix` at the start of the file. */
    def tryEdit(client: JsonSession, prefix: String): Any = {
      val edited = prefix + text
      registry ! ApplyEdit(
        Some(client.clientId),
        FileEdit(
          path,
          List(TextEdit(Range(Position(0, 0), Position(0, 0)), prefix)),
          version(text),
          version(edited)
        ),
        execute = false,
        idMap   = None
      )
      expectMsgType[AnyRef](5.seconds)
    }

    def edit(client: JsonSession, prefix: String): Unit = {
      tryEdit(client, prefix) shouldEqual ApplyEditSuccess
      text = prefix + text
      runtime.fishForSpecificMessage(5.seconds) {
        case Api.Request(_, _: Api.EditFileNotification) => ()
      }
    }

    def requestSave(client: JsonSession): Any = {
      registry ! SaveFile(client.clientId, path, version(text))
      expectMsgType[AnyRef](5.seconds)
    }

    /** Saves now, as the timer does later. */
    def autoSave(client: JsonSession): Unit =
      bufferActor ! CollaborativeBuffer.AutoSave(client.clientId)

    private def bufferActor: ActorRef = {
      system.actorSelection(registry.path / "*") ! Identify(())
      expectMsgType[ActorIdentity](5.seconds).ref.get
    }

    def acquireWriteLock(client: JsonSession): Unit = {
      registry ! AcquireCapability(
        client,
        CapabilityRegistration(CanEdit(path))
      )
      expectMsg(CapabilityAcquired): Unit
    }

    /** The texts that the buffer gave the runtime since the last edit of a
      * client.
      */
    def runtimeEdits(): List[String] =
      runtime
        .receiveWhile(500.millis, 200.millis) {
          case Api.Request(_, edit: Api.EditFileNotification) =>
            Some(edit.edits.map(_.text).mkString)
          case _ => None
        }
        .flatten
        .toList

    def expectNoTakeIn(): Unit =
      controller(client).expectNoMessage(400.millis)

    def read(): Option[String] = {
      registry ! ReadCollaborativeBuffer(path)
      expectMsgType[ReadCollaborativeBufferResult](5.seconds).buffer
        .map(_.contents.toString)
    }

    private def version(text: String): String =
      Sha3_224VersionCalculator.evalVersion(text).toHexString

    /** Another program writes the file, and the watcher has not seen it yet. */
    def writeOutside(text: String): Unit = Files.writeString(file, text): Unit

    /** What the file watcher sends. */
    def publishChange(): Unit =
      system.eventStream.publish(
        DiskFileEvent(path, FileEventKinds.Modified, Left(FileNotFound))
      )

    /** The file watcher reports that it lost events. */
    def loseWatcherEvents(): Unit = {
      val report = new CompletableFuture[Consumer[Watcher.WatcherEvent]]
      val factory = new WatcherFactory {
        override def build(
          root: JPath,
          onEvent: Consumer[Watcher.WatcherEvent],
          onError: Consumer[Watcher.WatcherError]
        ): Watcher = new Watcher {
          override def start(executor: Executor): Unit =
            report.complete(onEvent): Unit
          override def close(): Unit = ()
        }
      }
      val watcher = system.actorOf(
        PathWatcher.props(
          PathWatcherConfig(),
          roots,
          factory,
          fileSystem,
          zioExec
        )
      )
      watcher ! PathWatcherProtocol.WatchPath(
        Path(rootId, Vector()),
        Set.empty[ActorRef]
      )
      expectMsg(CapabilityAcquired)
      // It takes events a moment after it answered.
      Thread.sleep(300)
      report
        .get(5, TimeUnit.SECONDS)
        .accept(new Watcher.WatcherEvent(root, Watcher.EventType.OVERFLOW))
    }

    def changeOutside(text: String): Unit = {
      writeOutside(text)
      publishChange()
    }

    /** Closes the file. The answer is one message. */
    def close(client: JsonSession): Unit = {
      registry ! CloseFile(client.clientId, path)
      expectMsg(8.seconds, FileClosed): Unit
    }

    /** Waits until the registry has forgotten the buffer. */
    def awaitStopped(): Unit =
      awaitCond(
        {
          val probe = TestProbe()
          registry.tell(ReadCollaborativeBuffer(path), probe.ref)
          probe.receiveOne(200.millis) == ReadCollaborativeBufferResult(None)
        },
        8.seconds
      )

    def onDisk: String = Files.readString(file)

    open(client) shouldEqual "original"
  }

  private def withFile(test: Fixture => Any): Unit = {
    val root = Files.createTempDirectory("collaborative-buffer").toRealPath()
    try test(new Fixture(root))
    finally FileUtils.deleteQuietly(root.toFile): Unit
  }
}
