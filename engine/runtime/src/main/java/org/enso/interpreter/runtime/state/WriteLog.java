package org.enso.interpreter.runtime.state;

/**
 * Whether the node that the program evaluates has written something, for the case that it is
 * stopped.
 *
 * <p>Each guest task has its own. Written and read by its thread.
 */
public class WriteLog {

  /* Note [What A Stopped Node Has Written]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * The IDE tells the user whether a node that was stopped has written something, and must not say
   * "nothing" unless that is sure.
   *
   * Everything that writes asks first whether the `Output` context is enabled. So a node that never
   * asked is not one that writes, and one that never got a yes has written nothing. Of one that did
   * nothing is known: it can have been stopped before, while or after it wrote, and an upload or a
   * statement of a database can have had its effect or not. Who enables the context has got a yes,
   * whether it asks or not: some code writes in design mode too.
   *
   * Two kinds of question do not count, or reading a file would look like writing one. Who only
   * wants to know whether this is design mode, to do less work, asks another way
   * (`Context.is_enabled_not_to_write`). And what writes to a place of its own, such as a temporary
   * file or the table of a dry run, does that in `Runtime.unseen_write`.
   *
   * Some writes undo themselves when they are interrupted: those to a local file by way of a new
   * one, and transactions. Such an operation runs in a region (`Runtime.undoable_write`), with
   * the question inside. By calling it a region its author promises that the action writes nothing
   * that is neither undone by whoever says so (`Runtime.write_was_undone`) nor in a region of its
   * own. From `Runtime.write_is_final` on, which comes just before the new file takes its place or
   * the transaction is committed, the region cannot be undone any more. So:
   *
   *   - a region that was interrupted is as if it had not been, if it was undone before it was
   *     final; otherwise nothing is known;
   *   - one that got to its end has written something that stays.
   *
   * A region that is entered with the context disabled makes a dry run: it writes to a temporary
   * place, for which it enables the context itself. That does not count as a write, but the question
   * inside does count as one.
   *
   * Code that goes around the question, as Java or Python code that is called directly can, is not
   * seen here.
   */

  private final class Region {
    private final Region parent = region;
    private final boolean isDryRun;
    private final boolean isUnseen;
    private boolean isAllowed;
    private boolean isUndone;
    private boolean isFinal;

    /** Whether the regions inside it that were interrupted are undone, null if none was. */
    private Boolean isInsideUndone;

    private Region(boolean isDryRun, boolean isUnseen) {
      this.isDryRun = isDryRun || isUnseen || (parent != null && parent.isDryRun);
      this.isUnseen = isUnseen || (parent != null && parent.isUnseen);
    }
  }

  private volatile boolean hasAsked;
  private volatile boolean hasWritten;
  private volatile boolean isUnknown;
  private Region region;

  /**
   * The log of the threads that run no guest task. Whose code they run is not known.
   *
   * @param onWriteAllowed told when such a thread may write
   */
  public static WriteLog ofOtherThreads(Runnable onWriteAllowed) {
    return new WriteLog() {
      @Override
      public void asked(boolean isAllowed) {
        if (isAllowed) {
          onWriteAllowed.run();
        }
      }

      @Override
      public void enterRegion(boolean isAllowed) {}

      @Override
      public void enterUnseenRegion() {}

      @Override
      public void exitRegion(boolean isComplete) {}
    };
  }

  /** Some code that may be the node's writes on a thread of its own. */
  public void writesOnAnotherThread() {
    hasAsked = true;
    isUnknown = true;
  }

  /** The evaluation of a node begins. */
  public void nodeStarts() {
    hasAsked = false;
    hasWritten = false;
    isUnknown = false;
    region = null;
  }

  /**
   * The program asked whether it may write.
   *
   * @param isAllowed the answer
   */
  public void asked(boolean isAllowed) {
    if (region != null && region.isUnseen) {
      return;
    }
    hasAsked = true;
    if (!isAllowed) {
      return;
    }
    if (region == null) {
      isUnknown = true;
    } else {
      region.isAllowed = true;
    }
  }

  /**
   * A region begins.
   *
   * @param isAllowed whether the program may write now; if not, the region makes a dry run
   */
  public void enterRegion(boolean isAllowed) {
    region = new Region(!isAllowed, false);
  }

  /** A region begins that only writes to a place of its own. */
  public void enterUnseenRegion() {
    region = new Region(true, true);
  }

  /** What the region has written so far is undone. */
  public void undone() {
    if (region != null) {
      region.isUndone = true;
    }
  }

  /** What the region has written cannot be undone from now on. */
  public void finalStep() {
    if (region != null) {
      region.isFinal = true;
    }
  }

  /**
   * The region ends.
   *
   * @param isComplete whether it got to its end, without an error
   */
  public void exitRegion(boolean isComplete) {
    var ended = region;
    if (ended == null) {
      // another node began within it, which cannot be
      hasAsked = true;
      isUnknown = true;
      return;
    }
    region = ended.parent;
    if (ended.isDryRun || !ended.isAllowed) {
      return;
    }
    if (isComplete) {
      hasWritten = true;
      return;
    }
    var isInsideUndone = ended.isInsideUndone;
    var isUndone =
        !ended.isFinal
            && (ended.isUndone || isInsideUndone != null)
            && !Boolean.FALSE.equals(isInsideUndone);
    if (region == null) {
      isUnknown |= !isUndone;
    } else {
      region.isAllowed = true;
      // one that is not undone is enough
      region.isInsideUndone = isUndone && !Boolean.FALSE.equals(region.isInsideUndone);
    }
  }

  /** Whether the node is one that writes, as far as it has come. */
  public boolean hasAsked() {
    return hasAsked;
  }

  /**
   * @return {@code false} if the node has written nothing, or has undone it, {@code true} if
   *     something stays, {@code null} if that is not known
   */
  public Boolean hasWritten() {
    return hasWritten ? Boolean.TRUE : isUnknown ? null : Boolean.FALSE;
  }
}
