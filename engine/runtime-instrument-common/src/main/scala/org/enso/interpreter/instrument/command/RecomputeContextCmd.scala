package org.enso.interpreter.instrument.command

import org.enso.compiler.pass.analyse.DependencyInfo
import org.enso.compiler.refactoring.IRUtils
import org.enso.interpreter.instrument.command.RecomputeContextCmd.InvalidateExpressions
import org.enso.interpreter.instrument.{
  CacheInvalidation,
  ExecutionConfig,
  InstrumentFrame
}
import org.enso.interpreter.instrument.execution.{LiveRequest, RuntimeContext}
import org.enso.interpreter.instrument.job.{
  EnsureCompiledJob,
  ExecuteJob,
  FrameNodes
}
import org.enso.interpreter.runtime.state.ExecutionEnvironment
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.polyglot.runtime.Runtime.Api.RequestId

import scala.concurrent.{ExecutionContext, Future}

/** A command that forces a recomputation of the current position.
  *
  * @param maybeRequestId an option with request id
  * @param request a request for a service
  */
class RecomputeContextCmd(
  maybeRequestId: Option[RequestId],
  request: Api.RecomputeContextRequest
) extends AsynchronousCommand(maybeRequestId) {

  /** Made on creation, in the order the requests arrive. */
  private val liveRequest =
    new LiveRequest(request.contextId, interruptsBefore)

  /** @inheritdoc */
  override def followsEdits: Boolean = true

  /** @inheritdoc */
  override def executeAsynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    if (doesContextExist) {
      // some of its expressions alone: the hook asks for them
      if (!isOfExpressionsAlone)
        ctx.contextManager.resume(request.contextId, interruptsBefore)
      invalidateCache() flatMap (_.fold(Future.successful(()))(
        scheduleExecution(_)
      ))
    } else {
      replyWithContextNotExistError()
    }

  private def isOfExpressionsAlone: Boolean =
    request.expressionConfigs.nonEmpty && request.expressions.isEmpty &&
    request.executionEnvironment.isEmpty

  /** Asks for the invalidation.
    *
    * @return the frames that are shown, if any. The run is one of these, even
    *         if others are shown when the code is compiled
    */
  private def invalidateCache()(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Option[List[InstrumentFrame]]] = {
    Future {
      ctx.locking.withReadContextLock(
        ctx.locking.getOrCreateContextLock(request.contextId),
        this.getClass,
        () => {
          ctx.executionService.getContext
            .getResourceManager()
            .scheduleFinalizationOfSystemReferences()
          ctx.jobControlPlane.abortJobs(
            request.contextId,
            "recompute context",
            false
          )
          val stack = ctx.contextManager.getStack(request.contextId).toList
          if (stack.isEmpty) {
            reply(Api.EmptyStackError(request.contextId))
            None
          } else {
            val invalidate = InvalidateExpressions(
              request.contextId,
              stack,
              request.expressions,
              request.expressionConfigs,
              isOfExpressionsAlone,
              interruptsBefore
            )
            // Note [A Live Run Invalidates For Itself] in ExecuteJob
            if (ExecuteJob.isLive(request.executionEnvironment)) {
              ctx.state.executionHooks
                .addForLiveRun(liveRequest, invalidate)
            } else ctx.state.executionHooks.add(invalidate)
            reply(Api.RecomputeContextResponse(request.contextId))
            Some(stack)
          }
        }
      )
    }
  }

  private def doesContextExist(implicit ctx: RuntimeContext): Boolean = {
    ctx.contextManager.contains(request.contextId)
  }

  private def replyWithContextNotExistError()(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] =
    Future {
      reply(Api.ContextNotExistError(request.contextId))
    }

  private def scheduleExecution(stack: List[InstrumentFrame])(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Future[Unit] = {
    for {
      _ <- ctx.jobProcessor.run(EnsureCompiledJob(stack))
      _ <- ctx.jobProcessor.run(
        new ExecuteJob(
          request.contextId,
          stack,
          request.executionEnvironment,
          "recompute context",
          liveRequest
        )
      )
    } yield ()
  }

}

object RecomputeContextCmd {

  /** Invalidate caches for the request, and have the nodes that are to run once
    * evaluated in their environments. In one step: a run that evaluates such a
    * node again and knows nothing of its environment would put its value into the
    * cache.
    *
    * It is done once. Two runs that start at about the same time, of two
    * contexts, can both have taken this hook. The second waits for the lock, so
    * that the nodes are invalidated before its program starts, and finds it done:
    * made again, the wish would let a node write twice.
    *
    * @param stack the frames that were shown when the request was made
    * @param isOfExpressionsAlone whether the client asks for nothing but the
    *                             expressions of the configs (Note [A Stopped Node
    *                             Waits To Be Asked For] in StoppedExpressions)
    * @param interruptsBefore how many interrupts had arrived before the request
    */
  sealed private case class InvalidateExpressions(
    contextId: Api.ContextId,
    stack: List[InstrumentFrame],
    expressions: Option[Api.InvalidatedExpressions],
    expressionConfigs: Seq[Api.ExpressionConfig],
    isOfExpressionsAlone: Boolean,
    interruptsBefore: Long
  )(implicit ctx: RuntimeContext)
      extends Runnable {

    /** Guarded by the write compilation lock. */
    private var isDone = false

    override def run(): Unit = {
      val invalidationCommands =
        ctx.locking.withWriteCompilationLock(
          classOf[RecomputeContextCmd],
          () =>
            if (isDone || isStopped) None
            else {
              isDone = true
              Some(invalidate())
            }
        )
      invalidationCommands.foreach(sendPendingUpdates(stack, contextId, _))
    }

    /** A request that was stopped does not throw values away either: nothing
      * would compute them again.
      */
    private def isStopped: Boolean =
      ctx.contextManager.isInterruptedSince(contextId, interruptsBefore)

    private def invalidate(): Seq[CacheInvalidation] = {
      val expressionsInvalidationCommands = expressions.toSeq
        .map(CacheInvalidation.Command(_))
        .map(CacheInvalidation(CacheInvalidation.StackSelector.All, _))
      val ofConfigs = configsToRun()
      val expressionConfigsDependentInvalidationCommands =
        ofConfigs.flatMap(_.invalidations)
      val allInvalidationCommands =
        expressionsInvalidationCommands ++ expressionConfigsDependentInvalidationCommands

      CacheInvalidation.runAll(stack, allInvalidationCommands)
      // Note [A Node Is Run Once In Its Own Environment] in
      // ExpressionExecutionState
      ctx.state.expressionExecutionState.setExpressionConfigs(
        ExecutionConfig
          .create(None, ofConfigs.map(_.config))
          .expressionConfigs,
        () => isStopped
      )

      allInvalidationCommands
    }

    /** What the client wants to be run, each with what loses its value for it.
      *
      * In a program that stays stopped these are only the nodes that the shown
      * function has. Any other could not be told from the rest: it stays stopped,
      * and is not left to be written by a later run.
      */
    private def configsToRun(): Seq[ConfigToRun] = {
      val all = expressionConfigs.map(config =>
        ConfigToRun(
          config,
          RecomputeContextCmd.invalidateDependent(config.expressionId)
        )
      )
      if (!isOfExpressionsAlone) all
      else {
        val shown =
          FrameNodes.of(stack, expressionConfigs.map(_.expressionId).toSet)
        def nodeOf(id: Api.ExpressionId): Option[Api.ExpressionId] =
          shown.flatMap(_.nodeOf.get(id))
        val found = all.flatMap(run =>
          nodeOf(run.config.expressionId).map(node => node -> run)
        )
        val requests = found.map { case (node, run) =>
          node -> run.config.executionEnvironment
            .map(environment => ExecutionEnvironment.forName(environment.name))
        }.toMap
        // what depends on them is computed again, if it has a value to lose
        val dependents = found
          .flatMap(_._2.invalidated)
          .flatMap(nodeOf(_))
          .toSet -- requests.keySet
        val isHeldBack = ctx.contextManager.askFor(
          contextId,
          requests,
          _.valuedOf(dependents),
          interruptsBefore
        )
        if (isHeldBack) found.map(_._2) else all
      }
    }
  }

  /** @param invalidations what its value is invalidated by */
  sealed private case class ConfigToRun(
    config: Api.ExpressionConfig,
    invalidations: Seq[CacheInvalidation]
  ) {
    def invalidated: Seq[Api.ExpressionId] =
      invalidations.map(_.command).flatMap {
        case CacheInvalidation.Command.InvalidateKeys(keys, _) => keys
        case _                                                 => Nil
      }
  }

  /** Invalidate dependent nodes of the provided expression.
    *
    * @param expressionId the expression id
    * @return commands to invalidate dependent nodes of the provided expression
    */
  private[instrument] def invalidateDependent(
    expressionId: Api.ExpressionId
  )(implicit ctx: RuntimeContext): Seq[CacheInvalidation] = {
    val builder = Vector.newBuilder[CacheInvalidation]
    ctx.executionService.getContext
      .findModuleByExpressionId(expressionId)
      .ifPresent { module =>
        Option(
          DependencyInfo
            .find(module.getIr)
        )
          .foreach { metadata =>
            val dependents =
              IRUtils
                .findByExternalId(module.getIr, expressionId)
                .map { ir =>
                  new DependencyInfo.Type.Static(ir.getId, ir.getExternalId)
                }
                .flatMap { expressionKey =>
                  metadata.dependents.getExternal(expressionKey)
                }
                .fold(Set(expressionId))(_ + expressionId)
            builder += CacheInvalidation(
              CacheInvalidation.StackSelector.All,
              CacheInvalidation.Command.InvalidateKeys(
                dependents,
                "invalidate dependends of " + expressionId
              )
            )
          }
      }

    builder.result()
  }

  private[instrument] def sendPendingUpdates(
    stack: Iterable[InstrumentFrame],
    contextId: Api.ContextId,
    cacheInvalidations: Seq[CacheInvalidation]
  )(implicit ctx: RuntimeContext): Unit = {
    val builder = Set.newBuilder[Api.ExpressionId]
    cacheInvalidations.map(_.command).foreach {
      case CacheInvalidation.Command.InvalidateAll =>
        stack.headOption
          .map { frame =>
            frame.cache.runQuery(
              null,
              _.findUUIDs(false, true)
                .forEach(builder.addOne)
            )
          }
      case CacheInvalidation.Command.InvalidateKeys(expressionIds, _) =>
        builder ++= expressionIds
      case _ =>
    }

    val invalidatedExpressions = builder.result()
    if (invalidatedExpressions.nonEmpty) {
      val updates = invalidatedExpressions.collect {
        case expressionId if expressionId ne null =>
          Api.ExpressionUpdate(
            expressionId,
            None,
            None,
            Vector.empty,
            true,
            false,
            Api.ExpressionUpdate.Payload.Pending(None, None)
          )
      }
      ctx.endpoint.sendToClient(
        Api.Response(Api.ExpressionUpdates(contextId, updates))
      )
      ctx.contextManager
        .getExpressionReports(contextId)
        .foreach(
          _.setInvalidated(
            updates.map(_.expressionId),
            ctx.contextManager.isHeld(contextId)
          )
        )
    }
  }
}
