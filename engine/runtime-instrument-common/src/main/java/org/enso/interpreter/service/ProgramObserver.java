package org.enso.interpreter.service;

import java.util.UUID;
import org.enso.interpreter.instrument.RuntimeCache;

/**
 * Told of the program that an execution runs. All of it is called on the guest thread, within the
 * task of the program.
 */
public interface ProgramObserver {

  /**
   * The first thing the task does. If it throws, the program does not run and {@link #ends} is not
   * called.
   *
   * @param cache the cache of the frame
   * @return what the program uses for it
   */
  RuntimeCache.Mutable starts(RuntimeCache.Mutable cache);

  /** What is done with an expression that has no value in the cache. */
  enum Evaluation {
    EVALUATE,

    /**
     * It gets a value that stands for that of an expression that is stopped. Nobody is told of it
     * and nothing keeps it.
     */
    PASS_OVER,

    /** The program ends here: it is interrupted already. */
    END
  }

  /** An expression is about to be evaluated, and not taken from the cache. */
  Evaluation evaluates(UUID expressionId);

  /**
   * The last thing the task does, however the program ends. The job that asked for the program can
   * be long gone (#996).
   */
  void ends();
}
