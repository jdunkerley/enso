package org.enso.interpreter.instrument.command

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
            val changes = changesProgram
            val edits =
              request.edits.map(edit =>
                PendingEdit.ApplyEdit(edit, request.execute, changes)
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
            if (request.execute && !changes) {
              logger.trace("The edit does not change the program.")
              ctx.jobProcessor.run(compileJob())
            } else if (request.execute) {
              ctx.contextManager.resumeAll(interruptsBefore)
              ctx.jobControlPlane.abortAllJobs("edit file")
              ctx.jobProcessor.run(
                compileJob(() => executeJobs.foreach(ctx.jobProcessor.run))
              )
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
   * is (`ProgramText`: it changes only comments, documentation and blank lines)
   * is compiled, since the positions of the expressions, the documentation and
   * the diagnostics come from the compilation, but nothing is executed for it:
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
   * still to be applied. But the code can have changed since the last execution
   * without another one: an edit that the client did not want executed, or a
   * file opened again with another text. An edit after that has always asked for
   * the execution of both, so a comment does, too, unless the program is by now
   * the one of the last execution again (`FilePrograms`). If the comment comes
   * first and such an edit is applied together with it, `EnsureCompiledJob` asks
   * for the execution. What such a change made old was never invalidated, so the
   * execution starts without any value. So does that of a real edit after the
   * file was opened with a text that differs only in comments: the changeset
   * looks for the edited expressions where they were in the text before.
   *
   * The ids of the expressions are not part of the program: whether each is still
   * on the same expression is only known once the new id map is compiled. If one
   * is not, `EnsureCompiledJob` treats the edit as any other and asks for the
   * executions itself.
   *
   * An edit to be executed that leaves the code as it is to the letter is
   * executed: its client has another reason to ask for it, such as new ids.
   *
   * A comment asks for no execution that something else has taken away or left
   * out: after the user has stopped the program, or after a push that is not to
   * be executed, the nodes stay as they are until the next real edit (or an
   * execution that is asked for). Before #999 a comment ran them.
   */
  private def changesProgram(implicit ctx: RuntimeContext): Boolean = {
    val programs = ctx.state.programs
    val texts = for {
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
    } yield (
      programs.programOf(request.path, before.toString),
      programs.programOf(request.path, after.toString)
    )
    val changes =
      try {
        texts.forall { case (before, after) =>
          if (request.execute)
            before.hasSameCode(after) ||
            !before.isSameProgram(after) ||
            !programs.hasOnlyRun(request.path, after)
          else !before.isSameProgram(after)
        }
      } catch {
        // the edit itself must not be lost
        case e @ (NonFatal(_) | _: StackOverflowError) =>
          logger.warn("Cannot tell whether an edit changes the program.", e)
          true
      }
    if (changes) {
      if (request.execute) {
        programs.runAskedFor(request.path, texts.map(_._1))
      } else {
        texts.foreach { case (before, _) =>
          programs.changedWithoutRun(request.path, before)
        }
      }
    }
    changes
  }

  /** @param whenCompiled what the job does last */
  protected def compileJob(
    whenCompiled: () => Unit = () => ()
  ): EnsureCompiledJob =
    new EnsureCompiledJob(Seq(request.path), whenCompiled = whenCompiled)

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
