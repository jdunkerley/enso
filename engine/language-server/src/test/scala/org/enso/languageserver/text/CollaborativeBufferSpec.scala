package org.enso.languageserver.text

import akka.actor.{ActorRef, ActorSystem}
import akka.testkit.{ImplicitSender, TestKit, TestProbe}
import org.apache.commons.io.FileUtils
import org.enso.languageserver.boot.{StartupConfig, TimingsConfig}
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
import scala.concurrent.{Await, ExecutionContext}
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

  "A closed file with a pending auto-save" should {

    "be written when nothing else changed it" in withFile { t =>
      t.edit(t.client, "edited ")
      t.close(t.client)
      t.onDisk shouldEqual "edited original"
    }

    "keep a newer version on disk" in withFile { t =>
      t.edit(t.client, "edited ")
      t.changeOutside()
      t.notifyChanged(t.client)
      t.close(t.client)
      t.onDisk shouldEqual "outside"
      t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
    }

    "keep a newer version on disk that is reported after the close began" in withFile {
      t =>
        t.edit(t.client, "edited ")
        t.changeOutside()
        t.registry ! CloseFile(t.client.clientId, t.path)
        t.publishChange()
        t.awaitClosed()
        t.onDisk shouldEqual "outside"
        t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
    }

    "keep a newer version on disk when its session ends" in withFile { t =>
      t.edit(t.client, "edited ")
      t.changeOutside()
      t.notifyChanged(t.client)
      system.eventStream.publish(JsonSessionTerminated(t.client))
      t.awaitStopped()
      t.onDisk shouldEqual "outside"
    }

    "keep a newer version on disk when it is reopened at once" in withFile {
      t =>
        t.edit(t.client, "edited ")
        t.changeOutside()
        t.notifyChanged(t.client)
        t.close(t.client)
        t.awaitStopped()
        t.open(t.client) shouldEqual "outside"
        t.onDisk shouldEqual "outside"
    }

    "keep a newer version on disk while another client has it open" in withFile {
      t =>
        val other = t.newClient()
        t.open(other)
        t.edit(t.client, "edited ")
        t.changeOutside()
        t.notifyChanged(t.client)
        t.close(t.client)
        t.onDisk shouldEqual "outside"
        t.close(other)
        t.onDisk shouldEqual "outside"
    }

    "not be created again after it was deleted outside" in withFile { t =>
      t.edit(t.client, "edited ")
      Files.delete(t.file)
      t.close(t.client)
      Files.exists(t.file) shouldBe false
    }

    "be written after an explicit save replaced the newer version" in withFile {
      t =>
        t.edit(t.client, "edited ")
        t.changeOutside()
        t.notifyChanged(t.client)
        t.save(t.client)
        t.onDisk shouldEqual "edited original"
        t.edit(t.client, "again ")
        t.close(t.client)
        t.onDisk shouldEqual "again edited original"
    }

    // Note [Closing A File That Changed On Disk] in CollaborativeBuffer
    "be written when it was edited after the file changed on disk" in withFile {
      t =>
        t.edit(t.client, "edited ")
        t.changeOutside()
        t.notifyChanged(t.client)
        t.read() shouldEqual Some("edited original")
        t.edit(t.client, "later ")
        // the auto-save is refused
        t.controller(t.client).expectMsg(FileModifiedOnDisk(t.path))
        t.onDisk shouldEqual "outside"
        t.close(t.client)
        t.onDisk shouldEqual "later edited original"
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
    private val fileManager = system.actorOf(
      FileManager.props(
        config.fileManager,
        roots,
        fileSystem,
        zioExec
      )
    )

    val path: Path  = Path(rootId, Vector("foo.txt"))
    val file: JPath = root.resolve("foo.txt")
    Files.writeString(file, "original")

    val registry: ActorRef = system.actorOf(
      BufferRegistry.props(
        fileManager,
        runtime.ref,
        roots,
        new TimingsConfig(5.seconds).withAutoSave(2.seconds)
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
          val request = runtime.fishForSpecificMessage(5.seconds) {
            case Api.Request(Some(id), _: Api.OpenFileRequest) => id
          }
          runtime.reply(Api.Response(Some(request), Api.OpenFileResponse))
          expectMsgPF(5.seconds) { case OpenFileResponse(Right(result)) =>
            result.buffer.contents.toString
          }
        case other => fail(s"Unexpected answer to an open: $other")
      }
    }

    /** Inserts `prefix` at the start of the file. */
    def edit(client: JsonSession, prefix: String): Unit = {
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
      expectMsg(ApplyEditSuccess)
      text = edited
    }

    def save(client: JsonSession): Unit = {
      registry ! SaveFile(client.clientId, path, version(text))
      expectMsg(FileSaved)
    }

    def read(): Option[String] = {
      registry ! ReadCollaborativeBuffer(path)
      expectMsgType[ReadCollaborativeBufferResult].buffer
        .map(_.contents.toString)
    }

    private def version(text: String): String =
      Sha3_224VersionCalculator.evalVersion(text).toHexString

    /** Another program writes the file, a while after the buffer read it. */
    def changeOutside(): Unit = {
      val before = Files.getLastModifiedTime(file)
      Files.writeString(file, "outside")
      Files.setLastModifiedTime(
        file,
        FileTime.fromMillis(before.toMillis + 1000)
      ): Unit
    }

    /** What the file watcher sends. */
    def publishChange(): Unit = {
      val attributes =
        Await.result(zioExec.exec(fileSystem.info(file.toFile)), 5.seconds)
      val attrs = FileAttributes.fromFileSystemAttributes(
        root.toFile,
        path,
        attributes.getOrElse(fail("No attributes"))
      )
      system.eventStream
        .publish(DiskFileEvent(path, FileEventKinds.Modified, Right(attrs)))
    }

    def notifyChanged(client: JsonSession): Unit = {
      publishChange()
      controller(client).expectMsg(FileModifiedOnDisk(path)): Unit
    }

    def awaitClosed(): Unit =
      fishForMessage(8.seconds) {
        case FileClosed => true
        case _          => false
      }: Unit

    def close(client: JsonSession): Unit = {
      registry ! CloseFile(client.clientId, path)
      awaitClosed()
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
