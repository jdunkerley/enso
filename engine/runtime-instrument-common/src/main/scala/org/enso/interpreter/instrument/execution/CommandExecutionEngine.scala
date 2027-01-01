package org.enso.interpreter.instrument.execution

import org.enso.interpreter.instrument.InterpreterContext
import org.enso.interpreter.instrument.command.{
  AsynchronousCommand,
  Command,
  EditFileCmd,
  SynchronousCommand
}
import org.enso.text.Sha3_224VersionCalculator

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
   * Other commands need not wait for that. Their runs have no effects, and an
   * edit that comes after them aborts those runs and asks for one of the new
   * code in every context, with the frames, the selections and the
   * visualizations of then. At worst there is one run more. A pop is handled as
   * an edit is.
   */

  /* Note [An Attach Follows The Edits Before It]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The IDE attaches a visualization to what it has just added. The attach could
   * start before that edit, found no edit pending, and asked for a run. If the
   * run that was going ended before the edit aborted what waited for it, the
   * program ran once more, in its old code: the visualization got the old
   * value first, or a failure (#1049).
   *
   * So an attach or a modification waits until the last edit that has arrived is
   * pending, as a run with effects does. It waits for edits only
   * (`countsOnEdits`): an edit does not wait for a compilation, but opening a
   * file can, and the client expects its answer within seconds.
   * Only an edit that was sent right behind an open waits with it.
   */

  /** The last synchronous command that has arrived. */
  @volatile private var lastSynchronous: CompletableFuture[Completion] =
    CompletableFuture.completedFuture(Completion.Done)

  /** The last edit that has arrived. */
  @volatile private var lastEdit: CompletableFuture[Completion] =
    lastSynchronous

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
              orderedCommand.execute(runtimeContext, sequentialExecutionContext)
            },
            sequentialExecutionContext
          )
        }
        lastSynchronous                           = javaFuture
        if (c.isInstanceOf[EditFileCmd]) lastEdit = javaFuture
        javaFuture.asScala
      case c: AsynchronousCommand =>
        val earlier =
          if (c.followsEdits) Some(lastSynchronous)
          else if (c.countsOnEdits) Some(lastEdit)
          else None
        earlier.filterNot(_.isDone) match {
          case Some(unfinished) =>
            import scala.jdk.FutureConverters._
            // however that one ends
            unfinished.asScala.transformWith(_ =>
              c.execute(runtimeContext, commandExecutionContext)
            )
          case None =>
            c.execute(runtimeContext, commandExecutionContext)
        }
    }
  }

  /** @inheritdoc */
  override def stop(): Unit = {
    jobExecutionEngine.stop()
    sequentialExecutionService.shutdownNow()
    commandExecutor.shutdownNow()
  }

}
