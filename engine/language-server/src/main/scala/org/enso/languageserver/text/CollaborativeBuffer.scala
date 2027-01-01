package org.enso.languageserver.text

import akka.actor.{Actor, ActorRef, Cancellable, Props, Stash, Status}
import com.typesafe.scalalogging.LazyLogging
import org.enso.languageserver.boot.TimingsConfig
import org.enso.languageserver.capability.CapabilityProtocol._
import org.enso.languageserver.data.{CanEdit, CapabilityRegistration, ClientId}
import org.enso.languageserver.event.{
  BufferClosed,
  BufferOpened,
  JsonSessionTerminated
}
import org.enso.languageserver.filemanager.{
  FileEvent,
  FileManagerProtocol,
  FileNotFound,
  FileSystemFailure,
  FilesMayHaveChanged,
  GenericFileSystemFailure,
  OperationTimeout,
  Path
}
import org.enso.languageserver.session.JsonSession
import org.enso.languageserver.text.CollaborativeBuffer.{
  AutoSave,
  BufferStopped,
  IOTimeout,
  MaxReadsOfEmptyFile,
  MaxWriteTime,
  RequestTimeout,
  SaveReason,
  ServerConfirmationTimeout,
  SettleDelay,
  TakeInFile
}
import org.enso.languageserver.text.TextProtocol._
import org.enso.languageserver.util.UnhandledLogging
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.text.{ContentBasedVersioning, ContentVersion}
import org.enso.text.editing._
import org.enso.text.buffer.Rope
import org.enso.text.editing.model.{IdMap, TextEdit}

import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

import scala.concurrent.duration._

/** An actor enabling multiple users edit collaboratively a file.
  *
  * @param bufferPath a path to a file
  * @param fileManager a file manger actor
  * @param runtimeConnector a gateway to the runtime
  * @param versionCalculator a content based version calculator
  * @param timingsConfig a config with timeout/delay values
  */
class CollaborativeBuffer(
  bufferPath: Path,
  fileManager: ActorRef,
  runtimeConnector: ActorRef,
  timingsConfig: TimingsConfig
)(implicit
  versionCalculator: ContentBasedVersioning
) extends Actor
    with Stash
    with LazyLogging
    with UnhandledLogging {

  import context.dispatcher

  /** Set while the file is about to be looked at (Note [Taking In An Outside
    * Change]).
    */
  private var takeInTimer: Option[Cancellable] = None

  /** The id of the last write that was asked for. The file manager reads it: an
    * earlier write that was held up must not begin any more.
    */
  private val lastWrite = new AtomicReference[UUID]

  override def preStart(): Unit = {
    context.system.eventStream
      .subscribe(self, classOf[JsonSessionTerminated]): Unit
  }

  override def receive: Receive = uninitialized

  private def uninitialized: Receive = {
    case OpenFile(client, path) =>
      context.system.eventStream.publish(BufferOpened(path))
      logger.debug(
        "Buffer opened for [path:{}, client:{}].",
        path,
        client.clientId
      )
      readFile(client, path)

    case OpenBuffer(client, path) =>
      context.system.eventStream.publish(BufferOpened(path))
      logger.debug(
        "Buffer opened in-memory for [path:{}, client:{}].",
        path,
        client.clientId
      )
      openBuffer(client, path)
  }

  private def waitingForFileContent(
    rpcSession: JsonSession,
    replyTo: ActorRef,
    timeoutCancellable: Cancellable,
    inMemoryBuffer: Boolean
  ): Receive = {
    case FileManagerProtocol.ReadFileWithAttributesResult(
          Right((content, _))
        ) =>
      handleFileContent(
        rpcSession,
        replyTo,
        content,
        existsOnDisk = true,
        inMemoryBuffer
      )
      unstashAll()
      timeoutCancellable.cancel()

    case FileManagerProtocol.ReadFileWithAttributesResult(Left(failure)) =>
      replyTo ! OpenFileResponse(Left(failure))
      timeoutCancellable.cancel()
      stop(Map.empty)

    case FileManagerProtocol.ReadTextualFileResult(Right(content)) =>
      handleFileContent(
        rpcSession,
        replyTo,
        content,
        existsOnDisk = false,
        inMemoryBuffer
      )
      unstashAll()
      timeoutCancellable.cancel()

    case FileManagerProtocol.ReadTextualFileResult(Left(failure)) =>
      replyTo ! OpenFileResponse(Left(failure))
      timeoutCancellable.cancel()
      stop(Map.empty)

    case IOTimeout =>
      logger.warn("Timeout reached when awaiting file's content")
      replyTo ! OpenFileResponse(Left(OperationTimeout))
      stop(Map.empty)

    case Status.Failure(failure) =>
      logger.error(
        s"Waiting for file content for [${rpcSession.clientId}] failed with: ${failure.getMessage}.",
        failure
      )
      replyTo ! OpenFileResponse(
        Left(GenericFileSystemFailure(failure.getMessage))
      )
      timeoutCancellable.cancel()
      stop(Map.empty)

    case _ => stash()
  }

  private def waitingOnServerConfirmation(
    requestId: Api.RequestId,
    buffer: Buffer,
    rpcSession: JsonSession,
    replyTo: ActorRef,
    timeout: Cancellable,
    retries: Int
  ): Receive = {
    case ServerConfirmationTimeout =>
      if (retries > 0) {
        logger.warn(
          "Timeout reached when awaiting response from the server. Retries left {}",
          retries
        )
        val timeoutCancellable = context.system.scheduler
          .scheduleOnce(
            timingsConfig.runtimeRequestTimeout,
            self,
            ServerConfirmationTimeout
          )
        context.become(
          waitingOnServerConfirmation(
            requestId,
            buffer,
            rpcSession,
            replyTo,
            timeoutCancellable,
            retries - 1
          )
        )
      } else {
        logger.warn("Timeout reached when awaiting response from the server")
        replyTo ! OpenFileResponse(Left(OperationTimeout))
        stop(Map.empty)
      }
    case Api.Response(Some(id), Api.OpenFileResponse) if id == requestId =>
      timeout.cancel()
      val cap = CapabilityRegistration(CanEdit(bufferPath))
      replyTo ! OpenFileResponse(Right(OpenFileResult(buffer, Some(cap))))
      unstashAll()
      context.become(
        collaborativeEditing(
          buffer,
          Map(rpcSession.clientId -> rpcSession),
          Some(rpcSession),
          Map.empty
        )
      )
    case _ =>
      stash()
  }

  private def collaborativeEditing(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable]
  ): Receive = {
    case OpenFile(client, _) =>
      openFile(buffer, clients, lockHolder, client, autoSave)

    case AcquireCapability(client, CapabilityRegistration(CanEdit(path))) =>
      acquireWriteLock(buffer, clients, lockHolder, client, path, autoSave)

    case ReleaseCapability(client, CapabilityRegistration(CanEdit(_))) =>
      releaseWriteLock(buffer, clients, lockHolder, client.clientId, autoSave)

    case JsonSessionTerminated(client) =>
      if (clients.contains(client.clientId)) {
        close(buffer, clients, lockHolder, client.clientId, None, autoSave)
      }

    case CloseFile(clientId, _) =>
      if (clients.contains(clientId)) {
        close(buffer, clients, lockHolder, clientId, Some(sender()), autoSave)
      } else {
        sender() ! FileNotOpened
      }

    case ApplyEdit(clientId, change, execute, idMap) =>
      edit(
        buffer,
        clients,
        lockHolder,
        clientId,
        change,
        execute,
        idMap,
        autoSave
      )

    case ApplyExpressionValue(
          clientId,
          expressionId,
          path,
          edit,
          oldVersion,
          newVersion
        ) =>
      val change = FileEdit(path, List(edit), oldVersion, newVersion)
      editExpressionValue(
        buffer,
        clients,
        lockHolder,
        clientId,
        change,
        expressionId,
        edit.text,
        autoSave
      )

    case SaveFile(clientId, _, clientVersion) =>
      if (!lockHolder.exists(_.clientId == clientId)) {
        sender() ! SaveDenied
      } else if (writeUnderWay(buffer).isDefined) {
        sender() ! SaveFailed(OperationTimeout)
      } else if (ContentVersion(clientVersion) != buffer.version) {
        sender() ! SaveFileInvalidVersion(
          clientVersion,
          buffer.version.toHexString
        )
      } else {
        saveFile(
          buffer,
          clients,
          lockHolder,
          autoSave,
          SaveReason.Request(clientId, sender())
        )
      }

    case AutoSave(clientId) =>
      if (writeUnderWay(buffer).isDefined) {
        context.become(
          collaborativeEditing(
            buffer,
            clients,
            lockHolder,
            upsertAutoSaveTimer(autoSave, clientId)
          )
        )
      } else {
        saveFile(
          buffer,
          clients,
          lockHolder,
          autoSave,
          SaveReason.AutoSave(clientId)
        )
      }

    case FileManagerProtocol.WriteFileIfUnchangedResult(id, result)
        if buffer.fileWithMetadata.openWrites.exists(_.id == id) =>
      // The answer to a save that is not waited for any more. The file may have
      // been changed after that save, too.
      val answered = buffer.withWriteAnswered(id, result)
      scheduleTakeIn()
      context.become(
        collaborativeEditing(
          answered,
          clients,
          lockHolder,
          withAutoSave(answered, clients, lockHolder, autoSave)
        )
      )

    case FileManagerProtocol.WriteFileIfUnchangedResult(_, _) | RequestTimeout(
          _
        ) =>
    // Of a save that is over.

    case FileManagerProtocol.ReadFileWithAttributesResult(_) =>
      // Another answer came instead of this one, which may be newer.
      scheduleTakeIn()

    case FileEvent(_, _, _) | FilesMayHaveChanged =>
      scheduleTakeIn()

    case TakeInFile =>
      takeIn(buffer, clients, lockHolder, autoSave, resuming = None)

    case ReadCollaborativeBuffer(_) =>
      // Not the old contents when newer ones are about to be read.
      if (takeInTimer.isDefined) stash()
      else sender() ! ReadCollaborativeBufferResult(Some(buffer))
  }

  /** Waits for a write of the buffer.
    *
    * @param id the id of the write
    * @param buffer the buffer that is written
    */
  private def saving(
    id: UUID,
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    autoSave: Map[ClientId, Cancellable],
    lockHolder: Option[JsonSession],
    reason: SaveReason,
    timeoutCancellable: Cancellable
  ): Receive = {
    case RequestTimeout(`id`) =>
      logger.warn(
        "Timeout reached when awaiting confirmation of buffer's saving"
      )
      saveFailed(
        buffer,
        clients,
        autoSave,
        lockHolder,
        reason,
        OperationTimeout
      )

    case FileManagerProtocol.WriteFileIfUnchangedResult(
          `id`,
          result @ Left(failure)
        ) =>
      timeoutCancellable.cancel()
      saveFailed(
        buffer.withWriteAnswered(id, result),
        clients,
        autoSave,
        lockHolder,
        reason,
        failure
      )

    case FileManagerProtocol.WriteFileIfUnchangedResult(
          `id`,
          result @ Right(true)
        ) =>
      timeoutCancellable.cancel()
      val savedBuffer = buffer.withWriteAnswered(id, result)
      reason match {
        case SaveReason.AutoSave(_, _) =>
          clients.values.foreach {
            _.rpcController ! FileAutoSaved(bufferPath)
          }
          edited(savedBuffer, clients, lockHolder, autoSave)
        case SaveReason.Request(_, replyTo) =>
          replyTo ! FileSaved
          edited(savedBuffer, clients, lockHolder, autoSave)
        case SaveReason.Close(clientId, replyTo, _) =>
          closed(
            savedBuffer,
            clients,
            lockHolder,
            clientId,
            replyTo,
            autoSave
          )
      }

    case FileManagerProtocol.WriteFileIfUnchangedResult(
          `id`,
          result @ Right(false)
        ) if reason.attemptsLeft == 0 =>
      timeoutCancellable.cancel()
      val unwrittenBuffer = buffer.withWriteAnswered(id, result)
      logger.warn("[{}] keeps being changed outside.", bufferPath)
      reason match {
        case SaveReason.Close(clientId, replyTo, _) =>
          closed(
            unwrittenBuffer,
            clients,
            lockHolder,
            clientId,
            replyTo,
            autoSave
          )
        case _ =>
          scheduleTakeIn()
          edited(
            unwrittenBuffer,
            clients,
            lockHolder,
            upsertAutoSaveTimer(autoSave, reason.clientId)
          )
      }

    case FileManagerProtocol.WriteFileIfUnchangedResult(
          `id`,
          result @ Right(false)
        ) =>
      // Note [Taking In An Outside Change]
      timeoutCancellable.cancel()
      val unwrittenBuffer = buffer.withWriteAnswered(id, result)
      reason match {
        case SaveReason.Request(_, replyTo) =>
          replyTo ! SaveFailedFileModifiedOnDisk
        case _ =>
      }
      settle(
        unwrittenBuffer,
        clients,
        lockHolder,
        autoSave,
        reason.afterMerge
      )

    case RequestTimeout(_) =>
    // Of an earlier save: it says nothing about this one.

    case _ =>
      stash()
  }

  /** An earlier write that is under way, so that another one must not start: the
    * earlier one could be the last to write. One that takes too long is given up.
    * If it ends all the same, the file is found with its contents, and the buffer
    * is saved again.
    */
  private def writeUnderWay(buffer: Buffer): Option[OpenWrite] =
    buffer.fileWithMetadata.openWrites.find(it =>
      !it.isGivenUp && (it.startedAt + MaxWriteTime).hasTimeLeft()
    )

  /** Waits for an earlier write that is still under way, before a save that
    * cannot be put off.
    */
  private def awaitingWrite(
    id: UUID,
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable],
    reason: SaveReason
  ): Receive = {
    case FileManagerProtocol.WriteFileIfUnchangedResult(`id`, result) =>
      saveFile(
        buffer.withWriteAnswered(id, result),
        clients,
        lockHolder,
        autoSave,
        reason
      )

    case RequestTimeout(`id`) =>
      logger.warn("An earlier save of [{}] does not end.", bufferPath)
      saveFile(buffer, clients, lockHolder, autoSave, reason)

    case _ => stash()
  }

  /** Goes on editing after a save or after the file was read. */
  private def edited(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    unstashAll()
    context.become(
      collaborativeEditing(buffer, clients, lockHolder, autoSave)
    )
  }

  /** The buffer could not be written. It is tried again after another auto-save
    * delay, except on closing, and when the file was deleted: a deleted file is
    * not made again.
    */
  private def saveFailed(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    autoSave: Map[ClientId, Cancellable],
    lockHolder: Option[JsonSession],
    reason: SaveReason,
    failure: FileSystemFailure
  ): Unit = {
    logger.warn("Could not save [{}]: {}", bufferPath, failure)
    reason match {
      case SaveReason.AutoSave(clientId, _) =>
        edited(
          buffer,
          clients,
          lockHolder,
          if (failure == FileNotFound) autoSave
          else upsertAutoSaveTimer(autoSave, clientId)
        )
      case SaveReason.Request(clientId, replyTo) =>
        replyTo ! SaveFailed(failure)
        edited(
          buffer,
          clients,
          lockHolder,
          if (failure == FileNotFound) autoSave
          else upsertAutoSaveTimer(autoSave, clientId)
        )
      case SaveReason.Close(clientId, replyTo, _) =>
        closed(buffer, clients, lockHolder, clientId, replyTo, autoSave)
    }
  }

  /** Closes the file for a client, and saves the buffer first if an auto-save of
    * the client is pending.
    */
  private def close(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    clientId: ClientId,
    replyTo: Option[ActorRef],
    autoSave: Map[ClientId, Cancellable]
  ): Unit =
    if (autoSave.contains(clientId)) {
      val reason = SaveReason.Close(clientId, replyTo)
      writeUnderWay(buffer) match {
        case Some(write) =>
          context.system.scheduler.scheduleOnce(
            timingsConfig.requestTimeout,
            self,
            RequestTimeout(write.id)
          )
          context.become(
            awaitingWrite(
              write.id,
              buffer,
              clients,
              lockHolder,
              autoSave,
              reason
            )
          )
        case None => saveFile(buffer, clients, lockHolder, autoSave, reason)
      }
    } else {
      closed(buffer, clients, lockHolder, clientId, replyTo, autoSave)
    }

  private def closed(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    clientId: ClientId,
    replyTo: Option[ActorRef],
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    unstashAll()
    removeClient(buffer, clients, lockHolder, clientId, autoSave)
    replyTo.foreach(_ ! FileClosed)
  }

  /** Writes the buffer, unless its file was changed outside. */
  private def saveFile(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    currentAutoSaves: Map[ClientId, Cancellable],
    reason: SaveReason
  ): Unit = {
    currentAutoSaves.get(reason.clientId).foreach(_.cancel())
    val id       = UUID.randomUUID()
    val contents = buffer.contents.toString
    lastWrite.set(id)
    fileManager ! FileManagerProtocol.WriteFileIfUnchanged(
      id,
      bufferPath,
      present =>
        Option.when(
          lastWrite.get == id && buffer.fileWithMetadata.isKnown(
            present.map(LineEnds.toUnix)
          )
        )(LineEnds.like(present, contents))
    )
    val timeoutCancellable = context.system.scheduler
      .scheduleOnce(timingsConfig.requestTimeout, self, RequestTimeout(id))
    context.become(
      saving(
        id,
        buffer.withWriteStarted(id),
        clients,
        currentAutoSaves.removed(reason.clientId),
        lockHolder,
        reason,
        timeoutCancellable
      )
    )
  }

  /* Note [Taking In An Outside Change]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Another program (git, an editor) can change a file while it is open here,
   * and the buffer can hold edits that are not in the file yet. Then both are
   * kept: the buffer gets the merge of the two (Note [Merging An Outside
   * Change] in `OutsideChange`), the runtime and the clients get the new text,
   * and what the file does not have yet is saved like any other edit (#1101).
   *
   * What counts is what is in the file at the time of a decision, never when an
   * event arrived, nor the file's modification time:
   *
   * - The watcher's event only makes the buffer look at the file. If the file
   *   has what the server last read or wrote (its own save, a program that only
   *   touched it), nothing happens.
   * - Every write (an auto-save, a save on request, the one of a close) goes
   *   through `WriteFileIfUnchanged`, which looks at the file first. If it was
   *   changed, a save on request fails, and the others go on after the merge.
   *   The gap between looking and writing is as small as it can be without
   *   replacing the file: what another program writes just then is lost.
   * - There is one write at a time. If one takes longer than the buffer waits for
   *   it, the next save is put off until it has ended.
   *
   * The buffer has other line ends than the file may have (see `LineEnds`): a
   * change of these alone is no change.
   *
   * A program may write a file in several steps, so it is read `SettleDelay`
   * after the change was noticed, and an empty file is read a few times. A
   * client that asks for the contents meanwhile waits for them.
   *
   * If the file cannot be read, or is gone, the buffer stays as it was, and a
   * warning says so.
   */
  private def scheduleTakeIn(): Unit = {
    takeInTimer.foreach(_.cancel())
    takeInTimer = Some(
      context.system.scheduler.scheduleOnce(SettleDelay, self, TakeInFile)
    )
  }

  /** Waits for the outside change to be complete, and takes it in. */
  private def settle(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable],
    resuming: Option[SaveReason],
    readsOfEmptyFile: Int = 0
  ): Unit = {
    scheduleTakeIn()
    context.become {
      case TakeInFile =>
        takeIn(
          buffer,
          clients,
          lockHolder,
          autoSave,
          resuming,
          readsOfEmptyFile
        )
      case _ => stash()
    }
  }

  private def takeIn(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable],
    resuming: Option[SaveReason],
    readsOfEmptyFile: Int = 0
  ): Unit = {
    takeInTimer = None
    val id = UUID.randomUUID()
    fileManager ! FileManagerProtocol.ReadFileWithAttributes(bufferPath)
    val timeoutCancellable = context.system.scheduler
      .scheduleOnce(timingsConfig.requestTimeout, self, RequestTimeout(id))
    context.become(
      takingIn(
        id,
        buffer,
        clients,
        lockHolder,
        autoSave,
        resuming,
        readsOfEmptyFile,
        timeoutCancellable
      )
    )
  }

  private def takingIn(
    id: UUID,
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable],
    resuming: Option[SaveReason],
    readsOfEmptyFile: Int,
    timeoutCancellable: Cancellable
  ): Receive = {
    case FileManagerProtocol.ReadFileWithAttributesResult(
          Right((content, _))
        ) =>
      timeoutCancellable.cancel()
      val onDisk = LineEnds.toUnix(content.content)
      if (buffer.fileWithMetadata.isKnown(Some(onDisk))) {
        // Also if it is a part of a write, or an old text that a given-up write
        // put there: then the buffer is saved again.
        tookIn(
          buffer.withContentsOnDisk(onDisk),
          clients,
          lockHolder,
          autoSave,
          resuming
        )
      } else if (onDisk.isEmpty && readsOfEmptyFile < MaxReadsOfEmptyFile) {
        settle(
          buffer,
          clients,
          lockHolder,
          autoSave,
          resuming,
          readsOfEmptyFile + 1
        )
      } else {
        val contents = buffer.contents.toString
        val merged = OutsideChange.merge(
          base   = buffer.fileWithMetadata.contentsOnDisk.getOrElse(""),
          disk   = onDisk,
          buffer = contents
        )
        val newBuffer =
          (if (merged == contents) buffer
           else buffer.withContents(Rope(merged)))
            .withContentsOnDisk(onDisk)
        logger.info(
          "Took in a change of [{}] made outside, with unsaved edits: {}.",
          bufferPath,
          newBuffer.hasUnsavedEdits
        )
        if (merged != contents) {
          runtimeConnector ! Api.Request(
            Api.EditFileNotification(
              buffer.fileWithMetadata.file,
              List(TextEdit(buffer.fullRange, merged)),
              execute = true,
              idMap   = None
            )
          )
        }
        clients.values.foreach {
          _.rpcController ! FileModifiedOnDisk(bufferPath)
        }
        tookIn(newBuffer, clients, lockHolder, autoSave, resuming)
      }

    case FileManagerProtocol.ReadFileWithAttributesResult(Left(failure)) =>
      timeoutCancellable.cancel()
      takeInFailed(failure, buffer, clients, lockHolder, autoSave, resuming)

    case RequestTimeout(`id`) =>
      takeInFailed(
        OperationTimeout,
        buffer,
        clients,
        lockHolder,
        autoSave,
        resuming
      )

    case Status.Failure(failure) =>
      timeoutCancellable.cancel()
      takeInFailed(
        GenericFileSystemFailure(failure.getMessage),
        buffer,
        clients,
        lockHolder,
        autoSave,
        resuming
      )

    case _ => stash()
  }

  /** Goes on after the file was read: with the save that found the change, if
    * the file does not have everything yet, or with editing.
    */
  private def tookIn(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable],
    resuming: Option[SaveReason]
  ): Unit =
    resuming match {
      case Some(reason) if buffer.hasUnsavedEdits =>
        saveFile(buffer, clients, lockHolder, autoSave, reason)
      case Some(SaveReason.Close(clientId, replyTo, _)) =>
        closed(buffer, clients, lockHolder, clientId, replyTo, autoSave)
      case _ =>
        edited(
          buffer,
          clients,
          lockHolder,
          withAutoSave(buffer, clients, lockHolder, autoSave)
        )
    }

  /** The timers, with one more if the buffer has edits that none would save. */
  private def withAutoSave(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable]
  ): Map[ClientId, Cancellable] =
    if (buffer.hasUnsavedEdits && !buffer.inMemory && autoSave.isEmpty) {
      lockHolder
        .map(_.clientId)
        .orElse(clients.keys.headOption)
        .fold(autoSave)(upsertAutoSaveTimer(autoSave, _))
    } else autoSave

  private def takeInFailed(
    failure: FileSystemFailure,
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    autoSave: Map[ClientId, Cancellable],
    resuming: Option[SaveReason]
  ): Unit = {
    logger.warn(
      "[{}] was changed outside and cannot be read, so its open contents stay as they are: {}",
      bufferPath,
      failure
    )
    resuming match {
      case Some(SaveReason.Close(clientId, replyTo, _)) =>
        closed(buffer, clients, lockHolder, clientId, replyTo, autoSave)
      case _ =>
        edited(
          buffer,
          clients,
          lockHolder,
          if (failure == FileNotFound) autoSave
          else withAutoSave(buffer, clients, lockHolder, autoSave)
        )
    }
  }

  private def upsertAutoSaveTimer(
    currentAutoSave: Map[ClientId, Cancellable],
    clientId: ClientId
  ): Map[ClientId, Cancellable] = {
    currentAutoSave.get(clientId).foreach(_.cancel())
    val updatedAutoSave = currentAutoSave.removed(clientId)
    timingsConfig.autoSaveDelay
      .map(delay =>
        updatedAutoSave.updated(
          clientId,
          context.system.scheduler
            .scheduleOnce(delay, self, AutoSave(clientId))
        )
      )
      .getOrElse(updatedAutoSave)
  }

  private def editExpressionValue(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    clientId: ClientId,
    change: FileEdit,
    expressionId: Api.ExpressionId,
    expressionValue: String,
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    applyEdits(buffer, lockHolder, Some(clientId), change) match {
      case Left(failure) =>
        sender() ! failure

      case Right(modifiedBuffer) =>
        // before the answer: what a client asks for next must not overtake it
        runtimeConnector ! Api.Request(
          Api.SetExpressionValueNotification(
            buffer.fileWithMetadata.file,
            change.edits,
            expressionId,
            expressionValue
          )
        )
        sender() ! ApplyEditSuccess
        val subscribers = clients.filterNot(_._1 == clientId).values
        subscribers foreach { _.rpcController ! TextDidChange(List(change)) }
        val newAutoSave: Map[ClientId, Cancellable] =
          if (buffer.inMemory) autoSave
          else upsertAutoSaveTimer(autoSave, clientId)
        context.become(
          collaborativeEditing(modifiedBuffer, clients, lockHolder, newAutoSave)
        )
    }
  }

  private def edit(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    clientId: Option[ClientId],
    change: FileEdit,
    execute: Boolean,
    idMap: Option[IdMap],
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    applyEdits(buffer, lockHolder, clientId, change) match {
      case Left(failure) =>
        sender() ! failure

      case Right(modifiedBuffer) =>
        // before the answer: a client that waits for it before it asks for a run
        // that writes counts on the edit being there (#1227)
        clientId.foreach { _ =>
          runtimeConnector ! Api.Request(
            Api.EditFileNotification(
              buffer.fileWithMetadata.file,
              change.edits,
              execute,
              idMap
            )
          )
        }
        sender() ! ApplyEditSuccess
        val subscribers =
          clients.filterNot(kv => clientId.contains(kv._1)).values
        subscribers foreach { _.rpcController ! TextDidChange(List(change)) }
        val newAutoSave: Map[ClientId, Cancellable] =
          clientId.fold(autoSave)(
            upsertAutoSaveTimer(autoSave, _)
          )
        context.become(
          collaborativeEditing(modifiedBuffer, clients, lockHolder, newAutoSave)
        )
    }
  }

  private def applyEdits(
    buffer: Buffer,
    lockHolder: Option[JsonSession],
    clientId: Option[ClientId],
    change: FileEdit
  ): Either[ApplyEditFailure, Buffer] = {
    for {
      _              <- validateAccess(lockHolder, clientId)
      _              <- validateVersions(ContentVersion(change.oldVersion), buffer.version)
      modifiedBuffer <- doEdit(buffer, change.edits)
      _ <- validateVersions(
        ContentVersion(change.newVersion),
        modifiedBuffer.version
      )
    } yield modifiedBuffer
  }

  private def validateVersions(
    clientVersion: ContentVersion,
    serverVersion: ContentVersion
  ): Either[ApplyEditFailure, Unit] = {
    if (clientVersion == serverVersion) {
      Right(())
    } else {
      Left(
        TextEditInvalidVersion(
          clientVersion.toHexString,
          serverVersion.toHexString
        )
      )
    }
  }

  private def validateAccess(
    lockHolder: Option[JsonSession],
    clientId: Option[ClientId]
  ): Either[ApplyEditFailure, Unit] = {
    val hasLock =
      lockHolder.exists(session => clientId.forall(_ == session.clientId))
    if (hasLock) {
      Right(())
    } else {
      Left(WriteDenied)
    }
  }

  private def doEdit(
    buffer: Buffer,
    edits: List[TextEdit]
  ): Either[ApplyEditFailure, Buffer] = {
    EditorOps
      .applyEdits(buffer.contents, edits)
      .left
      .map(toEditFailure)
      .map(rope => buffer.withContents(rope))
  }

  private val toEditFailure: TextEditValidationFailure => ApplyEditFailure = {
    case EndPositionBeforeStartPosition(start, end) =>
      TextEditValidationFailed(
        s"The start position ($start) is after the end position ($end)"
      )
    case NegativeCoordinateInPosition(coord, reason) =>
      TextEditValidationFailed(
        s"Negative coordinate ($coord) in a position object: $reason"
      )
    case InvalidPosition(position, reason) =>
      TextEditValidationFailed(s"Invalid position ($position): $reason")
  }

  private def readFile(
    rpcSession: JsonSession,
    path: Path
  ): Unit = {
    fileManager ! FileManagerProtocol.ReadFileWithAttributes(path)
    val timeoutCancellable = context.system.scheduler
      .scheduleOnce(timingsConfig.requestTimeout, self, IOTimeout)
    context.become(
      waitingForFileContent(
        rpcSession,
        sender(),
        timeoutCancellable,
        inMemoryBuffer = false
      )
    )
  }

  private def openBuffer(
    rpcSession: JsonSession,
    path: Path
  ): Unit = {
    fileManager ! FileManagerProtocol.OpenBuffer(path)
    val timeoutCancellable = context.system.scheduler
      .scheduleOnce(timingsConfig.requestTimeout, self, IOTimeout)
    context.become(
      waitingForFileContent(
        rpcSession,
        sender(),
        timeoutCancellable,
        inMemoryBuffer = true
      )
    )
  }

  private def handleFileContent(
    rpcSession: JsonSession,
    replyTo: ActorRef,
    file: FileManagerProtocol.TextualFileContent,
    existsOnDisk: Boolean,
    inMemoryBuffer: Boolean
  ): Unit = {
    val contents      = LineEnds.toUnix(file.content)
    val initialBuffer = Buffer(file.path, contents, inMemoryBuffer)
    val buffer =
      if (existsOnDisk) initialBuffer.withContentsOnDisk(contents)
      else initialBuffer
    val requestId = UUID.randomUUID()
    runtimeConnector ! Api.Request(
      requestId,
      Api.OpenFileRequest(file.path, contents)
    )
    val timeoutCancellable = context.system.scheduler
      .scheduleOnce(
        timingsConfig.runtimeRequestTimeout,
        self,
        ServerConfirmationTimeout
      )
    context.become(
      waitingOnServerConfirmation(
        requestId,
        buffer,
        rpcSession,
        replyTo,
        timeoutCancellable,
        5
      )
    )
  }

  private def openFile(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    rpcSession: JsonSession,
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    val writeCapability =
      lockHolder match {
        case Some(session) if session.clientId != rpcSession.clientId =>
          None
        case _ =>
          Some(CapabilityRegistration(CanEdit(bufferPath)))
      }
    sender() ! OpenFileResponse(Right(OpenFileResult(buffer, writeCapability)))
    context.become(
      collaborativeEditing(
        buffer,
        clients + (rpcSession.clientId -> rpcSession),
        lockHolder,
        autoSave
      )
    )
  }

  private def removeClient(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    clientId: ClientId,
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    val newLock =
      lockHolder.flatMap {
        case holder if holder.clientId == clientId => None
        case holder                                => Some(holder)
      }

    val newClientMap = clients - clientId
    if (newClientMap.isEmpty) {
      if (buffer.hasUnsavedEdits && !buffer.inMemory) {
        logger.warn("Closing [{}] without saving its last edits.", bufferPath)
      }
      runtimeConnector ! Api.Request(
        Api.CloseFileNotification(buffer.fileWithMetadata.file)
      )
      stop(autoSave)
    } else {
      context.become(
        collaborativeEditing(
          buffer,
          newClientMap,
          newLock,
          // The edits of the client that left stay to be saved. (Not into a file
          // that was deleted: a save finds that, and is not tried again.)
          withAutoSave(
            buffer,
            newClientMap,
            newLock,
            autoSave.removed(clientId)
          )
        )
      )
    }
  }

  private def releaseWriteLock(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    clientId: ClientId,
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    lockHolder match {
      case None =>
        sender() ! CapabilityReleaseBadRequest
        context.become(
          collaborativeEditing(buffer, clients, lockHolder, autoSave)
        )

      case Some(holder) if holder.clientId != clientId =>
        sender() ! CapabilityReleaseBadRequest
        context.become(
          collaborativeEditing(buffer, clients, lockHolder, autoSave)
        )

      case Some(_) =>
        sender() ! CapabilityReleased
        context.become(collaborativeEditing(buffer, clients, None, autoSave))
    }
  }

  private def acquireWriteLock(
    buffer: Buffer,
    clients: Map[ClientId, JsonSession],
    lockHolder: Option[JsonSession],
    clientId: JsonSession,
    path: Path,
    autoSave: Map[ClientId, Cancellable]
  ): Unit = {
    lockHolder match {
      case None =>
        sender() ! CapabilityAcquired
        context.become(
          collaborativeEditing(buffer, clients, Some(clientId), autoSave)
        )

      case Some(holder) if holder == clientId =>
        sender() ! CapabilityAcquisitionBadRequest
        context.become(
          collaborativeEditing(buffer, clients, lockHolder, autoSave)
        )

      case Some(holder) =>
        sender() ! CapabilityAcquired
        holder.rpcController ! CapabilityForceReleased(
          CapabilityRegistration(CanEdit(path))
        )
        context.become(
          collaborativeEditing(buffer, clients, Some(clientId), autoSave)
        )
    }
  }

  def stop(autoSave: Map[ClientId, Cancellable]): Unit = {
    autoSave.values.foreach(_.cancel())
    takeInTimer.foreach(_.cancel())
    context.system.eventStream.publish(BufferClosed(bufferPath))
    // Before anyone hears that the file is closed: a client that opens it again
    // at once must not be sent to this actor. The requests that come here before
    // the registry knows go back to it, and it opens the file anew for them. It
    // ends this actor, because only then no more of them are on their way.
    context.parent ! BufferStopped
    unstashAll()
    context.become(stopped)
  }

  private def stopped: Receive = {
    case request @ (_: OpenFile | _: OpenBuffer | _: CloseFile | _: ApplyEdit |
        _: ApplyExpressionValue | _: SaveFile | _: ReadCollaborativeBuffer |
        _: AcquireCapability | _: ReleaseCapability) =>
      context.parent.forward(request)
    case _ =>
  }

}

object CollaborativeBuffer {

  /** A buffer tells the registry that it is done. It sends back every request
    * that it still gets, until the registry stops it.
    */
  case object BufferStopped

  case object IOTimeout

  /** Reading or writing the file took too long.
    *
    * @param id tells the request from others
    */
  private case class RequestTimeout(id: UUID)

  case object ServerConfirmationTimeout

  /** Asks the buffer to save an edit of the client, some time after it. */
  private[text] case class AutoSave(clientId: ClientId)

  /** Asks the buffer to look at its file, which may have changed. */
  private case object TakeInFile

  /** How long after a change was noticed the file is read. */
  private val SettleDelay: FiniteDuration = 200.millis

  /** After this time, a write that does not end is not waited for any more. */
  private val MaxWriteTime: FiniteDuration = 1.minute

  /** How many times an empty file is read again: most likely another program has
    * only begun to write it.
    */
  private val MaxReadsOfEmptyFile = 5

  /** Why the buffer is written.
    *
    * @see [[SaveReason.AutoSave]] some time after an edit of a client
    * @see [[SaveReason.Request]] a client asked for it
    * @see [[SaveReason.Close]] a client closed the file, or its session ended
    */
  sealed private trait SaveReason {
    def clientId: ClientId

    /** How many times the save may still find that the file was changed. */
    def attemptsLeft: Int

    /** The save to go on with after such a change was merged. */
    def afterMerge: Option[SaveReason]
  }

  private object SaveReason {
    private val Attempts = 4

    case class AutoSave(clientId: ClientId, attemptsLeft: Int = Attempts)
        extends SaveReason {
      def afterMerge: Option[SaveReason] =
        Some(copy(attemptsLeft = attemptsLeft - 1))
    }

    /** @param replyTo the client's request, which fails if the file was changed */
    case class Request(clientId: ClientId, replyTo: ActorRef)
        extends SaveReason {
      def attemptsLeft: Int              = Attempts
      def afterMerge: Option[SaveReason] = None
    }

    /** @param replyTo who waits for the close, if anyone */
    case class Close(
      clientId: ClientId,
      replyTo: Option[ActorRef],
      attemptsLeft: Int = Attempts
    ) extends SaveReason {
      def afterMerge: Option[SaveReason] =
        Some(copy(attemptsLeft = attemptsLeft - 1))
    }
  }

  /** Creates a configuration object used to create a [[CollaborativeBuffer]]
    *
    * @param bufferPath a path to a file
    * @param fileManager a file manager actor
    * @param runtimeConnector a gateway to the runtime
    * @param timingsConfig a config with timing/delay values
    * @param versionCalculator a content based version calculator
    * @return a configuration object
    */
  def props(
    bufferPath: Path,
    fileManager: ActorRef,
    runtimeConnector: ActorRef,
    timingsConfig: TimingsConfig
  )(implicit versionCalculator: ContentBasedVersioning): Props =
    Props(
      new CollaborativeBuffer(
        bufferPath,
        fileManager,
        runtimeConnector,
        timingsConfig
      )
    )

}
