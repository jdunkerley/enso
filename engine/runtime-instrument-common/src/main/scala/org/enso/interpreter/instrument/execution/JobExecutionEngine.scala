package org.enso.interpreter.instrument.execution

import org.enso.common.Asserts.assertInJvm
import org.enso.interpreter.instrument.InterpreterContext
import org.enso.interpreter.instrument.job.{
  BackgroundJob,
  ExecuteJob,
  Job,
  SkipSchedulingUniqueJob,
  UniqueJob
}
import org.enso.interpreter.instrument.telemetry.ProgressTimingCollector
import org.enso.text.Sha3_224VersionCalculator
import org.enso.runtime.utils.ThreadUtils
import org.slf4j.Logger
import org.slf4j.LoggerFactory

import java.util
import java.util.{Collections, UUID}
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.{
  CancellationException,
  ExecutorService,
  ScheduledExecutorService,
  TimeUnit
}
import scala.concurrent.{Future, Promise, TimeoutException}
import scala.util.control.NonFatal

/** This component schedules the execution of jobs. It keeps a queue of
  * pending jobs and activates job execution in FIFO order.
  *
  * @param interpreterContext suppliers of services that provide interpreter
  * specific functionality
  * @param executionState a state of the runtime
  * @param locking locking capability for runtime
  */
final class JobExecutionEngine(
  interpreterContext: InterpreterContext,
  executionState: ExecutionState,
  locking: Locking
) extends JobProcessor
    with JobControlPlane {

  private val runningJobsRef =
    new AtomicReference[Vector[RunningJob]](Vector.empty)

  private val backgroundJobsRef =
    new AtomicReference[Vector[RunningJob]](Vector.empty)

  private val context = interpreterContext.executionService.getContext

  private val pendingCancellationsExecutor =
    context.getThreadManager.newFixedThreadPool(1, "pending-cancellations")

  private val jobParallelism = context.getJobParallelism

  private var isBackgroundJobsStarted = false

  private val delayedBackgroundJobsQueue =
    new util.ArrayList[BackgroundJob[_]](4096)

  val jobExecutor: ScheduledExecutorService =
    context.getThreadManager.newFixedThreadPool(jobParallelism, "job-pool")

  val progressTimingCollector: ProgressTimingCollector =
    new ProgressTimingCollector(jobExecutor)

  /** How long an aborted job may go on, in milliseconds, before it is
    * cancelled. The property is for tests, which cannot wait that long.
    */
  private val forceInterruptTimeout: Long =
    java.lang.Long.getLong("enso.jobs.forceInterruptTimeout", 50 * 1000L)

  private val MaxJobLimit =
    Integer.MAX_VALUE // Temporary solution to avoid jobs being dropped

  val highPriorityJobExecutor: ExecutorService =
    context.getThreadManager.newCachedThreadPool(
      "prioritized-job-pool",
      2,
      4,
      MaxJobLimit
    )

  private val backgroundJobExecutor: ExecutorService =
    context.getThreadManager.newCachedThreadPool(
      "background-job-pool",
      1,
      4,
      MaxJobLimit
    )

  private val runtimeContext =
    RuntimeContext(
      executionService        = interpreterContext.executionService,
      contextManager          = interpreterContext.contextManager,
      endpoint                = interpreterContext.endpoint,
      truffleContext          = interpreterContext.truffleContext,
      jobProcessor            = this,
      jobControlPlane         = this,
      locking                 = locking,
      state                   = executionState,
      versionCalculator       = Sha3_224VersionCalculator,
      progressTimingCollector = progressTimingCollector
    )

  private lazy val logger: Logger =
    LoggerFactory.getLogger(classOf[JobExecutionEngine])

  /** A job to be cancelled if it does not end in time.
    *
    * @param requestedAt when it was aborted (`System.nanoTime`, which the
    *                    setting of the clock does not move)
    * @param job the job
    * @param abort the number of the abort (Note [An Aborted Job Can Be Needed
    *              Again])
    */
  private case class PendingCancellation(
    requestedAt: Long,
    job: RunningJob,
    abort: Long
  )

  // Independent Runnable that has a list of jobs that should finish within a pre-determined window
  // and, if not, are interrupted.
  private class ForceJobCancellations(val pending: Seq[PendingCancellation])
      extends Runnable {
    // a logger of its own, so that a test can hold this thread at a message
    // and not the scheduler with it
    private val logger = LoggerFactory.getLogger(
      classOf[JobExecutionEngine].getName + ".ForceJobCancellations"
    )

    override def run(): Unit =
      pending.sortBy(_.requestedAt).foreach { cancellation =>
        val runningJob = cancellation.job
        try {
          val timeSinceRequestedToCancel = TimeUnit.NANOSECONDS
            .toMillis(System.nanoTime() - cancellation.requestedAt)
          assertInJvm(timeSinceRequestedToCancel >= 0)
          val timeToCancel =
            forceInterruptTimeout - timeSinceRequestedToCancel
          logger.trace(
            "About to wait {}ms  to cancel job {}",
            timeToCancel,
            runningJob.id
          )
          runningJob.future.get(timeToCancel, TimeUnit.MILLISECONDS)
          logger.trace(
            "Job {} finished within the allocated soft-cancel time",
            runningJob.id
          )
        } catch {
          case _: TimeoutException =>
            cancelIfStillDue(cancellation)
          case _: CancellationException =>
            logger.debug(
              "Job `{}` was cancelled by an external task",
              runningJob.id
            )
          case e: Throwable =>
            logger.warn(
              "Encountered exception while waiting on status of pending jobs",
              e
            )
        } finally settleCancellation(cancellation)
      }

    private def cancelIfStillDue(cancellation: PendingCancellation): Unit = {
      val runningJob = cancellation.job
      // a test holds this thread here
      logger.trace("Timeout is reached for job {}.", runningJob.id)
      // the dump shows what the job does, so it is made before the job is
      // cancelled; it is slow, so not in the monitor
      val message =
        if (!isCancellationDue(cancellation)) ""
        else {
          val what =
            "waiting for the job " + runningJob.id + " running in thread " +
            runningJob.job.threadNameExecutingJob() + " to cancel"
          runningJob.job match {
            case _: ExecuteJob => "Timeout is reached while " + what + "."
            case _ =>
              ThreadUtils.dumpAllStacktraces(
                "Thread dump when timeout is reached while " + what + ":"
              )
          }
        }
      if (cancelIfDue(cancellation)) logger.warn(message)
      else {
        logger.debug(
          "Not cancelling job {}: it was asked for again.",
          runningJob.id
        )
      }
    }

    /** Cancels a job unless it was asked for again since the abort; the check
      * and the cancellation are one step.
      *
      * @return whether it was cancelled
      */
    private def cancelIfDue(cancellation: PendingCancellation): Boolean =
      JobExecutionEngine.this.synchronized {
        val due = isCancellationDue(cancellation)
        if (due) {
          val job = cancellation.job
          // a test holds this thread here, between the two
          logger.trace("Cancelling job {}.", job.id)
          job.future.cancel(job.job.mayInterruptIfRunning)
        }
        due
      }
  }

  /** Cancels a job now, or says how it is to be cancelled later. In the
    * monitor, so that no request can count on the job in between.
    */
  private def maybeForceCancelRunningJob(
    runningJob: RunningJob,
    softAbortFirst: Boolean
  ): Option[PendingCancellation] = synchronized {
    val delayJobCancellation =
      runningJob.job.mayInterruptIfRunning && softAbortFirst || !runningJob.job
        .hasStarted()
    if (delayJobCancellation) {
      // Note [An Aborted Job Can Be Needed Again]
      val abort = dueCancellations.computeIfAbsent(
        runningJob.id,
        _ => {
          lastAbort += 1
          lastAbort
        }
      )
      Some(PendingCancellation(System.nanoTime(), runningJob, abort))
    } else {
      runningJob.future.cancel(runningJob.job.mayInterruptIfRunning)
      None
    }
  }

  private def isCancellationDue(cancellation: PendingCancellation): Boolean =
    synchronized {
      dueCancellations.getOrDefault(
        cancellation.job.id,
        0L
      ) == cancellation.abort
    }

  /** Forgets a cancellation that has been dealt with. */
  private def settleCancellation(cancellation: PendingCancellation): Unit =
    synchronized {
      if (isCancellationDue(cancellation)) {
        dueCancellations.remove(cancellation.job.id)
      }
    }

  /** @inheritdoc */
  override def runBackground[A](job: BackgroundJob[A]): Unit =
    synchronized {
      if (isBackgroundJobsStarted) {
        if (handleDuplicateJobs(job, backgroundJobsRef)) {
          logger.trace("Skipping duplicate background job [{}].", job)
          return
        }
        runInternal(job, backgroundJobExecutor, backgroundJobsRef, "background")
      } else {
        job match {
          case _: SkipSchedulingUniqueJob =>
            if (hasDuplicateInDelayedQueue(job.asInstanceOf[UniqueJob[_]])) {
              logger.trace(
                "Skipping duplicate delayed background job [{}].",
                job
              )
              return
            }
          case job: UniqueJob[_] =>
            delayedBackgroundJobsQueue.removeIf {
              case that: UniqueJob[_] => that.equalsTo(job)
              case _                  => false
            }
          case _ =>
        }
        delayedBackgroundJobsQueue.add(job)
      }
    }

  /** @inheritdoc */
  override def isExecutionQueued(contextId: UUID): Boolean =
    synchronized {
      def isQueued(job: Job[_]): Boolean =
        job match {
          case job: ExecuteJob =>
            job.contextId == contextId && job.coversJobsRequestedNow() &&
            !job.isStopped(runtimeContext) &&
            runtimeContext.contextManager.isShown(contextId, job.stack)
          case _ => false
        }
      runAfter.values().stream().anyMatch(job => isQueued(job)) ||
      runningJobsRef
        .get()
        .exists(running => !running.future.isCancelled && isQueued(running.job))
    }

  /** @inheritdoc */
  override def run[A](job: Job[A]): Future[A] =
    synchronized {
      job match {
        case _: SkipSchedulingUniqueJob =>
          val duplicates = runningDuplicates(
            job.asInstanceOf[UniqueJob[_]],
            runningJobsRef
          )
          // RuntimeVisualizationsTest waits for these three messages, and for
          // `Submitting job:` in `runInternal`; keep it in step when
          // rewording them.
          val covering = duplicates.filter(coversJobsRequestedNow)
          if (covering.nonEmpty) {
            // Note [An Aborted Job Can Be Needed Again]
            covering.foreach(running => dueCancellations.remove(running.id))
            logger.trace("Skipping duplicate job [{}].", job)
            return Future.successful(null.asInstanceOf[A])
          }
          duplicates.headOption match {
            case Some(running) =>
              if (runAfter.putIfAbsent(running.id, job) == null) {
                logger.debug(
                  "Running duplicate job [{}] after job {} ends.",
                  job,
                  running.id
                )
              } else {
                logger.trace(
                  "Skipping duplicate job [{}]: one already runs after job {}.",
                  job,
                  running.id
                )
              }
              return Future.successful(null.asInstanceOf[A])
            case None =>
          }
        case _ =>
          cancelDuplicateJobs(job, runningJobsRef)
      }
      val executor =
        if (job.highPriority) highPriorityJobExecutor else jobExecutor
      runInternal(job, executor, runningJobsRef, "regular")
    }

  /* Note [A Duplicate Must Not Drop A Needed Job]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * A `SkipSchedulingUniqueJob` is not scheduled while an equal job is in the
   * queue, because that job will do the same work. That only holds while the
   * equal job has not yet passed the point where it would see what the new
   * request is about. An `ExecuteJob` evaluates the visualizations deferred to
   * it in passes during and at the end of its program; a visualization
   * deferred after the last pass, while the job is still sending
   * `ExecutionComplete` and releasing its locks, was dropped with the
   * `ExecuteJob` its attach asked for, and waited for whatever execution came
   * next (#510: the welcome table at project open, 150 ms to 2.7 s, or never).
   *
   * So on the regular queue a duplicate is dropped only when an equal job
   * still `coversJobsRequestedNow` (for `ExecuteJob`: it has not started its
   * program, so it may be waiting for its locks, which is the case the skip
   * was made for). Otherwise the new job runs once the equal job ends, from
   * `runInternal`, and at most one such job waits per running job. It is
   * never run beside the equal job, and it takes its locks as any job does.
   *
   * A waiting job is dropped by every abort that covers it (push, pop,
   * destroy, recompute, edit, stop), whether or not the running job itself can
   * be cancelled: whoever aborts schedules the execution the context now
   * needs, and that execution's passes cover what the waiting job was for. A
   * Live run is not dropped while it waits, as it is not cancelled in the queue
   * either: no other execution has the effects it was asked for (#1087).
   *
   * It is not dropped because the job it waits for was cancelled. The abort
   * that cancels that job drops, in the same step, the jobs that wait then, so
   * one that waits when the job ends was asked for since. That happens when an
   * aborted job is cancelled late (Note [An Aborted Job Can Be Needed Again]):
   * an attach can have come to wait for it meanwhile, and nothing else need
   * answer that attach. (A refused push was such a case: it aborted the job and
   * asked for nothing in its place. It aborts nothing now.)
   *
   * A waiting job carries the stack it was asked for, so, unless it is a Live
   * run, it does not run once its context shows other frames, or is gone
   * (`isStillShown`). A job in the queue finds that out itself (Note [A Run Of A Function That Was Left] in
   * ExecuteJob).
   */

  /* Note [An Aborted Job Can Be Needed Again]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * An abort does not cancel a job that has not started
   * (`maybeForceCancelRunningJob`): the job stays in the queue, runs when its
   * turn comes, and is cancelled only if it has not ended
   * `forceInterruptTimeout` after the abort. Meanwhile it covers an equal
   * job requested after the abort (Note [A Duplicate Must Not Drop A Needed
   * Job]), which is dropped. The late cancellation then took away the only
   * job there was: entering a function and leaving it while a long Live run
   * held the queue left the context without a run, and its visualizations and
   * call samples without an answer until the next edit (#987). So a job that
   * covered a request since its last abort is not cancelled by that abort
   * any more.
   *
   * `dueCancellations` says for which abort each job is still to be cancelled.
   * Covering a request removes the job's entry. A later abort makes a new one,
   * with a new number, so the job has its whole time again: the wait that the
   * earlier abort started finds another number and does nothing. An abort of a
   * job that is due already changes nothing: nobody wanted the job in between.
   * Requests, aborts and the late cancellation all look at the entry and act
   * on it in the monitor.
   */

  /** The number of the abort each job is to be cancelled for if it does not
    * end in time. Guarded by `this`.
    */
  private val dueCancellations = new util.HashMap[UUID, Long]()

  /** The number of the last such abort. Guarded by `this`. */
  private var lastAbort = 0L

  /** Jobs to run once the running job of the given id has ended. Guarded by
    * `this`.
    */
  private val runAfter = new util.HashMap[UUID, Job[_]]()

  /** Whether the frames a job runs are still those its context shows. A Live
    * run is needed in any case.
    */
  private def isStillShown(job: Job[_]): Boolean =
    job match {
      case job: ExecuteJob if job.isCancellable =>
        runtimeContext.contextManager.isShown(job.contextId, job.stack)
      case _ => true
    }

  /** Drops the jobs waiting in [[runAfter]] that `drop` selects. */
  private def dropFollowers(reason: String, drop: Job[_] => Boolean): Unit =
    synchronized {
      val entries = runAfter.entrySet().iterator()
      while (entries.hasNext) {
        val entry = entries.next()
        if (drop(entry.getValue)) {
          logger.debug(
            "Dropping job [{}], which waited for job {}, because {}.",
            entry.getValue,
            entry.getKey,
            reason
          )
          entries.remove()
        }
      }
    }

  /** Whether the running (or queued) job will still do all the work of an
    * equal job requested now, so that the new one can be dropped.
    */
  private def coversJobsRequestedNow(runningJob: RunningJob): Boolean =
    runningJob.job match {
      case job: ExecuteJob => job.coversJobsRequestedNow()
      case job             => !job.hasStarted()
    }

  private def runningDuplicates(
    job: UniqueJob[_],
    runningJobsRef: AtomicReference[Vector[RunningJob]]
  ): Vector[RunningJob] =
    runningJobsRef
      .updateAndGet(_.filterNot(_.future.isCancelled))
      .filter { runningJob =>
        runningJob.job match {
          case jobRef: UniqueJob[_] => jobRef.equalsTo(job)
          case _                    => false
        }
      }

  /** Returns `true` if the job should be skipped (not scheduled).
    * For [[SkipSchedulingUniqueJob]], checks if a duplicate exists.
    * For regular [[UniqueJob]], cancels existing duplicates.
    */
  private def handleDuplicateJobs[A](
    job: Job[A],
    runningJobsRef: AtomicReference[Vector[RunningJob]]
  ): Boolean = {
    job match {
      case _: SkipSchedulingUniqueJob =>
        hasDuplicateJob(job.asInstanceOf[UniqueJob[_]], runningJobsRef)
      case _ =>
        cancelDuplicateJobs(job, runningJobsRef)
        false
    }
  }

  private def cancelDuplicateJobs[A](
    job: Job[A],
    runningJobsRef: AtomicReference[Vector[RunningJob]]
  ): Unit = {
    job match {
      case job: UniqueJob[_] =>
        val allJobs =
          runningJobsRef.updateAndGet(_.filterNot(_.future.isCancelled))
        allJobs.foreach { runningJob =>
          runningJob.job match {
            case jobRef: UniqueJob[_] if jobRef.equalsTo(job) =>
              logger.trace("Cancelling duplicate job [{}].", jobRef)
              updatePendingCancellations(
                maybeForceCancelRunningJob(
                  runningJob,
                  softAbortFirst = true
                ).toSeq
              )
            case _ =>
          }
        }
      case _ =>
    }
  }

  private def hasDuplicateJob(
    job: UniqueJob[_],
    runningJobsRef: AtomicReference[Vector[RunningJob]]
  ): Boolean = {
    val allJobs =
      runningJobsRef.updateAndGet(_.filterNot(_.future.isCancelled))
    allJobs.exists { runningJob =>
      runningJob.job match {
        case jobRef: UniqueJob[_] => jobRef.equalsTo(job)
        case _                    => false
      }
    }
  }

  private def hasDuplicateInDelayedQueue(job: UniqueJob[_]): Boolean = {
    val iter = delayedBackgroundJobsQueue.iterator()
    while (iter.hasNext) {
      iter.next() match {
        case that: UniqueJob[_] if that.equalsTo(job) => return true
        case _                                        =>
      }
    }
    false
  }

  private def updatePendingCancellations(
    jobsToCancel: Seq[PendingCancellation]
  ): Unit = {
    if (jobsToCancel.nonEmpty) {
      logger.trace(
        "Submitting {} job(s) for future cancellation",
        jobsToCancel.map(c => (c.job.job.getClass, c.job.id))
      )
    }
    if (jobsToCancel.nonEmpty)
      pendingCancellationsExecutor.submit(
        new ForceJobCancellations(jobsToCancel)
      )
  }

  private def runInternal[A](
    job: Job[A],
    executorService: ExecutorService,
    runningJobsRef: AtomicReference[Vector[RunningJob]],
    queueName: String
  ): Future[A] = {
    val jobId   = UUID.randomUUID()
    val promise = Promise[A]()
    // RuntimeVisualizationsTest waits for this message.
    logger.trace(
      s"Submitting job: {} with {} id...",
      job,
      jobId
    )
    job.setJobId(jobId)
    val future = executorService.submit(() => {
      logger.debug("Executing job: {}...", job)
      val before = System.currentTimeMillis()
      try {
        val result = job.run(runtimeContext)
        val took   = System.currentTimeMillis() - before
        logger.trace(
          "Job {} finished in {} ms.",
          job,
          took
        )
        promise.success(result)
      } catch {
        case NonFatal(ex) =>
          logger.error(s"Error executing $job", ex)
          promise.failure(ex)
        case _: InterruptedException =>
          logger.warn("{} got interrupted", job)
        case err: Throwable =>
          logger.error(s"Error executing $job", err)
          throw err
      } finally {
        // in one step with starting what waited, so that `isExecutionQueued`
        // never misses it
        JobExecutionEngine.this.synchronized {
          dueCancellations.remove(jobId)
          val remaining =
            runningJobsRef.updateAndGet(_.filterNot(_.id == jobId))
          logger.trace(
            "Number of remaining pending {} jobs: {}",
            queueName,
            remaining.size
          )
          val next = Option(runAfter.remove(jobId)).filter { follower =>
            val shown = isStillShown(follower)
            if (!shown) {
              logger.debug(
                "Dropping job [{}], which waited for job {}: its frames are not shown any more.",
                follower,
                jobId
              )
            }
            shown
          }
          next.foreach { nextJob =>
            logger.debug(
              "Running job [{}] now that job {} ended.",
              nextJob,
              jobId
            )
            try {
              run(nextJob)
            } catch {
              case NonFatal(ex) =>
                logger.warn(s"Could not run $nextJob after job $jobId", ex)
            }
          }
        }
      }
    })

    val runningJob = RunningJob(jobId, job, future)

    val queue = runningJobsRef.updateAndGet(_ :+ runningJob)
    logger.trace("Number of pending jobs: {}", queue.size)

    promise.future
  }

  /** @inheritdoc */
  override def abortAllJobs(reason: String): Unit =
    abortAllExcept(reason)

  /** @inheritdoc */
  override def abortAllExcept(
    reason: String,
    ignoredJobs: Class[_ <: Job[_]]*
  ): Unit = synchronized {
    dropFollowers(
      reason,
      job => job.isCancellable && !ignoredJobs.contains(job.getClass)
    )
    val allJobs = runningJobsRef.updateAndGet(_.filterNot(_.future.isCancelled))
    val cancellableJobs = allJobs
      .filter { runningJob =>
        runningJob.job.isCancellable &&
        !ignoredJobs.contains(runningJob.job.getClass)
      }
    logger.debug(
      "Aborting {} jobs because {}: {}",
      cancellableJobs.length,
      reason,
      cancellableJobs.map(_.id)
    )

    val pending = cancellableJobs.flatMap(
      maybeForceCancelRunningJob(_, softAbortFirst = true)
    )
    updatePendingCancellations(pending)
  }

  /** @inheritdoc */
  override def abortJobs(
    contextId: UUID,
    reason: String,
    softAbortFirst: Boolean,
    toAbort: Class[_ <: Job[_]]*
  ): Unit = synchronized {
    dropFollowers(
      reason,
      job =>
        job.isCancellable && job.contextIds.contains(contextId) &&
        (toAbort.isEmpty || toAbort.contains(job.getClass))
    )
    val allJobs     = runningJobsRef.get()
    val contextJobs = allJobs.filter(_.job.contextIds.contains(contextId))
    val pending = contextJobs
      .flatMap { runningJob =>
        if (
          runningJob.job.isCancellable && (toAbort.isEmpty || toAbort
            .contains(runningJob.job.getClass))
        ) {
          logger.debug(
            "Aborting job {} because {}",
            runningJob.id,
            reason
          )
          Some(runningJob)
        } else None
      }
      .flatMap(maybeForceCancelRunningJob(_, softAbortFirst))
    updatePendingCancellations(pending)
  }

  /** @inheritdoc */
  override def abortJobs(
    contextId: UUID,
    reason: String,
    accept: java.util.function.Function[Job[_], java.lang.Boolean]
  ): Unit = synchronized {
    dropFollowers(
      reason,
      job =>
        job.isCancellable && job.contextIds.contains(contextId) &&
        accept.apply(job)
    )
    val allJobs     = runningJobsRef.get()
    val contextJobs = allJobs.filter(_.job.contextIds.contains(contextId))
    val pending = contextJobs
      .flatMap { runningJob =>
        if (runningJob.job.isCancellable && accept.apply(runningJob.job)) {
          logger.debug(
            "Aborting job {} because {}",
            runningJob.id,
            reason
          )
          Some(runningJob)
        } else None
      }
      .flatMap(maybeForceCancelRunningJob(_, softAbortFirst = true))
    updatePendingCancellations(pending)
  }

  override def abortBackgroundJobs(
    reason: String,
    toAbort: Class[_ <: Job[_]]*
  ): Unit = {
    val allJobs =
      backgroundJobsRef.updateAndGet(_.filterNot(_.future.isCancelled))
    val cancellableJobs = allJobs
      .filter { runningJob =>
        runningJob.job.isCancellable &&
        toAbort.contains(runningJob.job.getClass)
      }
    logger.debug(
      "Aborting {} background jobs because {}: {}",
      cancellableJobs.length,
      reason,
      cancellableJobs.map(_.id)
    )
    val pending = cancellableJobs.flatMap(
      maybeForceCancelRunningJob(_, softAbortFirst = true)
    )
    updatePendingCancellations(pending)
  }

  /** @inheritdoc */
  override def startBackgroundJobs(): Boolean =
    synchronized {
      val result = !isBackgroundJobsStarted
      isBackgroundJobsStarted = true
      submitBackgroundJobsOrdered()
      result
    }

  /** @inheritdoc */
  override def stopBackgroundJobs(): Boolean =
    synchronized {
      val result = isBackgroundJobsStarted
      isBackgroundJobsStarted = false
      result
    }

  /** @inheritdoc */
  override def stop(): Unit = synchronized {
    dropFollowers("stop", _ => true)
    val allJobs = runningJobsRef.get()
    allJobs.foreach(_.future.cancel(true))
    runtimeContext.executionService.getContext.getThreadManager
      .interruptThreads()
    jobExecutor.shutdownNow()
    backgroundJobExecutor.shutdownNow()
    pendingCancellationsExecutor.shutdownNow()
  }

  /** Submit background jobs preserving the stable order. */
  private def submitBackgroundJobsOrdered(): Unit = {
    Collections.sort(
      delayedBackgroundJobsQueue,
      BackgroundJob.BACKGROUND_JOBS_QUEUE_ORDER
    )
    logger.trace(
      "Submitting {} background jobs [{}]",
      delayedBackgroundJobsQueue.size(): Integer,
      delayedBackgroundJobsQueue
    )
    delayedBackgroundJobsQueue.forEach(job => runBackground(job))
    delayedBackgroundJobsQueue.clear()
  }

  private val runningJobPartialFunction: PartialFunction[RunningJob, Job[_]] = {
    case RunningJob(_, job, _) => job
  }

  override def jobInProgress[T](
    filter: PartialFunction[Job[_], Option[T]]
  ): Option[T] = {
    val allJobs    = runningJobsRef.get()
    val fullFilter = runningJobPartialFunction.andThen(filter)
    allJobs.collectFirst(fullFilter).flatten
  }
}
