package org.enso.interpreter.instrument.execution

import org.enso.interpreter.instrument.InterpreterContext
import org.enso.interpreter.instrument.command.{
  AsynchronousCommand,
  Command,
  SynchronousCommand
}
import org.enso.text.Sha3_224VersionCalculator
import org.slf4j.{Logger, LoggerFactory}

import java.util.concurrent.{
  BlockingQueue,
  CompletableFuture,
  LinkedBlockingQueue
}
import scala.concurrent.{ExecutionContext, ExecutionContextExecutor, Future}

/** This component schedules the execution of commands. It keep a queue of
  * pending commands and activates command execution in FIFO order.
  *
  * @param interpreterContext suppliers of services that provide interpreter
  * specific functionality
  */
class CommandExecutionEngine(interpreterContext: InterpreterContext)
    extends CommandProcessor {

  private val isSequential =
    interpreterContext.executionService.getContext
      .isInterpreterSequentialCommandExection()

  private lazy val logger: Logger =
    LoggerFactory.getLogger(classOf[CommandExecutionEngine])

  private val locking = new ReentrantLocking()

  private val executionState = new ExecutionState()

  private val jobExecutionEngine =
    new JobExecutionEngine(interpreterContext, executionState, locking)

  private val commandExecutor =
    if (isSequential) {
      jobExecutionEngine.jobExecutor
    } else {
      interpreterContext.executionService.getContext.getThreadManager
        .newCachedThreadPool("command-pool", 2, 10, 50)
    }

  private val sequentialExecutionService =
    interpreterContext.executionService.getContext.getThreadManager
      .newFixedThreadPool(
        1,
        "sequential-command-pool"
      )
  private val sequentialExecutionContext =
    ExecutionContext.fromExecutor(sequentialExecutionService)

  private val blockingQueue: BlockingQueue[SynchronousCommand] =
    new LinkedBlockingQueue[SynchronousCommand]()

  implicit private val commandExecutionContext: ExecutionContextExecutor =
    ExecutionContext.fromExecutor(commandExecutor)

  val progressTimingCollector =
    jobExecutionEngine.progressTimingCollector

  private val runtimeContext =
    RuntimeContext(
      executionService        = interpreterContext.executionService,
      contextManager          = interpreterContext.contextManager,
      endpoint                = interpreterContext.endpoint,
      truffleContext          = interpreterContext.truffleContext,
      jobProcessor            = jobExecutionEngine,
      jobControlPlane         = jobExecutionEngine,
      locking                 = locking,
      state                   = executionState,
      versionCalculator       = Sha3_224VersionCalculator,
      progressTimingCollector = progressTimingCollector
    )

  /* Note [A Run With Effects Follows The Edits Before It]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Edits are handled one by one, on a thread of their own, and most other
   * commands on a pool. So a command can start before an edit that arrived
   * before it. For a run with effects that matters: "Write All" right after an
   * edit wrote the result of the old code, and the run of the edit then only
   * showed the new one (#1227).
   *
   * Such a command (`followsEdits`) waits for the last edit that has arrived,
   * that is, until the edit is in the pending edits and its compilation is asked
   * for. It does not wait for that compilation, nor for a run: the command asks
   * for a compilation too, which applies every pending edit. It is the command
   * that waits, and no thread does, so the next edit is handled as ever. Without
   * an edit under way it starts at once.
   *
   * Other commands need not wait. Their runs have no effects, and an edit that
   * comes after them aborts those runs and asks for one of the new code in every
   * context, with the frames, the selections and the visualizations of then. At
   * worst there is one run more. A pop is handled as an edit is.
   */

  /** The last synchronous command that has arrived. */
  @volatile private var lastSynchronous: CompletableFuture[Completion] =
    CompletableFuture.completedFuture(Completion.Done)

  /** @inheritdoc */
  def invoke(cmd: Command): Future[Completion] = {
    cmd match {
      case c: SynchronousCommand =>
        import scala.jdk.FutureConverters._
        blockingQueue.add(c)
        val javaFuture: CompletableFuture[Completion] = {
          CompletableFuture.supplyAsync(
            () => {
              val orderedCommand = blockingQueue.take()
              // a test holds this thread here
              logger.trace("Handling {}", orderedCommand)
              orderedCommand.execute(runtimeContext, sequentialExecutionContext)
            },
            sequentialExecutionContext
          )
        }
        lastSynchronous = javaFuture
        javaFuture.asScala
      case c: AsynchronousCommand
          if c.followsEdits && !lastSynchronous.isDone =>
        import scala.jdk.FutureConverters._
        // however that one ends
        lastSynchronous.asScala.transformWith(_ =>
          c.execute(runtimeContext, commandExecutionContext)
        )
      case c: AsynchronousCommand =>
        c.execute(runtimeContext, commandExecutionContext)
    }
  }

  /** @inheritdoc */
  override def stop(): Unit = {
    jobExecutionEngine.stop()
    sequentialExecutionService.shutdownNow()
    commandExecutor.shutdownNow()
  }

}
