package org.enso.languageserver.text

import akka.actor.{Actor, ActorIdentity, ActorRef, ActorSystem, Identify, Props}
import akka.testkit.{ImplicitSender, TestKit, TestProbe}
import org.apache.commons.io.FileUtils
import org.enso.languageserver.boot.{StartupConfig, TimingsConfig}
import org.enso.languageserver.capability.CapabilityProtocol._
import org.enso.languageserver.data._
import org.enso.languageserver.effect.{ExecutionContextRuntime, ZioExec}
import org.enso.languageserver.event.JsonSessionTerminated
import org.enso.languageserver.filemanager.{FileEvent => DiskFileEvent, _}
import org.enso.languageserver.session.JsonSession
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
import java.util.concurrent.Executors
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
        t.edit(t.client, "typed\n")
        t.changeOutside("original\noutside")
        t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
        t.read() shouldEqual Some("typed\noriginal\noutside")
        t.onDisk shouldEqual "original\noutside"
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

    /** Between the buffer and the file manager. */
    private val fileManager = system.actorOf(Props(new Actor {
      private var asker: ActorRef = _
      override def receive: Receive = {
        case _: FileManagerProtocol.WriteFileIfUnchangedResult if holdWrites =>
        case it if sender() == realFileManager                               => asker ! it
        case it =>
          asker = sender()
          realFileManager ! it
      }
    }))

    val path: Path  = Path(rootId, Vector("foo.txt"))
    val file: JPath = root.resolve("foo.txt")
    Files.writeString(file, "original")

    val registry: ActorRef = system.actorOf(
      BufferRegistry.props(
        fileManager,
        runtime.ref,
        roots,
        new TimingsConfig(1.second).withAutoSave(700.millis)
      )(Sha3_224VersionCalculator)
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
