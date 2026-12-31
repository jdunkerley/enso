package org.enso.interpreter.instrument.command

import org.enso.compiler.core.CodeComparison
import org.enso.interpreter.instrument.execution.RuntimeContext
import org.enso.interpreter.instrument.execution.model.PendingEdit
import org.enso.interpreter.instrument.job.{EnsureCompiledJob, ExecuteJob}
import org.enso.logger.masking.MaskedPath
import org.enso.polyglot.runtime.Runtime.Api
import org.enso.text.editing.JavaEditorAdapter

import scala.concurrent.ExecutionContext
import scala.jdk.OptionConverters.RichOptional
import scala.util.control.NonFatal

/** A command that performs edition of a file.
  *
  * @param request a request for editing
  */
class EditFileCmd(request: Api.EditFileNotification)
    extends SynchronousCommand(None) {

  /** Executes a request.
    *
    * @param ctx contains suppliers of services to perform a request
    */
  override def executeSynchronously(implicit
    ctx: RuntimeContext,
    ec: ExecutionContext
  ): Unit = {
    ctx.locking.withFileLock(
      request.path,
      this.getClass,
      () =>
        ctx.locking.withPendingEditsLock(
          this.getClass,
          () => {
            logger.trace(
              "Adding pending file [{}] edits [{}] and IdMap of length {}",
              MaskedPath(request.path.toPath),
              request.edits.map(e => (e.range, e.text.length)),
              request.idMap.map(_.values.length)
            )
            val changesProgram = !request.execute || !keepsProgram
            val edits =
              request.edits.map(edit =>
                PendingEdit.ApplyEdit(edit, request.execute, changesProgram)
              )
            ctx.state.pendingEdits.enqueue(request.path, edits)
            request.idMap.foreach { idMap =>
              {
                logger.trace(
                  "IdMap update: {}",
                  idMap.values
                    .map(v =>
                      "(" + v._2 + " -> " + v._1.start + ":" + v._1.end + ")"
                    )
                    .mkString(",")
                )
                ctx.state.pendingEdits.updateIdMap(request.path, idMap)
              }
            }
            if (!changesProgram) {
              logger.trace("The edit does not change the program.")
              ctx.jobProcessor.run(compileJob())
            } else if (request.execute) {
              ctx.jobControlPlane.abortAllJobs("edit file")
              ctx.jobProcessor
                .run(compileJob())
                .foreach(_ => executeJobs.foreach(ctx.jobProcessor.run))
            } else if (request.idMap.isDefined) {
              ctx.jobProcessor.run(compileJob())
            }
          }
        )
    )
  }

  /* Note [A Comment Runs Nothing]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The IDE sends an edit for each key typed in a comment, and each one stopped
   * the program and ran it again (#999). An edit that leaves the program as it
   * is (`CodeComparison`: comments, documentation, blank lines, spaces that mean
   * nothing) is compiled, since the positions of the expressions, the
   * documentation and the diagnostics come from the compilation, but nothing is
   * executed for it:
   *
   *   - It aborts nothing. A program that runs goes on, and the compilation waits
   *     for it, as that of a new id map alone always did.
   *   - It invalidates nothing. The changeset finds the expressions an edit
   *     touches by position, so it would also name those next to the comment, and
   *     tell the client that they are computed again.
   *   - It takes nothing away from an edit before it. That edit was marked as
   *     executed, and its execution is asked for when its own compilation is done,
   *     whichever compilation applied it.
   *
   * What is compared is the text the edit is made to, with the edits that are
   * still to be applied. The ids of the expressions are not part of the program:
   * whether each is still on the same expression is only known once the new id
   * map is compiled. If one is not, `EnsureCompiledJob` treats the edit as any
   * other and asks for the executions itself. It does so too when edits that the
   * client did not want executed are applied together with a comment.
   *
   * A file whose code stays the same to the letter is left alone: its client has
   * another reason to ask for an execution, such as new ids.
   */
  private def keepsProgram(implicit ctx: RuntimeContext): Boolean =
    try {
      val isKept = for {
        module <- ctx.executionService.getContext
          .getModuleForFile(request.path)
          .toScala
        source <- Option(module.getLiteralSource)
        before <- JavaEditorAdapter
          .applyEdits(
            source,
            ctx.state.pendingEdits.peek(request.path).map(_.edit)
          )
          .toOption
        after <- JavaEditorAdapter.applyEdits(before, request.edits).toOption
      } yield CodeComparison.isOnlyAnotherText(before.toString, after.toString)
      isKept.getOrElse(false)
    } catch {
      // the edit itself must not be lost
      case e @ (NonFatal(_) | _: StackOverflowError) =>
        logger.warn("Cannot tell whether an edit changes the program.", e)
        false
    }

  protected def compileJob(): EnsureCompiledJob = {
    new EnsureCompiledJob(Seq(request.path))
  }

  protected def executeJobs(implicit
    ctx: RuntimeContext
  ): Iterable[ExecuteJob] = {
    ctx.contextManager.getAllContexts
      .collect {
        case (contextId, stack) if stack.nonEmpty =>
          ExecuteJob.apply(contextId, stack.toList, "edit file cmd")
      }
  }

}
